import type { AgentTraceCallbacks } from "../agents/tools.js";
import {
  createRunbook,
  type AgentBadgeStatus,
  type AgentRole,
  type AgentStatusState,
  type FactoryEvent,
  type FactoryEventType,
  type FieldDiagnosisResult,
  type HumanApprovalDecision,
  type IncidentRecord,
  type OperatorConstraint,
  type PendingApproval,
  type PipelineStage,
  type ReviewStatus,
  type Runbook,
  type TriageResult,
  type WorldState,
} from "../domain/index.js";
import { RunbookExecutor } from "../executor/index.js";
import {
  cloneWorldState,
  moveRobotToBuilding,
  runTwinSandbox,
} from "../sim/index.js";
import type { AgentThoughtMessage, FactoryAgentAdapter } from "./adapter.js";
import { resolveHumanApprovalConstraint } from "./constraints.js";
import { auditRunbookPolicy } from "./reviewPolicy.js";

export interface SoftwareFactoryPipelineOptions {
  adapter: FactoryAgentAdapter;
  maxRevisions?: number;
  maxAdaptiveReplans?: number;
  requireHumanApproval?: boolean;
  respectThoughtDelays?: boolean;
  getConstraints?: () => OperatorConstraint[];
  onEvent?: (event: FactoryEvent) => void;
}

export interface HumanDecisionResult {
  world: WorldState;
  runbook: Runbook;
  stage: PipelineStage;
}

export interface ProcessIncidentResult {
  world: WorldState;
  triage: TriageResult;
  diagnosis: FieldDiagnosisResult;
  runbooks: Runbook[];
  approvedRunbook: Runbook;
}

export interface AdaptiveReplanResult {
  world: WorldState;
  approvedRunbook: Runbook;
  runbooks: Runbook[];
  replanCount: number;
}

