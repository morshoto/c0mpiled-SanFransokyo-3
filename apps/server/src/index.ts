import { DurableObject } from "cloudflare:workers";
import {
  ALL_ROBOTS, controlSchema, DEFAULT_SEED, ROBOTS, ROLES, robotRoleOf, STREAM_PROTOCOL, SUPPORT_ROBOTS, type Bootstrap, type Control, type Draft,
  type EngineCommand, type Mode, type Role, type RobotRole, type RoverId, type StreamTicket, type TestReport, type WorldEvent,
} from "../../../packages/contracts/src/index.ts";
import {
  acceptCommand, advanceWorld, createWorld, revokePlan, snapshot, THERMAL_RESUME_K,
} from "../../../packages/sim/src/index.ts";
import {
  activatePlan, assemblePlan, authorizeStep, availableSteps, builtInDraft, hashCanonical, issueApproval, operationScopes, validatePlan,
} from "../../../packages/factory/src/index.ts";
import {
  aiBudget, isProviderTransportError, providerError, runDecision, runProviderTurn, toolSchemas, toolsFor,
  type AiEnvironment, type PendingAction, type ProviderJob, type ToolName, type ToolResult, type Usage,
} from "./openai.ts";
import { createState, matchesReviewSelection, projectFrame, reviewInputKey, type AgentState, type Recording, type RoomState } from "./state.ts";

interface Env extends AiEnvironment {
  GATEWAY_SECRET: string;
  APP_ORIGIN: string;
  SIM_SEED?: string;
  DEMO_MODE?: Mode;
  VALIDATOR: Fetcher;
  ORBIT_ROOM: DurableObjectNamespace<OrbitRoom>;
}

const noStore = { "Cache-Control": "no-store" };
const errorResponse = (error: string, status: number) => Response.json({ error }, { status, headers: noStore });
const good = (value: unknown): ToolResult => ({ ok: true, value });
const deny = (error: string): ToolResult => ({ ok: false, error });
const MAX_SIM_TICKS = 9_000;
const STATION_GRACE_TICKS = 150;

function isRobot(role: Role): role is RoverId {
  return (ALL_ROBOTS as readonly Role[]).includes(role);
}

const PATROL_FACILITIES: Record<RobotRole, readonly string[]> = {
  GRID: ["solar-1", "solar-2", "battery-1", "battery-backup", "switchboard-1"],
  THERMAL: ["compute-1", "compute-2", "radiator-1", "radiator-2", "pump-beta"],
  CARGO: ["warehouse-1", "relay-1", "relay-2", "habitat-1", "compute-2"],
  INSPECTOR: ["solar-1", "compute-1", "radiator-1", "warehouse-1", "relay-1", "habitat-1", "solar-2", "compute-2", "radiator-2", "relay-2"],
};

function equalSecret(candidate: string, secret: string): boolean {
  if (!secret || candidate.length !== secret.length) return false;
  let difference = 0;
  for (let i = 0; i < candidate.length; i += 1) difference |= candidate.charCodeAt(i) ^ secret.charCodeAt(i);
  return difference === 0;
}

async function bodyJson(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("A JSON body is required.");
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.length;
      if (bytes > 4096) throw new Error("Command body is too large.");
      text += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    await reader.cancel();
  }
}

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    const isStream = url.pathname === "/api/stream" && request.method === "GET" && request.headers.get("Upgrade")?.toLowerCase() === "websocket";
    const authorized = equalSecret(request.headers.get("Authorization") ?? "", env.GATEWAY_SECRET ? "Bearer " + env.GATEWAY_SECRET : "");
    if (!isStream && !authorized) return errorResponse("Unauthorized.", 401);
    return env.ORBIT_ROOM.getByName("orbit-foundry").fetch(request);
  },
};

