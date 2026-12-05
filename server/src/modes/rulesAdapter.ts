import { createFactoryToolHandlers } from "../agents/tools.js";
import type { FieldAgentRole, RunbookStep } from "../domain/index.js";
import type {
  AdapterDiagnosisOutput,
  AdapterPlanOutput,
  AdapterReviewOutput,
  AdapterTriageOutput,
  DiagnosisContext,
  FactoryAgentAdapter,
  PlanContext,
  ReplanContext,
  ReviewContext,
  TriageContext,
} from "../factory/adapter.js";
import { auditRunbookPolicy } from "../factory/reviewPolicy.js";

function buildCoolingRunbookV1(): RunbookStep[] {
  return [
    {
      step_id: "step_1_isolate",
      assigned_agent: "GRID",
      action_type: "ISOLATE_SUBCIRCUIT",
      target_building: "compute_block_a",
      params: { circuit: "compute_sub_a" },
      depends_on: [],
      safety_preconditions: [],
    },
    {
      step_id: "step_2_dispatch_pump",
      assigned_agent: "CARGO",
      action_type: "DISPATCH_SPARE_PART",
      target_building: "compute_block_a",
      params: { part_type: "cooling_pump", source_building: "warehouse" },
      depends_on: [],
      safety_preconditions: [],
    },
    {
      step_id: "step_3_replace_pump",
      assigned_agent: "THERMAL",
      action_type: "REPLACE_COOLING_PUMP",
      target_building: "compute_block_a",
      params: { pump_slot: "pump_b" },
      depends_on: ["step_1_isolate", "step_2_dispatch_pump"],
      safety_preconditions: [
        {
          type: "POWER_ISOLATED",
          target_building: "compute_block_a",
          expected: true,
        },
        {
          type: "SPARE_PART_DELIVERED",
          target_building: "compute_block_a",
          part_type: "cooling_pump",
        },
      ],
    },
    {
      step_id: "step_4_full_reenergize",
      assigned_agent: "GRID",
      action_type: "FULL_REENERGIZE",
      target_building: "compute_block_a",
      params: { target_pct: 100 },
      depends_on: ["step_3_replace_pump"],
      safety_preconditions: [
        {
          type: "PUMP_STATUS",
          target_building: "compute_block_a",
          expected: "NOMINAL",
        },
      ],
    },
    {
      step_id: "step_5_inspect",
      assigned_agent: "INSPECTOR",
      action_type: "VERIFY_THERMAL_AND_VOLTAGE",
      target_building: "compute_block_a",
      params: {},
      depends_on: ["step_4_full_reenergize"],
      safety_preconditions: [],
    },
  ];
}

function buildCoolingRunbookV2(): RunbookStep[] {
  return [
    {
      step_id: "step_1_isolate",
      assigned_agent: "GRID",
      action_type: "ISOLATE_SUBCIRCUIT",
      target_building: "compute_block_a",
      params: { circuit: "compute_sub_a" },
      depends_on: [],
      safety_preconditions: [],
    },
    {
      step_id: "step_2_dispatch_pump",
      assigned_agent: "CARGO",
      action_type: "DISPATCH_SPARE_PART",
      target_building: "compute_block_a",
      params: { part_type: "cooling_pump", source_building: "warehouse" },
      depends_on: [],
      safety_preconditions: [],
    },
    {
      step_id: "step_3_replace_pump",
      assigned_agent: "THERMAL",
      action_type: "REPLACE_COOLING_PUMP",
      target_building: "compute_block_a",
      params: { pump_slot: "pump_b" },
      depends_on: ["step_1_isolate", "step_2_dispatch_pump"],
      safety_preconditions: [
        {
          type: "POWER_ISOLATED",
          target_building: "compute_block_a",
          expected: true,
        },
        {
          type: "SPARE_PART_DELIVERED",
          target_building: "compute_block_a",
          part_type: "cooling_pump",
        },
      ],
    },
    {
      step_id: "step_4_check_battery",
      assigned_agent: "GRID",
      action_type: "CHECK_BATTERY_RESERVE",
      target_building: "solar_array",
      params: { min_pct: 25 },
      depends_on: ["step_3_replace_pump"],
      safety_preconditions: [
        {
          type: "BATTERY_RESERVE_MIN_PCT",
          min_pct: 25,
        },
      ],
    },
    {
      step_id: "step_5_staged_reenergize",
      assigned_agent: "GRID",
      action_type: "STAGED_REENERGIZE",
      target_building: "compute_block_a",
      params: { stages_pct: [40, 75, 100] },
      depends_on: ["step_4_check_battery"],
      safety_preconditions: [
        {
          type: "PUMP_STATUS",
          target_building: "compute_block_a",
          expected: "NOMINAL",
        },
      ],
    },
    {
      step_id: "step_6_inspect",
      assigned_agent: "INSPECTOR",
      action_type: "VERIFY_THERMAL_AND_VOLTAGE",
      target_building: "compute_block_a",
      params: {},
      depends_on: ["step_5_staged_reenergize"],
      safety_preconditions: [],
    },
  ];
}