const ALL_ROLES: AgentRole[] = [
  "PLANNER",
  "REVIEWER",
  "GRID",
  "THERMAL",
  "CARGO",
  "INSPECTOR",
];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class SoftwareFactoryPipeline {
  private adapter: FactoryAgentAdapter;
  private readonly maxRevisions: number;
  private readonly maxAdaptiveReplans: number;
  private readonly requireHumanApproval: boolean;
  private readonly respectThoughtDelays: boolean;
  private readonly getConstraints?: () => OperatorConstraint[];
  private readonly onEvent?: (event: FactoryEvent) => void;

  private stage: PipelineStage = "IDLE";
  private eventSeq = 0;
  private runbooks: Runbook[] = [];
  private executor: RunbookExecutor | null = null;
  private latestTriage: TriageResult | null = null;
  private latestDiagnosis: FieldDiagnosisResult | null = null;
  private adaptiveReplanCount = 0;
  private pendingAnomaly: string | null = null;
  private pendingApprovalCtx: {
    world: WorldState;
    incident: IncidentRecord;
    triage: TriageResult;
    diagnosis: FieldDiagnosisResult;
    runbook: Runbook;
    approval: PendingApproval;
    isAdaptiveReplan: boolean;
  } | null = null;
  private readonly agentStatuses = new Map<AgentRole, AgentStatusState>();

  constructor(options: SoftwareFactoryPipelineOptions) {
    this.adapter = options.adapter;
    this.maxRevisions = options.maxRevisions ?? 3;
    this.maxAdaptiveReplans = options.maxAdaptiveReplans ?? 2;
    this.requireHumanApproval = options.requireHumanApproval ?? false;
    this.respectThoughtDelays = options.respectThoughtDelays ?? false;
    this.getConstraints = options.getConstraints;
    this.onEvent = options.onEvent;
    this.resetAgentStatuses();
  }

  private createTraceCallbacks(): AgentTraceCallbacks {
    return {
      onToolCalled: (evt) => {
        this.emit("agent.tool_called", { ...evt });
      },
      onToolResult: (evt) => {
        this.emit("agent.tool_result", {
          agent: evt.agent,
          tool: evt.tool,
          ok: evt.ok,
          summary: evt.summary,
        });
      },
      onHandoff: (evt) => {
        this.emit("agent.handoff", { ...evt });
      },
    };
  }

  private currentConstraints(): OperatorConstraint[] {
    return this.getConstraints ? this.getConstraints() : [];
  }

  setAdapter(adapter: FactoryAgentAdapter): void {
    this.adapter = adapter;
  }

  getStage(): PipelineStage {
    return this.stage;
  }

  getRunbooks(): Runbook[] {
    return [...this.runbooks];
  }

  getAgentStatuses(): Record<AgentRole, AgentStatusState> {
    const out = {} as Record<AgentRole, AgentStatusState>;
    for (const role of ALL_ROLES) {
      out[role] = this.agentStatuses.get(role)!;
    }
    return out;
  }

  getExecutor(): RunbookExecutor | null {
    return this.executor;
  }

  reset(): void {
    this.stage = "IDLE";
    this.runbooks = [];
    this.executor = null;
    this.latestTriage = null;
    this.latestDiagnosis = null;
    this.adaptiveReplanCount = 0;
    this.pendingAnomaly = null;
    this.pendingApprovalCtx = null;
    this.resetAgentStatuses();
  }

  getPendingApproval(): PendingApproval | null {
    return this.pendingApprovalCtx
      ? { ...this.pendingApprovalCtx.approval }
      : null;
  }

  private shouldRequireHumanApproval(): boolean {
    return (
      this.requireHumanApproval ||
      resolveHumanApprovalConstraint(this.currentConstraints())
    );
  }

  private holdForHumanApproval(params: {
    world: WorldState;
    incident: IncidentRecord;
    triage: TriageResult;
    diagnosis: FieldDiagnosisResult;
    runbook: Runbook;
    isAdaptiveReplan: boolean;
  }): PendingApproval {
    const approval: PendingApproval = {
      runbook_id: params.runbook.runbook_id,
      version: params.runbook.version,
      content_hash: params.runbook.content_hash,
      requested_at: new Date().toISOString(),
      summary: `Awaiting operator approval to execute Runbook v${params.runbook.version} (${params.runbook.steps.length} steps).`,
    };
    this.pendingApprovalCtx = {
      ...params,
      world: cloneWorldState(params.world),
      approval,
    };
    this.setAgentStatus(
      "PLANNER",
      "WAITING_APPROVAL",
      `Runbook v${params.runbook.version} awaiting human approval`
    );
    this.setAgentStatus(
      "REVIEWER",
      "WAITING_APPROVAL",
      `Signed v${params.runbook.version}; waiting operator sign-off`
    );
    this.setStage("WAITING_HUMAN_APPROVAL", approval.summary);
    this.emit("approval.requested", { ...approval });
    return approval;
  }

  hasPendingAnomaly(): boolean {
    return this.pendingAnomaly !== null;
  }

  getPendingAnomaly(): string | null {
    return this.pendingAnomaly;
  }

  getAdaptiveReplanCount(): number {
    return this.adaptiveReplanCount;
  }

  private installExecutor(approvedRunbook: Runbook): void {
    this.executor = new RunbookExecutor(approvedRunbook, {
      sandboxMode: false,
      onStepUpdate: (stepEvt) => {
        this.emit("runbook.step_updated", { ...stepEvt });
        const badge: AgentBadgeStatus =
          stepEvt.status === "MOVING" || stepEvt.status === "EXECUTING"
            ? "EXECUTING"
            : stepEvt.status === "FAILED"
              ? "BLOCKED"
              : "IDLE";
        this.setAgentStatus(stepEvt.assigned_agent, badge, stepEvt.detail);
      },
    });
  }

  private resetAgentStatuses(): void {
    const now = new Date().toISOString();
    for (const role of ALL_ROLES) {
      this.agentStatuses.set(role, {
        role,
        status: "IDLE",
        summary: "Standing by",
        updated_at: now,
      });
    }
  }

  private emit(type: FactoryEventType, payload: Record<string, unknown>): void {
    this.eventSeq += 1;
    const event: FactoryEvent = {
      id: `evt-${this.eventSeq}`,
      type,
      timestamp: new Date().toISOString(),
      payload,
    };
    this.onEvent?.(event);
  }

  private setStage(stage: PipelineStage, detail: string): void {
    this.stage = stage;
    this.emit("factory.stage", { stage, detail });
  }

  private setAgentStatus(
    role: AgentRole,
    status: AgentBadgeStatus,
    summary: string
  ): void {
    const state: AgentStatusState = {
      role,
      status,
      summary,
      updated_at: new Date().toISOString(),
    };
    this.agentStatuses.set(role, state);
    this.emit("agent.status", { ...state });
  }

  private async emitThoughts(thoughts: AgentThoughtMessage[]): Promise<void> {
    for (const thought of thoughts) {
      if (this.respectThoughtDelays && thought.delayMs && thought.delayMs > 0) {
        await sleep(thought.delayMs);
      }
      this.emit("agent.thought", {
        agent: thought.agent,
        message: thought.message,
      });
    }
  }

  async processIncident(world: WorldState): Promise<ProcessIncidentResult> {
    if (!world.activeIncident) {
      throw new Error("No active incident to process");
    }

    const incident = world.activeIncident;
    let currentWorld = cloneWorldState(world);
    this.runbooks = [];
    this.executor = null;
    this.adaptiveReplanCount = 0;
    this.pendingAnomaly = null;
    this.pendingApprovalCtx = null;

    const trace = this.createTraceCallbacks();
    const constraints = this.currentConstraints();

    // Phase 0: Fast Triage
    this.setStage("TRIAGE", `Triaging ${incident.title}`);
    this.setAgentStatus("PLANNER", "DIAGNOSING", "Running rapid anomaly triage");
    const triageOut = await this.adapter.triage({
      world: currentWorld,
      incident,
      constraints,
      trace,
    });
    this.latestTriage = triageOut.result;
    await this.emitThoughts(triageOut.thoughts);

    // Phase 1: Pre-Diagnosis (THERMAL & GRID immediately rush on-site without waiting for approval)
    this.setStage(
      "PRE_DIAGNOSIS",
      "Dispatching THERMAL, GRID, CARGO, and INSPECTOR for pre-diagnosis"
    );
    currentWorld = moveRobotToBuilding(
      currentWorld,
      "THERMAL",
      incident.target_building
    );
    currentWorld = moveRobotToBuilding(
      currentWorld,
      "GRID",
      incident.target_building
    );
    currentWorld.robots.THERMAL.status = "DIAGNOSING";
    currentWorld.robots.GRID.status = "DIAGNOSING";

    this.setAgentStatus(
      "THERMAL",
      "DIAGNOSING",
      `Inspecting cooling loop at ${incident.target_building}`
    );
    this.setAgentStatus(
      "GRID",
      "DIAGNOSING",
      `Checking subcircuit isolation and battery reserve`
    );
    this.setAgentStatus(
      "CARGO",
      "DIAGNOSING",
      "Verifying warehouse spare stock and dispatch ETA"
    );
    this.setAgentStatus(
      "INSPECTOR",
      "DIAGNOSING",
      "Defining thermal and voltage clearance criteria"
    );

    const diagnosisOut = await this.adapter.diagnose({
      world: currentWorld,
      incident,
      triage: triageOut.result,
      constraints,
      trace,
    });
    this.latestDiagnosis = diagnosisOut.result;
    await this.emitThoughts(diagnosisOut.thoughts);

    this.setAgentStatus("THERMAL", "WAITING_APPROVAL", "Diagnosis complete");
    this.setAgentStatus("GRID", "WAITING_APPROVAL", "Electrical reading logged");
    this.setAgentStatus("CARGO", "WAITING_APPROVAL", "Spare stock confirmed");
    this.setAgentStatus("INSPECTOR", "WAITING_APPROVAL", "Clearance criteria ready");

    // Phase 2 & 3: PLANNER -> Twin Sandbox -> Independent REVIEWER (Reject/Revise Loop)
    let previousRunbook: Runbook | undefined;
    let approvedRunbook: Runbook | null = null;

    for (let version = 1; version <= this.maxRevisions; version++) {
      this.setStage(
        version === 1 ? "PLANNING" : "REPLANNING",
        `PLANNER generating Runbook v${version}`
      );
      this.setAgentStatus(
        "PLANNER",
        "PLANNING",
        `Synthesizing Runbook v${version} DAG`
      );

      const planOut = await this.adapter.planRunbook({
        world: currentWorld,
        incident,
        triage: triageOut.result,
        diagnosis: diagnosisOut.result,
        version,
        previousRunbook,
        previousFeedback: previousRunbook?.review_status,
        constraints: this.currentConstraints(),
        trace,
      });
      await this.emitThoughts(planOut.thoughts);

      let runbook = createRunbook({
        runbook_id: `rb-${incident.incident_id}-v${version}`,
        incident_id: incident.incident_id,
        version,
        steps: planOut.steps,
      });

      this.emit("runbook.created", {
        runbook_id: runbook.runbook_id,
        version: runbook.version,
        content_hash: runbook.content_hash,
        rationale: planOut.rationale,
        runbook,
      });

      // Automated Twin Sandbox verification
      this.setStage(
        "SANDBOX_TESTING",
        `Testing Runbook v${version} in Twin Sandbox`
      );
      const sandboxResult = runTwinSandbox(currentWorld, runbook);
      runbook = {
        ...runbook,
        sandbox_test_result: sandboxResult,
      };
      this.emit("runbook.tested", {
        runbook_id: runbook.runbook_id,
        version: runbook.version,
        sandbox_test_result: sandboxResult,
      });

      // Independent REVIEWER audit (adapter decision + deterministic policy guardrail)
      this.setStage("REVIEW", `REVIEWER auditing Runbook v${version}`);
      this.setAgentStatus("PLANNER", "WAITING_APPROVAL", `Awaiting review of v${version}`);
      this.setAgentStatus("REVIEWER", "REVIEWING", `Auditing Runbook v${version}`);

      const reviewOut = await this.adapter.reviewRunbook({
        world: currentWorld,
        incident,
        diagnosis: diagnosisOut.result,
        runbook,
        sandboxResult,
        constraints: this.currentConstraints(),
        trace,
      });
      await this.emitThoughts(reviewOut.thoughts);

      const policy = auditRunbookPolicy(runbook, {
        world: currentWorld,
        constraints: this.currentConstraints(),
      });
      const finalApproved =
        reviewOut.decision.status === "APPROVED" && policy.approved;

      const missingChecks = Array.from(
        new Set([
          ...reviewOut.decision.missing_checks,
          ...policy.missingChecks,
        ])
      );

      runbook = {
        ...runbook,
        review_status: {
          status: finalApproved ? "APPROVED" : "REJECTED",
          reviewer_comment: finalApproved
            ? reviewOut.decision.reviewer_comment || policy.summary
            : reviewOut.decision.reviewer_comment || policy.summary,
          missing_checks: finalApproved ? [] : missingChecks,
          approved_hash: finalApproved ? runbook.content_hash : null,
          reviewed_at: new Date().toISOString(),
        },
      };

      this.runbooks.push(runbook);
      this.emit("runbook.reviewed", {
        runbook_id: runbook.runbook_id,
        version: runbook.version,
        review_status: runbook.review_status,
      });

      if (finalApproved) {
        approvedRunbook = runbook;
        this.setAgentStatus("REVIEWER", "IDLE", `Signed v${version} (${runbook.content_hash.slice(0, 8)})`);
        this.setAgentStatus("PLANNER", "IDLE", `Runbook v${version} approved`);
        break;
      }

      this.setAgentStatus("REVIEWER", "IDLE", `Rejected v${version}`);
      previousRunbook = runbook;
    }

    if (!approvedRunbook) {
      this.setAgentStatus("PLANNER", "BLOCKED", "Max revisions exhausted");
      throw new Error(
        `Failed to obtain approved Runbook within ${this.maxRevisions} revisions`
      );
    }

    // Phase 4: Either pause at Human Approval Gate or dispatch directly to RunbookExecutor
    if (this.shouldRequireHumanApproval()) {
      this.holdForHumanApproval({
        world: currentWorld,
        incident,
        triage: triageOut.result,
        diagnosis: diagnosisOut.result,
        runbook: approvedRunbook,
        isAdaptiveReplan: false,
      });
    } else {
      this.installExecutor(approvedRunbook);
      this.setStage(
        "EXECUTING",
        `Executing approved Runbook v${approvedRunbook.version}`
      );
    }

    return {
      world: currentWorld,
      triage: triageOut.result,
      diagnosis: diagnosisOut.result,
      runbooks: this.getRunbooks(),
      approvedRunbook,
    };
  }

  async submitHumanDecision(
    runbookId: string,
    decisionInput: HumanApprovalDecision
  ): Promise<HumanDecisionResult> {
    if (
      this.stage !== "WAITING_HUMAN_APPROVAL" ||
      !this.pendingApprovalCtx
    ) {
      throw new Error(
        `Pipeline is not waiting for human approval (current stage: ${this.stage})`
      );
    }

    if (this.pendingApprovalCtx.approval.runbook_id !== runbookId) {
      throw new Error(
        `Runbook "${runbookId}" does not match pending approval "${this.pendingApprovalCtx.approval.runbook_id}"`
      );
    }

    const ctx = this.pendingApprovalCtx;
    const comment = decisionInput.comment?.trim() ?? "";

    this.emit("approval.resolved", {
      runbook_id: runbookId,
      version: ctx.runbook.version,
      decision: decisionInput.decision,
      comment,
    });

    if (decisionInput.decision === "APPROVE") {
      this.pendingApprovalCtx = null;
      this.installExecutor(ctx.runbook);
      this.setStage(
        "EXECUTING",
        `Operator approved Runbook v${ctx.runbook.version}; executing`
      );
      if (ctx.isAdaptiveReplan) {
        this.emit("execution.replan_applied", {
          incident_id: ctx.incident.incident_id,
          runbook_id: ctx.runbook.runbook_id,
          version: ctx.runbook.version,
          replan_count: this.adaptiveReplanCount,
        });
      }
      return {
        world: cloneWorldState(ctx.world),
        runbook: ctx.runbook,
        stage: this.stage,
      };
    }

    // Operator REJECTED -> feed rejection comment & updated constraints back to PLANNER
    this.pendingApprovalCtx = null;
    const trace = this.createTraceCallbacks();
    const humanFeedback: ReviewStatus = {
      status: "REJECTED",
      reviewer_comment:
        comment.length > 0
          ? `Operator rejected Runbook v${ctx.runbook.version}: ${comment}`
          : `Operator rejected Runbook v${ctx.runbook.version} and requested revision.`,
      missing_checks: [comment || "Operator requested Runbook revision"],
      approved_hash: null,
      reviewed_at: new Date().toISOString(),
    };

    let previousRunbook: Runbook = {
      ...ctx.runbook,
      review_status: humanFeedback,
    };
    let approvedRunbook: Runbook | null = null;

    for (let attempt = 1; attempt <= this.maxRevisions; attempt++) {
      const version = this.runbooks.length + 1;
      this.setStage(
        "REPLANNING",
        `PLANNER revising Runbook to v${version} after operator feedback`
      );
      this.setAgentStatus(
        "PLANNER",
        "PLANNING",
        `Incorporating operator feedback into Runbook v${version}`
      );

      const planOut = await this.adapter.planRunbook({
        world: ctx.world,
        incident: ctx.incident,
        triage: ctx.triage,
        diagnosis: ctx.diagnosis,
        version,
        previousRunbook,
        previousFeedback: previousRunbook.review_status,
        constraints: this.currentConstraints(),
        trace,
      });
      await this.emitThoughts(planOut.thoughts);

      let runbook = createRunbook({
        runbook_id: `rb-${ctx.incident.incident_id}-v${version}`,
        incident_id: ctx.incident.incident_id,
        version,
        steps: planOut.steps,
      });
      this.emit("runbook.created", {
        runbook_id: runbook.runbook_id,
        version: runbook.version,
        content_hash: runbook.content_hash,
        rationale: planOut.rationale,
        runbook,
      });

      this.setStage("SANDBOX_TESTING", `Testing revised Runbook v${version}`);
      const sandboxResult = runTwinSandbox(ctx.world, runbook);
      runbook = { ...runbook, sandbox_test_result: sandboxResult };
      this.emit("runbook.tested", {
        runbook_id: runbook.runbook_id,
        version: runbook.version,
        sandbox_test_result: sandboxResult,
      });

      this.setStage("REVIEW", `REVIEWER auditing revised Runbook v${version}`);
      this.setAgentStatus("REVIEWER", "REVIEWING", `Auditing Runbook v${version}`);
      const reviewOut = await this.adapter.reviewRunbook({
        world: ctx.world,
        incident: ctx.incident,
        diagnosis: ctx.diagnosis,
        runbook,
        sandboxResult,
        constraints: this.currentConstraints(),
        trace,
      });
      await this.emitThoughts(reviewOut.thoughts);

      const policy = auditRunbookPolicy(runbook, {
        world: ctx.world,
        isAdaptiveReplan: ctx.isAdaptiveReplan,
        constraints: this.currentConstraints(),
      });
      const finalApproved =
        reviewOut.decision.status === "APPROVED" && policy.approved;
      const missingChecks = Array.from(
        new Set([...reviewOut.decision.missing_checks, ...policy.missingChecks])
      );

      runbook = {
        ...runbook,
        review_status: {
          status: finalApproved ? "APPROVED" : "REJECTED",
          reviewer_comment: finalApproved
            ? reviewOut.decision.reviewer_comment || policy.summary
            : reviewOut.decision.reviewer_comment || policy.summary,
          missing_checks: finalApproved ? [] : missingChecks,
          approved_hash: finalApproved ? runbook.content_hash : null,
          reviewed_at: new Date().toISOString(),
        },
      };

      this.runbooks.push(runbook);
      this.emit("runbook.reviewed", {
        runbook_id: runbook.runbook_id,
        version: runbook.version,
        review_status: runbook.review_status,
      });

      if (finalApproved) {
        approvedRunbook = runbook;
        break;
      }
      previousRunbook = runbook;
    }

    if (!approvedRunbook) {
      this.setAgentStatus("PLANNER", "BLOCKED", "Revision after rejection failed");
      throw new Error("Failed to synthesize approved Runbook after operator rejection");
    }

    if (this.shouldRequireHumanApproval()) {
      this.holdForHumanApproval({
        world: ctx.world,
        incident: ctx.incident,
        triage: ctx.triage,
        diagnosis: ctx.diagnosis,
        runbook: approvedRunbook,
        isAdaptiveReplan: ctx.isAdaptiveReplan,
      });
    } else {
      this.installExecutor(approvedRunbook);
      this.setStage("EXECUTING", `Executing revised Runbook v${approvedRunbook.version}`);
    }

    return {
      world: cloneWorldState(ctx.world),
      runbook: approvedRunbook,
      stage: this.stage,
    };
  }

  async replanWithInstruction(
    world: WorldState,
    instruction: string
  ): Promise<{ world: WorldState; runbook: Runbook; stage: PipelineStage }> {
    if (this.stage === "WAITING_HUMAN_APPROVAL" && this.pendingApprovalCtx) {
      return this.submitHumanDecision(this.pendingApprovalCtx.approval.runbook_id, {
        decision: "REJECT",
        comment: instruction,
      });
    }
    if (this.stage === "EXECUTING" && this.executor) {
      const replanned = await this.triggerAdaptiveReplan(world, instruction);
      return {
        world: replanned.world,
        runbook: replanned.approvedRunbook,
        stage: this.stage,
      };
    }
    throw new Error(
      `Cannot replan in stage ${this.stage}; an active incident must be executing or waiting approval`
    );
  }

  detectExecutionAnomaly(world: WorldState): string | null {
    if (!this.executor) return null;

    if (this.executor.hasFailed()) {
      const violations = this.executor.getSafetyViolations();
      return (
        violations.join("; ") ||
        "Runbook step execution failed mid-recovery"
      );
    }

    const steps = this.executor.getRunbook().steps;
    if (
      world.powerGrid.batteryReservePct < 22 &&
      !steps.some((s) => s.action_type === "RECHARGE_BATTERY_BUFFER")
    ) {
      return `Battery reserve dropped to ${world.powerGrid.batteryReservePct}% below safe margin`;
    }

    if (
      world.buildings.solar_array.efficiency < 0.7 &&
      world.powerGrid.baseFacilityDemandKw > 150 &&
      !steps.some((s) => s.action_type === "SHED_NON_CRITICAL_LOAD")
    ) {
      return `Solar array efficiency degraded to ${Math.round(world.buildings.solar_array.efficiency * 100)}%; load shedding required`;
    }

    if (
      world.buildings.warehouse.inventory.cooling_pump <= 0 &&
      world.buildings.compute_block_a.coolingPumpStatus !== "NOMINAL" &&
      !world.buildings.compute_block_a.sparePumpDelivered &&
      !world.robots.CARGO.carryingPart &&
      !steps.some((s) => s.action_type === "REROUTE_SPARE_PART")
    ) {
      return "Warehouse cooling_pump stockout detected during recovery";
    }

    return null;
  }

  async triggerAdaptiveReplan(
    world: WorldState,
    anomalyReason: string
  ): Promise<AdaptiveReplanResult> {
    if (!world.activeIncident || !this.executor) {
      throw new Error("No active executing Runbook available for adaptive replanning");
    }

    if (this.adaptiveReplanCount >= this.maxAdaptiveReplans) {
      this.setAgentStatus("PLANNER", "BLOCKED", "Max adaptive replans exhausted");
      throw new Error(
        `Max adaptive replans (${this.maxAdaptiveReplans}) exceeded for incident ${world.activeIncident.incident_id}`
      );
    }

    const incident = world.activeIncident;
    const failedRunbook = this.executor.getRunbook();
    const executionProgress = this.executor.getExecutionProgress();
    const trace = this.createTraceCallbacks();

    this.adaptiveReplanCount += 1;
    this.pendingAnomaly = null;

    const currentWorld = cloneWorldState(world);
    for (const robot of Object.values(currentWorld.robots)) {
      robot.status = "IDLE";
      robot.targetBuilding = null;
      robot.targetPosition = null;
      robot.currentStepId = null;
    }

    this.emit("execution.anomaly_detected", {
      incident_id: incident.incident_id,
      reason: anomalyReason,
      execution_progress: executionProgress,
      tick: currentWorld.tick,
    });

    this.setStage(
      "ADAPTIVE_REPLANNING",
      `Adaptive replan #${this.adaptiveReplanCount}: ${anomalyReason}`
    );
    this.emit("execution.replan_started", {
      incident_id: incident.incident_id,
      failed_runbook_id: failedRunbook.runbook_id,
      replan_attempt: this.adaptiveReplanCount,
      reason: anomalyReason,
    });

    const fallbackDiagnosis: FieldDiagnosisResult = this.latestDiagnosis ?? {
      thermal_report: `Live temperature ${currentWorld.buildings.compute_block_a.temperatureC}C`,
      grid_report: `Battery reserve ${currentWorld.powerGrid.batteryReservePct}%`,
      failed_component: "cooling_pump_b",
      requires_power_isolation: !currentWorld.buildings.compute_block_a.powerIsolated,
      measured_temp_c: currentWorld.buildings.compute_block_a.temperatureC,
      measured_battery_reserve_pct: currentWorld.powerGrid.batteryReservePct,
    };

    let previousRunbook: Runbook | undefined;
    let approvedRunbook: Runbook | null = null;

    for (let attempt = 1; attempt <= this.maxRevisions; attempt++) {
      const version = this.runbooks.length + 1;
      this.setAgentStatus(
        "PLANNER",
        "PLANNING",
        `Synthesizing adaptive recovery Runbook v${version}`
      );

      const planOut = this.adapter.replanOnFailure
        ? await this.adapter.replanOnFailure({
            world: currentWorld,
            incident,
            anomalyReason,
            failedRunbook,
            executionProgress,
            version,
            previousRunbook,
            previousFeedback: previousRunbook?.review_status,
            constraints: this.currentConstraints(),
            trace,
          })
        : await this.adapter.planRunbook({
            world: currentWorld,
            incident,
            triage: {
              urgency: "CRITICAL",
              probable_cause: "ADAPTIVE_RECOVERY",
              field_diagnosis_required: false,
              summary: anomalyReason,
            },
            diagnosis: fallbackDiagnosis,
            version,
            previousRunbook,
            previousFeedback: previousRunbook?.review_status,
            constraints: this.currentConstraints(),
            trace,
          });
      await this.emitThoughts(planOut.thoughts);

      let runbook = createRunbook({
        runbook_id: `rb-${incident.incident_id}-v${version}`,
        incident_id: incident.incident_id,
        version,
        steps: planOut.steps,
      });

      this.emit("runbook.created", {
        runbook_id: runbook.runbook_id,
        version: runbook.version,
        content_hash: runbook.content_hash,
        rationale: planOut.rationale,
        runbook,
      });

      const sandboxResult = runTwinSandbox(currentWorld, runbook);
      runbook = {
        ...runbook,
        sandbox_test_result: sandboxResult,
      };
      this.emit("runbook.tested", {
        runbook_id: runbook.runbook_id,
        version: runbook.version,
        sandbox_test_result: sandboxResult,
      });

      this.setAgentStatus("REVIEWER", "REVIEWING", `Auditing adaptive Runbook v${version}`);
      const reviewOut = await this.adapter.reviewRunbook({
        world: currentWorld,
        incident,
        diagnosis: fallbackDiagnosis,
        runbook,
        sandboxResult,
        constraints: this.currentConstraints(),
        trace,
      });
      await this.emitThoughts(reviewOut.thoughts);

      const policy = auditRunbookPolicy(runbook, {
        world: currentWorld,
        isAdaptiveReplan: true,
        constraints: this.currentConstraints(),
      });
      const finalApproved =
        reviewOut.decision.status === "APPROVED" && policy.approved;

      const missingChecks = Array.from(
        new Set([
          ...reviewOut.decision.missing_checks,
          ...policy.missingChecks,
        ])
      );

      runbook = {
        ...runbook,
        review_status: {
          status: finalApproved ? "APPROVED" : "REJECTED",
          reviewer_comment: finalApproved
            ? reviewOut.decision.reviewer_comment || policy.summary
            : reviewOut.decision.reviewer_comment || policy.summary,
          missing_checks: finalApproved ? [] : missingChecks,
          approved_hash: finalApproved ? runbook.content_hash : null,
          reviewed_at: new Date().toISOString(),
        },
      };

      this.runbooks.push(runbook);
      this.emit("runbook.reviewed", {
        runbook_id: runbook.runbook_id,
        version: runbook.version,
        review_status: runbook.review_status,
      });

      if (finalApproved) {
        approvedRunbook = runbook;
        this.setAgentStatus(
          "REVIEWER",
          "IDLE",
          `Signed adaptive v${version} (${runbook.content_hash.slice(0, 8)})`
        );
        this.setAgentStatus("PLANNER", "IDLE", `Adaptive v${version} approved`);
        break;
      }

      this.setAgentStatus("REVIEWER", "IDLE", `Rejected adaptive v${version}`);
      previousRunbook = runbook;
    }

    if (!approvedRunbook) {
      this.setAgentStatus("PLANNER", "BLOCKED", "Adaptive replan failed review");
      throw new Error(
        `Failed to obtain approved adaptive Runbook within ${this.maxRevisions} revisions`
      );
    }

    if (this.shouldRequireHumanApproval()) {
      this.holdForHumanApproval({
        world: currentWorld,
        incident,
        triage: this.latestTriage ?? {
          urgency: "CRITICAL",
          probable_cause: "ADAPTIVE_RECOVERY",
          field_diagnosis_required: false,
          summary: anomalyReason,
        },
        diagnosis: fallbackDiagnosis,
        runbook: approvedRunbook,
        isAdaptiveReplan: true,
      });
    } else {
      this.installExecutor(approvedRunbook);
      this.setStage(
        "EXECUTING",
        `Executing adaptive recovery Runbook v${approvedRunbook.version}`
      );
      this.emit("execution.replan_applied", {
        incident_id: incident.incident_id,
        runbook_id: approvedRunbook.runbook_id,
        version: approvedRunbook.version,
        replan_count: this.adaptiveReplanCount,
      });
    }

    return {
      world: currentWorld,
      approvedRunbook,
      runbooks: this.getRunbooks(),
      replanCount: this.adaptiveReplanCount,
    };
  }

  tickExecution(world: WorldState): WorldState {
    if (!this.executor || this.stage !== "EXECUTING") {
      return world;
    }
    const next = this.executor.tick(world);
    const anomaly = this.detectExecutionAnomaly(next);
    if (anomaly && !this.pendingAnomaly) {
      this.pendingAnomaly = anomaly;
    }
    if (this.executor.isSucceeded()) {
      this.setStage(
        "COOLING_RECOVERY",
        "Hardware repair complete; waiting for physical thermal cooldown to safe threshold"
      );
    }
    return next;
  }

  evaluatePostStep(world: WorldState): WorldState {
    if (this.stage !== "COOLING_RECOVERY") {
      return world;
    }

    const compute = world.buildings.compute_block_a;
    const expectedTargetGpus =
      compute.stagedPowerLimitPct > 0
        ? Math.round(compute.gpuTotal * (compute.stagedPowerLimitPct / 100))
        : compute.gpuTotal;
    if (
      compute.coolingPumpStatus === "NOMINAL" &&
      compute.inspectorCleared &&
      !compute.powerIsolated &&
      compute.temperatureC <= compute.safeResumeTempC &&
      compute.gpuAvailable >= expectedTargetGpus
    ) {
      const next = cloneWorldState(world);
      if (next.activeIncident) {
        const resolved = {
          ...next.activeIncident,
          status: "RESOLVED" as const,
          resolved_at_tick: next.tick,
        };
        next.resolvedIncidents.push(resolved);
        next.activeIncident = null;
        this.emit("incident.resolved", {
          incident: resolved,
          final_temp_c: compute.temperatureC,
          gpu_available: compute.gpuAvailable,
        });
      }
      for (const role of ALL_ROLES) {
        this.setAgentStatus(role, "IDLE", "Nominal operations restored");
      }
      this.setStage(
        "RESOLVED",
        "Compute Block A cooled to safe operating band; full GPU revenue restored"
      );
      return next;
    }

    return world;
  }
}
