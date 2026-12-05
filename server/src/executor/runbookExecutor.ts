import {
  verifyRunbookIntegrity,
  type BuildingId,
  type ExecutionProgress,
  type FieldAgentRole,
  type Runbook,
  type RunbookActionType,
  type RunbookStep,
  type StepExecutionStatus,
  type WorldState,
} from "../domain/index.js";
import {
  distanceVec3,
  getBuildingPosition,
  triggerPowerSurgeCheck,
} from "../sim/physics.js";
import { cloneWorldState } from "../sim/world.js";
import { evaluateSafetyPreconditions } from "../sim/safety.js";

export interface StepProgressEvent {
  runbook_id: string;
  step_id: string;
  assigned_agent: FieldAgentRole;
  action_type: RunbookActionType;
  status: StepExecutionStatus;
  detail: string;
}

export interface RunbookExecutorOptions {
  sandboxMode?: boolean;
  onStepUpdate?: (event: StepProgressEvent) => void;
}

interface InternalStepState {
  step: RunbookStep;
  status: StepExecutionStatus;
  remainingWorkTicks: number;
  pickedUpPart: boolean;
  stageIndex: number;
}

const ACTION_WORK_TICKS: Record<RunbookActionType, number> = {
  ISOLATE_SUBCIRCUIT: 2,
  DISPATCH_SPARE_PART: 2,
  REROUTE_SPARE_PART: 2,
  REPLACE_COOLING_PUMP: 3,
  SHED_NON_CRITICAL_LOAD: 1,
  RECHARGE_BATTERY_BUFFER: 2,
  CHECK_BATTERY_RESERVE: 1,
  STAGED_REENERGIZE: 3,
  FULL_REENERGIZE: 1,
  VERIFY_THERMAL_AND_VOLTAGE: 2,
};

export class RunbookExecutor {
  private readonly runbook: Runbook;
  private readonly onStepUpdate?: (event: StepProgressEvent) => void;
  private readonly steps = new Map<string, InternalStepState>();
  private readonly safetyViolations: string[] = [];
  private failed = false;

  constructor(runbook: Runbook, options: RunbookExecutorOptions = {}) {
    const sandboxMode = options.sandboxMode ?? false;
    const integrity = verifyRunbookIntegrity(runbook, {
      requireApproved: !sandboxMode,
    });
    if (!integrity.valid) {
      throw new Error(
        `Runbook execution rejected: ${integrity.errors.join("; ")}`
      );
    }

    this.runbook = runbook;
    this.onStepUpdate = options.onStepUpdate;

    for (const step of runbook.steps) {
      this.steps.set(step.step_id, {
        step,
        status: "PENDING",
        remainingWorkTicks: ACTION_WORK_TICKS[step.action_type],
        pickedUpPart: false,
        stageIndex: 0,
      });
    }
  }

  getRunbook(): Runbook {
    return this.runbook;
  }

  getStepStatus(stepId: string): StepExecutionStatus | undefined {
    return this.steps.get(stepId)?.status;
  }

  getAllStepStatuses(): Record<string, StepExecutionStatus> {
    const out: Record<string, StepExecutionStatus> = {};
    for (const [id, entry] of this.steps.entries()) {
      out[id] = entry.status;
    }
    return out;
  }

  getSafetyViolations(): string[] {
    return [...this.safetyViolations];
  }

  hasFailed(): boolean {
    return this.failed;
  }

  isSucceeded(): boolean {
    if (this.failed) return false;
    for (const entry of this.steps.values()) {
      if (entry.status !== "COMPLETED") {
        return false;
      }
    }
    return true;
  }

  isDone(): boolean {
    return this.failed || this.isSucceeded();
  }

  getExecutionProgress(): ExecutionProgress {
    const completed_step_ids: string[] = [];
    const active_step_ids: string[] = [];
    const pending_step_ids: string[] = [];
    let failed_step_id: string | null = null;

    for (const [id, entry] of this.steps.entries()) {
      switch (entry.status) {
        case "COMPLETED":
          completed_step_ids.push(id);
          break;
        case "MOVING":
        case "EXECUTING":
          active_step_ids.push(id);
          break;
        case "PENDING":
          pending_step_ids.push(id);
          break;
        case "FAILED":
          failed_step_id = id;
          break;
      }
    }

    return {
      runbook_id: this.runbook.runbook_id,
      completed_step_ids,
      active_step_ids,
      pending_step_ids,
      failed_step_id,
      safety_violations: this.getSafetyViolations(),
    };
  }