export class RulesAgentAdapter implements FactoryAgentAdapter {
  readonly mode = "RULES" as const;

  async triage(ctx: TriageContext): Promise<AdapterTriageOutput> {
    const tools = createFactoryToolHandlers({
      agent: "PLANNER",
      world: ctx.world,
      incidentId: ctx.incident.incident_id,
      constraints: ctx.constraints,
      trace: ctx.trace,
    });
    const telemetry = tools.inspectBuildingTelemetry({
      building_id: ctx.incident.target_building,
    });
    const temp = Number(
      telemetry.details.temperatureC ?? ctx.world.buildings.compute_block_a.temperatureC
    );
    const handoffRoles: FieldAgentRole[] = ["THERMAL", "GRID", "CARGO"];
    for (const role of handoffRoles) {
      ctx.trace?.onHandoff?.({
        from: "PLANNER",
        to: role,
        reason: `Dispatching ${role} specialist for ${ctx.incident.scenario_id}`,
      });
    }

    return {
      result: {
        urgency: "CRITICAL",
        probable_cause: "COOLING_LOOP",
        field_diagnosis_required: true,
        handoff_roles: handoffRoles,
        summary: `Compute Block A over-temperature (${temp}°C) with GPU throttling detected. Immediate field diagnosis required.`,
      },
      thoughts: [
        {
          agent: "PLANNER",
          message: `Triage classified incident as CRITICAL (COOLING_LOOP). Compute Block A at ${temp}°C; handing off to THERMAL, GRID, and CARGO.`,
        },
      ],
    };
  }

  async diagnose(ctx: DiagnosisContext): Promise<AdapterDiagnosisOutput> {
    const thermalTools = createFactoryToolHandlers({
      agent: "THERMAL",
      world: ctx.world,
      incidentId: ctx.incident.incident_id,
      trace: ctx.trace,
    });
    const gridTools = createFactoryToolHandlers({
      agent: "GRID",
      world: ctx.world,
      incidentId: ctx.incident.incident_id,
      trace: ctx.trace,
    });
    const cargoTools = createFactoryToolHandlers({
      agent: "CARGO",
      world: ctx.world,
      incidentId: ctx.incident.incident_id,
      trace: ctx.trace,
    });
    const inspectorTools = createFactoryToolHandlers({
      agent: "INSPECTOR",
      world: ctx.world,
      incidentId: ctx.incident.incident_id,
      trace: ctx.trace,
    });

    thermalTools.inspectBuildingTelemetry({ building_id: "compute_block_a" });
    const gridInfo = gridTools.inspectPowerGrid();
    const warehouseInfo = cargoTools.inspectWarehouseInventory();
    const cargoEta = cargoTools.estimateRoverEta({
      role: "CARGO",
      target_building: ctx.incident.target_building,
    });
    inspectorTools.inspectBuildingTelemetry({ building_id: "compute_block_a" });

    const temp = ctx.world.buildings.compute_block_a.temperatureC;
    const batteryPct = gridInfo.battery_reserve_pct;
    return {
      result: {
        thermal_report: `Cooling pump B impeller seized on Compute Block A (${temp}°C). Spare pump replacement required.`,
        grid_report: `Sub-circuit A live at ${ctx.world.buildings.compute_block_a.powerDrawKw} kW; must isolate before mechanical pump swap. Battery reserve at ${batteryPct}% (headroom ${gridInfo.breaker_headroom_kw} kW).`,
        cargo_report: `Warehouse holds ${warehouseInfo.inventory.cooling_pump} cooling_pump spare(s) (risk=${warehouseInfo.stockout_risk}); CARGO ETA ~${cargoEta.estimated_ticks} ticks.`,
        inspector_criteria: `Verify NOMINAL cooling pump, zero blackouts, and Compute Block A cooldown <= ${ctx.world.buildings.compute_block_a.safeResumeTempC}°C before full GPU resume.`,
        failed_component: "cooling_pump_b",
        requires_power_isolation: true,
        measured_temp_c: temp,
        measured_battery_reserve_pct: batteryPct,
      },
      thoughts: [
        {
          agent: "THERMAL",
          message: `On-site telemetry confirmed: Cooling Pump B is seized (${temp}°C). Replacement needed, cannot touch hardware until power is isolated.`,
        },
        {
          agent: "GRID",
          message: `Electrical bus check complete: Sub-circuit A can be safely isolated. Lunar battery reserve currently ${batteryPct}%.`,
        },
        {
          agent: "CARGO",
          message: `Warehouse inventory verified: ${warehouseInfo.inventory.cooling_pump} spare pump(s) ready; estimated transit ~${cargoEta.estimated_ticks} ticks.`,
        },
        {
          agent: "INSPECTOR",
          message: `Clearance gates set: NOMINAL pump, zero blackouts, and thermal cooldown <= ${ctx.world.buildings.compute_block_a.safeResumeTempC}°C.`,
        },
      ],
    };
  }

