import type {
  AgentRole,
  ExecutionMode,
  FieldDiagnosisResult,
  IncidentRecord,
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
}

export interface DiagnosisContext {
  world: WorldState;
  incident: IncidentRecord;
  triage: TriageResult;
}

export interface PlanContext {
  world: WorldState;
  incident: IncidentRecord;
  triage: TriageResult;
  diagnosis: FieldDiagnosisResult;
  version: number;
  previousRunbook?: Runbook;
  previousFeedback?: ReviewStatus;
}

export interface ReviewContext {
  world: WorldState;
  incident: IncidentRecord;
  diagnosis: FieldDiagnosisResult;
  runbook: Runbook;
  sandboxResult: SandboxTestResult;
}

export interface FactoryAgentAdapter {
  readonly mode: ExecutionMode;
  triage(ctx: TriageContext): Promise<AdapterTriageOutput>;
  diagnose(ctx: DiagnosisContext): Promise<AdapterDiagnosisOutput>;
  planRunbook(ctx: PlanContext): Promise<AdapterPlanOutput>;
  reviewRunbook(ctx: ReviewContext): Promise<AdapterReviewOutput>;
}
