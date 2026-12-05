import { describe, expect, it } from "vitest";
import { createApp } from "../../src/api/index.js";
import { OrbitFoundryOrchestrator } from "../../src/orchestrator/index.js";

describe("Phase 3: HITL Constraints, Approval Gate & Commander Chat REST API", () => {
  it("supports /api/policies/constraints CRUD, /api/approvals/:runbookId/decision, /api/agent/chat, and OpenAPI docs", async () => {
    const orchestrator = new OrbitFoundryOrchestrator({
      initialMode: "RULES",
      autoStart: false,
      respectThoughtDelays: false,
    });
    const app = createApp(orchestrator);

    // 1. Add constraints via REST
    const addApprovalRes = await app.request("/api/policies/constraints", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "REQUIRE_HUMAN_APPROVAL",
        value: true,
        note: "Require operator approval before dispatch",
      }),
    });
    expect(addApprovalRes.status).toBe(201);
    const addedApproval = await addApprovalRes.json();
    expect(addedApproval.constraint.type).toBe("REQUIRE_HUMAN_APPROVAL");

    const addBatteryRes = await app.request("/api/policies/constraints", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "MIN_BATTERY_RESERVE_PCT",
        value: 40,
        note: "Maintain >= 40% battery",
      }),
    });
    expect(addBatteryRes.status).toBe(201);
    const addedBattery = await addBatteryRes.json();

    // GET constraints
    const listRes = await app.request("/api/policies/constraints");
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.constraints).toHaveLength(2);

    // 2. Trigger chaos -> stops at WAITING_HUMAN_APPROVAL
    const chaosRes = await app.request("/api/chaos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenarioId: "cooling_pump_failure" }),
    });
    expect(chaosRes.status).toBe(202);
    const chaosJson = await chaosRes.json();
    expect(chaosJson.snapshot.pipelineStage).toBe("WAITING_HUMAN_APPROVAL");
    const pendingId = chaosJson.snapshot.pendingApproval.runbook_id;
    expect(pendingId).toBeTruthy();

    // 3. Reject via approval endpoint -> creates new version waiting approval
    const rejectRes = await app.request(`/api/approvals/${pendingId}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        decision: "REJECT",
        comment: "Prefer gentler staged ramp",
      }),
    });
    expect(rejectRes.status).toBe(200);
    const rejectJson = await rejectRes.json();
    expect(rejectJson.stage).toBe("WAITING_HUMAN_APPROVAL");
    const revisedId = rejectJson.runbook.runbook_id;
    expect(revisedId).not.toBe(pendingId);

    // 4. Approve revised runbook -> starts EXECUTING
    const approveRes = await app.request(`/api/approvals/${revisedId}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        decision: "APPROVE",
        comment: "Approved for execution",
      }),
    });
    expect(approveRes.status).toBe(200);
    const approveJson = await approveRes.json();
    expect(approveJson.stage).toBe("EXECUTING");

    // 5. Chat with Commander Agent via POST & GET /api/agent/chat
    const chatRes = await app.request("/api/agent/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "What is the current status of the recovery and battery?",
      }),
    });
    expect(chatRes.status).toBe(200);
    const chatJson = await chatRes.json();
    expect(chatJson.ok).toBe(true);
    expect(chatJson.reply.sender).toBe("COMMANDER");

    const historyRes = await app.request("/api/agent/chat");
    expect(historyRes.status).toBe(200);
    const historyJson = await historyRes.json();
    expect(historyJson.history.length).toBeGreaterThanOrEqual(2);

    // 6. Delete battery constraint
    const delRes = await app.request(
      `/api/policies/constraints/${addedBattery.constraint.id}`,
      { method: "DELETE" }
    );
    expect(delRes.status).toBe(200);
    const delJson = await delRes.json();
    expect(delJson.constraints).toHaveLength(1);

    // 7. Verify OpenAPI spec lists all new endpoints
    const specRes = await app.request("/openapi.json");
    const spec = await specRes.json();
    expect(spec.paths["/api/agent/chat"]).toBeDefined();
    expect(spec.paths["/api/policies/constraints"]).toBeDefined();
    expect(spec.paths["/api/approvals/{runbookId}/decision"]).toBeDefined();
  });
});