  async planRunbook(ctx: PlanContext): Promise<AdapterPlanOutput> {
    const plannerTools = createFactoryToolHandlers({
      agent: "PLANNER",
      world: ctx.world,
      incidentId: ctx.incident.incident_id,
      constraints: ctx.constraints,
      trace: ctx.trace,
    });
    plannerTools.inspectActiveConstraints();

    if (ctx.version === 1) {
      return {
        steps: buildCoolingRunbookV1(),
        rationale:
          "Draft v1: isolate sub-circuit and dispatch spare pump in parallel, replace pump, restore full power, and inspect.",
        thoughts: [
          {
            agent: "PLANNER",
            message:
              "Generated Runbook v1 DAG (parallel GRID isolation + CARGO pump delivery -> THERMAL swap -> re-energize -> INSPECTOR verify). Submitting to Twin Sandbox.",
          },
        ],
      };
    }

    const v2Steps = buildCoolingRunbookV2();
    plannerTools.previewRunbookInSandbox({ steps: v2Steps });

    return {
      steps: v2Steps,
      rationale:
        "Revision v2: addressed Reviewer findings by inserting CHECK_BATTERY_RESERVE and replacing FULL_REENERGIZE with STAGED_REENERGIZE (40% -> 75% -> 100%).",
      thoughts: [
        {
          agent: "PLANNER",
          message: `Revising Runbook to v${ctx.version} based on Reviewer rejection: previewed in Twin Sandbox with battery check and staged 40/75/100% power ramp.`,
        },
      ],
    };
  }

  async reviewRunbook(ctx: ReviewContext): Promise<AdapterReviewOutput> {
    const reviewerTools = createFactoryToolHandlers({
      agent: "REVIEWER",
      world: ctx.world,
      incidentId: ctx.incident.incident_id,
      constraints: ctx.constraints,
      trace: ctx.trace,
    });
    reviewerTools.inspectActiveConstraints();

    const policy = auditRunbookPolicy(ctx.runbook, { world: ctx.world });

    if (!policy.approved) {
      return {
        decision: {
          status: "REJECTED",
          reviewer_comment: `REJECTED Runbook v${ctx.runbook.version}: ${policy.missingChecks.join("; ")}.`,
          missing_checks: policy.missingChecks,
        },
        thoughts: [
          {
            agent: "REVIEWER",
            message: `Audit REJECTED Runbook v${ctx.runbook.version}: Twin Sandbox recorded peak surge ${ctx.sandboxResult.max_power_draw} kW (blackout=${ctx.sandboxResult.other_buildings_blackout}). Returning to PLANNER for staged restart and battery check.`,
          },
        ],
      };
    }

    return {
      decision: {
        status: "APPROVED",
        reviewer_comment: `APPROVED Runbook v${ctx.runbook.version}: Twin Sandbox passed (predicted temp drop ${ctx.sandboxResult.predicted_temp_drop}°C, max draw ${ctx.sandboxResult.max_power_draw} kW, zero blackouts). Signed with content hash.`,
        missing_checks: [],
      },
      thoughts: [
        {
          agent: "REVIEWER",
          message: `Audit APPROVED Runbook v${ctx.runbook.version}: Twin Sandbox verified safe cooldown to ${ctx.sandboxResult.final_temp_c}°C with zero blackouts. Attaching cryptographic approval signature.`,
        },
      ],
    };
  }