  private emitUpdate(
    entry: InternalStepState,
    status: StepExecutionStatus,
    detail: string
  ): void {
    entry.status = status;
    this.onStepUpdate?.({
      runbook_id: this.runbook.runbook_id,
      step_id: entry.step.step_id,
      assigned_agent: entry.step.assigned_agent,
      action_type: entry.step.action_type,
      status,
      detail,
    });
  }

  private areDependenciesCompleted(step: RunbookStep): boolean {
    return step.depends_on.every(
      (depId) => this.steps.get(depId)?.status === "COMPLETED"
    );
  }

  private isAgentBusy(role: FieldAgentRole, excludeStepId?: string): boolean {
    for (const entry of this.steps.values()) {
      if (entry.step.step_id === excludeStepId) continue;
      if (
        entry.step.assigned_agent === role &&
        (entry.status === "MOVING" || entry.status === "EXECUTING")
      ) {
        return true;
      }
    }
    return false;
  }

  private applyActionCompletion(
    world: WorldState,
    entry: InternalStepState
  ): { ok: boolean; error?: string } {
    const { step } = entry;
    const compute = world.buildings.compute_block_a;
    const robot = world.robots[step.assigned_agent];

    switch (step.action_type) {
      case "ISOLATE_SUBCIRCUIT": {
        compute.powerIsolated = true;
        compute.stagedPowerLimitPct = 0;
        compute.powerDrawKw = 0;
        return { ok: true };
      }
      case "DISPATCH_SPARE_PART":
      case "REROUTE_SPARE_PART": {
        compute.sparePumpDelivered = true;
        robot.carryingPart = null;
        return { ok: true };
      }
      case "SHED_NON_CRITICAL_LOAD": {
        const targetBaseKw =
          typeof step.params.target_base_kw === "number"
            ? Math.max(60, step.params.target_base_kw)
            : 100;
        world.powerGrid.baseFacilityDemandKw = Math.min(
          world.powerGrid.baseFacilityDemandKw,
          targetBaseKw
        );
        return { ok: true };
      }
      case "RECHARGE_BATTERY_BUFFER": {
        const targetPct =
          typeof step.params.target_pct === "number"
            ? Math.min(95, Math.max(25, step.params.target_pct))
            : 40;
        if (world.powerGrid.batteryReservePct < targetPct) {
          world.powerGrid.batteryReservePct = targetPct;
          world.powerGrid.batteryChargeKwh = Number(
            ((world.powerGrid.batteryCapacityKwh * targetPct) / 100).toFixed(2)
          );
        }
        return { ok: true };
      }
      case "REPLACE_COOLING_PUMP": {
        if (!compute.powerIsolated) {
          return {
            ok: false,
            error:
              "Physical interlock violation: cannot replace cooling pump while power is live",
          };
        }
        compute.coolingPumpStatus = "NOMINAL";
        compute.sparePumpDelivered = false;
        world.buildings.radiator_bank.activeLoops = 2;
        world.buildings.radiator_bank.coolingCapacityKw =
          world.buildings.radiator_bank.maxCoolingCapacityKw;
        return { ok: true };
      }
      case "CHECK_BATTERY_RESERVE": {
        const minPct =
          typeof step.params.min_pct === "number" ? step.params.min_pct : 20;
        if (world.powerGrid.batteryReservePct < minPct) {
          return {
            ok: false,
            error: `Battery reserve ${world.powerGrid.batteryReservePct}% is below required ${minPct}%`,
          };
        }
        return { ok: true };
      }
      case "STAGED_REENERGIZE": {
        const stages = Array.isArray(step.params.stages_pct)
          ? (step.params.stages_pct as number[])
          : [40, 75, 100];
        const targetPct = stages[stages.length - 1] ?? 100;
        const surge = triggerPowerSurgeCheck(world, {
          staged: true,
          targetPct,
        });
        world.powerGrid.peakSurgeKw = Math.max(
          world.powerGrid.peakSurgeKw,
          surge.inrushSurgeKw
        );
        if (surge.causedBlackout) {
          world.powerGrid.blackoutBuildings = surge.blackoutBuildings;
          return {
            ok: false,
            error: `Staged re-energize exceeded grid limit (${surge.inrushSurgeKw} kW)`,
          };
        }
        compute.powerIsolated = false;
        compute.stagedPowerLimitPct = targetPct;
        return { ok: true };
      }
      case "FULL_REENERGIZE": {
        const surge = triggerPowerSurgeCheck(world, {
          staged: false,
          targetPct: 100,
        });
        world.powerGrid.peakSurgeKw = Math.max(
          world.powerGrid.peakSurgeKw,
          surge.inrushSurgeKw
        );
        if (surge.causedBlackout) {
          world.powerGrid.blackoutBuildings = surge.blackoutBuildings;
          for (const bId of surge.blackoutBuildings) {
            world.buildings[bId].online = false;
          }
          // Drain battery buffer during surge trip
          world.powerGrid.batteryChargeKwh = Math.max(
            0,
            world.powerGrid.batteryChargeKwh - 120
          );
          world.powerGrid.batteryReservePct = Number(
            (
              (world.powerGrid.batteryChargeKwh /
                world.powerGrid.batteryCapacityKwh) *
              100
            ).toFixed(2)
          );
        }
        compute.powerIsolated = false;
        compute.stagedPowerLimitPct = 100;
        return { ok: true };
      }
      case "VERIFY_THERMAL_AND_VOLTAGE": {
        if (compute.coolingPumpStatus !== "NOMINAL") {
          return {
            ok: false,
            error: "Inspector verification failed: cooling pump is not NOMINAL",
          };
        }
        if (world.powerGrid.blackoutBuildings.length > 0) {
          return {
            ok: false,
            error: `Inspector verification failed: grid blackout active on ${world.powerGrid.blackoutBuildings.join(", ")}`,
          };
        }
        compute.inspectorCleared = true;
        return { ok: true };
      }
    }
  }

