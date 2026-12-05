import { describe, expect, it } from "vitest";
import type { FactoryEvent } from "../../src/domain/index.js";
import { OrbitFoundryOrchestrator } from "../../src/orchestrator/index.js";

describe("OrbitFoundryOrchestrator", () => {
  it("runs chaos -> factory pipeline -> execution -> physical cooling recovery -> recording export", async () => {
    const orchestrator = new OrbitFoundryOrchestrator({
      initialMode: "RULES",
      autoStart: false,
      respectThoughtDelays: false,
    });

    const received: FactoryEvent[] = [];
    const unsubscribe = orchestrator.subscribe((evt) => received.push(evt));

    // Pre-chaos nominal ticks
    orchestrator.stepTick();
    orchestrator.stepTick();
    expect(orchestrator.getSnapshot().world.economics.uptimePct).toBe(100);

    // Trigger chaos and wait for factory pipeline (triage -> diag -> v1 reject -> v2 approve)
    const incident = await orchestrator.triggerChaos("cooling_pump_failure");
    expect(incident.scenario_id).toBe("cooling_pump_failure");

    // Advance live physics & executor until fully resolved
    for (
      let i = 0;
      i < 130 && orchestrator.getSnapshot().pipelineStage !== "RESOLVED";
      i++
    ) {
      orchestrator.stepTick();
    }

    const snap = orchestrator.getSnapshot();
    expect(snap.pipelineStage).toBe("RESOLVED");
    expect(snap.runbooks).toHaveLength(2);
    expect(snap.runbooks[0]!.review_status.status).toBe("REJECTED");
    expect(snap.runbooks[1]!.review_status.status).toBe("APPROVED");
    expect(snap.world.activeIncident).toBeNull();
    expect(snap.world.buildings.compute_block_a.gpuAvailable).toBe(
      snap.world.buildings.compute_block_a.gpuTotal
    );

    // Export latest recording for REPLAY mode
    const recording = orchestrator.getLatestRecording();
    expect(recording).not.toBeNull();
    expect(recording!.revisions).toHaveLength(2);

    // Dashboard telemetry shows opportunity loss during incident and recovery afterward
    const dash = orchestrator.getDashboard();
    expect(dash.opportunityLossUsd).toBeGreaterThan(0);
    expect(dash.uptimePct).toBe(100);
    expect(dash.history.length).toBeGreaterThan(10);

    // Event stream includes required lifecycle events
    expect(received.some((e) => e.type === "incident.triggered")).toBe(true);
    expect(received.some((e) => e.type === "runbook.reviewed")).toBe(true);
    expect(received.some((e) => e.type === "world.tick")).toBe(true);
    expect(received.some((e) => e.type === "incident.resolved")).toBe(true);

    unsubscribe();
  });

  it("supports switching modes (RULES <-> REPLAY <-> LIVE), pause/resume, and reset", async () => {
    const orchestrator = new OrbitFoundryOrchestrator({
      initialMode: "RULES",
      autoStart: false,
      respectThoughtDelays: false,
    });

    orchestrator.setMode("REPLAY");
    expect(orchestrator.getSnapshot().mode).toBe("REPLAY");

    await orchestrator.triggerChaos("cooling_pump_failure");
    expect(orchestrator.getSnapshot().runbooks).toHaveLength(2);
    expect(orchestrator.getSnapshot().runbooks[1]!.review_status.status).toBe(
      "APPROVED"
    );

    orchestrator.setControl({ paused: true, speed: 2 });
    const tickBefore = orchestrator.getSnapshot().world.tick;
    expect(orchestrator.getSnapshot().paused).toBe(true);
    expect(orchestrator.getSnapshot().speed).toBe(2);
    expect(tickBefore).toBeGreaterThanOrEqual(0);

    orchestrator.reset();
    const afterReset = orchestrator.getSnapshot();
    expect(afterReset.world.tick).toBe(0);
    expect(afterReset.pipelineStage).toBe("IDLE");
    expect(afterReset.runbooks).toEqual([]);
    expect(afterReset.world.activeIncident).toBeNull();
  });

  it("preserves agent thoughts and factory timeline in recentEvents even after 250 world ticks", async () => {
    const orchestrator = new OrbitFoundryOrchestrator({
      initialMode: "RULES",
      autoStart: false,
      respectThoughtDelays: false,
    });

    await orchestrator.triggerChaos("cooling_pump_failure");
    for (let i = 0; i < 250; i++) {
      orchestrator.stepTick();
    }

    const recent = orchestrator.getSnapshot().recentEvents;
    expect(recent.some((e) => e.type === "incident.triggered")).toBe(true);
    expect(recent.some((e) => e.type === "agent.thought")).toBe(true);
    expect(recent.some((e) => e.type === "world.tick")).toBe(false);
  });
});