  async replanOnFailure(ctx: ReplanContext): Promise<AdapterPlanOutput> {
    const plannerTools = createFactoryToolHandlers({
      agent: "PLANNER",
      world: ctx.world,
      incidentId: ctx.incident.incident_id,
      constraints: ctx.constraints,
      trace: ctx.trace,
    });
    const grid = plannerTools.inspectPowerGrid();
    const warehouse = plannerTools.inspectWarehouseInventory();
    const activeConstraints = plannerTools.inspectActiveConstraints();

    const minBatteryConstraint = activeConstraints.constraints.find(
      (c) => c.type === "MIN_BATTERY_RESERVE_PCT" && typeof c.value === "number"
    );
    const minBatteryPct =
      typeof minBatteryConstraint?.value === "number"
        ? minBatteryConstraint.value
        : 25;

    const compute = ctx.world.buildings.compute_block_a;
    const solarDegraded = ctx.world.buildings.solar_array.efficiency < 0.7;
    const steps: RunbookStep[] = [];
    const repairDeps: string[] = [];
    let lastGridDep: string | null = null;

    if (compute.coolingPumpStatus !== "NOMINAL") {
      if (!compute.powerIsolated) {
        steps.push({
          step_id: "replan_isolate",
          assigned_agent: "GRID",
          action_type: "ISOLATE_SUBCIRCUIT",
          target_building: "compute_block_a",
          params: { circuit: "compute_sub_a" },
          depends_on: [],
          safety_preconditions: [],
        });
        repairDeps.push("replan_isolate");
        lastGridDep = "replan_isolate";
      }

      if (!compute.sparePumpDelivered) {
        if (warehouse.inventory.cooling_pump > 0) {
          steps.push({
            step_id: "replan_dispatch_pump",
            assigned_agent: "CARGO",
            action_type: "DISPATCH_SPARE_PART",
            target_building: "compute_block_a",
            params: { part_type: "cooling_pump", source_building: "warehouse" },
            depends_on: [],
            safety_preconditions: [],
          });
          repairDeps.push("replan_dispatch_pump");
        } else {
          steps.push({
            step_id: "replan_reroute_pump",
            assigned_agent: "CARGO",
            action_type: "REROUTE_SPARE_PART",
            target_building: "compute_block_a",
            params: {
              part_type: "cooling_pump",
              source_building: "radiator_bank",
            },
            depends_on: [],
            safety_preconditions: [],
          });
          repairDeps.push("replan_reroute_pump");
        }
      }

      steps.push({
        step_id: "replan_replace_pump",
        assigned_agent: "THERMAL",
        action_type: "REPLACE_COOLING_PUMP",
        target_building: "compute_block_a",
        params: { pump_slot: "pump_b" },
        depends_on: repairDeps,
        safety_preconditions: [
          {
            type: "POWER_ISOLATED",
            target_building: "compute_block_a",
            expected: true,
          },
          {
            type: "SPARE_PART_DELIVERED",
            target_building: "compute_block_a",
            part_type: "cooling_pump",
          },
        ],
      });
      lastGridDep = "replan_replace_pump";
    }

    if (solarDegraded && grid.base_facility_demand_kw > 120) {
      steps.push({
        step_id: "replan_shed_load",
        assigned_agent: "GRID",
        action_type: "SHED_NON_CRITICAL_LOAD",
        target_building: "solar_array",
        params: { target_base_kw: 100 },
        depends_on: lastGridDep ? [lastGridDep] : [],
        safety_preconditions: [],
      });
      lastGridDep = "replan_shed_load";
    }

    if (grid.battery_reserve_pct < minBatteryPct + 5) {
      const rechargeTarget = Math.min(85, Math.max(40, minBatteryPct + 12));
      steps.push({
        step_id: "replan_recharge_battery",
        assigned_agent: "GRID",
        action_type: "RECHARGE_BATTERY_BUFFER",
        target_building: "solar_array",
        params: { target_pct: rechargeTarget },
        depends_on: lastGridDep ? [lastGridDep] : [],
        safety_preconditions: [],
      });
      lastGridDep = "replan_recharge_battery";
    }

    steps.push({
      step_id: "replan_check_battery",
      assigned_agent: "GRID",
      action_type: "CHECK_BATTERY_RESERVE",
      target_building: "solar_array",
      params: { min_pct: minBatteryPct },
      depends_on: lastGridDep ? [lastGridDep] : [],
      safety_preconditions: [
        { type: "BATTERY_RESERVE_MIN_PCT", min_pct: minBatteryPct },
      ],
    });

    const stages = solarDegraded ? [30, 60, 100] : [40, 75, 100];
    steps.push({
      step_id: "replan_staged_reenergize",
      assigned_agent: "GRID",
      action_type: "STAGED_REENERGIZE",
      target_building: "compute_block_a",
      params: { stages_pct: stages },
      depends_on: ["replan_check_battery"],
      safety_preconditions: [
        {
          type: "PUMP_STATUS",
          target_building: "compute_block_a",
          expected: "NOMINAL",
        },
      ],
    });

    steps.push({
      step_id: "replan_verify",
      assigned_agent: "INSPECTOR",
      action_type: "VERIFY_THERMAL_AND_VOLTAGE",
      target_building: "compute_block_a",
      params: {},
      depends_on: ["replan_staged_reenergize"],
      safety_preconditions: [],
    });

    plannerTools.previewRunbookInSandbox({ steps });

    return {
      steps,
      rationale: `Adaptive recovery v${ctx.version} responding to: ${ctx.anomalyReason}. Preserved completed work and added contingency steps.`,
      thoughts: [
        {
          agent: "PLANNER",
          message: `Generated adaptive recovery Runbook v${ctx.version} (${steps.length} remaining steps) to handle "${ctx.anomalyReason}".`,
        },
      ],
    };
  }
}
