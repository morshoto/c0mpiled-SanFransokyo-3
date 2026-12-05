import { z } from "zod";

export const AgentRoleSchema = z.enum([
  "PLANNER",
  "REVIEWER",
  "GRID",
  "THERMAL",
  "CARGO",
  "INSPECTOR",
]);
export type AgentRole = z.infer<typeof AgentRoleSchema>;

export const FieldAgentRoleSchema = z.enum([
  "GRID",
  "CARGO",
  "THERMAL",
  "INSPECTOR",
]);
export type FieldAgentRole = z.infer<typeof FieldAgentRoleSchema>;

export const AgentBadgeStatusSchema = z.enum([
  "IDLE",
  "DIAGNOSING",
  "PLANNING",
  "REVIEWING",
  "WAITING_APPROVAL",
  "EXECUTING",
  "BLOCKED",
]);
export type AgentBadgeStatus = z.infer<typeof AgentBadgeStatusSchema>;

export const ExecutionModeSchema = z.enum(["LIVE", "REPLAY", "RULES"]);
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

export const PipelineStageSchema = z.enum([
  "IDLE",
  "TRIAGE",
  "PRE_DIAGNOSIS",
  "PLANNING",
  "SANDBOX_TESTING",
  "REVIEW",
  "REPLANNING",
  "WAITING_HUMAN_APPROVAL",
  "EXECUTING",
  "ADAPTIVE_REPLANNING",
  "COOLING_RECOVERY",
  "RESOLVED",
]);
export type PipelineStage = z.infer<typeof PipelineStageSchema>;

export const Vec3Schema = z.object({
  x: z.number(),
  y: z.number(),
  z: z.number(),
});
export type Vec3 = z.infer<typeof Vec3Schema>;

export const BuildingIdSchema = z.enum([
  "solar_array",
  "compute_block_a",
  "radiator_bank",
  "warehouse",
]);
export type BuildingId = z.infer<typeof BuildingIdSchema>;

export const CoolingPumpStatusSchema = z.enum([
  "NOMINAL",
  "DEGRADED",
  "FAILED",
]);
export type CoolingPumpStatus = z.infer<typeof CoolingPumpStatusSchema>;

export const SparePartTypeSchema = z.enum(["cooling_pump"]);
export type SparePartType = z.infer<typeof SparePartTypeSchema>;

export const SolarArrayBuildingSchema = z.object({
  id: z.literal("solar_array"),
  name: z.string(),
  position: Vec3Schema,
  outputKw: z.number(),
  maxOutputKw: z.number(),
  efficiency: z.number().min(0).max(1),
  online: z.boolean(),
});

export const ComputeBlockBuildingSchema = z.object({
  id: z.literal("compute_block_a"),
  name: z.string(),
  position: Vec3Schema,
  temperatureC: z.number(),
  ambientTempC: z.number(),
  safeResumeTempC: z.number(),
  throttleTempC: z.number(),
  criticalTempC: z.number(),
  gpuTotal: z.number().int().positive(),
  gpuAvailable: z.number().int().min(0),
  powerDrawKw: z.number().min(0),
  ratedPowerDrawKw: z.number().positive(),
  powerIsolated: z.boolean(),
  stagedPowerLimitPct: z.number().min(0).max(100),
  coolingPumpStatus: CoolingPumpStatusSchema,
  sparePumpDelivered: z.boolean(),
  inspectorCleared: z.boolean(),
  online: z.boolean(),
});

export const RadiatorBankBuildingSchema = z.object({
  id: z.literal("radiator_bank"),
  name: z.string(),
  position: Vec3Schema,
  coolingCapacityKw: z.number().min(0),
  maxCoolingCapacityKw: z.number().positive(),
  activeLoops: z.number().int().min(0),
  online: z.boolean(),
});

export const WarehouseBuildingSchema = z.object({
  id: z.literal("warehouse"),
  name: z.string(),
  position: Vec3Schema,
  inventory: z.object({
    cooling_pump: z.number().int().min(0),
  }),
  online: z.boolean(),
});

