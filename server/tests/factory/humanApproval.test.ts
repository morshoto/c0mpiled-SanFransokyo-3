import { describe, expect, it } from "vitest";
import type { FactoryEvent } from "../../src/domain/index.js";
import {
  PolicyConstraintStore,
  SoftwareFactoryPipeline,
} from "../../src/factory/index.js";
import { RulesAgentAdapter } from "../../src/modes/index.js";
import {
  createInitialWorldState,
  defaultIncidentRegistry,
  stepWorld,
} from "../../src/sim/index.js";

describe("Phase 3: Human-in-the-Loop Approval Gate", () => {
  it("pauses at WAITING_HUMAN_APPROVAL, revises on human REJECT, and executes to RESOLVED on APPROVE", async () => {
    const events: FactoryEvent[] = [];
    const store = new PolicyConstraintStore();
    store.add({
      type: "REQUIRE_HUMAN_APPROVAL",
      value: true,
      note: "Operator sign-off required before physical execution",
    });

    const pipeline = new SoftwareFactoryPipeline({
      adapter: new RulesAgentAdapter(),
      getConstraints: () => store.list(),
      onEvent: (evt) => events.push(evt),
    });

    const { world: faulted } = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    );

    const res = await pipeline.processIncident(faulted);
    expect(pipeline.getStage()).toBe("WAITING_HUMAN_APPROVAL");
    expect(pipeline.getExecutor()).toBeNull();

    const pending = pipeline.getPendingApproval();
    expect(pending).not.toBeNull();
    expect(pending?.runbook_id).toBe(res.approvedRunbook.runbook_id);
    expect(events.some((e) => e.type === "approval.requested")).toBe(true);

    // Operator rejects v2 with a tighter safety requirement -> triggers v3 revision
    store.add({
      type: "MIN_BATTERY_RESERVE_PCT",
      value: 45,
      note: "Operator demanded 45% reserve",
    });
    const rejected = await pipeline.submitHumanDecision(pending!.runbook_id, {
      decision: "REJECT",
      comment: "Increase battery reserve threshold to 45% before re-energizing",
    });

    expect(rejected.stage).toBe("WAITING_HUMAN_APPROVAL");
    expect(rejected.runbook.version).toBeGreaterThan(res.approvedRunbook.version);
    const newBatteryStep = rejected.runbook.steps.find(
      (s) => s.action_type === "CHECK_BATTERY_RESERVE"
    );
    expect(Number(newBatteryStep?.params.min_pct)).toBeGreaterThanOrEqual(45);

    // Operator approves v3 -> enters EXECUTING
    const approved = await pipeline.submitHumanDecision(rejected.runbook.runbook_id, {
      decision: "APPROVE",
      comment: "Looks safe, proceed",
    });
    expect(approved.stage).toBe("EXECUTING");
    expect(pipeline.getPendingApproval()).toBeNull();
    expect(events.filter((e) => e.type === "approval.resolved")).toHaveLength(2);

    // Execute through to RESOLVED
    let world = approved.world;
    for (let i = 0; i < 150 && pipeline.getStage() !== "RESOLVED"; i++) {
      world = pipeline.tickExecution(world);
      world = stepWorld(world, 1);
      world = pipeline.evaluatePostStep(world);
    }
    expect(pipeline.getStage()).toBe("RESOLVED");
  });
});
