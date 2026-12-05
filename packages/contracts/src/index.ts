import { z } from "zod";

export const ROBOTS = ["GRID", "THERMAL", "CARGO", "INSPECTOR"] as const;
export const SUPPORT_ROBOTS = [
  "GRID-2", "GRID-3", "GRID-4", "GRID-5",
  "THERMAL-2", "THERMAL-3", "THERMAL-4", "THERMAL-5",
  "CARGO-2", "CARGO-3", "CARGO-4", "CARGO-5",
  "INSPECTOR-2", "INSPECTOR-3", "INSPECTOR-4", "INSPECTOR-5",
] as const;
export const ALL_ROBOTS = [...ROBOTS, ...SUPPORT_ROBOTS] as const;
export type RobotRole = (typeof ROBOTS)[number];
export type RoverId = (typeof ALL_ROBOTS)[number];
export const ROLES = ["PLANNER", "REVIEWER", ...ALL_ROBOTS] as const;
/** Rovers that hop across the regolith on thrusters instead of driving on roads. */
export const HOPPERS: ReadonlySet<RobotRole> = new Set<RobotRole>(["INSPECTOR"]);
export type Role = (typeof ROLES)[number];
export function robotRoleOf(id: RoverId | RobotRole): RobotRole {
  const dash = id.indexOf("-");
  return (dash === -1 ? id : id.slice(0, dash)) as RobotRole;
}
export const MODES = ["LIVE AI", "RULES", "REPLAY"] as const;
export type Mode = (typeof MODES)[number];
export const TICK_SECONDS = 0.2;

export interface Cell { x: number; z: number }
export type FacilityKind = "compute" | "solar" | "battery" | "radiator" | "pump" | "switchboard" | "warehouse" | "relay" | "habitat";
export interface Facility extends Cell {
  id: string;
  label: string;
  kind: FacilityKind;
  health: number;
  kelvin: number | null;
  watts: number;
  status: string;
}
export interface Rover extends Cell {
  id: RoverId;
  role: RobotRole;
  station?: Cell;
  battery: number;
  cargo: number;
  state: string;
  targetId: string | null;
  progress: number;
  taskId: string | null;
}
export type NetworkKind = "power" | "cooling" | "communications";
export interface NetworkEdge { from: string; to: string; kind: NetworkKind; active: boolean }
export interface Metrics {
  customerCount: number;
  activeCustomers: number;
  demand: number;
  served: number;
  billableHours: number;
  unservedHours: number;
  revenue: number;
  partsCost: number;
  operatingCost: number;
  cash: number;
  serviceCredits: number;
  outageSeconds: number;
  solarWatts: number;
  demandWatts: number;
  batteryJoules: number;
  maxKelvin: number;
  protectedLoad: boolean;
  hourlyPriceUsd: number;
  capacity: number;
}
export interface Incident {
  id: string;
  targetId: string;
  detectedTick: number;
  status: "detected" | "diagnosed" | "recovered" | "queued";
  baselineDemand: number;
  contractIds: string[];
  observations: string[];
}
export type MissionCategory = "robotics" | "navigation" | "science" | "life-support" | "relay" | "isru";
export interface MissionContract {
  id: string;
  mission: string;
  category: MissionCategory;
  earthConstraint: string;
  demandUnits: number;
  servedUnits: number;
  active: boolean;
}
export interface WorldSnapshot {
  simulationId: string;
  seed: number;
  tick: number;
  simTime: number;
  gridSize: number;
  cellMeters: number;
  sunVisibility: number;
  facilities: Facility[];
  roads: Cell[];
  network: NetworkEdge[];
  rovers: Rover[];
  metrics: Metrics;
  contracts?: MissionContract[];
  incident: Incident | null;
  queuedIncidents: number;
  resourceVersions: Record<string, number>;
  inventory: number;
  hazardMultiplier: number;
}
export interface WorldEvent {
  tick: number;
  type: "incident" | "observation" | "command.completed" | "command.failed" | "protection" | "recovered" | "queued";
  message: string;
  commandId?: string;
  targetId?: string;
  role?: RobotRole;
  roverId?: RoverId;
}

export const OPS = ["isolate", "reroute", "pickup", "deliver", "repair", "test_power", "inspect", "resume_service"] as const;
export type Operation = (typeof OPS)[number];
export type EngineOperation = Operation | "move";
export interface EngineCommand {
  commandId: string;
  simulationId: string;
  role: RobotRole;
  roverId?: RoverId;
  op: EngineOperation;
  targetId: string;
  authorization: { kind: "diagnostic" } | { kind: "approved"; planHash: string; stepId: string };
}
export interface CommandReceipt { commandId: string; accepted: boolean; reason?: string }

