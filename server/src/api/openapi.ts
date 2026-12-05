export const openApiSpec = {
  openapi: "3.1.0",
  info: {
    title: "ORBIT FOUNDRY API",
    version: "0.1.0",
    description:
      "Lunar Compute City Physics & Economics Simulator + 6-Agent Autonomous Software Factory (Runbook DAG, Twin Sandbox, Independent Reviewer, Single Executor, Real-Time SSE).",
  },
  servers: [{ url: "http://localhost:3001", description: "Local dev server" }],
  tags: [
    { name: "System", description: "Server health & metadata" },
    { name: "World & Dashboard", description: "Lunar city state, KPIs & SSE stream" },
    { name: "Operations & Chaos", description: "Trigger incidents, switch AI modes & control simulation" },
    { name: "Commander & HITL", description: "Operator chat, dynamic policy constraints & human approval gate" },
    { name: "Replay", description: "Export recorded sessions for REPLAY mode" },
  ],
  paths: {
    "/health": {
      get: {
        tags: ["System"],
        summary: "Health check",
        responses: {
          "200": {
            description: "Server status",
            content: {
              "application/json": {
                example: {
                  ok: true,
                  service: "orbit-foundry-server",
                  mode: "RULES",
                  tick: 42,
                  stage: "IDLE",
                },
              },
            },
          },
        },
      },
    },
    "/api/state": {
      get: {
        tags: ["World & Dashboard"],
        summary: "Get full World, 6-Agent, and Runbook snapshot",
        description:
          "Returns current deterministic physics state (buildings, power grid, 4 field robots, economics), 6 agent status badges, Runbook v1/v2 history, and recent factory timeline events.",
        responses: {
          "200": { description: "OrchestratorSnapshot JSON" },
        },
      },
    },
    "/api/dashboard": {
      get: {
        tags: ["World & Dashboard"],
        summary: "Get executive economic KPIs and rolling time-series",
        description:
          "Returns GPU supply, temperature, uptime %, hourly & monthly projected revenue, opportunity loss, cumulative profit, and rolling history for the Dashboard tab.",
        responses: {
          "200": { description: "DashboardSnapshot JSON" },
        },
      },
    },
    "/api/events": {
      get: {
        tags: ["World & Dashboard"],
        summary: "Real-time Server-Sent Events (SSE) stream",
        description:
          "Streams initial `snapshot` followed by real-time events: `world.tick`, `agent.status`, `agent.thought`, `agent.tool_called`, `agent.tool_result`, `agent.handoff`, `incident.triggered`, `incident.resolved`, `factory.stage`, `runbook.created`, `runbook.tested`, `runbook.reviewed`, `runbook.step_updated`, `execution.anomaly_detected`, `execution.replan_started`, `execution.replan_applied`, `approval.requested`, `approval.resolved`, `operator.chat`, `agent.reply`, `policy.updated`.",
        responses: {
          "200": {
            description: "SSE stream",
            content: {
              "text/event-stream": {
                schema: { type: "string" },
              },
            },
          },
        },
      },
    },
    "/api/chaos": {
      post: {
        tags: ["Operations & Chaos"],
        summary: "Trigger a chaos incident scenario",
        description:
          "Injects an incident (default: `cooling_pump_failure` on Compute Block A) and launches the 6-agent Software Factory pipeline (Triage -> Pre-Diagnosis -> Planner -> Twin Sandbox -> Reviewer -> Single Executor).",
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  scenarioId: {
                    type: "string",
                    default: "cooling_pump_failure",
                    enum: ["cooling_pump_failure"],
                  },
                },
              },
              example: { scenarioId: "cooling_pump_failure" },
            },
          },
        },
        responses: {
          "202": { description: "Incident injected and approved Runbook dispatched" },
          "400": { description: "Unknown scenarioId" },
          "409": { description: "An incident is already being processed" },
        },
      },
    },
    "/api/chaos/mid-execution": {
      post: {
        tags: ["Operations & Chaos"],
        summary: "Inject a secondary fault mid-execution to trigger adaptive replanning",
        description:
          "Injects `battery_sag`, `solar_flare`, or `warehouse_stockout` while the pipeline is in `EXECUTING`, automatically synthesizing, sandbox-testing, reviewing, and hot-swapping an adaptive recovery Runbook.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["faultType"],
                properties: {
                  faultType: {
                    type: "string",
                    enum: ["battery_sag", "solar_flare", "warehouse_stockout"],
                  },
                },
              },
              example: { faultType: "solar_flare" },
            },
          },
        },
        responses: {
          "202": { description: "Secondary fault injected and adaptive Runbook applied" },
          "400": { description: "Invalid faultType" },
          "409": { description: "Pipeline not in EXECUTING stage or max replans exceeded" },
        },
      },
    },
    "/api/mode": {
      post: {
        tags: ["Operations & Chaos"],
        summary: "Switch AI execution mode (RULES / REPLAY / LIVE)",
        description:
          "`RULES`: 0ms deterministic local mode. `REPLAY`: replays best-take agent trace against live physics & Twin Sandbox. `LIVE`: real OpenAI Agents SDK + Structured Outputs using OPENAI_API_KEY.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["mode"],
                properties: {
                  mode: { type: "string", enum: ["RULES", "REPLAY", "LIVE"] },
                },
              },
              example: { mode: "REPLAY" },
            },
          },
        },
        responses: {
          "200": { description: "Mode updated" },
          "400": { description: "Invalid execution mode" },
        },
      },
    },
    "/api/sim/control": {
      post: {
        tags: ["Operations & Chaos"],
        summary: "Pause/resume or adjust simulation speed",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  paused: { type: "boolean" },
                  speed: { type: "number", minimum: 0.25, maximum: 10 },
                },
              },
              example: { paused: false, speed: 2 },
            },
          },
        },
        responses: {
          "200": { description: "Control updated" },
          "400": { description: "Invalid control payload" },
        },
      },
    },
    "/api/sim/reset": {
      post: {
        tags: ["Operations & Chaos"],
        summary: "Reset lunar city, agents, and Runbook history to nominal state",
        responses: {
          "200": { description: "Fresh nominal OrchestratorSnapshot" },
        },
      },
    },
    "/api/replay/recording": {
      get: {
        tags: ["Replay"],
        summary: "Export latest recorded session JSON for REPLAY mode",
        responses: {
          "200": { description: "ReplayRecording JSON" },
          "404": { description: "No recording available" },
        },
      },
    },
    "/api/policies/constraints": {
      get: {
        tags: ["Commander & HITL"],
        summary: "List active dynamic operator constraints",
        responses: { "200": { description: "Active constraints list" } },
      },
      post: {
        tags: ["Commander & HITL"],
        summary: "Add an operator policy constraint",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              example: {
                type: "MIN_BATTERY_RESERVE_PCT",
                value: 45,
                note: "Maintain >= 45% reserve",
              },
            },
          },
        },
        responses: {
          "201": { description: "Constraint added" },
          "400": { description: "Invalid constraint payload" },
        },
      },
    },
    "/api/policies/constraints/{id}": {
      delete: {
        tags: ["Commander & HITL"],
        summary: "Remove an operator policy constraint",
        responses: {
          "200": { description: "Constraint removed" },
          "404": { description: "Constraint not found" },
        },
      },
    },
    "/api/approvals/{runbookId}/decision": {
      post: {
        tags: ["Commander & HITL"],
        summary: "Approve or reject a Runbook paused at WAITING_HUMAN_APPROVAL",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              example: { decision: "APPROVE", comment: "Verified safe" },
            },
          },
        },
        responses: {
          "200": { description: "Approval decision applied" },
          "400": { description: "Invalid decision payload" },
          "404": { description: "Runbook ID does not match pending approval" },
          "409": { description: "Pipeline not awaiting human approval" },
        },
      },
    },
    "/api/agent/chat": {
      get: {
        tags: ["Commander & HITL"],
        summary: "Get Commander Chat conversation history and tool call summaries",
        responses: { "200": { description: "Chat history" } },
      },
      post: {
        tags: ["Commander & HITL"],
        summary: "Send a natural-language question or directive to the Commander Agent",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              example: {
                message: "What is our battery headroom? Maintain at least 40% reserve.",
              },
            },
          },
        },
        responses: {
          "200": { description: "Commander reply with tool summaries" },
          "400": { description: "Invalid chat payload" },
        },
      },
    },
  },
} as const;

export function renderSwaggerHtml(specUrl = "/openapi.json"): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>ORBIT FOUNDRY — API Docs</title>
    <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
    <style>
      body { margin: 0; background: #fafafa; }
    </style>
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
    <script>
      window.addEventListener("load", () => {
        window.SwaggerUIBundle({
          url: "${specUrl}",
          dom_id: "#swagger-ui",
          deepLinking: true,
          displayRequestDuration: true
        });
      });
    </script>
  </body>
</html>`;
}
