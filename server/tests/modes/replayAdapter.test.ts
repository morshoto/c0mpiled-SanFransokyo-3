import { describe, expect, it } from "vitest";
import {
  createInitialWorldState,
  defaultIncidentRegistry,
  stepWorld,
} from "../../src/sim/index.js";
import { SoftwareFactoryPipeline } from "../../src/factory/index.js";
import {
  loadDefaultReplayRecording,
  ReplayAgentAdapter,
  ReplayRecordingSchema,
  RulesAgentAdapter,
  SessionRecorderAdapter,
} from "../../src/modes/index.js";

describe("REPLAY Mode (SessionRecorder & ReplayAgentAdapter)", () => {
  it("records a factory session and replays it against live Twin Sandbox and physics", async () => {
    let world = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    ).world;
    for (let i = 0; i < 15; i++) {
      world = stepWorld(world, 1);
    }

    // 1. Record a session wrapping RulesAgentAdapter
    const recorder = new SessionRecorderAdapter(new RulesAgentAdapter());
    const recordPipeline = new SoftwareFactoryPipeline({ adapter: recorder });
    await recordPipeline.processIncident(world);

    const recording = recorder.getRecording();
    expect(recording).not.toBeNull();
    const validated = ReplayRecordingSchema.parse(recording);
    expect(validated.revisions).toHaveLength(2);
    expect(validated.revisions[0]!.review.decision.status).toBe("REJECTED");
    expect(validated.revisions[1]!.review.decision.status).toBe("APPROVED");

    // 2. Replay the exact recording against a fresh live physics world
    const replayAdapter = new ReplayAgentAdapter(validated);
    const replayPipeline = new SoftwareFactoryPipeline({
      adapter: replayAdapter,
    });
    const { world: postPlan, runbooks } =
      await replayPipeline.processIncident(world);

    expect(runbooks).toHaveLength(2);
    expect(runbooks[0]!.review_status.status).toBe("REJECTED");
    expect(runbooks[1]!.review_status.status).toBe("APPROVED");
    expect(runbooks[1]!.sandbox_test_result?.passed).toBe(true);

    // Run live physics & executor to completion
    let live = postPlan;
    for (let i = 0; i < 120 && replayPipeline.getStage() !== "RESOLVED"; i++) {
      live = replayPipeline.tickExecution(live);
      live = stepWorld(live, 1);
      live = replayPipeline.evaluatePostStep(live);
    }
    expect(replayPipeline.getStage()).toBe("RESOLVED");
    expect(live.buildings.compute_block_a.gpuAvailable).toBe(
      live.buildings.compute_block_a.gpuTotal
    );
  });

  it("loads and runs bundled cooling-pump-best-take.json fixture end-to-end", async () => {
    const recording = loadDefaultReplayRecording();
    expect(recording.scenario_id).toBe("cooling_pump_failure");
    expect(recording.revisions).toHaveLength(2);

    let world = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    ).world;
    for (let i = 0; i < 15; i++) {
      world = stepWorld(world, 1);
    }

    const pipeline = new SoftwareFactoryPipeline({
      adapter: new ReplayAgentAdapter(recording),
    });
    const { approvedRunbook, runbooks } = await pipeline.processIncident(world);

    expect(runbooks[0]!.review_status.status).toBe("REJECTED");
    expect(approvedRunbook.version).toBe(2);
    expect(approvedRunbook.review_status.status).toBe("APPROVED");
  });
});