  tick(world: WorldState): WorldState {
    if (this.isDone()) {
      return world;
    }

    const next = cloneWorldState(world);

    // 1. Schedule all ready PENDING steps whose assigned agent is free (enables parallelism)
    for (const entry of this.steps.values()) {
      if (entry.status !== "PENDING") continue;
      if (!this.areDependenciesCompleted(entry.step)) continue;
      if (this.isAgentBusy(entry.step.assigned_agent, entry.step.step_id)) {
        continue;
      }

      const robot = next.robots[entry.step.assigned_agent];
      robot.currentStepId = entry.step.step_id;

      // CARGO picks up cooling_pump at warehouse (or auxiliary depot for REROUTE_SPARE_PART) before traveling to target
      if (
        (entry.step.action_type === "DISPATCH_SPARE_PART" ||
          entry.step.action_type === "REROUTE_SPARE_PART") &&
        !entry.pickedUpPart
      ) {
        const sourceBuilding: BuildingId =
          entry.step.action_type === "REROUTE_SPARE_PART"
            ? ((entry.step.params.source_building as BuildingId | undefined) ??
              "radiator_bank")
            : "warehouse";
        const sourcePos = getBuildingPosition(next, sourceBuilding);
        robot.targetBuilding = sourceBuilding;
        robot.targetPosition = sourcePos;
        robot.status =
          distanceVec3(robot.position, sourcePos) <= 0.25 ? "IDLE" : "MOVING";
      } else {
        const targetPos = getBuildingPosition(next, entry.step.target_building);
        robot.targetBuilding = entry.step.target_building;
        robot.targetPosition = targetPos;
        robot.status =
          distanceVec3(robot.position, targetPos) <= 0.25 ? "IDLE" : "MOVING";
      }

      this.emitUpdate(
        entry,
        "MOVING",
        `${entry.step.assigned_agent} dispatched for ${entry.step.action_type}`
      );
    }

    // 2. Progress all MOVING and EXECUTING steps
    for (const entry of this.steps.values()) {
      if (this.failed) break;
      if (entry.status !== "MOVING" && entry.status !== "EXECUTING") continue;

      const robot = next.robots[entry.step.assigned_agent];

      if (entry.status === "MOVING") {
        // Handle CARGO 2-leg transit: source depot pickup -> target building
        if (
          (entry.step.action_type === "DISPATCH_SPARE_PART" ||
            entry.step.action_type === "REROUTE_SPARE_PART") &&
          !entry.pickedUpPart
        ) {
          const isReroute = entry.step.action_type === "REROUTE_SPARE_PART";
          const sourceBuilding: BuildingId = isReroute
            ? ((entry.step.params.source_building as BuildingId | undefined) ??
              "radiator_bank")
            : "warehouse";
          const sourcePos = getBuildingPosition(next, sourceBuilding);
          if (distanceVec3(robot.position, sourcePos) <= 0.25) {
            if (!isReroute) {
              if (next.buildings.warehouse.inventory.cooling_pump <= 0) {
                const msg = "Warehouse out of stock for cooling_pump";
                this.safetyViolations.push(msg);
                this.failed = true;
                this.emitUpdate(entry, "FAILED", msg);
                robot.status = "IDLE";
                robot.currentStepId = null;
                continue;
              }
              next.buildings.warehouse.inventory.cooling_pump -= 1;
            }
            robot.carryingPart = "cooling_pump";
            entry.pickedUpPart = true;

            const destPos = getBuildingPosition(next, entry.step.target_building);
            robot.targetBuilding = entry.step.target_building;
            robot.targetPosition = destPos;
            robot.status =
              distanceVec3(robot.position, destPos) <= 0.25 ? "IDLE" : "MOVING";
          }
          continue;
        }

        const destPos = getBuildingPosition(next, entry.step.target_building);
        if (distanceVec3(robot.position, destPos) <= 0.25) {
          // Enforce safety preconditions right before beginning execution
          const safety = evaluateSafetyPreconditions(next, entry.step);
          if (!safety.safe) {
            this.safetyViolations.push(...safety.violations);
            this.failed = true;
            this.emitUpdate(entry, "FAILED", safety.violations.join("; "));
            robot.status = "IDLE";
            robot.currentStepId = null;
            continue;
          }

          robot.status = "EXECUTING";
          this.emitUpdate(
            entry,
            "EXECUTING",
            `${entry.step.assigned_agent} executing ${entry.step.action_type} at ${entry.step.target_building}`
          );
        }
        continue;
      }

      if (entry.status === "EXECUTING") {
        // Re-check preconditions while executing
        const safety = evaluateSafetyPreconditions(next, entry.step);
        if (!safety.safe) {
          this.safetyViolations.push(...safety.violations);
          this.failed = true;
          this.emitUpdate(entry, "FAILED", safety.violations.join("; "));
          robot.status = "IDLE";
          robot.currentStepId = null;
          continue;
        }

        // Progressive staged re-energize ramp across ticks
        if (entry.step.action_type === "STAGED_REENERGIZE") {
          const stages = Array.isArray(entry.step.params.stages_pct)
            ? (entry.step.params.stages_pct as number[])
            : [40, 75, 100];
          const stagePct =
            stages[Math.min(entry.stageIndex, stages.length - 1)] ?? 100;
          const surge = triggerPowerSurgeCheck(next, {
            staged: true,
            targetPct: stagePct,
          });
          next.powerGrid.peakSurgeKw = Math.max(
            next.powerGrid.peakSurgeKw,
            surge.inrushSurgeKw
          );
          next.buildings.compute_block_a.powerIsolated = false;
          next.buildings.compute_block_a.stagedPowerLimitPct = stagePct;
          entry.stageIndex += 1;
        }

        entry.remainingWorkTicks -= 1;
        if (entry.remainingWorkTicks <= 0) {
          const applied = this.applyActionCompletion(next, entry);
          robot.status = "IDLE";
          robot.currentStepId = null;
          if (!applied.ok) {
            const err = applied.error ?? "Step action failed";
            this.safetyViolations.push(err);
            this.failed = true;
            this.emitUpdate(entry, "FAILED", err);
            continue;
          }
          this.emitUpdate(
            entry,
            "COMPLETED",
            `${entry.step.assigned_agent} completed ${entry.step.action_type}`
          );
        }
      }
    }

    return next;
  }
}
