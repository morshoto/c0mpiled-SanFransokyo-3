import { describe, expect, it, vi } from "vitest";
import {
  createFactoryToolHandlers,
  createFactoryTools,
  type AgentTraceCallbacks,
} from "../../src/agents/tools.js";
import type { OperatorConstraint, RunbookStep } from "../../src/domain/index.js";
import {
  createInitialWorldState,
  defaultIncidentRegistry,
} from "../../src/sim/index.js";

const unstagedSteps: RunbookStep[] = [
  {
    step_id: "s1",
    assigned_agent: "GRID",
    action_type: "ISOLATE_SUBCIRCUIT",
    target_building: "compute_block_a",
    params: {},
    depends_on: [],
    safety_preconditions: [],
  },
  {
    step_id: "s2",
    assigned_agent: "CARGO",
    action_type: "DISPATCH_SPARE_PART",
    target_building: "compute_block_a",
    params: { part_type: "cooling_pump" },
    depends_on: [],
    safety_preconditions: [],
  },
  {
    step_id: "s3",
    assigned_agent: "THERMAL",
    action_type: "REPLACE_COOLING_PUMP",
    target_building: "compute_block_a",
    params: {},
    depends_on: ["s1", "s2"],
    safety_preconditions: [
      { type: "POWER_ISOLATED", target_building: "compute_block_a", expected: true },
      {
        type: "SPARE_PART_DELIVERED",
        target_building: "compute_block_a",
        part_type: "cooling_pump",
      },
    ],
  },
  {
    step_id: "s4",
    assigned_agent: "GRID",
    action_type: "FULL_REENERGIZE",
    target_building: "compute_block_a",
    params: { target_pct: 100 },
    depends_on: ["s3"],
    safety_preconditions: [
      { type: "PUMP_STATUS", target_building: "compute_block_a", expected: "NOMINAL" },
    ],
  },
  {
    step_id: "s5",
    assigned_agent: "INSPECTOR",
    action_type: "VERIFY_THERMAL_AND_VOLTAGE",
    target_building: "compute_block_a",
    params: {},
    depends_on: ["s4"],
    safety_preconditions: [],
  },
];

const stagedSteps: RunbookStep[] = [
  ...unstagedSteps.slice(0, 3),
  {
    step_id: "s4_battery",
    assigned_agent: "GRID",
    action_type: "CHECK_BATTERY_RESERVE",
    target_building: "solar_array",
    params: { min_pct: 25 },
    depends_on: ["s3"],
    safety_preconditions: [{ type: "BATTERY_RESERVE_MIN_PCT", min_pct: 25 }],
  },
  {
    step_id: "s5_staged",
    assigned_agent: "GRID",
    action_type: "STAGED_REENERGIZE",
    target_building: "compute_block_a",
    params: { stages_pct: [40, 75, 100] },
    depends_on: ["s4_battery"],
    safety_preconditions: [
      { type: "PUMP_STATUS", target_building: "compute_block_a", expected: "NOMINAL" },
    ],
  },
  {
    step_id: "s6_inspect",
    assigned_agent: "INSPECTOR",
    action_type: "VERIFY_THERMAL_AND_VOLTAGE",
    target_building: "compute_block_a",
    params: {},
    depends_on: ["s5_staged"],
    safety_preconditions: [],
  },
];