export const PowerGridStateSchema = z.object({
  solarOutputKw: z.number().min(0),
  totalDemandKw: z.number().min(0),
  baseFacilityDemandKw: z.number().min(0),
  batteryCapacityKwh: z.number().positive(),
  batteryChargeKwh: z.number().min(0),
  batteryReservePct: z.number().min(0).max(100),
  peakSurgeKw: z.number().min(0),
  blackoutBuildings: z.array(BuildingIdSchema),
});
export type PowerGridState = z.infer<typeof PowerGridStateSchema>;

export const RobotStatusSchema = z.enum([
  "IDLE",
  "MOVING",
  "DIAGNOSING",
  "EXECUTING",
]);
export type RobotStatus = z.infer<typeof RobotStatusSchema>;

export const RobotStateSchema = z.object({
  id: z.string(),
  agentRole: FieldAgentRoleSchema,
  position: Vec3Schema,
  targetPosition: Vec3Schema.nullable(),
  targetBuilding: BuildingIdSchema.nullable(),
  status: RobotStatusSchema,
  carryingPart: SparePartTypeSchema.nullable(),
  batteryPct: z.number().min(0).max(100),
  currentStepId: z.string().nullable(),
});
export type RobotState = z.infer<typeof RobotStateSchema>;

export const EconomicsSampleSchema = z.object({
  tick: z.number().int().min(0),
  simTimeSec: z.number().min(0),
  gpuAvailable: z.number().int().min(0),
  temperatureC: z.number(),
  hourlyRevenueUsd: z.number().min(0),
  opportunityLossUsd: z.number().min(0),
  cumulativeRevenueUsd: z.number().min(0),
  cumulativeProfitUsd: z.number(),
  uptimePct: z.number().min(0).max(100),
});
export type EconomicsSample = z.infer<typeof EconomicsSampleSchema>;

export const EconomicsStateSchema = z.object({
  revenuePerGpuHourUsd: z.number().positive(),
  opexPerHourUsd: z.number().min(0),
  currentHourlyRevenueUsd: z.number().min(0),
  potentialHourlyRevenueUsd: z.number().min(0),
  opportunityLossUsd: z.number().min(0),
  cumulativeRevenueUsd: z.number().min(0),
  cumulativeProfitUsd: z.number(),
  uptimePct: z.number().min(0).max(100),
  history: z.array(EconomicsSampleSchema),
});
export type EconomicsState = z.infer<typeof EconomicsStateSchema>;

export const IncidentStatusSchema = z.enum(["ACTIVE", "RESOLVED"]);
export type IncidentStatus = z.infer<typeof IncidentStatusSchema>;

export const IncidentRecordSchema = z.object({
  incident_id: z.string(),
  scenario_id: z.string(),
  title: z.string(),
  target_building: BuildingIdSchema,
  status: IncidentStatusSchema,
  triggered_at_tick: z.number().int().min(0),
  resolved_at_tick: z.number().int().min(0).nullable(),
  summary: z.string(),
});
export type IncidentRecord = z.infer<typeof IncidentRecordSchema>;

export const WorldStateSchema = z.object({
  tick: z.number().int().min(0),
  simTimeSec: z.number().min(0),
  tickDurationSec: z.number().positive(),
  buildings: z.object({
    solar_array: SolarArrayBuildingSchema,
    compute_block_a: ComputeBlockBuildingSchema,
    radiator_bank: RadiatorBankBuildingSchema,
    warehouse: WarehouseBuildingSchema,
  }),
  powerGrid: PowerGridStateSchema,
  robots: z.object({
    GRID: RobotStateSchema,
    THERMAL: RobotStateSchema,
    CARGO: RobotStateSchema,
    INSPECTOR: RobotStateSchema,
  }),
  economics: EconomicsStateSchema,
  activeIncident: IncidentRecordSchema.nullable(),
  resolvedIncidents: z.array(IncidentRecordSchema),
});
export type WorldState = z.infer<typeof WorldStateSchema>;

export const SafetyPreconditionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("POWER_ISOLATED"),
    target_building: BuildingIdSchema,
    expected: z.boolean(),
  }),
  z.object({
    type: z.literal("SPARE_PART_DELIVERED"),
    target_building: BuildingIdSchema,
    part_type: SparePartTypeSchema,
  }),
  z.object({
    type: z.literal("BATTERY_RESERVE_MIN_PCT"),
    min_pct: z.number().min(0).max(100),
  }),
  z.object({
    type: z.literal("PUMP_STATUS"),
    target_building: BuildingIdSchema,
    expected: CoolingPumpStatusSchema,
  }),
]);
export type SafetyPrecondition = z.infer<typeof SafetyPreconditionSchema>;

