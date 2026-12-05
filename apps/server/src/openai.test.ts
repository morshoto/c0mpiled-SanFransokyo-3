import { afterEach, describe, expect, it, vi } from "vitest";
import { ROLES } from "../../../packages/contracts/src/index.ts";
import { advanceWorld, createWorld, snapshot } from "../../../packages/sim/src/index.ts";
import { runDecision, runProviderTurn, type ProviderJob, type TurnHooks } from "./openai.ts";

const env = { OPENAI_API_KEY: "fixture-only" };
const sessionPath = "/v1/agents/sessions";
const baseJob: ProviderJob = {
  id: "job-review", simulationId: "sim-1", role: "REVIEWER",
  input: "Check the runbook", sessionId: null, phase: "queued",
};

function transport(fn: (request: Request) => Response | Promise<Response>) {
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => fn(new Request(input, init)));
}

function events(...items: Array<{ type: string } & Record<string, unknown>>) {
  return new Response(items.map((item) => `event: ${item.type}\ndata: ${JSON.stringify(item)}\n\n`).join(""), {
    headers: { "Content-Type": "text/event-stream" },
  });
}

function completed(sessionId: string) {
  return {
    type: "agent.session.turn.completed", session_id: sessionId, turn_id: "turn-1",
    turn: { id: "turn-1", session_id: sessionId, subagent_id: null },
    usage: { input_tokens: 50, output_tokens: 20, input_tokens_details: { cached_tokens: 0 } },
  };
}

