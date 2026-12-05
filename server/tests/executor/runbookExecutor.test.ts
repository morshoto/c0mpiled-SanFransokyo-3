import { describe, expect, it } from "vitest";
import { createRunbook, type Runbook, type RunbookStep } from "../../src/domain/index.js";
import {
  createInitialWorldState,
  defaultIncidentRegistry,
  stepWorld,
} from "../../src/sim/index.js";
import { RunbookExecutor } from "../../src/executor/index.js";

function makeApprovedV2Runbook(): Runbook {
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

  const rb = createRunbook({
    runbook_id: "rb-test-v2",
    incident_id: "inc-1",
    version: 2,
    steps,
  });

  return {
    ...rb,
    review_status: {
      status: "APPROVED",
      reviewer_comment: "Verified safe.",
      missing_checks: [],
      approved_hash: rb.content_hash,
      reviewed_at: "2026-12-05T00:00:00.000Z",
    },
  };
}

describe("Single RunbookExecutor & Safety Precondition Gate", () => {
  it("rejects unapproved or tampered runbooks in production mode", () => {
    const rb = createRunbook({
      runbook_id: "rb-unapproved",
      incident_id: "inc-1",
      version: 1,
      steps: makeApprovedV2Runbook().steps,
    });

    expect(() => new RunbookExecutor(rb, { sandboxMode: false })).toThrow(/approved/i);

    const approved = makeApprovedV2Runbook();
    const tampered = {
      ...approved,
      steps: approved.steps.map((s) =>
        s.step_id === "step_1_isolate" ? { ...s, params: { hacked: true } } : s
      ),
    };
    expect(() => new RunbookExecutor(tampered, { sandboxMode: false })).toThrow(/hash/i);
  });

  it("blocks pump replacement if power isolation safety precondition is not satisfied", () => {
    const unsafeSteps: RunbookStep[] = [
      {
        step_id: "step_unsafe_replace",
        assigned_agent: "THERMAL",
        action_type: "REPLACE_COOLING_PUMP",
        target_building: "compute_block_a",
        params: {},
        depends_on: [],
        safety_preconditions: [
          { type: "POWER_ISOLATED", target_building: "compute_block_a", expected: true },
        ],
      },
    ];
    const rb = createRunbook({
      runbook_id: "rb-unsafe",
      incident_id: "inc-1",
      version: 1,
      steps: unsafeSteps,
    });
    const approvedUnsafe: Runbook = {
      ...rb,
      review_status: {
        status: "APPROVED",
        reviewer_comment: "Force test",
        missing_checks: [],
        approved_hash: rb.content_hash,
        reviewed_at: "2026-12-05T00:00:00.000Z",
      },
    };

    let world = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    ).world;
    const executor = new RunbookExecutor(approvedUnsafe);

    for (let i = 0; i < 30 && !executor.isDone(); i++) {
      world = executor.tick(world);
      world = stepWorld(world, 1);
    }

    expect(executor.hasFailed()).toBe(true);
    expect(executor.getSafetyViolations().length).toBeGreaterThan(0);
    expect(world.buildings.compute_block_a.coolingPumpStatus).toBe("FAILED");
  });

  it("executes GRID isolation and CARGO dispatch in parallel, then completes full repair", () => {
    let world = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    ).world;

    // Heat up compute_block_a first
    for (let i = 0; i < 18; i++) {
      world = stepWorld(world, 1);
    }

    const executor = new RunbookExecutor(makeApprovedV2Runbook());
    let sawParallelActive = false;

    for (let i = 0; i < 80 && !executor.isDone(); i++) {
      world = executor.tick(world);
      const s1 = executor.getStepStatus("step_1_isolate");
      const s2 = executor.getStepStatus("step_2_dispatch_pump");
      if (
        (s1 === "MOVING" || s1 === "EXECUTING") &&
        (s2 === "MOVING" || s2 === "EXECUTING")
      ) {
        sawParallelActive = true;
      }
      world = stepWorld(world, 1);
    }

    expect(sawParallelActive).toBe(true);
    expect(executor.isSucceeded()).toBe(true);
    expect(executor.getSafetyViolations()).toEqual([]);
    expect(world.buildings.compute_block_a.coolingPumpStatus).toBe("NOMINAL");
    expect(world.buildings.compute_block_a.powerIsolated).toBe(false);
    expect(world.buildings.compute_block_a.inspectorCleared).toBe(true);
    expect(world.buildings.warehouse.inventory.cooling_pump).toBe(2);
  });
});