describe("Phase 1: Factory Agent Function Tools", () => {
  it("inspects building telemetry, power grid, warehouse inventory, rover ETA, and active constraints", () => {
    const { world } = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    );
    const constraints: OperatorConstraint[] = [
      {
        id: "c-1",
        type: "MIN_BATTERY_RESERVE_PCT",
        value: 35,
        note: "Maintain 35% reserve margin",
        created_at: new Date().toISOString(),
        created_by: "OPERATOR",
      },
    ];
    const onToolCalled = vi.fn();
    const onToolResult = vi.fn();
    const trace: AgentTraceCallbacks = { onToolCalled, onToolResult };

    const handlers = createFactoryToolHandlers({
      agent: "PLANNER",
      world,
      constraints,
      trace,
    });

    const telemetry = handlers.inspectBuildingTelemetry({
      building_id: "compute_block_a",
    });
    expect(telemetry.building_id).toBe("compute_block_a");
    expect(telemetry.details.coolingPumpStatus).toBe("FAILED");

    const grid = handlers.inspectPowerGrid();
    expect(grid.solar_output_kw).toBe(world.powerGrid.solarOutputKw);
    expect(grid.battery_reserve_pct).toBe(world.powerGrid.batteryReservePct);
    expect(grid.breaker_limit_kw).toBe(1350);
    expect(grid.breaker_headroom_kw).toBeGreaterThan(0);

    const inventory = handlers.inspectWarehouseInventory();
    expect(inventory.inventory.cooling_pump).toBe(3);
    expect(inventory.stockout_risk).toBe("LOW");

    const eta = handlers.estimateRoverEta({
      role: "CARGO",
      target_building: "compute_block_a",
    });
    expect(eta.role).toBe("CARGO");
    expect(eta.distance_units).toBeGreaterThan(0);
    expect(eta.estimated_ticks).toBeGreaterThan(0);

    const activeConstraints = handlers.inspectActiveConstraints();
    expect(activeConstraints.constraints).toHaveLength(1);
    expect(activeConstraints.constraints[0]!.type).toBe("MIN_BATTERY_RESERVE_PCT");

    expect(onToolCalled).toHaveBeenCalledTimes(5);
    expect(onToolResult).toHaveBeenCalledTimes(5);
    expect(onToolCalled).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "PLANNER",
        tool: "inspect_power_grid",
      })
    );
  });

  it("allows PLANNER preview_runbook_in_sandbox without mutating world and enforces max 2 previews per plan", () => {
    const { world, incident } = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    );
    const originalTemp = world.buildings.compute_block_a.temperatureC;
    const originalInventory = world.buildings.warehouse.inventory.cooling_pump;

    const handlers = createFactoryToolHandlers({
      agent: "PLANNER",
      world,
      incidentId: incident.incident_id,
      maxSandboxPreviews: 2,
    });

    // First preview: unstaged FULL_REENERGIZE fails with blackout
    const preview1 = handlers.previewRunbookInSandbox({ steps: unstagedSteps });
    expect(preview1.allowed).toBe(true);
    expect(preview1.remaining_previews).toBe(1);
    expect(preview1.sandbox_result?.passed).toBe(false);
    expect(preview1.sandbox_result?.other_buildings_blackout).toBe(true);

    // Production world must remain untouched
    expect(world.buildings.compute_block_a.temperatureC).toBe(originalTemp);
    expect(world.buildings.warehouse.inventory.cooling_pump).toBe(originalInventory);

    // Second preview: staged STAGED_REENERGIZE passes
    const preview2 = handlers.previewRunbookInSandbox({ steps: stagedSteps });
    expect(preview2.allowed).toBe(true);
    expect(preview2.remaining_previews).toBe(0);
    expect(preview2.sandbox_result?.passed).toBe(true);
    expect(preview2.sandbox_result?.other_buildings_blackout).toBe(false);

    // Third preview: blocked by per-plan cap
    const preview3 = handlers.previewRunbookInSandbox({ steps: stagedSteps });
    expect(preview3.allowed).toBe(false);
    expect(preview3.remaining_previews).toBe(0);
    expect(preview3.error).toContain("limit");
  });

  it("exposes @openai/agents FunctionTool objects with role-appropriate access", () => {
    const { world } = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    );

    const plannerTools = createFactoryTools({
      agent: "PLANNER",
      world,
      includeSandboxPreview: true,
    });
    const plannerToolNames = plannerTools.map((t) => t.name);
    expect(plannerToolNames).toContain("inspect_building_telemetry");
    expect(plannerToolNames).toContain("inspect_power_grid");
    expect(plannerToolNames).toContain("inspect_warehouse_inventory");
    expect(plannerToolNames).toContain("estimate_rover_eta");
    expect(plannerToolNames).toContain("inspect_active_constraints");
    expect(plannerToolNames).toContain("preview_runbook_in_sandbox");

    const cargoTools = createFactoryTools({
      agent: "CARGO",
      world,
      includeSandboxPreview: false,
    });
    const cargoToolNames = cargoTools.map((t) => t.name);
    expect(cargoToolNames).toContain("inspect_warehouse_inventory");
    expect(cargoToolNames).toContain("estimate_rover_eta");
    expect(cargoToolNames).not.toContain("preview_runbook_in_sandbox");
  });
});
