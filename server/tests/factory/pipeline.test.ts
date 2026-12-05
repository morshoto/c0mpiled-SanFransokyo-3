import { describe, expect, it } from "vitest";
import type { FactoryEvent, PipelineStage } from "../../src/domain/index.js";
import {
  createInitialWorldState,
  defaultIncidentRegistry,
  stepWorld,
} from "../../src/sim/index.js";
import {
  auditRunbookPolicy,
  SoftwareFactoryPipeline,
} from "../../src/factory/index.js";
import { RulesAgentAdapter } from "../../src/modes/index.js";

describe("Software Factory 6-Agent Pipeline & RULES Mode", () => {
  it("runs full incident -> triage -> pre-diagnosis -> v1 reject -> v2 approve -> execute -> cooling recovery", async () => {
    let world = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    ).world;

    // Simulate initial overheating before factory acts
    for (let i = 0; i < 15; i++) {
      world = stepWorld(world, 1);
    }

    const events: FactoryEvent[] = [];
    const stages: PipelineStage[] = [];

    const pipeline = new SoftwareFactoryPipeline({
      adapter: new RulesAgentAdapter(),
      onEvent: (evt) => {
        events.push(evt);
        if (evt.type === "factory.stage") {
          stages.push(evt.payload.stage as PipelineStage);
        }
      },
    });

    // Run software factory planning/review cycle (triage -> pre-diagnosis -> v1 -> reject -> v2 -> approve)
    const { world: worldAfterPlan, approvedRunbook, runbooks } =
      await pipeline.processIncident(world);

    // Pre-diagnosis happened before planning/approval
    const idxPreDiag = stages.indexOf("PRE_DIAGNOSIS");
    const idxPlanning = stages.indexOf("PLANNING");
    const idxReplanning = stages.indexOf("REPLANNING");
    const idxExecuting = stages.indexOf("EXECUTING");

    expect(idxPreDiag).toBeGreaterThan(-1);
    expect(idxPlanning).toBeGreaterThan(idxPreDiag);
    expect(idxReplanning).toBeGreaterThan(idxPlanning);
    expect(idxExecuting).toBeGreaterThan(idxReplanning);

    // Must have produced v1 (REJECTED) and v2 (APPROVED)
    expect(runbooks).toHaveLength(2);
    expect(runbooks[0]!.version).toBe(1);
    expect(runbooks[0]!.review_status.status).toBe("REJECTED");
    expect(runbooks[0]!.review_status.missing_checks.length).toBeGreaterThan(0);

    expect(runbooks[1]!.version).toBe(2);
    expect(runbooks[1]!.review_status.status).toBe("APPROVED");
    expect(runbooks[1]!.review_status.approved_hash).toBe(
      runbooks[1]!.content_hash
    );
    expect(runbooks[1]!.sandbox_test_result?.passed).toBe(true);
    expect(approvedRunbook.version).toBe(2);

    // Verify independent policy audit agrees with rejection of v1 and approval of v2
    expect(auditRunbookPolicy(runbooks[0]!).approved).toBe(false);
    expect(auditRunbookPolicy(runbooks[1]!).approved).toBe(true);

    // Advance live physics + single executor until incident fully cools and resolves
    let liveWorld = worldAfterPlan;
    for (let i = 0; i < 120 && pipeline.getStage() !== "RESOLVED"; i++) {
      liveWorld = pipeline.tickExecution(liveWorld);
      liveWorld = stepWorld(liveWorld, 1);
      liveWorld = pipeline.evaluatePostStep(liveWorld);
    }

    expect(pipeline.getStage()).toBe("RESOLVED");
    expect(stages).toContain("COOLING_RECOVERY");
    expect(stages).toContain("RESOLVED");
    expect(liveWorld.activeIncident).toBeNull();
    expect(liveWorld.resolvedIncidents).toHaveLength(1);
    expect(liveWorld.buildings.compute_block_a.coolingPumpStatus).toBe("NOMINAL");
    expect(liveWorld.buildings.compute_block_a.temperatureC).toBeLessThanOrEqual(
      liveWorld.buildings.compute_block_a.safeResumeTempC
    );
    expect(liveWorld.buildings.compute_block_a.gpuAvailable).toBe(
      liveWorld.buildings.compute_block_a.gpuTotal
    );

    // Events should include agent thoughts and review decisions
    expect(events.some((e) => e.type === "agent.thought")).toBe(true);
    expect(events.some((e) => e.type === "runbook.reviewed")).toBe(true);
    expect(events.some((e) => e.type === "incident.resolved")).toBe(true);
  });
});
