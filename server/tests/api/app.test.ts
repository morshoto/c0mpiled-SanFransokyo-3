import { describe, expect, it } from "vitest";
import { createApp } from "../../src/api/index.js";
import { OrbitFoundryOrchestrator } from "../../src/orchestrator/index.js";

describe("Hono REST API & Real-Time SSE Streaming", () => {
  it("serves /health, /api/state, /api/mode, /api/chaos, /api/dashboard, /api/sim/reset, and /api/replay/recording", async () => {
    const orchestrator = new OrbitFoundryOrchestrator({
      initialMode: "RULES",
      autoStart: false,
      respectThoughtDelays: false,
    });
    const app = createApp(orchestrator);

    // Health check
    const healthRes = await app.request("/health");
    expect(healthRes.status).toBe(200);
    const healthJson = await healthRes.json();
    expect(healthJson.ok).toBe(true);
    expect(healthJson.mode).toBe("RULES");

    // Mode switch valid & invalid
    const badMode = await app.request("/api/mode", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "INVALID" }),
    });
    expect(badMode.status).toBe(400);

    const switchMode = await app.request("/api/mode", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "REPLAY" }),
    });
    expect(switchMode.status).toBe(200);
    expect((await switchMode.json()).mode).toBe("REPLAY");

    // Chaos trigger (flagship scenario)
    const chaosRes = await app.request("/api/chaos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenarioId: "cooling_pump_failure" }),
    });
    expect(chaosRes.status).toBe(202);
    const chaosJson = await chaosRes.json();
    expect(chaosJson.incident.scenario_id).toBe("cooling_pump_failure");

    // Step simulation to complete repair and cooling
    for (let i = 0; i < 120; i++) {
      orchestrator.stepTick();
    }

    // State snapshot
    const stateRes = await app.request("/api/state");
    expect(stateRes.status).toBe(200);
    const stateJson = await stateRes.json();
    expect(stateJson.pipelineStage).toBe("RESOLVED");
    expect(stateJson.runbooks).toHaveLength(2);

    // Dashboard telemetry
    const dashRes = await app.request("/api/dashboard");
    expect(dashRes.status).toBe(200);
    const dashJson = await dashRes.json();
    expect(dashJson.monthlyProjectedRevenueUsd).toBeGreaterThan(0);
    expect(dashJson.opportunityLossUsd).toBeGreaterThan(0);
    expect(Array.isArray(dashJson.history)).toBe(true);

    // Replay recording export
    const recRes = await app.request("/api/replay/recording");
    expect(recRes.status).toBe(200);
    const recJson = await recRes.json();
    expect(recJson.scenario_id).toBe("cooling_pump_failure");

    // Control & reset
    const ctrlRes = await app.request("/api/sim/control", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ paused: true, speed: 3 }),
    });
    expect(ctrlRes.status).toBe(200);
    expect((await ctrlRes.json()).speed).toBe(3);

    const resetRes = await app.request("/api/sim/reset", { method: "POST" });
    expect(resetRes.status).toBe(200);
    expect((await resetRes.json()).pipelineStage).toBe("IDLE");
  });

  it("streams real-time SSE events from GET /api/events", async () => {
    const orchestrator = new OrbitFoundryOrchestrator({
      initialMode: "RULES",
      autoStart: false,
      respectThoughtDelays: false,
    });
    const app = createApp(orchestrator);

    const controller = new AbortController();
    const res = await app.request(
      new Request("http://localhost/api/events", {
        signal: controller.signal,
      })
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();

    // First chunk is initial state snapshot
    const first = await reader.read();
    const firstText = decoder.decode(first.value);
    expect(firstText).toContain("event: snapshot");

    // Emit a tick and read streamed SSE event
    orchestrator.stepTick();
    const second = await reader.read();
    const secondText = decoder.decode(second.value);
    expect(secondText).toContain("event: world.tick");

    controller.abort();
    await reader.cancel();
  });

  it("serves OpenAPI spec at /openapi.json and interactive Swagger UI at /docs and /doc", async () => {
    const orchestrator = new OrbitFoundryOrchestrator({
      initialMode: "RULES",
      autoStart: false,
      respectThoughtDelays: false,
    });
    const app = createApp(orchestrator);

    const specRes = await app.request("/openapi.json");
    expect(specRes.status).toBe(200);
    const spec = await specRes.json();
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.info.title).toContain("ORBIT FOUNDRY");
    expect(spec.paths["/health"]).toBeDefined();
    expect(spec.paths["/api/state"]).toBeDefined();
    expect(spec.paths["/api/dashboard"]).toBeDefined();
    expect(spec.paths["/api/chaos"]).toBeDefined();
    expect(spec.paths["/api/mode"]).toBeDefined();
    expect(spec.paths["/api/events"]).toBeDefined();

    for (const path of ["/docs", "/doc"]) {
      const uiRes = await app.request(path);
      expect(uiRes.status).toBe(200);
      expect(uiRes.headers.get("content-type")).toContain("text/html");
      const html = await uiRes.text();
      expect(html).toContain("/openapi.json");
      expect(html).toContain("SwaggerUIBundle");
    }
  });
});
