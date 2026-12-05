import {
  DEFAULT_SEED, ROLES, type AiStats, type Comparison, type DecisionEvidence, type EngineCommand, type EngineOperation,
  type Frame, type HistoryPoint, type Mode, type PlanArtifact, type Role, type RoleStatus, type TraceEntry,
} from "../../../packages/contracts/src/index.ts";
import { createWorld, snapshot, type WorldState } from "../../../packages/sim/src/index.ts";
import type { ProviderJob, ToolResult } from "./openai.ts";

export type ReplayAction =
  | { tick: number; type: "activate"; artifact: PlanArtifact }
  | { tick: number; type: "command"; command: EngineCommand }
  | { tick: number; type: "revoke"; hash: string };
export interface Recording {
  simulationId: string;
  seed: number;
  roleStations?: true;
  ticks: number;
  actions: ReplayAction[];
  plan: PlanArtifact | null;
  previousPlans: Frame["previousPlans"];
  evidence: DecisionEvidence | null;
  trace: TraceEntry[];
  comparison: Comparison | null;
  finalWorld: Frame["world"];
}
export interface AgentState extends RoleStatus {
  providerId: string | null;
  job: ProviderJob | null;
  lastInputKey: string | null;
  attempts: number;
  failures: number;
  nextPatrolTick?: number;
}
export interface CommandScope {
  role: Role;
  planHash: string | null;
  stepId: string | null;
  op?: EngineOperation;
}
export interface RoomState {
  id: string;
  mode: Mode;
  speed: 0 | 1 | 2;
  startedAt: number | null;
  seq: number;
  world: WorldState;
  roles: AgentState[];
  plan: PlanArtifact | null;
  previousPlans: Frame["previousPlans"];
  ai: AiStats;
  evidence: DecisionEvidence | null;
  decisionRequestedFor: string | null;
  trace: TraceEntry[];
  history: HistoryPoint[];
  comparison: Comparison | null;
  message: string | null;
  leases: Record<string, { role: Role; expiresAt: number }>;
  commands: Record<string, CommandScope>;
  toolResults: Record<string, ToolResult>;
  actions: ReplayAction[];
  replayIndex: number;
  settledTick: number | null;
  validationPending: boolean;
  toolRevision: number;
}

export function reviewInputKey(artifact: PlanArtifact): string {
  return `${artifact.hash}:${artifact.reportHash}:review`;
}

export function matchesReviewSelection(artifact: PlanArtifact | null, key: string | null, selection: {
  reviewVersion?: number;
  planHash?: string;
  reportHash?: string;
}, requireReportHash: boolean): boolean {
  if (!artifact?.reportHash || artifact.phase !== "IN_REVIEW") return false;
  if (selection.planHash !== undefined && selection.planHash !== artifact.hash) return false;
  if (selection.reportHash !== undefined && selection.reportHash !== artifact.reportHash) return false;
  if (selection.reviewVersion !== undefined) {
    return selection.reviewVersion === artifact.plan.version && key === reviewInputKey(artifact);
  }
  const reviewing = key === reviewInputKey(artifact) || key === `${artifact.hash}:review`;
  return reviewing && selection.planHash === artifact.hash && (!requireReportHash || selection.reportHash === artifact.reportHash);
}

export function createState(mode: Mode, seed = DEFAULT_SEED, seq = 0): RoomState {
  const id = crypto.randomUUID();
  return {
    id, mode, speed: 0, startedAt: null, seq, world: createWorld(seed, id, true),
    roles: ROLES.map((role) => ({
      role, session: null, status: "idle", detail: "Awaiting an operational event.",
      providerId: null, job: null, lastInputKey: null, attempts: 0, failures: 0,
    })),
    plan: null, previousPlans: [],
    evidence: null, decisionRequestedFor: null,
    ai: { calls: 0, errors: 0, inputTokens: null, outputTokens: null, costUsd: null, lastLatencyMs: null, ready: false, detail: "Ready to initialize." },
    trace: [], history: [], comparison: null, message: null, leases: {}, commands: {},
    toolResults: {}, actions: [], replayIndex: 0, settledTick: null, validationPending: false, toolRevision: 0,
  };
}

export function projectFrame(room: RoomState, recording: Recording | null): Frame {
  const world = snapshot(room.world);
  world.simulationId = room.id;
  return {
    schemaVersion: 1, seq: room.seq, mode: room.mode, speed: room.speed, world,
    plan: room.plan, previousPlans: room.previousPlans, evidence: room.evidence,
    roles: room.roles.map(({ role, session, status, detail }) => ({ role, session, status, detail })),
    ai: room.ai, trace: room.mode === "REPLAY" && recording
      ? recording.trace.filter((entry) => entry.tick <= world.tick).slice(-40) : room.trace.slice(-40),
    history: room.history, comparison: room.comparison, replayAvailable: !!recording, message: room.message,
  };
}