function hooks() {
  return {
    isCurrent: () => true,
    saveSession: vi.fn<TurnHooks["saveSession"]>(),
    dispatch: vi.fn<TurnHooks["dispatch"]>().mockResolvedValue({ ok: true, value: { accepted: true } }),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("Managed Agents wire contract", () => {
  it("creates one independent hosted session per role and binds the role tools", async () => {
    const ledgers = ROLES.map((role) => ({ job: { ...baseJob, role, id: `job-${role}` }, hooks: hooks() }));
    transport(async (request) => {
      expect(new URL(request.url).pathname).toBe(sessionPath);
      expect(request.method).toBe("POST");
      expect(request.headers.get("OpenAI-Beta")).toBe("agents=v1");
      const body = await request.json() as {
        metadata: { role: string; request_id: string; simulation_id: string };
        agent: { multi_agent: { enabled: boolean }; tools: { name: string }[] };
        environment: unknown;
      };
      const role = body.metadata.role;
      expect(body.metadata).toEqual({ role, request_id: `job-${role}`, simulation_id: "sim-1" });
      expect(body.agent.multi_agent.enabled).toBe(false);
      expect(body.environment).toEqual({ type: "none" });
      const capabilities = body.agent.tools.map((tool) => tool.name);
      expect(capabilities.includes("approve_plan")).toBe(role === "REVIEWER");
      expect(capabilities.includes("submit_draft")).toBe(role === "PLANNER");
      expect(capabilities.includes("execute_step")).toBe(role !== "PLANNER" && role !== "REVIEWER");
      const id = `sess-${role}`;
      return events({ type: "agent.session.created", session: { id } }, completed(id));
    });
    await Promise.all(ledgers.map((entry) => runProviderTurn(env, entry.job, entry.hooks)));
    for (const { job, hooks } of ledgers) {
      expect(hooks.saveSession).toHaveBeenCalledExactlyOnceWith(`sess-${job.role}`);
      expect(hooks.dispatch).not.toHaveBeenCalled();
    }
  });

  it("ignores events from other sessions or turns and submits a single receipt for repeated actions", async () => {
    const own = "sess-review";
    const foreign = "sess-other";
    const pending = (id: string, turnId = "turn-1") => ({
      type: "agent.session.requires_action", session_id: id,
      session: { id, required_actions: [{ type: "function_call", turn_id: turnId, call_id: "call-1", name: "read_context", arguments: {} }] },
    });
    const receipts: unknown[] = [];
    transport(async (request) => {
      const path = new URL(request.url).pathname;
      if (path === sessionPath) {
        return events(
          { type: "agent.session.created", session: { id: own } },
          { type: "agent.session.turn.created", session_id: own, turn_id: "turn-1", turn: { id: "turn-1", session_id: own, subagent_id: null } },
          pending(foreign), completed(foreign), pending(own, "stale-turn"),
          pending(own), pending(own), completed(own),
        );
      }
      expect(path).toBe(`${sessionPath}/${own}/events`);
      expect(request.headers.get("Idempotency-Key")).toBe("turn-1:call-1");
      receipts.push(await request.json());
      return new Response(null, { status: 202 });
    });
    const turn = hooks();
    await expect(runProviderTurn(env, baseJob, turn)).resolves.toMatchObject({ input: 50, output: 20 });
    expect(turn.dispatch).toHaveBeenCalledExactlyOnceWith({ sessionId: own, turnId: "turn-1", callId: "call-1", name: "read_context", arguments: {} }, expect.any(AbortSignal));
    expect(receipts).toEqual([{ events: [{
      type: "agent.session.input.tool_result", turn_id: "turn-1", call_id: "call-1", success: true, output: '{"accepted":true}',
    }] }]);
  });

  it.each(["turn-baseline", "turn-1"])("recovers an interrupted submission with latest root %s", async (latestId) => {
    const id = "sess-review";
    const path = `${sessionPath}/${id}`;
    const submitted = vi.fn();
    const turn = completed(id);
    transport(async (request) => {
      switch (`${request.method} ${new URL(request.url).pathname}`) {
        case `GET ${path}`:
          return Response.json({ id, status: "idle" });
        case `GET ${path}/turns`:
          return Response.json({ data: [{ id: submitted.mock.calls.length ? turn.turn_id : latestId, status: "completed", subagent_id: null, usage: turn.usage }], has_more: false });
        case `POST ${path}/events`:
          expect(request.headers.get("Idempotency-Key")).toBe(baseJob.id);
          submitted(await request.json());
          return new Response(null, { status: 202 });
        default:
          throw new Error("Unexpected provider request.");
      }
    });
    const job: ProviderJob = { ...baseJob, sessionId: id, phase: "sending", kind: "input", previousTurnId: "turn-baseline" };
    await expect(runProviderTurn(env, job, hooks())).resolves.toMatchObject({ input: 50, output: 20 });
    if (latestId === job.previousTurnId) {
      expect(submitted).toHaveBeenCalledExactlyOnceWith({ events: [{
        type: "agent.session.input.message", input: [{ role: "user", content: [{ type: "input_text", text: baseJob.input }] }],
      }] });
    } else expect(submitted).not.toHaveBeenCalled();
  });

  it("reads the current turn from REST when the response body disconnects after a receipt", async () => {
    const id = "sess-review";
    const path = `${sessionPath}/${id}`;
    const turn = completed(id);
    const previousTurnId = "turn-baseline";
    const pending = { type: "function_call", turn_id: turn.turn_id, call_id: "call-1", name: "read_context", arguments: {} };
    const submitted = vi.fn();
    let disconnect = (): void => { throw new Error("Expected an open stream."); };
    let reads = 0;
    transport(async (request) => {
      switch (`${request.method} ${new URL(request.url).pathname}`) {
        case `GET ${path}`:
          return Response.json({ id, status: "idle" });
        case `GET ${path}/turns`:
          return Response.json({ data: [{ id: previousTurnId, subagent_id: null }] });
        case `GET ${path}/turns/${turn.turn_id}`:
          return Response.json({ ...turn.turn, status: ++reads > 1 ? "completed" : "in_progress", usage: turn.usage });
        case `GET ${path}/events`: {
          const initial = await events(
            { ...turn, type: "agent.session.turn.cancelled", turn_id: previousTurnId, turn: { ...turn.turn, id: previousTurnId } },
            { ...turn, type: "agent.session.turn.created" },
            { type: "agent.session.requires_action", session_id: id, session: { id, required_actions: [pending] } },
          ).arrayBuffer();
          const body = new ReadableStream({ start(controller) {
            controller.enqueue(new Uint8Array(initial));
            disconnect = () => controller.error(new TypeError("Response body disconnected."));
          } });
          return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
        }
        case `POST ${path}/events`: {
          const { events: [item] } = await request.json() as { events: [{ type: string }] };
          submitted(item.type);
          if (item.type === "agent.session.input.tool_result") disconnect();
          return new Response(null, { status: 202 });
        }
        default:
          throw new Error("Unexpected provider request.");
      }
    });
    const turnHooks = hooks();
    await expect(runProviderTurn(env, { ...baseJob, sessionId: id }, turnHooks)).resolves.toMatchObject({ input: 50, output: 20 });
    expect(submitted.mock.calls).toEqual([["agent.session.input.message"], ["agent.session.input.tool_result"]]);
    expect(turnHooks.dispatch).toHaveBeenCalledTimes(1);
    expect(reads).toBe(2);
  });

  it("retries a still-pending receipt after a POST failure without rerunning the function", async () => {
    const id = "sess-review";
    const path = `${sessionPath}/${id}`;
    const turn = completed(id);
    const pending = { type: "function_call", turn_id: turn.turn_id, call_id: "call-1", name: "read_context", arguments: {} };
    const session = { id, status: "requires_action", required_actions: [pending] };
    const submissions: Array<{ key: string | null; body: unknown }> = [];
    transport(async (request) => {
      switch (`${request.method} ${new URL(request.url).pathname}`) {
        case `POST ${sessionPath}`:
          return events({ type: "agent.session.created", session }, { type: "agent.session.requires_action", session });
        case `GET ${path}/turns/${turn.turn_id}`:
          return Response.json({ ...turn.turn, status: submissions.length === 1 ? "waiting" : "completed", usage: turn.usage });
        case `GET ${path}`:
          return Response.json(session);
        case `POST ${path}/events`:
          submissions.push({ key: request.headers.get("Idempotency-Key"), body: await request.json() });
          if (submissions.length === 1) return Response.json({ error: { message: "Unavailable" } }, { status: 503 });
          return new Response(null, { status: 202 });
        default:
          throw new Error("Unexpected provider request.");
      }
    });
    const turnHooks = hooks();
    await expect(runProviderTurn(env, baseJob, turnHooks)).resolves.toMatchObject({ input: 50, output: 20 });
    expect(turnHooks.dispatch).toHaveBeenCalledTimes(1);
    expect(submissions).toHaveLength(2);
    expect(submissions[1]).toEqual(submissions[0]);
  });

  it("reserves time to check the durable result if a stream stops emitting events", async () => {
    const id = "sess-review";
    const path = `${sessionPath}/${id}`;
    const turn = completed(id);
    const requests = vi.fn();
    let interrupted = false;
    transport(async (request) => {
      const route = `${request.method} ${new URL(request.url).pathname}`;
      requests(route);
      switch (route) {
        case `POST ${sessionPath}`: {
          const initial = await events(
            { type: "agent.session.created", session: { id } },
            { ...turn, type: "agent.session.turn.created" },
          ).arrayBuffer();
          const body = new ReadableStream({ start(controller) {
            controller.enqueue(new Uint8Array(initial));
            request.signal.addEventListener("abort", () => {
              interrupted = true;
              controller.error(request.signal.reason);
            }, { once: true });
          } });
          return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
        }
        case `GET ${path}/turns/${turn.turn_id}`:
          expect(interrupted).toBe(true);
          expect(request.signal.aborted).toBe(false);
          return Response.json({ ...turn.turn, status: "completed", usage: turn.usage });
        default:
          throw new Error("Unexpected provider request.");
      }
    });
    await expect(runProviderTurn({ ...env, AI_TURN_TIMEOUT_MS: "1000" }, baseJob, hooks())).resolves.toMatchObject({ input: 50, output: 20 });
    expect(requests.mock.calls).toEqual([[`POST ${sessionPath}`], [`GET ${path}/turns/${turn.turn_id}`]]);
  });

  it("leaves a session's existing turn alone when no input for this job was sent", async () => {
    transport((request) => {
      expect(request.method).toBe("GET");
      expect(new URL(request.url).pathname).toBe(`${sessionPath}/sess-review`);
      return Response.json({ id: "sess-review", status: "requires_action" });
    });
    await expect(runProviderTurn(env, { ...baseJob, sessionId: "sess-review", kind: "input" }, hooks()))
      .rejects.toThrow("requires_action");
  });
});

describe("Decisions wire contract", () => {
  it("maps reordered answers by name and reports an unknown classification as uncertain", async () => {
    const world = createWorld(20261205, "simulation-fixture");
    advanceWorld(world, 90);
    transport(async (request) => {
      expect(new URL(request.url).pathname).toBe("/v1/decisions");
      expect(await request.json()).toMatchObject({
        model: "gpt-6-luna",
        questions: [{ name: "incident_class" }, { name: "needs_field_inspection" }, { name: "response_priority" }],
      });
      return Response.json({
        answers: [
          { name: "response_priority", type: "score", score: 1 },
          { name: "incident_class", type: "choice", choice: "unknown", confidence: 0.9 },
          { name: "needs_field_inspection", type: "predicate", probability: 0.93 },
        ],
        usage: { input_tokens: 35, output_tokens: 11 },
      }, { headers: { "x-request-id": "decision-fixture" } });
    });
    await expect(runDecision(env, snapshot(world))).resolves.toMatchObject({
      evidence: { category: "unknown", status: "uncertain", inspectionProbability: 0.93, priorityScore: 1, requestId: "decision-fixture" },
      usage: { input: 35, output: 11, costUsd: null },
    });
  });
});