export const RunbookActionTypeSchema = z.enum([
  "ISOLATE_SUBCIRCUIT",
  "DISPATCH_SPARE_PART",
  "REROUTE_SPARE_PART",
  "REPLACE_COOLING_PUMP",
  "SHED_NON_CRITICAL_LOAD",
  "RECHARGE_BATTERY_BUFFER",
  "CHECK_BATTERY_RESERVE",
  "STAGED_REENERGIZE",
  "FULL_REENERGIZE",
  "VERIFY_THERMAL_AND_VOLTAGE",
]);
export type RunbookActionType = z.infer<typeof RunbookActionTypeSchema>;

export const RunbookStepSchema = z.object({
  step_id: z.string().min(1),
  assigned_agent: FieldAgentRoleSchema,
  action_type: RunbookActionTypeSchema,
  target_building: BuildingIdSchema,
  params: z.record(z.string(), z.unknown()).default({}),
  depends_on: z.array(z.string()),
  safety_preconditions: z.array(SafetyPreconditionSchema),
});
export type RunbookStep = z.infer<typeof RunbookStepSchema>;

export const StepExecutionStatusSchema = z.enum([
  "PENDING",
  "MOVING",
  "EXECUTING",
  "COMPLETED",
  "FAILED",
]);
export type StepExecutionStatus = z.infer<typeof StepExecutionStatusSchema>;

export const SandboxTestResultSchema = z.object({
  passed: z.boolean(),
  predicted_temp_drop: z.number(),
  final_temp_c: z.number(),
  max_power_draw: z.number(),
  min_battery_reserve_pct: z.number(),
  other_buildings_blackout: z.boolean(),
  safety_violations: z.array(z.string()),
  ticks_simulated: z.number().int().min(0),
});
export type SandboxTestResult = z.infer<typeof SandboxTestResultSchema>;

export const ReviewDecisionStatusSchema = z.enum([
  "PENDING",
  "REJECTED",
  "APPROVED",
]);
export type ReviewDecisionStatus = z.infer<typeof ReviewDecisionStatusSchema>;

export const ReviewStatusSchema = z.object({
  status: ReviewDecisionStatusSchema,
  reviewer_comment: z.string(),
  missing_checks: z.array(z.string()),
  approved_hash: z.string().nullable(),
  reviewed_at: z.string().nullable(),
});
export type ReviewStatus = z.infer<typeof ReviewStatusSchema>;

export const RunbookSchema = z.object({
  runbook_id: z.string().min(1),
  incident_id: z.string().min(1),
  version: z.number().int().positive(),
  content_hash: z.string().regex(/^[a-f0-9]{64}$/),
  steps: z.array(RunbookStepSchema).min(1),
  sandbox_test_result: SandboxTestResultSchema.nullable(),
  review_status: ReviewStatusSchema,
  created_at: z.string(),
});
export type Runbook = z.infer<typeof RunbookSchema>;

export const TriageResultSchema = z.object({
  urgency: z.enum(["CRITICAL", "HIGH", "MEDIUM", "LOW"]),
  probable_cause: z.string().min(1),
  field_diagnosis_required: z.boolean(),
  summary: z.string().min(1),
  handoff_roles: z.array(FieldAgentRoleSchema).optional(),
});
export type TriageResult = z.infer<typeof TriageResultSchema>;

export const FieldDiagnosisResultSchema = z.object({
  thermal_report: z.string().min(1),
  grid_report: z.string().min(1),
  cargo_report: z.string().min(1).optional(),
  inspector_criteria: z.string().min(1).optional(),
  failed_component: z.string().min(1),
  requires_power_isolation: z.boolean(),
  measured_temp_c: z.number(),
  measured_battery_reserve_pct: z.number(),
});
export type FieldDiagnosisResult = z.infer<typeof FieldDiagnosisResultSchema>;

