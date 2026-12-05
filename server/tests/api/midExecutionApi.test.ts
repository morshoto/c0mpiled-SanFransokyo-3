import { describe, expect, it } from "vitest";
import { createApp } from "../../src/api/index.js";
import { OrbitFoundryOrchestrator } from "../../src/orchestrator/index.js";

describe("Phase 2: POST /api/chaos/mid-execution API", () => {
  it("rejects mid-execution chaos when not executing and triggers adaptive replanning when executing", async () => {
    const orchestrator = new OrbitFoundryOrchestrator({
      initialMode: "RULES",
      autoStart: false,
      respectThoughtDelays: false,
    });
    const app = createApp(orchestrator);

    // 409 when pipeline is IDLE
    const idleRes = await app.request("/api/chaos/mid-execution", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ faultType: "battery_sag" }),
    });
    expect(idleRes.status).toBe(409);

    // 400 on invalid faultType
    const invalidRes = await app.request("/api/chaos/mid-execution", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ faultType: "meteor_strike" }),
    });
    expect(invalidRes.status).toBe(400);

    // Start primary incident -> enters EXECUTING
    const chaosRes = await app.request("/api/chaos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenarioId: "cooling_pump_failure" }),
    });
    expect(chaosRes.status).toBe(202);

    // Advance a couple ticks into execution
    orchestrator.stepTick();
    orchestrator.stepTick();

    // Inject mid-execution fault -> 202 + new approved runbook
    const midRes = await app.request("/api/chaos/mid-execution", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ faultType: "solar_flare" }),
    });
    expect(midRes.status).toBe(202);
    const midJson = await midRes.json();
    expect(midJson.ok).toBe(true);
    expect(midJson.fault.fault_type).toBe("solar_flare");
    expect(midJson.approvedRunbook.version).toBeGreaterThanOrEqual(3);

    // Step to RESOLVED
    for (let i = 0; i < 160; i++) {
      orchestrator.stepTick();
    }
    const finalSnap = orchestrator.getSnapshot();
    expect(finalSnap.pipelineStage).toBe("RESOLVED");

    // OpenAPI spec exposes the new endpoint
    const specRes = await app.request("/openapi.json");
    const spec = await specRes.json();
    expect(spec.paths["/api/chaos/mid-execution"]).toBeDefined();
  });
});
