import type { AgentTraceCallbacks } from "../agents/tools.js";
import type {
  AgentRole,
  ExecutionMode,
  ExecutionProgress,
  FieldDiagnosisResult,
  IncidentRecord,
  OperatorConstraint,
  ReviewStatus,
  Runbook,
  RunbookStep,
  SandboxTestResult,
  TriageResult,
  WorldState,
} from "../domain/index.js";

export interface AgentThoughtMessage {
  agent: AgentRole;
  message: string;
  delayMs?: number;
}

export interface AdapterTriageOutput {
  result: TriageResult;
  thoughts: AgentThoughtMessage[];
}

export interface AdapterDiagnosisOutput {
  result: FieldDiagnosisResult;
  thoughts: AgentThoughtMessage[];
}

export interface AdapterPlanOutput {
  steps: RunbookStep[];
  rationale: string;
  thoughts: AgentThoughtMessage[];
}

export interface AdapterReviewOutput {
  decision: Omit<ReviewStatus, "approved_hash" | "reviewed_at">;
  thoughts: AgentThoughtMessage[];
}

export interface TriageContext {
  world: WorldState;
  incident: IncidentRecord;
  constraints?: OperatorConstraint[];
  trace?: AgentTraceCallbacks;
}

export interface DiagnosisContext {
  world: WorldState;
  incident: IncidentRecord;
  triage: TriageResult;
  constraints?: OperatorConstraint[];
  trace?: AgentTraceCallbacks;
}

export interface PlanContext {
  world: WorldState;
  incident: IncidentRecord;
  triage: TriageResult;
  diagnosis: FieldDiagnosisResult;
  version: number;
  previousRunbook?: Runbook;
  previousFeedback?: ReviewStatus;
  constraints?: OperatorConstraint[];
  trace?: AgentTraceCallbacks;
}

export interface ReviewContext {
  world: WorldState;
  incident: IncidentRecord;
  diagnosis: FieldDiagnosisResult;
  runbook: Runbook;
  sandboxResult: SandboxTestResult;
  constraints?: OperatorConstraint[];
  trace?: AgentTraceCallbacks;
}

export interface ReplanContext {
  world: WorldState;
  incident: IncidentRecord;
  anomalyReason: string;
  failedRunbook: Runbook;
  executionProgress: ExecutionProgress;
  version: number;
  previousRunbook?: Runbook;
  previousFeedback?: ReviewStatus;
  constraints?: OperatorConstraint[];
  trace?: AgentTraceCallbacks;
}

export interface FactoryAgentAdapter {
  readonly mode: ExecutionMode;
  triage(ctx: TriageContext): Promise<AdapterTriageOutput>;
  diagnose(ctx: DiagnosisContext): Promise<AdapterDiagnosisOutput>;
  planRunbook(ctx: PlanContext): Promise<AdapterPlanOutput>;
  reviewRunbook(ctx: ReviewContext): Promise<AdapterReviewOutput>;
  replanOnFailure?(ctx: ReplanContext): Promise<AdapterPlanOutput>;
}
