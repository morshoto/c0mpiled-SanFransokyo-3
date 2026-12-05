import { describe, expect, it } from "vitest";
import { createRunbook, type RunbookStep } from "../../src/domain/index.js";
import {
  createInitialWorldState,
  defaultIncidentRegistry,
  runTwinSandbox,
  stepWorld,
} from "../../src/sim/index.js";

function buildRunbookV1Unstaged(): ReturnType<typeof createRunbook> {
  const steps: RunbookStep[] = [
    {
      step_id: "step_1_isolate",
      assigned_agent: "GRID",
      action_type: "ISOLATE_SUBCIRCUIT",
      target_building: "compute_block_a",
      params: {},
      depends_on: [],
      safety_preconditions: [],
    },
    {
      step_id: "step_2_dispatch_pump",
      assigned_agent: "CARGO",
      action_type: "DISPATCH_SPARE_PART",
      target_building: "compute_block_a",
      params: { part_type: "cooling_pump" },
      depends_on: [],
      safety_preconditions: [],
    },
    {
      step_id: "step_3_replace_pump",
      assigned_agent: "THERMAL",
      action_type: "REPLACE_COOLING_PUMP",
      target_building: "compute_block_a",
      params: {},
      depends_on: ["step_1_isolate", "step_2_dispatch_pump"],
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
      step_id: "step_4_full_reenergize",
      assigned_agent: "GRID",
      action_type: "FULL_REENERGIZE",
      target_building: "compute_block_a",
      params: {},
      depends_on: ["step_3_replace_pump"],
      safety_preconditions: [
        { type: "PUMP_STATUS", target_building: "compute_block_a", expected: "NOMINAL" },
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

  return createRunbook({
    runbook_id: "rb-v1",
    incident_id: "inc-1",
    version: 1,
    steps,
  });
}

function buildRunbookV2Staged(): ReturnType<typeof createRunbook> {
  const steps: RunbookStep[] = [
    {
      step_id: "step_1_isolate",
      assigned_agent: "GRID",
      action_type: "ISOLATE_SUBCIRCUIT",
      target_building: "compute_block_a",
      params: {},
      depends_on: [],
      safety_preconditions: [],
    },
    {
      step_id: "step_2_dispatch_pump",
      assigned_agent: "CARGO",
      action_type: "DISPATCH_SPARE_PART",
      target_building: "compute_block_a",
      params: { part_type: "cooling_pump" },
      depends_on: [],
      safety_preconditions: [],
    },
    {
      step_id: "step_3_replace_pump",
      assigned_agent: "THERMAL",
      action_type: "REPLACE_COOLING_PUMP",
      target_building: "compute_block_a",
      params: {},
      depends_on: ["step_1_isolate", "step_2_dispatch_pump"],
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
      step_id: "step_4_check_battery",
      assigned_agent: "GRID",
      action_type: "CHECK_BATTERY_RESERVE",
      target_building: "solar_array",
      params: { min_pct: 25 },
      depends_on: ["step_3_replace_pump"],
      safety_preconditions: [{ type: "BATTERY_RESERVE_MIN_PCT", min_pct: 25 }],
    },
    {
      step_id: "step_5_staged_power",
      assigned_agent: "GRID",
      action_type: "STAGED_REENERGIZE",
      target_building: "compute_block_a",
      params: { stages_pct: [40, 75, 100] },
      depends_on: ["step_4_check_battery"],
      safety_preconditions: [
        { type: "PUMP_STATUS", target_building: "compute_block_a", expected: "NOMINAL" },
      ],
    },
    {
      step_id: "step_6_inspect",
      assigned_agent: "INSPECTOR",
      action_type: "VERIFY_THERMAL_AND_VOLTAGE",
      target_building: "compute_block_a",
      params: {},
      depends_on: ["step_5_staged_power"],
      safety_preconditions: [],
    },
  ];

  return createRunbook({
    runbook_id: "rb-v2",
    incident_id: "inc-1",
    version: 2,
    steps,
  });
}

describe("Twin Sandbox Simulation", () => {
  it("flags blackout and fails Runbook v1 with un-staged FULL_REENERGIZE without mutating production", () => {
    let prod = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    ).world;
    for (let i = 0; i < 20; i++) {
      prod = stepWorld(prod, 1);
    }
    const snapshotBefore = structuredClone(prod);

    const result = runTwinSandbox(prod, buildRunbookV1Unstaged());

    // Production state untouched
    expect(prod).toEqual(snapshotBefore);
    expect(result.other_buildings_blackout).toBe(true);
    expect(result.passed).toBe(false);
    expect(result.max_power_draw).toBeGreaterThan(1350);
  });

  it("passes Runbook v2 with staged re-energization and predicts cooling below safe threshold", () => {
    let prod = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    ).world;
    for (let i = 0; i < 20; i++) {
      prod = stepWorld(prod, 1);
    }

    const result = runTwinSandbox(prod, buildRunbookV2Staged());

    expect(result.passed).toBe(true);
    expect(result.other_buildings_blackout).toBe(false);
    expect(result.safety_violations).toEqual([]);
    expect(result.predicted_temp_drop).toBeGreaterThan(10);
    expect(result.final_temp_c).toBeLessThanOrEqual(
      prod.buildings.compute_block_a.safeResumeTempC
    );
  });
});