export class OrbitRoom extends DurableObject<Env> {
  private room: RoomState;
  private recording: Recording | null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private nextTickAt = 0;
  private activeJobs = new Set<string>();
  private factoryBusy = false;
  private decisionBusy = false;
  private tickBusy = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS data (name TEXT PRIMARY KEY, value TEXT NOT NULL)");
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS tickets (token TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)");
    const seed = Number(env.SIM_SEED ?? DEFAULT_SEED);
    this.room = this.load<RoomState>("room") ?? createState("RULES", Number.isSafeInteger(seed) && seed > 0 ? seed : DEFAULT_SEED);
    this.recording = this.load<Recording>("recording");
    if (this.room.validationPending) {
      this.room.validationPending = false;
      if (this.room.plan?.phase === "VALIDATING") {
        this.room.plan.phase = "REVISION_REQUIRED";
        this.room.plan.reason = "Validation was interrupted by a server restart.";
      }
    }
    if (this.room.mode === "LIVE AI" && this.room.decisionRequestedFor && !this.room.evidence) {
      this.room.decisionRequestedFor = null;
    }
    if (this.room.speed !== 0) this.log("system", "Clock restored", "Resuming from the last committed simulation tick.");
  }

  private load<T>(name: string): T | null {
    const row = this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM data WHERE name = ?", name).toArray()[0];
    return row ? JSON.parse(row.value) as T : null;
  }

  private save(name: string, data: unknown) {
    this.ctx.storage.sql.exec("INSERT INTO data (name,value) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value", name, JSON.stringify(data));
  }

  private publish() {
    this.room.seq += 1;
    this.save("room", this.room);
    const sockets = this.ctx.getWebSockets();
    if (!sockets.length) return;
    const frame = JSON.stringify(projectFrame(this.room, this.recording));
    for (const socket of sockets) {
      try { socket.send(frame); } catch { /* The client may have disconnected between snapshot and send. */ }
    }
  }

  private log(kind: RoomState["trace"][number]["kind"], label: string, detail: string, role?: Role) {
    const tick = this.room.world.tick;
    this.room.trace.push({ id: (this.room.trace.at(-1)?.id ?? 0) + 1, tick, kind, label, detail, role });
    if (this.room.trace.length > 160) this.room.trace.shift();
  }

  private bootstrap(operator: boolean): Bootstrap {
    return { frame: projectFrame(this.room, this.recording), operator };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const operator = request.headers.get("X-Orbit-Operator") === "1";
    this.kick();
    if (url.pathname === "/api/bootstrap" && request.method === "GET") return Response.json(this.bootstrap(operator), { headers: noStore });
    if (url.pathname === "/api/artifacts" && request.method === "GET") {
      return Response.json({ current: this.bootstrap(operator).frame, recording: this.recording }, { headers: noStore });
    }
    if (url.pathname === "/api/ws-ticket" && request.method === "POST") return this.issueTicket(url, request.headers.get("X-Orbit-Stream-Path"));
    if (url.pathname === "/api/stream" && request.method === "GET") return this.upgrade(request);
    if (url.pathname === "/api/control" && request.method === "POST") {
      if (!operator) return errorResponse("Operator access is required.", 403);
      try {
        const payload = controlSchema.safeParse(await bodyJson(request));
        if (!payload.success) return errorResponse("Invalid simulation control.", 400);
        const blocked = this.control(payload.data);
        if (blocked) return blocked;
        this.publish();
        this.kick();
        await this.scheduleWake();
        return Response.json(this.bootstrap(operator), { headers: noStore });
      } catch {
        return errorResponse("Invalid simulation control body.", 400);
      }
    }
    if (url.pathname === "/api/health" && request.method === "GET") {
      return Response.json({ status: "ok", transport: "durable-object", keyConfigured: !!this.env.OPENAI_API_KEY }, { headers: noStore });
    }
    return errorResponse("Unknown simulation route.", 404);
  }

  private async issueTicket(url: URL, streamPath: string | null) {
    const token = crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
    const hash = await hashCanonical(token);
    const expiresAt = Date.now() + 45_000;
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM tickets WHERE expires_at <= ?", Date.now());
      this.ctx.storage.sql.exec("INSERT INTO tickets VALUES (?, ?)", hash, expiresAt);
    });
    url.pathname = streamPath && /^\/demo\/[a-f0-9]{32}\/api\/stream$/.test(streamPath) ? streamPath : "/api/stream";
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.search = "";
    return Response.json({ url: url.href, token, expiresAt } satisfies StreamTicket, { headers: noStore });
  }

  private async upgrade(request: Request): Promise<Response> {
    if (request.headers.get("Origin") !== this.env.APP_ORIGIN) return errorResponse("Invalid stream origin.", 403);
    const protocols = request.headers.get("Sec-WebSocket-Protocol")?.split(",").map((entry) => entry.trim()) ?? [];
    const token = protocols[1];
    if (protocols[0] !== STREAM_PROTOCOL || protocols.length !== 2 || !/^[a-f0-9]{64}$/.test(token ?? "")) return errorResponse("Missing stream ticket.", 401);
    const hash = await hashCanonical(token);
    const consumed = this.ctx.storage.sql.exec("DELETE FROM tickets WHERE token = ? AND expires_at > ? RETURNING token", hash, Date.now()).toArray();
    if (consumed.length !== 1) return errorResponse("Expired or used stream ticket.", 401);
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].send(JSON.stringify(projectFrame(this.room, this.recording)));
    return new Response(null, { status: 101, webSocket: pair[0], headers: { "Sec-WebSocket-Protocol": STREAM_PROTOCOL } });
  }

  webSocketMessage(socket: WebSocket) {
    socket.close(1008, "This stream is read-only.");
  }

  private control(input: Control): Response | null {
    if (input.action !== "start" && input.simulationId !== this.room.id) return errorResponse("The city has changed. Reload the latest state.", 409);
    if (input.action === "speed") {
      if (input.speed && !this.room.startedAt) return errorResponse("Start a simulation first.", 409);
      if (input.speed && this.room.settledTick && snapshot(this.room.world).tick >= this.room.settledTick) return errorResponse("Start a new run to continue.", 409);
      if (input.speed && !this.room.speed) this.room.toolRevision += 1;
      this.room.speed = input.speed;
      this.room.message = input.speed === 0 ? "Simulation paused." : null;
      if (input.speed === 0) {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.nextTickAt = 0;
      }
      return null;
    }
    if (input.action === "start" && input.mode === "LIVE AI" && !this.env.OPENAI_API_KEY) {
      this.room.ai.detail = "OpenAI project key is unavailable in this Worker.";
      this.room.ai.ready = false;
      this.publish();
      return errorResponse(this.room.ai.detail, 503);
    }
    if (input.action === "start" && input.mode === "REPLAY" && !this.recording) return errorResponse("Complete a recovery run to create a replay.", 409);
    const seed = input.action === "start" ? input.seed ?? snapshot(this.room.world).seed : snapshot(this.room.world).seed;
    const mode = input.action === "start" ? input.mode : this.room.mode === "REPLAY" ? "RULES" : this.room.mode;
    const next = createState(mode, seed, this.room.seq);
    if (input.action === "start") {
      next.startedAt = Date.now();
      next.speed = 1;
      next.ai.ready = mode === "LIVE AI";
      next.ai.detail = mode === "LIVE AI" ? "Initializing six Managed Agents sessions." : "No provider calls in this mode.";
      if (mode === "REPLAY" && this.recording) {
        next.world = createWorld(this.recording.seed, this.recording.simulationId, this.recording.roleStations);
        next.evidence = this.recording.evidence;
      }
    }
    this.room = next;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.nextTickAt = 0;
    this.factoryBusy = this.decisionBusy = false;
    this.log("system", input.action === "reset" ? "World reset" : mode, input.action === "reset" ? "Simulation is ready to start." : "A new run started.");
    if (mode === "LIVE AI" && input.action === "start") {
      for (const role of ["INSPECTOR", "THERMAL", "PLANNER", "REVIEWER", "GRID", "CARGO"] as const) {
        this.enqueue(role, "setup", "Initialize your independent session. Acknowledge readiness briefly. There is no field assignment and no tool call is required on this turn.");
      }
    }
    return null;
  }

  async alarm() {
    this.kick();
    await this.scheduleWake();
  }

  private async scheduleWake() {
    if (this.room.speed) await this.ctx.storage.setAlarm(Date.now() + 5_000);
    else await this.ctx.storage.deleteAlarm();
  }

  private kick() {
    if (this.room.speed && !this.timer && !this.tickBusy) {
      const now = Date.now();
      if (!this.nextTickAt || this.nextTickAt < now - 400) this.nextTickAt = now + 200;
      this.timer = setTimeout(() => {
        this.timer = null;
        this.nextTickAt += 200;
        this.ctx.waitUntil(this.tick());
      }, Math.max(1, this.nextTickAt - now));
    }
    this.launchJobs();
  }

  private async tick() {
    const thisRun = this.room.id;
    if (!this.room.speed || this.tickBusy) return;
    this.tickBusy = true;
    try {
      if (this.room.mode === "REPLAY") {
        await this.advanceReplay(this.room.speed);
      } else {
        const events = advanceWorld(this.room.world, this.room.speed);
        for (const event of events) this.applyEvent(event);
        this.expireLeases();
        this.runWorkflow();
        this.runFleetPatrol();
      }
      if (this.room.id !== thisRun) return;
      const world = snapshot(this.room.world);
      if (!this.room.history.length || world.tick - this.room.history.at(-1)!.tick >= 5) {
        this.room.history.push({ tick: world.tick, time: world.simTime, metrics: world.metrics });
        if (this.room.history.length > 90) this.room.history.shift();
      }
      const elapsed = Date.now() - (this.room.startedAt ?? Date.now());
      if (world.tick >= MAX_SIM_TICKS || elapsed > 15 * 60_000) {
        this.room.speed = 0;
        this.room.settledTick = world.tick;
        this.room.message = "Run window ended.";
      }
      this.publish();
    } catch (error) {
      if (this.room.id === thisRun) {
        this.room.speed = 0;
        this.room.message = error instanceof Error ? error.message : "Simulation paused after a runtime error.";
        this.log("system", "Safe stop", this.room.message);
        this.publish();
      }
    } finally {
      this.tickBusy = false;
      this.kick();
    }
  }

  private applyEvent(event: WorldEvent) {
    this.log("world", event.type, event.message, event.roverId ?? event.role);
    if (event.commandId) {
      const scope = this.room.commands[event.commandId];
      if (scope?.stepId && scope.planHash === this.room.plan?.hash && (event.type === "command.completed" || event.type === "command.failed")) {
        const plan = this.room.plan;
        plan.steps[scope.stepId] = event.type === "command.completed" ? "completed" : "failed";
        delete this.room.leases[scope.stepId];
        if (event.type === "command.failed") {
          const step = plan.plan.steps.find((item) => item.id === scope.stepId);
          this.invalidatePlan(step?.onFailure === "safe_hold" ? "SAFE_HOLD" : "FAILED", event.message);
        }
      }
      if (event.type === "command.completed" || event.type === "command.failed") delete this.room.commands[event.commandId];
    }
    if (event.type === "incident") this.room.message = "Cooling anomaly detected. Localizing the fault.";
  }

  private invalidatePlan(phase: "SAFE_HOLD" | "FAILED" | "STALE" | "REVISION_REQUIRED", reason: string) {
    const artifact = this.room.plan;
    if (!artifact) return;
    if (artifact.approval) {
      revokePlan(this.room.world, artifact.hash);
      this.room.actions.push({ tick: snapshot(this.room.world).tick, type: "revoke", hash: artifact.hash });
    }
    artifact.phase = phase;
    artifact.reason = reason;
    this.room.leases = {};
    this.room.message = reason;
    this.log("factory", phase, reason);
  }

  private expireLeases() {
    const current = snapshot(this.room.world);
    const plan = this.room.plan;
    if (!plan || !["EXECUTING", "VERIFYING"].includes(plan.phase)) return;
    if (current.incident?.status === "recovered") return;
    if (plan.plan.limits.expiresAtSimTime <= current.simTime) {
      this.invalidatePlan("STALE", "Runbook approval exceeded its simulation-time deadline.");
      return;
    }
    const versions = this.room.world.authority?.versions;
    if (!versions || Object.entries(versions).some(([id, version]) => current.resourceVersions[id] !== version)) {
      this.invalidatePlan("STALE", "A new change invalidated the approved resource versions.");
      return;
    }
    for (const [stepId, lease] of Object.entries(this.room.leases)) {
      if (lease.expiresAt <= current.simTime && plan.steps[stepId] === "claimed") {
        delete this.room.leases[stepId];
        plan.steps[stepId] = "ready";
        this.room.toolRevision += 1;
        this.log("agent", "Lease expired", stepId, lease.role);
      }
    }
  }

  private issueEngineCommand(command: EngineCommand, scope: RoomState["commands"][string]): ToolResult {
    if (!this.room.speed) return deny("The city is paused. Retry after the operator resumes.");
    const receipt = acceptCommand(this.room.world, command);
    if (!receipt.accepted) return deny(receipt.reason ?? "Command rejected by the simulation.");
    if (!this.room.commands[command.commandId]) {
      this.room.commands[command.commandId] = scope;
      this.room.actions.push({ tick: snapshot(this.room.world).tick, type: "command", command });
    }
    this.log("agent", "Command accepted", command.op + " · " + command.targetId, command.roverId ?? command.role);
    return good(receipt);
  }

  private moveToFacility(unit: RoverId, targetId: string, commandId: string): ToolResult {
    if (!this.room.world.facilities.some((facility) => facility.id === targetId)) return deny("Unknown target facility.");
    return this.issueEngineCommand({
      commandId, simulationId: this.room.id, role: robotRoleOf(unit), roverId: unit, op: "move", targetId, authorization: { kind: "diagnostic" },
    }, { role: unit, planHash: null, stepId: null, op: "move" });
  }

  private diagnose(role: Role, commandId: string): ToolResult {
    const current = snapshot(this.room.world);
    const base = isRobot(role) ? robotRoleOf(role) : null;
    if (!isRobot(role) || (base !== "INSPECTOR" && base !== "THERMAL") || current.incident?.status !== "detected") return deny("No assigned field diagnosis is available.");
    if (Object.values(this.room.commands).some((command) => !command.planHash && command.op === "inspect")) return deny("Field diagnosis is in progress.");
    return this.issueEngineCommand({
      commandId, simulationId: this.room.id, role: base, roverId: role, op: "inspect", targetId: current.incident.targetId, authorization: { kind: "diagnostic" },
    }, { role, planHash: null, stepId: null, op: "inspect" });
  }

  private claim(unit: RoverId, stepId: string): ToolResult {
    const plan = this.room.plan;
    if (!plan || !this.room.speed) return deny("No executable runbook is available.");
    const current = snapshot(this.room.world);
    const base = robotRoleOf(unit);
    const step = availableSteps(plan, current, base).find((candidate) => candidate.id === stepId);
    const existing = this.room.leases[stepId];
    if (!step && !(existing && existing.role === unit && plan.steps[stepId] === "claimed")) return deny("Task is not available to your role.");
    if (existing) return good({ stepId, expiresAt: existing.expiresAt });
    const expiresAt = current.simTime + 18;
    this.room.leases[stepId] = { role: unit, expiresAt };
    plan.steps[stepId] = "claimed";
    this.log("agent", "Task claimed", stepId, unit);
    return good({ stepId, expiresAt });
  }

  private execute(unit: RoverId, stepId: string, commandId: string): ToolResult {
    const plan = this.room.plan;
    const lease = this.room.leases[stepId];
    const current = snapshot(this.room.world);
    if (!plan || lease?.role !== unit || lease.expiresAt <= current.simTime || plan.steps[stepId] !== "claimed") return deny("Claim the task before executing it.");
    const base = robotRoleOf(unit);
    try {
      const step = authorizeStep(plan, current, base, stepId);
      const result = this.issueEngineCommand({
        commandId, simulationId: this.room.id, role: base, roverId: unit, op: step.op, targetId: step.targetId,
        authorization: { kind: "approved", planHash: plan.hash, stepId },
      }, { role: unit, planHash: plan.hash, stepId, op: step.op });
      if (result.ok) plan.steps[stepId] = "running";
      return result;
    } catch (error) {
      return deny(error instanceof Error ? error.message : "Execution could not be authorized.");
    }
  }

  private runWorkflow() {
    const current = snapshot(this.room.world);
    const incident = current.incident;
    if (!incident) return;
    const artifact = this.room.plan;
    if (this.room.mode === "LIVE AI" && (incident.status === "detected" || incident.status === "diagnosed")) {
      this.seekDecision();
    }
    if (incident.status === "detected") {
      const diagnosing = Object.values(this.room.commands).some((command) => !command.planHash && command.op === "inspect");
      if (this.room.mode === "LIVE AI") {
        if (!diagnosing) {
          const key = incident.id + ":diagnose:" + this.room.toolRevision;
          this.enqueue("INSPECTOR", key, "A cooling anomaly requires field localization. Call diagnose to accept the safe inspection, then wait for the actual observation.");
          const inspector = this.getRole("INSPECTOR");
          if (!inspector.job && (inspector.status === "error" || (inspector.lastInputKey === key && inspector.attempts >= 2))) {
            this.enqueue("THERMAL", key, "Field diagnosis is still needed. Call diagnose if available.");
          }
        }
      } else if (!diagnosing) {
        this.diagnose("INSPECTOR", "rules-" + incident.id + "-diagnosis");
      }
    }
    if (incident.status === "recovered" && artifact && ["EXECUTING", "VERIFYING", "RECOVERED"].includes(artifact.phase)) {
      if (!Object.values(artifact.steps).every((status) => status === "completed")) return;
      const stationGrace = this.room.world.roleStations ? STATION_GRACE_TICKS : 0;
      if (artifact.phase !== "RECOVERED") {
        artifact.phase = "RECOVERED";
        this.room.settledTick = current.tick + 50 + stationGrace;
        this.room.message = "Service recovered. Observing the restored supply.";
        this.log("factory", "Recovered", "The engine confirmed safe, stable service for the incident cohort.");
      }
      const deadline = this.room.settledTick;
      if (deadline !== null && current.tick >= deadline - stationGrace) {
        const parked = !stationGrace || current.rovers.every((rover) => rover.state === "at station");
        if (parked || current.tick >= deadline) this.archiveRun();
      }
      return;
    }
    if (incident.status !== "diagnosed") return;
    if (!artifact || ["REVISION_REQUIRED", "STALE", "FAILED"].includes(artifact.phase)) {
      if (this.factoryBusy) return;
      if ((artifact?.plan.version ?? 0) >= 3) {
        this.invalidatePlan("SAFE_HOLD", "The three-version review limit was reached.");
        return;
      }
      if (this.room.mode === "RULES") {
        const draft = builtInDraft(current);
        const fixture = !artifact;
        if (fixture) {
          draft.steps[0].dependsOn.push(draft.steps[0].id);
          this.log("factory", "RULES test fixture", "Checking that a self-dependent step is rejected.");
        }
        this.runBackgroundValidation(draft, fixture);
      } else if (this.room.evidence) {
        this.enqueue("PLANNER", incident.id + ":plan:" + ((artifact?.plan.version ?? 0) + 1), "Field evidence is ready. Read context, generate a typed DAG and submit it for isolated testing. Send only a passing tested hash for independent review.");
      }
      return;
    }
    if (artifact.phase === "TESTED" && this.room.mode === "LIVE AI") {
      this.enqueue("PLANNER", artifact.hash + ":submit", "Your draft passed the isolated tests. Read the report and use submit_for_review with that exact plan hash.");
    } else if (artifact.phase === "IN_REVIEW") {
      if (this.room.mode === "LIVE AI") {
        this.enqueue("REVIEWER", reviewInputKey(artifact), `Independently review tested version ${artifact.plan.version}. Read context, then approve or request changes with the returned reviewVersion and your reason.`);
      } else if (!this.factoryBusy) {
        this.factoryBusy = true;
        const id = this.room.id;
        this.ctx.waitUntil(this.approve("rules:reviewer", "Deterministic review of baseline, delayed cargo, and closed-road assertions.")
          .then((result) => {
            if (this.room.id !== id) return;
            if (!result.ok) this.invalidatePlan("REVISION_REQUIRED", result.error ?? "Rules review failed.");
            this.publish();
          }).finally(() => {
            if (this.room.id === id) this.factoryBusy = false;
          }));
      }
    } else if (artifact.phase === "APPROVED" && !this.factoryBusy) {
      this.beginExecution();
    } else if (artifact.phase === "EXECUTING") {
      if (Object.values(artifact.steps).every((status) => status === "completed")) {
        artifact.phase = "VERIFYING";
        this.log("factory", "Verifying", "Monitoring the recovery threshold and essential loads.");
        return;
      }
      for (const role of ROBOTS) {
        if (Object.values(this.room.commands).some((command) => command.role === role && command.planHash !== null)) continue;
        const eligible = availableSteps(artifact, current, role);
        for (const step of eligible) artifact.steps[step.id] = "ready";
        const claimed = Object.entries(this.room.leases).find(([, lease]) => lease.role === role)?.[0];
        if (!eligible.length && !claimed) continue;
        if (this.room.mode === "LIVE AI") {
          const offered = eligible.map((step) => ({ id: step.id, op: step.op, targetId: step.targetId }));
          this.enqueue(role, artifact.hash + ":work:" + this.room.toolRevision + ":" + offered.map((step) => step.id).join(",") + (claimed ?? ""),
            "Approved tasks for your role: " + JSON.stringify(offered) + (claimed ? ". Existing lease: " + claimed : "") + ". Claim one eligible task and call execute_step. Wait for the completion event.");
        } else {
          const step = claimed ?? eligible[0].id;
          const claim = this.claim(role, step);
          if (!claim.ok) return;
          const result = this.execute(role, step, "rules-" + artifact.hash.slice(0, 16) + "-" + step);
          if (!result.ok) this.invalidatePlan("FAILED", result.error ?? "Rules execution failed.");
        }
      }
    }
  }

  private runFleetPatrol() {
    if (!this.room.speed || this.room.mode === "REPLAY") return;
    const current = snapshot(this.room.world);
    if (current.incident?.status === "recovered" || this.room.plan?.phase === "VERIFYING") return;
    const units: readonly RoverId[] = current.incident ? SUPPORT_ROBOTS : ALL_ROBOTS;
    for (let index = 0; index < units.length; index += 1) {
      const unit = units[index];
      const simRover = this.room.world.rovers[unit];
      if (simRover.task) continue;
      const record = this.getRole(unit);
      const due = record.nextPatrolTick ?? (3 + index * 2);
      if (current.tick < due) continue;
      const candidates = PATROL_FACILITIES[robotRoleOf(unit)];
      if (this.room.mode === "LIVE AI") {
        if (!this.env.OPENAI_API_KEY || record.job || (!record.providerId && record.failures > 0)) continue;
        record.nextPatrolTick = current.tick + 55 + (index % 5) * 10;
        const round = Math.floor(current.tick / 40);
        this.enqueue(
          unit,
          `patrol:${unit}:${round}`,
          `Routine campus patrol for ${unit} (${robotRoleOf(unit)}). Read context, pick a facility from ${candidates.join(", ")} (avoiding your current location), and call move_to_facility to patrol or stage there.`,
        );
      } else {
        const pick = candidates[(Math.floor(current.tick / 45) + index) % candidates.length];
        const result = this.moveToFacility(unit, pick, `rules-patrol-${unit}-${current.tick}`);
        record.nextPatrolTick = current.tick + (result.ok ? 55 + (index % 5) * 10 : 15);
      }
    }
  }

  private beginExecution() {
    const state = this.room;
    const artifact = state.plan;
    if (!artifact || !state.speed) return;
    this.factoryBusy = true;
    this.ctx.waitUntil((async () => {
      try {
        // Preflight the exact approval before amending any live command authority.
        // Activation is repeated on the current state so elapsed ticks cannot be overwritten.
        const run = await activatePlan(state.world, artifact, () => this.room === state && state.plan === artifact && state.speed !== 0);
        if (run === false || this.room !== state || state.plan !== artifact) return;
        state.actions.push({ tick: snapshot(state.world).tick, type: "activate", artifact: structuredClone(artifact) });
        artifact.phase = "EXECUTING";
        this.log("factory", "Executing", "The tested, approved hash was loaded into the command engine.");
        this.publish();
      } catch (error) {
        if (this.room === state && state.plan === artifact && state.speed) {
          this.invalidatePlan("STALE", error instanceof Error ? error.message : "Activation conditions changed.");
          this.publish();
        }
      } finally {
        if (this.room === state) this.factoryBusy = false;
      }
    })());
  }

  private runBackgroundValidation(draft: Draft, fixture: boolean) {
    const state = this.room;
    this.factoryBusy = true;
    this.ctx.waitUntil(this.validateDraft(draft, fixture ? "rules:fixture" : "rules:planner").then(() => {
      if (this.room === state && state.plan?.phase === "TESTED") {
        state.plan.phase = "IN_REVIEW";
        this.log("factory", "Under review", "Deterministic review requested.");
        this.publish();
      }
    }).catch((error) => {
      if (this.room === state) {
        this.invalidatePlan("SAFE_HOLD", error instanceof Error ? error.message : "Rules validation could not run.");
        this.publish();
      }
    }).finally(() => {
      if (this.room === state) this.factoryBusy = false;
    }));
  }

  private async validateDraft(draft: Draft, author: string, signal?: AbortSignal): Promise<ToolResult> {
    const state = this.room;
    const prior = state.plan;
    if (state.validationPending || (prior && !["DRAFT", "REVISION_REQUIRED", "STALE", "FAILED"].includes(prior.phase))) return deny("There is already an active artifact.");
    const version = (prior?.plan.version ?? 0) + 1;
    if (version > 3) return deny("The incident review limit was reached.");
    const world = structuredClone(state.world);
    const current = snapshot(world);
    const plan = assemblePlan(draft, current, version);
    const hash = await hashCanonical(plan);
    if (signal?.aborted) return deny("The planner turn expired.");
    if (this.room !== state || state.plan !== prior || state.validationPending) return deny("The active incident changed.");
    if (prior) state.previousPlans.push({ version: prior.plan.version, phase: prior.phase, hash: prior.hash, steps: prior.plan.steps, reason: prior.reason });
    const artifact: RoomState["plan"] = {
      plan, hash, phase: "VALIDATING", author, report: null, reportHash: null, approval: null,
      steps: Object.fromEntries(plan.steps.map((step) => [step.id, "pending"])), reason: null,
    };
    state.plan = artifact;
    state.validationPending = true;
    this.log("factory", "Validating", "Isolated baseline and perturbation tests for v" + version);
    this.publish();
    try {
      const errors = validatePlan(plan, current);
      if (errors.length) throw new Error(errors.join(" "));
      const validation = await this.env.VALIDATOR.fetch("https://validator/test", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ plan, planHash: hash, world }),
        signal,
      });
      if (!validation.ok) throw new Error("Isolated validator returned HTTP " + validation.status + ".");
      const report = await validation.json<TestReport>();
      if (report.planHash !== hash) throw new Error("Validation returned a different plan hash.");
      const reportHash = await hashCanonical(report);
      signal?.throwIfAborted();
      if (this.room !== state || state.plan !== artifact) return deny("The simulation changed during validation.");
      artifact.report = report;
      artifact.reportHash = reportHash;
      artifact.phase = report.passed ? "TESTED" : "REVISION_REQUIRED";
      artifact.reason = report.passed ? null : "Baseline recovery or perturbation safety checks failed.";
      this.log("factory", artifact.phase, "Isolated report " + reportHash.slice(0, 12));
      return good({ hash, reportHash, report });
    } catch (error) {
      if (this.room === state && state.plan === artifact) {
        const reason = error instanceof Error ? error.message : "Validation failed.";
        this.invalidatePlan("REVISION_REQUIRED", author === "rules:fixture" ? "RULES test fixture: " + reason : reason);
      }
      return deny(artifact.reason ?? "Validation failed.");
    } finally {
      if (this.room === state && state.plan === artifact) {
        state.validationPending = false;
        this.publish();
      }
    }
  }

  private async approve(reviewer: string, reason: string, signal?: AbortSignal): Promise<ToolResult> {
    const state = this.room;
    const artifact = state.plan;
    if (!artifact || artifact.phase !== "IN_REVIEW") return deny("No plan is under review.");
    try {
      const approval = await issueApproval(artifact, reviewer, reason, () => snapshot(state.world), new Date());
      if (signal?.aborted) return deny("The review turn expired.");
      if (this.room !== state || state.plan !== artifact || artifact.phase !== "IN_REVIEW") return deny("The active artifact changed.");
      artifact.approval = approval;
      artifact.phase = "APPROVED";
      this.log("factory", "Approved", reason, "REVIEWER");
      return good({ planHash: approval.planHash, reportHash: approval.reportHash });
    } catch (error) {
      return deny(error instanceof Error ? error.message : "Approval validation failed.");
    }
  }

  private getRole(role: Role): AgentState {
    const record = this.room.roles.find((entry) => entry.role === role);
    if (!record) throw new Error("Unknown agent role.");
    return record;
  }

  private enqueue(role: Role, key: string, input: string) {
    const record = this.getRole(role);
    if (record.job || (!record.providerId && record.failures > 0)) return;
    const attempts = record.lastInputKey === key ? record.attempts ?? 0 : 0;
    if (attempts >= 2) return;
    record.lastInputKey = key;
    record.attempts = attempts + 1;
    record.failures = 0;
    record.job = {
      id: crypto.randomUUID(), simulationId: this.room.id, role, input, sessionId: record.providerId, phase: "queued",
      kind: record.providerId ? "input" : "create",
    };
    record.status = "queued";
    record.detail = "Waiting for a turn slot.";
  }

  private launchJobs() {
    if (this.room.mode !== "LIVE AI" || !this.room.speed || !this.env.OPENAI_API_KEY) return;
    const state = this.room;
    const limit = Math.max(1, Math.min(12, Number(this.env.AI_MAX_CONCURRENT) || 8));
    for (const record of state.roles) {
      const job = record.job;
      if (this.activeJobs.size >= limit) break;
      if (!job || this.activeJobs.has(job.id)) continue;
      if (state.ai.costUsd !== null && state.ai.costUsd >= aiBudget(this.env)) {
        this.room.message = "OpenAI simulation budget exhausted.";
        return;
      }
      this.activeJobs.add(job.id);
      record.job = { ...job, phase: "sending" };
      record.status = "working";
      record.detail = "Waiting for a Managed Agents response.";
      state.ai.calls += 1;
      this.publish();
      const started = Date.now();
      this.ctx.waitUntil(runProviderTurn(this.env, job, {
        isCurrent: () => this.room === state && record.job?.id === job.id,
        saveSession: (id) => {
          if (this.room !== state || record.job?.id !== job.id) return;
          record.providerId = id;
          record.session = id;
          record.job = { ...record.job, sessionId: id };
          this.log("agent", "Session connected", "Dedicated Managed Agents session is active.", record.role);
          this.publish();
        },
        saveSubmission: (previousTurnId) => {
          if (this.room !== state || record.job?.id !== job.id) return;
          record.job = { ...record.job, previousTurnId };
          this.publish();
        },
        dispatch: (action, signal) => this.dispatch(job, action, signal),
      }).then((usage) => {
        if (this.room !== state || record.job?.id !== job.id) return;
        this.accumulate(usage, Date.now() - started);
        record.status = "idle";
        record.detail = "Turn complete. Awaiting a city event.";
        record.job = null;
        state.ai.detail = state.roles.filter((agent) => agent.providerId).length + " of " + ROLES.length + " sessions connected.";
        this.publish();
      }).catch((error) => {
        if (this.room !== state || record.job?.id !== job.id) return;
        const detail = providerError(error);
        record.failures += 1;
        record.status = "error";
        record.detail = detail;
        if (!record.providerId && record.failures === 1 && isProviderTransportError(error)) {
          // Keep the original request ID for one read-only provider reconciliation.
          record.status = "queued";
        } else {
          record.job = null;
        }
        state.ai.errors += 1;
        state.ai.detail = detail;
        this.log("agent", "Turn interrupted", detail, record.role);
        this.publish();
      }).finally(() => {
        this.activeJobs.delete(job.id);
        this.kick();
      }));
    }
  }

  private async dispatch(job: ProviderJob, action: PendingAction, signal: AbortSignal): Promise<ToolResult> {
    const state = this.room;
    const role = this.getRole(job.role);
    const key = action.sessionId + ":" + action.turnId + ":" + action.callId;
    if (signal.aborted || state.id !== job.simulationId || role.providerId !== action.sessionId || role.job?.id !== job.id) return deny("The agent turn is stale.");
    const prior = state.toolResults[key];
    if (prior) return prior;
    const name = action.name as ToolName;
    if (!toolsFor(job.role).includes(name)) return deny("This role cannot call that tool.");
    let args: unknown = action.arguments;
    if (typeof args === "string") {
      try { args = JSON.parse(args); } catch { return deny("Invalid JSON arguments."); }
    }
    const result = await this.applyTool(name, args, job.role, action.sessionId, action.callId, signal);
    if (this.room === state && role.job?.id === job.id) {
      state.toolResults[key] = result;
      this.publish();
    }
    return result;
  }

  private async applyTool(name: ToolName, args: unknown, role: Role, session: string, callId: string, signal: AbortSignal): Promise<ToolResult> {
    const artifact = this.room.plan;
    if (name === "read_context") {
      const parsed = toolSchemas.read_context.safeParse(args);
      if (!parsed.success) return deny("read_context takes no arguments.");
      const current = snapshot(this.room.world);
      return good({
        tick: current.tick, incident: current.incident, evidence: this.room.evidence, inventory: current.inventory,
        rover: isRobot(role) ? current.rovers.find((entry) => entry.id === role) ?? null : null,
        facilities: current.facilities.map(({ id, kind }) => ({ id, kind })),
        operations: operationScopes(current),
        resumePrecondition: { field: "maxKelvin", op: "lte", value: THERMAL_RESUME_K },
        review: role === "REVIEWER" && artifact?.phase === "IN_REVIEW" && artifact.reportHash
          ? { reviewVersion: artifact.plan.version, planHash: artifact.hash, reportHash: artifact.reportHash } : null,
        artifact,
        ready: artifact && isRobot(role) ? availableSteps(artifact, current, robotRoleOf(role)) : [],
      });
    }
    if (name === "submit_draft") {
      const parsed = toolSchemas.submit_draft.safeParse(args);
      return parsed.success ? this.validateDraft(parsed.data, session, signal) : deny("The draft does not match the finite step schema.");
    }
    if (name === "submit_for_review") {
      const parsed = toolSchemas.submit_for_review.safeParse(args);
      if (!parsed.success || !artifact || artifact.hash !== parsed.data.planHash || artifact.phase !== "TESTED" || artifact.author !== session) return deny("Only the author can submit the passing hash.");
      artifact.phase = "IN_REVIEW";
      this.log("factory", "Under review", "The Planner submitted the tested runbook.", role);
      return good({ planHash: artifact.hash, reportHash: artifact.reportHash });
    }
    if (name === "approve_plan") {
      const parsed = toolSchemas.approve_plan.safeParse(args);
      if (!parsed.success) return deny("Pass the reviewVersion from read_context and an approval reason of 3 to 2000 characters.");
      if (!matchesReviewSelection(artifact, this.getRole(role).lastInputKey, parsed.data, true)) {
        return deny("The approval selector does not match the tested artifact assigned to this turn. Read the current review context.");
      }
      return this.approve(session, parsed.data.reason, signal);
    }
    if (name === "request_changes") {
      const parsed = toolSchemas.request_changes.safeParse(args);
      if (!parsed.success) return deny("Pass the reviewVersion from read_context and the defect that requires a new plan.");
      if (!artifact || !matchesReviewSelection(artifact, this.getRole(role).lastInputKey, parsed.data, false)) return deny("There is no matching artifact under review.");
      this.invalidatePlan("REVISION_REQUIRED", parsed.data.reason);
      return good({ planHash: artifact.hash });
    }
    if (name === "move_to_facility" && isRobot(role)) {
      const parsed = toolSchemas.move_to_facility.safeParse(args);
      return parsed.success ? this.moveToFacility(role, parsed.data.targetId, callId) : deny("A target facility ID is required.");
    }
    if (name === "diagnose" && toolSchemas.diagnose.safeParse(args).success) return this.diagnose(role, callId);
    if (name === "claim_task" && isRobot(role)) {
      const parsed = toolSchemas.claim_task.safeParse(args);
      return parsed.success ? this.claim(role, parsed.data.stepId) : deny("A step ID is required.");
    }
    if (name === "execute_step" && isRobot(role)) {
      const parsed = toolSchemas.execute_step.safeParse(args);
      return parsed.success ? this.execute(role, parsed.data.stepId, callId) : deny("A step ID is required.");
    }
    if (name === "report_blocker") {
      const parsed = toolSchemas.report_blocker.safeParse(args);
      if (!parsed.success) return deny("A blocker reason is required.");
      this.getRole(role).detail = parsed.data.reason;
      this.log("agent", "Blocked", parsed.data.reason, role);
      return good({ acknowledged: true });
    }
    return deny("The tool call does not match its schema.");
  }

  private seekDecision() {
    const state = this.room;
    const current = snapshot(state.world);
    const incident = current.incident;
    if (!incident || this.decisionBusy || state.decisionRequestedFor === incident.id) return;
    state.decisionRequestedFor = incident.id;
    this.decisionBusy = true;
    const started = Date.now();
    state.ai.calls += 1;
    this.ctx.waitUntil(runDecision(this.env, current).then(({ evidence, usage }) => {
      if (this.room !== state) return;
      state.evidence = evidence;
      this.accumulate(usage, Date.now() - started);
      this.log("decision", "Decision evidence", evidence.category + " · " + evidence.status);
      this.publish();
    }).catch((error) => {
      if (this.room !== state) return;
      const reason = providerError(error);
      state.evidence = {
        incidentId: incident.id, observationTick: current.tick, category: "unknown", status: "error",
        inspectionProbability: null, priorityScore: null, confidence: null, reason,
      };
      state.ai.errors += 1;
      state.ai.detail = reason;
      this.log("decision", "Decisions API unavailable", reason);
      this.publish();
    }).finally(() => { if (this.room === state) this.decisionBusy = false; }));
  }

  private accumulate(usage: Usage | null, latency: number) {
    const stats = this.room.ai;
    stats.lastLatencyMs = latency;
    if (!usage) return;
    stats.inputTokens = (stats.inputTokens ?? 0) + usage.input;
    stats.outputTokens = (stats.outputTokens ?? 0) + usage.output;
    if (usage.costUsd !== null) stats.costUsd = (stats.costUsd ?? 0) + usage.costUsd;
  }

  private archiveRun() {
    const current = snapshot(this.room.world);
    const baseline = createWorld(current.seed, this.room.id, this.room.world.roleStations);
    advanceWorld(baseline, current.tick);
    const metrics = snapshot(baseline).metrics;
    this.room.comparison = {
      outageSeconds: metrics.outageSeconds - current.metrics.outageSeconds,
      unservedHours: metrics.unservedHours - current.metrics.unservedHours,
      repairCostUsd: current.metrics.partsCost - metrics.partsCost,
      revenueDeltaUsd: current.metrics.revenue - metrics.revenue,
    };
    this.room.speed = 0;
    this.room.settledTick = current.tick;
    this.room.message = "Recovery evidence saved. Replay is available.";
    this.recording = {
      simulationId: this.room.id, seed: current.seed, roleStations: this.room.world.roleStations, ticks: current.tick, actions: this.room.actions,
      plan: this.room.plan, previousPlans: this.room.previousPlans, evidence: this.room.evidence,
      trace: this.room.trace, comparison: this.room.comparison, finalWorld: current,
    };
    this.save("recording", this.recording);
  }

  private async advanceReplay(count: number) {
    const recording = this.recording;
    const state = this.room;
    if (!recording) throw new Error("Replay data is unavailable.");
    for (let i = 0; i < count; i += 1) {
      const current = snapshot(state.world).tick;
      if (current >= recording.ticks) {
        const finalWorld = snapshot(state.world);
        if (await hashCanonical(finalWorld) !== await hashCanonical(recording.finalWorld)) throw new Error("Replay diverged from the recorded world.");
        if (this.room !== state) return;
        state.plan = recording.plan;
        state.previousPlans = recording.previousPlans;
        state.comparison = recording.comparison;
        state.speed = 0;
        state.settledTick = current;
        state.message = "Replay matched the recorded physical and financial state.";
        return;
      }
      let action = recording.actions[state.replayIndex];
      while (action?.tick === current) {
        if (action.type === "activate") {
          await activatePlan(state.world, structuredClone(action.artifact), () => this.room === state && state.speed !== 0);
          if (this.room !== state || !state.speed) return;
          state.plan = structuredClone(action.artifact);
          state.plan.phase = "EXECUTING";
        } else if (action.type === "command") {
          if (!acceptCommand(state.world, action.command).accepted) throw new Error("A recorded command was rejected during replay.");
        } else {
          revokePlan(state.world, action.hash);
        }
        state.replayIndex += 1;
        action = recording.actions[state.replayIndex];
      }
      advanceWorld(state.world);
    }
  }
}
