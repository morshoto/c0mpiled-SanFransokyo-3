import { tool, type FunctionTool } from "@openai/agents";
import { z } from "zod";
import {
  BuildingIdSchema,
  createRunbook,
  FieldAgentRoleSchema,
  RunbookActionTypeSchema,
  SafetyPreconditionSchema,
  type AgentRole,
  type BuildingId,
  type FieldAgentRole,
  type OperatorConstraint,
  type RunbookStep,
  type SandboxTestResult,
  type WorldState,
} from "../domain/index.js";
import {
  distanceVec3,
  getBuildingPosition,
  ROBOT_SPEED_UNITS_PER_SEC,
  runTwinSandbox,
  SAFE_GRID_BREAKER_LIMIT_KW,
} from "../sim/index.js";

export interface AgentToolCallTrace {
  agent: AgentRole | "COMMANDER";
  tool: string;
  args: Record<string, unknown>;
}

export interface AgentToolResultTrace {
  agent: AgentRole | "COMMANDER";
  tool: string;
  ok: boolean;
  summary: string;
  result: unknown;
}

export interface AgentHandoffTrace {
  from: AgentRole | "COMMANDER";
  to: AgentRole;
  reason: string;
}

export interface AgentTraceCallbacks {
  onToolCalled?: (event: AgentToolCallTrace) => void;
  onToolResult?: (event: AgentToolResultTrace) => void;
  onHandoff?: (event: AgentHandoffTrace) => void;
}

export interface FactoryToolsOptions {
  agent: AgentRole | "COMMANDER";
  world: WorldState;
  incidentId?: string;
  constraints?: OperatorConstraint[];
  getConstraints?: () => OperatorConstraint[];
  includeSandboxPreview?: boolean;
  maxSandboxPreviews?: number;
  trace?: AgentTraceCallbacks;
}

export interface BuildingTelemetryResult {
  building_id: BuildingId;
  details: Record<string, unknown>;
}

export interface PowerGridInspectionResult {
  solar_output_kw: number;
  total_demand_kw: number;
  base_facility_demand_kw: number;
  battery_reserve_pct: number;
  battery_charge_kwh: number;
  battery_capacity_kwh: number;
  breaker_limit_kw: number;
  breaker_headroom_kw: number;
  blackout_buildings: BuildingId[];
}

export interface WarehouseInventoryResult {
  online: boolean;
  inventory: {
    cooling_pump: number;
  };
  stockout_risk: "NONE" | "LOW" | "HIGH" | "OUT_OF_STOCK";
  nearest_cargo_distance: number;
}

export interface RoverEtaResult {
  role: FieldAgentRole;
  current_status: string;
  target_building: BuildingId;
  distance_units: number;
  estimated_ticks: number;
  carrying_part: string | null;
}

export interface ActiveConstraintsResult {
  constraints: OperatorConstraint[];
}

export interface SandboxPreviewResult {
  allowed: boolean;
  remaining_previews: number;
  sandbox_result?: SandboxTestResult;
  error?: string;
}

export interface FactoryToolHandlers {
  inspectBuildingTelemetry: (input: {
    building_id: BuildingId;
  }) => BuildingTelemetryResult;
  inspectPowerGrid: () => PowerGridInspectionResult;
  inspectWarehouseInventory: () => WarehouseInventoryResult;
  estimateRoverEta: (input: {
    role: FieldAgentRole;
    target_building: BuildingId;
  }) => RoverEtaResult;
  inspectActiveConstraints: () => ActiveConstraintsResult;
  previewRunbookInSandbox: (input: {
    steps: RunbookStep[];
  }) => SandboxPreviewResult;
}

const StrictPreviewParamsSchema = z.object({
  circuit: z.string().nullable(),
  part_type: z.enum(["cooling_pump"]).nullable(),
  source_building: BuildingIdSchema.nullable(),
  pump_slot: z.string().nullable(),
  min_pct: z.number().nullable(),
  stages_pct: z.array(z.number()).nullable(),
  target_pct: z.number().nullable(),
  target_base_kw: z.number().nullable().optional(),
});

const PreviewStepSchema = z.object({
  step_id: z.string().min(1),
  assigned_agent: FieldAgentRoleSchema,
  action_type: RunbookActionTypeSchema,
  target_building: BuildingIdSchema,
  params: StrictPreviewParamsSchema,
  depends_on: z.array(z.string()),
  safety_preconditions: z.array(SafetyPreconditionSchema),
});