const identifier = z.string().min(1).max(96).regex(/^[\w.-]+$/);
export const predicateSchema = z.strictObject({
  field: z.enum(["inventory", "batteryJoules", "maxKelvin", "protectedLoad"]),
  op: z.enum(["eq", "gte", "lte"]),
  value: z.union([z.number().finite(), z.boolean()]),
});
export const stepSchema = z.strictObject({
  id: identifier,
  role: z.enum(ROBOTS),
  op: z.enum(OPS),
  targetId: identifier,
  dependsOn: z.array(identifier).max(16),
  params: z.strictObject({}),
  preconditions: z.array(predicateSchema).max(8),
  onFailure: z.enum(["stop_and_replan", "safe_hold"]),
});
export const draftSchema = z.strictObject({ steps: z.array(stepSchema).min(1).max(16) });
export const planSchema = z.strictObject({
  schemaVersion: z.literal(1),
  simulationId: identifier,
  incidentId: identifier,
  version: z.number().int().positive(),
  basedOnTick: z.number().int().nonnegative(),
  resourceVersions: z.record(identifier, z.number().int().nonnegative()),
  goal: z.strictObject({
    contractIds: z.array(identifier).min(1).max(32),
    baselineDemand: z.number().positive(),
    serviceFraction: z.number().min(0.85).max(1),
    stableForSeconds: z.number().min(5).max(30),
  }),
  limits: z.strictObject({ maxPartsCostUsd: z.number().nonnegative(), expiresAtSimTime: z.number().positive() }),
  steps: draftSchema.shape.steps,
});
export type RecoveryStep = z.infer<typeof stepSchema>;
export type RecoveryPlan = z.infer<typeof planSchema>;
export type Draft = z.infer<typeof draftSchema>;
export const PLAN_PHASES = ["DRAFT", "VALIDATING", "TESTED", "IN_REVIEW", "APPROVED", "EXECUTING", "VERIFYING", "RECOVERED", "REVISION_REQUIRED", "STALE", "SAFE_HOLD", "FAILED"] as const;
export type PlanPhase = (typeof PLAN_PHASES)[number];
export interface TestReport {
  planHash: string;
  snapshotHash: string;
  engineVersion: string;
  passed: boolean;
  scenarios: { name: string; safe: boolean; recovered: boolean; simSeconds: number; costUsd: number; assertions: string[] }[];
}
export interface Approval {
  planHash: string;
  reportHash: string;
  author: string;
  reviewer: string;
  approvedAt: string;
  reason: string;
}
export type StepStatus = "pending" | "ready" | "claimed" | "running" | "completed" | "blocked" | "failed";
export interface PlanArtifact {
  plan: RecoveryPlan;
  hash: string;
  phase: PlanPhase;
  author: string;
  report: TestReport | null;
  reportHash: string | null;
  approval: Approval | null;
  steps: Record<string, StepStatus>;
  reason: string | null;
}
export interface DecisionEvidence {
  incidentId: string;
  observationTick: number;
  category: "thermal" | "power" | "mechanical" | "unknown";
  inspectionProbability: number | null;
  priorityScore: number | null;
  confidence: number | null;
  requestId?: string;
  status: "evaluated" | "uncertain" | "error";
  reason?: string;
}
export interface RoleStatus {
  role: Role;
  session: string | null;
  status: "idle" | "queued" | "working" | "waiting" | "error";
  detail: string;
}
export interface AiStats {
  calls: number;
  errors: number;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  lastLatencyMs: number | null;
  ready: boolean;
  detail: string;
}
export interface TraceEntry {
  id: number;
  tick: number;
  kind: "world" | "factory" | "agent" | "decision" | "system";
  label: string;
  detail: string;
  role?: Role;
}
export interface HistoryPoint { tick: number; time: number; metrics: Metrics }
export interface Comparison {
  outageSeconds: number;
  unservedHours: number;
  repairCostUsd: number;
  revenueDeltaUsd: number;
}
export interface Frame {
  schemaVersion: 1;
  seq: number;
  mode: Mode;
  speed: 0 | 1 | 2;
  world: WorldSnapshot;
  plan: PlanArtifact | null;
  previousPlans: { version: number; hash: string; phase: PlanPhase; steps: RecoveryStep[]; reason: string | null }[];
  evidence: DecisionEvidence | null;
  roles: RoleStatus[];
  ai: AiStats;
  trace: TraceEntry[];
  history: HistoryPoint[];
  comparison: Comparison | null;
  replayAvailable: boolean;
  message: string | null;
}
export interface Bootstrap { frame: Frame; operator: boolean }
export interface StreamTicket { url: string; token: string; expiresAt: number }
export const controlSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("start"), mode: z.enum(MODES), seed: z.number().int().min(1).max(2147483647).optional() }),
  z.strictObject({ action: z.literal("speed"), speed: z.union([z.literal(0), z.literal(1), z.literal(2)]), simulationId: identifier }),
  z.strictObject({ action: z.literal("reset"), simulationId: identifier }),
]);
export type Control = z.infer<typeof controlSchema>;
export const STREAM_PROTOCOL = "orbit.v1";
export const DEFAULT_SEED = 20261205;
