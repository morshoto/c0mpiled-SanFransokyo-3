import { describe, expect, it } from "vitest";
import { createRunbook } from "../../src/domain/index.js";
import {
  auditRunbookPolicy,
  PolicyConstraintStore,
  SoftwareFactoryPipeline,
} from "../../src/factory/index.js";
import { RulesAgentAdapter } from "../../src/modes/index.js";
import {
  createInitialWorldState,
  defaultIncidentRegistry,
  runTwinSandbox,
  stepWorld,
} from "../../src/sim/index.js";

describe("Phase 3: Dynamic Operator Policy Constraints", () => {
  it("supports adding, querying, and deleting typed operator constraints", () => {
    const store = new PolicyConstraintStore();
    expect(store.list()).toEqual([]);
    expect(store.isHumanApprovalRequired()).toBe(false);

    const c1 = store.add({
      type: "MIN_BATTERY_RESERVE_PCT",
      value: 45,
      note: "High lunar eclipse safety margin",
    });
    const c2 = store.add({
      type: "MAX_REENERGIZE_STAGE_PCT",
      value: 80,
      note: "Cap power ramp at 80%",
    });
    const c3 = store.add({
      type: "REQUIRE_HUMAN_APPROVAL",
      value: true,
      note: "Manual sign-off required",
    });
    const c4 = store.add({
      type: "PRIORITY_MODE",
      value: "SAFETY_FIRST",
      note: "Prioritize stability over revenue",
    });

    expect(store.list()).toHaveLength(4);
    expect(store.getMinBatteryReservePct()).toBe(45);
    expect(store.getMaxReenergizeStagePct()).toBe(80);
    expect(store.isHumanApprovalRequired()).toBe(true);
    expect(store.getPriorityMode()).toBe("SAFETY_FIRST");

    expect(store.remove(c1.id)).toBe(true);
    expect(store.remove("non-existent")).toBe(false);
    expect(store.getMinBatteryReservePct()).toBeNull();
    expect(store.list().map((c) => c.id)).toEqual([c2.id, c3.id, c4.id]);
  });

  it("rejects Runbooks that violate operator MIN_BATTERY_RESERVE_PCT or MAX_REENERGIZE_STAGE_PCT constraints", () => {
    const { world } = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    );

    const rb = createRunbook({
      runbook_id: "rb-constrained",
      incident_id: "inc-1",
      version: 2,
      steps: [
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
          action_type: "CHECK_BATTERY_RESERVE",
          target_building: "solar_array",
          params: { min_pct: 25 },
          depends_on: ["s3"],
          safety_preconditions: [{ type: "BATTERY_RESERVE_MIN_PCT", min_pct: 25 }],
        },
        {
          step_id: "s5",
          assigned_agent: "GRID",
          action_type: "STAGED_REENERGIZE",
          target_building: "compute_block_a",
          params: { stages_pct: [40, 75, 100] },
          depends_on: ["s4"],
          safety_preconditions: [
            { type: "PUMP_STATUS", target_building: "compute_block_a", expected: "NOMINAL" },
          ],
        },
        {
          step_id: "s6",
          assigned_agent: "INSPECTOR",
          action_type: "VERIFY_THERMAL_AND_VOLTAGE",
          target_building: "compute_block_a",
          params: {},
          depends_on: ["s5"],
          safety_preconditions: [],
        },
      ],
    });
    const tested = {
      ...rb,
      sandbox_test_result: runTwinSandbox(world, rb),
    };

    const store = new PolicyConstraintStore();
    store.add({ type: "MIN_BATTERY_RESERVE_PCT", value: 50, note: "50% min" });
    store.add({ type: "MAX_REENERGIZE_STAGE_PCT", value: 80, note: "80% max" });

    const audit = auditRunbookPolicy(tested, {
      world,
      constraints: store.list(),
    });
    expect(audit.approved).toBe(false);
    expect(audit.missingChecks.join(" | ")).toContain("50%");
    expect(audit.missingChecks.join(" | ")).toContain("80%");
  });

  it("adapts PLANNER Runbooks to satisfy active operator constraints and reaches RESOLVED", async () => {
    const store = new PolicyConstraintStore();
    store.add({
      type: "MIN_BATTERY_RESERVE_PCT",
      value: 50,
      note: "Keep battery >= 50%",
    });
    store.add({
      type: "MAX_REENERGIZE_STAGE_PCT",
      value: 80,
      note: "Cap re-energization at 80%",
    });

    const pipeline = new SoftwareFactoryPipeline({
      adapter: new RulesAgentAdapter(),
      getConstraints: () => store.list(),
    });

    const { world: faulted } = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    );

    const res = await pipeline.processIncident(faulted);
    const batteryStep = res.approvedRunbook.steps.find(
      (s) => s.action_type === "CHECK_BATTERY_RESERVE"
    );
    const stagedStep = res.approvedRunbook.steps.find(
      (s) => s.action_type === "STAGED_REENERGIZE"
    );

    expect(Number(batteryStep?.params.min_pct)).toBeGreaterThanOrEqual(50);
    const stages = (stagedStep?.params.stages_pct as number[]) ?? [];
    expect(Math.max(...stages)).toBeLessThanOrEqual(80);

    let world = res.world;
    for (let i = 0; i < 150 && pipeline.getStage() !== "RESOLVED"; i++) {
      world = pipeline.tickExecution(world);
      world = stepWorld(world, 1);
      world = pipeline.evaluatePostStep(world);
    }
    expect(pipeline.getStage()).toBe("RESOLVED");
  });
});