export const OperatorConstraintTypeSchema = z.enum([
  "MIN_BATTERY_RESERVE_PCT",
  "MAX_REENERGIZE_STAGE_PCT",
  "REQUIRE_HUMAN_APPROVAL",
  "PRIORITY_MODE",
]);
export type OperatorConstraintType = z.infer<
  typeof OperatorConstraintTypeSchema
>;

export const OperatorPriorityModeSchema = z.enum([
  "SAFETY_FIRST",
  "REVENUE_FIRST",
]);
export type OperatorPriorityMode = z.infer<typeof OperatorPriorityModeSchema>;

export const OperatorConstraintSchema = z.object({
  id: z.string().min(1),
  type: OperatorConstraintTypeSchema,
  value: z.union([z.number(), z.boolean(), OperatorPriorityModeSchema]),
  note: z.string().default(""),
  created_at: z.string(),
  created_by: z.enum(["OPERATOR", "COMMANDER_AGENT", "SYSTEM"]).default("OPERATOR"),
});
export type OperatorConstraint = z.infer<typeof OperatorConstraintSchema>;

export const AgentStatusStateSchema = z.object({
  role: AgentRoleSchema,
  status: AgentBadgeStatusSchema,
  summary: z.string(),
  updated_at: z.string(),
});
export type AgentStatusState = z.infer<typeof AgentStatusStateSchema>;

export const MidExecutionFaultTypeSchema = z.enum([
  "battery_sag",
  "solar_flare",
  "warehouse_stockout",
]);
export type MidExecutionFaultType = z.infer<typeof MidExecutionFaultTypeSchema>;

export const MidExecutionFaultRecordSchema = z.object({
  fault_id: z.string().min(1),
  fault_type: MidExecutionFaultTypeSchema,
  title: z.string().min(1),
  summary: z.string().min(1),
  injected_at_tick: z.number().int().min(0),
});
export type MidExecutionFaultRecord = z.infer<
  typeof MidExecutionFaultRecordSchema
>;

export const ExecutionProgressSchema = z.object({
  runbook_id: z.string().min(1),
  completed_step_ids: z.array(z.string()),
  active_step_ids: z.array(z.string()),
  pending_step_ids: z.array(z.string()),
  failed_step_id: z.string().nullable(),
  safety_violations: z.array(z.string()),
});
export type ExecutionProgress = z.infer<typeof ExecutionProgressSchema>;

export const HumanApprovalDecisionSchema = z.object({
  decision: z.enum(["APPROVE", "REJECT"]),
  comment: z.string().optional(),
});
export type HumanApprovalDecision = z.infer<typeof HumanApprovalDecisionSchema>;

export const PendingApprovalSchema = z.object({
  runbook_id: z.string().min(1),
  version: z.number().int().positive(),
  content_hash: z.string().min(1),
  requested_at: z.string(),
  summary: z.string(),
});
export type PendingApproval = z.infer<typeof PendingApprovalSchema>;

export const ChatToolCallSummarySchema = z.object({
  tool: z.string().min(1),
  summary: z.string(),
});
export type ChatToolCallSummary = z.infer<typeof ChatToolCallSummarySchema>;

export const ChatMessageSchema = z.object({
  id: z.string().min(1),
  sender: z.enum(["OPERATOR", "COMMANDER"]),
  message: z.string().min(1),
  timestamp: z.string(),
  tool_calls: z.array(ChatToolCallSummarySchema).default([]),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const FactoryEventTypeSchema = z.enum([
  "world.tick",
  "agent.status",
  "agent.thought",
  "agent.tool_called",
  "agent.tool_result",
  "agent.handoff",
  "incident.triggered",
  "incident.resolved",
  "factory.stage",
  "runbook.created",
  "runbook.tested",
  "runbook.reviewed",
  "runbook.step_updated",
  "execution.anomaly_detected",
  "execution.replan_started",
  "execution.replan_applied",
  "approval.requested",
  "approval.resolved",
  "operator.chat",
  "agent.reply",
  "policy.updated",
]);
export type FactoryEventType = z.infer<typeof FactoryEventTypeSchema>;

export const FactoryEventSchema = z.object({
  id: z.string().min(1),
  type: FactoryEventTypeSchema,
  timestamp: z.string(),
  payload: z.record(z.string(), z.unknown()),
});
export type FactoryEvent = z.infer<typeof FactoryEventSchema>;