function cleanNullableParams(
  raw: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v !== null && v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

export function createFactoryToolHandlers(
  options: FactoryToolsOptions
): FactoryToolHandlers {
  const {
    agent,
    world,
    incidentId = world.activeIncident?.incident_id ?? "preview-incident",
    maxSandboxPreviews = 2,
    trace,
  } = options;

  let previewsUsed = 0;

  const getActiveConstraints = (): OperatorConstraint[] => {
    if (options.getConstraints) {
      return [...options.getConstraints()];
    }
    return [...(options.constraints ?? [])];
  };

  function recordCall(
    toolName: string,
    args: Record<string, unknown>,
    fn: () => { ok: boolean; summary: string; result: unknown }
  ): unknown {
    trace?.onToolCalled?.({ agent, tool: toolName, args });
    const outcome = fn();
    trace?.onToolResult?.({
      agent,
      tool: toolName,
      ok: outcome.ok,
      summary: outcome.summary,
      result: outcome.result,
    });
    return outcome.result;
  }

  return {
    inspectBuildingTelemetry: (input) =>
      recordCall("inspect_building_telemetry", input, () => {
        const building = world.buildings[input.building_id];
        const result: BuildingTelemetryResult = {
          building_id: input.building_id,
          details: structuredClone(building) as unknown as Record<string, unknown>,
        };
        const summary =
          input.building_id === "compute_block_a"
            ? `compute_block_a temp=${world.buildings.compute_block_a.temperatureC}C pump=${world.buildings.compute_block_a.coolingPumpStatus} isolated=${world.buildings.compute_block_a.powerIsolated}`
            : `${input.building_id} online=${building.online}`;
        return { ok: true, summary, result };
      }) as BuildingTelemetryResult,

    inspectPowerGrid: () =>
      recordCall("inspect_power_grid", {}, () => {
        const grid = world.powerGrid;
        const headroom = Number(
          (SAFE_GRID_BREAKER_LIMIT_KW - grid.totalDemandKw).toFixed(2)
        );
        const result: PowerGridInspectionResult = {
          solar_output_kw: grid.solarOutputKw,
          total_demand_kw: grid.totalDemandKw,
          base_facility_demand_kw: grid.baseFacilityDemandKw,
          battery_reserve_pct: grid.batteryReservePct,
          battery_charge_kwh: grid.batteryChargeKwh,
          battery_capacity_kwh: grid.batteryCapacityKwh,
          breaker_limit_kw: SAFE_GRID_BREAKER_LIMIT_KW,
          breaker_headroom_kw: headroom,
          blackout_buildings: [...grid.blackoutBuildings],
        };
        return {
          ok: true,
          summary: `solar=${grid.solarOutputKw}kW battery=${grid.batteryReservePct}% headroom=${headroom}kW`,
          result,
        };
      }) as PowerGridInspectionResult,

    inspectWarehouseInventory: () =>
      recordCall("inspect_warehouse_inventory", {}, () => {
        const warehouse = world.buildings.warehouse;
        const count = warehouse.inventory.cooling_pump;
        const stockout_risk: WarehouseInventoryResult["stockout_risk"] =
          count <= 0
            ? "OUT_OF_STOCK"
            : count === 1
              ? "HIGH"
              : count <= 3
                ? "LOW"
                : "NONE";
        const nearest_cargo_distance = Number(
          distanceVec3(world.robots.CARGO.position, warehouse.position).toFixed(2)
        );
        const result: WarehouseInventoryResult = {
          online: warehouse.online,
          inventory: { cooling_pump: count },
          stockout_risk,
          nearest_cargo_distance,
        };
        return {
          ok: true,
          summary: `cooling_pump=${count} (${stockout_risk}) cargo_dist=${nearest_cargo_distance}`,
          result,
        };
      }) as WarehouseInventoryResult,

    estimateRoverEta: (input) =>
      recordCall("estimate_rover_eta", input, () => {
        const robot = world.robots[input.role];
        const targetPos = getBuildingPosition(world, input.target_building);
        const dist = Number(distanceVec3(robot.position, targetPos).toFixed(2));
        const estimatedTicks = Math.max(
          1,
          Math.ceil(dist / (ROBOT_SPEED_UNITS_PER_SEC * world.tickDurationSec))
        );
        const result: RoverEtaResult = {
          role: input.role,
          current_status: robot.status,
          target_building: input.target_building,
          distance_units: dist,
          estimated_ticks: estimatedTicks,
          carrying_part: robot.carryingPart,
        };
        return {
          ok: true,
          summary: `${input.role} -> ${input.target_building}: ${dist}u (~${estimatedTicks} ticks)`,
          result,
        };
      }) as RoverEtaResult,

    inspectActiveConstraints: () =>
      recordCall("inspect_active_constraints", {}, () => {
        const constraints = getActiveConstraints();
        const result: ActiveConstraintsResult = { constraints };
        return {
          ok: true,
          summary: `${constraints.length} active operator constraint(s)`,
          result,
        };
      }) as ActiveConstraintsResult,

    previewRunbookInSandbox: (input) =>
      recordCall(
        "preview_runbook_in_sandbox",
        { step_count: input.steps.length },
        () => {
          if (previewsUsed >= maxSandboxPreviews) {
            const result: SandboxPreviewResult = {
              allowed: false,
              remaining_previews: 0,
              error: `Sandbox preview limit (${maxSandboxPreviews}) reached for this plan revision`,
            };
            return {
              ok: false,
              summary: `Sandbox preview blocked: limit (${maxSandboxPreviews}) exceeded`,
              result,
            };
          }

          previewsUsed += 1;
          const remaining = Math.max(0, maxSandboxPreviews - previewsUsed);
          try {
            const normalizedSteps: RunbookStep[] = input.steps.map((step) => ({
              ...step,
              params: cleanNullableParams(step.params as Record<string, unknown>),
            }));
            const draft = createRunbook({
              runbook_id: `rb-preview-${incidentId}-${previewsUsed}`,
              incident_id: incidentId,
              version: previewsUsed,
              steps: normalizedSteps,
            });
            const sandboxResult = runTwinSandbox(world, draft);
            const result: SandboxPreviewResult = {
              allowed: true,
              remaining_previews: remaining,
              sandbox_result: sandboxResult,
            };
            return {
              ok: sandboxResult.passed,
              summary: `Sandbox preview #${previewsUsed}: passed=${sandboxResult.passed} finalTemp=${sandboxResult.final_temp_c}C blackout=${sandboxResult.other_buildings_blackout}`,
              result,
            };
          } catch (err) {
            const message =
              err instanceof Error ? err.message : "Failed to run sandbox preview";
            const result: SandboxPreviewResult = {
              allowed: true,
              remaining_previews: remaining,
              error: message,
            };
            return {
              ok: false,
              summary: `Sandbox preview error: ${message}`,
              result,
            };
          }
        }
      ) as SandboxPreviewResult,
  };
}

const ROLE_ALLOWED_TOOLS: Record<AgentRole | "COMMANDER", string[]> = {
  PLANNER: [
    "inspect_building_telemetry",
    "inspect_power_grid",
    "inspect_warehouse_inventory",
    "estimate_rover_eta",
    "inspect_active_constraints",
    "preview_runbook_in_sandbox",
  ],
  REVIEWER: [
    "inspect_building_telemetry",
    "inspect_power_grid",
    "inspect_active_constraints",
  ],
  THERMAL: ["inspect_building_telemetry", "estimate_rover_eta"],
  GRID: ["inspect_building_telemetry", "inspect_power_grid", "estimate_rover_eta"],
  CARGO: [
    "inspect_building_telemetry",
    "inspect_warehouse_inventory",
    "estimate_rover_eta",
  ],
  INSPECTOR: ["inspect_building_telemetry", "inspect_power_grid"],
  COMMANDER: [
    "inspect_building_telemetry",
    "inspect_power_grid",
    "inspect_warehouse_inventory",
    "estimate_rover_eta",
    "inspect_active_constraints",
  ],
};

export function createFactoryTools(
  options: FactoryToolsOptions
): FunctionTool<any, any, any>[] {
  const handlers = createFactoryToolHandlers(options);
  const allowed = new Set(ROLE_ALLOWED_TOOLS[options.agent]);
  if (options.includeSandboxPreview === false) {
    allowed.delete("preview_runbook_in_sandbox");
  }
  if (options.includeSandboxPreview === true && options.agent === "PLANNER") {
    allowed.add("preview_runbook_in_sandbox");
  }

  const allTools: FunctionTool<any, any, any>[] = [
    tool({
      name: "inspect_building_telemetry",
      description:
        "Inspect live telemetry for a lunar campus building (temperature, cooling pump, power isolation, radiator loops, or inventory).",
      parameters: z.object({
        building_id: BuildingIdSchema,
      }),
      execute: async (input) => handlers.inspectBuildingTelemetry(input),
    }),
    tool({
      name: "inspect_power_grid",
      description:
        "Inspect solar generation, facility demand, battery reserve %, breaker limit, headroom, and active blackouts.",
      parameters: z.object({}),
      execute: async () => handlers.inspectPowerGrid(),
    }),
    tool({
      name: "inspect_warehouse_inventory",
      description:
        "Inspect warehouse spare parts inventory, stockout risk, and CARGO rover distance.",
      parameters: z.object({}),
      execute: async () => handlers.inspectWarehouseInventory(),
    }),
    tool({
      name: "estimate_rover_eta",
      description:
        "Estimate travel distance and ticks for a field rover (GRID, THERMAL, CARGO, INSPECTOR) to reach a target building.",
      parameters: z.object({
        role: FieldAgentRoleSchema,
        target_building: BuildingIdSchema,
      }),
      execute: async (input) => handlers.estimateRoverEta(input),
    }),
    tool({
      name: "inspect_active_constraints",
      description:
        "Retrieve active operator safety and priority constraints that must be obeyed by Runbooks and reviews.",
      parameters: z.object({}),
      execute: async () => handlers.inspectActiveConstraints(),
    }),
    tool({
      name: "preview_runbook_in_sandbox",
      description:
        "Dry-run a candidate Runbook DAG in the isolated Twin Sandbox to verify cooling recovery and zero grid blackouts before submitting for review. Limited per plan.",
      parameters: z.object({
        steps: z.array(PreviewStepSchema).min(1),
      }),
      execute: async (input) =>
        handlers.previewRunbookInSandbox({
          steps: input.steps.map((s) => ({
            ...s,
            params: cleanNullableParams(s.params as Record<string, unknown>),
          })),
        }),
    }),
  ];

  return allTools.filter((t) => allowed.has(t.name));
}
