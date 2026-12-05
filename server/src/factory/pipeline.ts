import type { AgentTraceCallbacks } from "../agents/tools.js";
import {
  createRunbook,
  type AgentBadgeStatus,
  type AgentRole,
  type AgentStatusState,
  type FactoryEvent,
  type FactoryEventType,
  type FieldDiagnosisResult,
  type OperatorConstraint,
  type PipelineStage,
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
import { auditRunbookPolicy } from "./reviewPolicy.js";

export interface SoftwareFactoryPipelineOptions {
  adapter: FactoryAgentAdapter;
  maxRevisions?: number;
  respectThoughtDelays?: boolean;
  getConstraints?: () => OperatorConstraint[];
  onEvent?: (event: FactoryEvent) => void;
}

export interface ProcessIncidentResult {
  world: WorldState;
  triage: TriageResult;
  diagnosis: FieldDiagnosisResult;
  runbooks: Runbook[];
  approvedRunbook: Runbook;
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
  private readonly respectThoughtDelays: boolean;
  private readonly getConstraints?: () => OperatorConstraint[];
  private readonly onEvent?: (event: FactoryEvent) => void;

  private stage: PipelineStage = "IDLE";
  private eventSeq = 0;
  private runbooks: Runbook[] = [];
  private executor: RunbookExecutor | null = null;
  private readonly agentStatuses = new Map<AgentRole, AgentStatusState>();

  constructor(options: SoftwareFactoryPipelineOptions) {
    this.adapter = options.adapter;
    this.maxRevisions = options.maxRevisions ?? 3;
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
    this.resetAgentStatuses();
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

      const policy = auditRunbookPolicy(runbook);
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

    // Phase 4: Hand off approved & signed Runbook to single RunbookExecutor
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

    this.setStage(
      "EXECUTING",
      `Executing approved Runbook v${approvedRunbook.version}`
    );

    return {
      world: currentWorld,
      triage: triageOut.result,
      diagnosis: diagnosisOut.result,
      runbooks: this.getRunbooks(),
      approvedRunbook,
    };
  }

  tickExecution(world: WorldState): WorldState {
    if (!this.executor || this.stage !== "EXECUTING") {
      return world;
    }
    const next = this.executor.tick(world);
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
    if (
      compute.coolingPumpStatus === "NOMINAL" &&
      compute.inspectorCleared &&
      !compute.powerIsolated &&
      compute.temperatureC <= compute.safeResumeTempC &&
      compute.gpuAvailable >= compute.gpuTotal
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
