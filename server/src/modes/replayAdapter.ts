import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  AdapterDiagnosisOutput,
  AdapterPlanOutput,
  AdapterReviewOutput,
  AdapterTriageOutput,
  DiagnosisContext,
  FactoryAgentAdapter,
  PlanContext,
  ReplanContext,
  ReviewContext,
  TriageContext,
} from "../factory/adapter.js";
import { RulesAgentAdapter } from "./rulesAdapter.js";
import {
  ReplayRecordingSchema,
  type RecordedRevision,
  type ReplayRecording,
} from "./replaySchema.js";

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_RECORDING_PATH = resolve(
  CURRENT_DIR,
  "../../recordings/cooling-pump-best-take.json"
);

export function loadReplayRecordingFromFile(filePath: string): ReplayRecording {
  const raw = readFileSync(filePath, "utf-8");
  return ReplayRecordingSchema.parse(JSON.parse(raw));
}

export function loadDefaultReplayRecording(): ReplayRecording {
  return loadReplayRecordingFromFile(DEFAULT_RECORDING_PATH);
}

/**
 * Wraps any FactoryAgentAdapter (LIVE or RULES) and captures a ReplayRecording JSON
 * so a best-take live run can be persisted and replayed deterministically later.
 */
export class SessionRecorderAdapter implements FactoryAgentAdapter {
  private readonly inner: FactoryAgentAdapter;
  private scenarioId = "cooling_pump_failure";
  private triageCapture: ReplayRecording["triage"] | null = null;
  private diagnosisCapture: ReplayRecording["diagnosis"] | null = null;
  private revisions: RecordedRevision[] = [];
  private pendingPlan: {
    version: number;
    plan: RecordedRevision["plan"];
  } | null = null;

  constructor(inner: FactoryAgentAdapter) {
    this.inner = inner;
  }

  get mode() {
    return this.inner.mode;
  }

  resetRecording(): void {
    this.triageCapture = null;
    this.diagnosisCapture = null;
    this.revisions = [];
    this.pendingPlan = null;
  }

  getRecording(): ReplayRecording | null {
    if (
      !this.triageCapture ||
      !this.diagnosisCapture ||
      this.revisions.length === 0
    ) {
      return null;
    }

    return ReplayRecordingSchema.parse({
      recording_id: `rec-${this.scenarioId}-${Date.now()}`,
      scenario_id: this.scenarioId,
      recorded_at: new Date().toISOString(),
      source_mode: this.inner.mode,
      triage: this.triageCapture,
      diagnosis: this.diagnosisCapture,
      revisions: this.revisions,
    });
  }

  async triage(ctx: TriageContext): Promise<AdapterTriageOutput> {
    this.resetRecording();
    this.scenarioId = ctx.incident.scenario_id;
    const out = await this.inner.triage(ctx);
    this.triageCapture = structuredClone(out);
    return out;
  }

  async diagnose(ctx: DiagnosisContext): Promise<AdapterDiagnosisOutput> {
    const out = await this.inner.diagnose(ctx);
    this.diagnosisCapture = structuredClone(out);
    return out;
  }

  async planRunbook(ctx: PlanContext): Promise<AdapterPlanOutput> {
    const out = await this.inner.planRunbook(ctx);
    this.pendingPlan = {
      version: ctx.version,
      plan: structuredClone(out),
    };
    return out;
  }

  async reviewRunbook(ctx: ReviewContext): Promise<AdapterReviewOutput> {
    const out = await this.inner.reviewRunbook(ctx);
    if (this.pendingPlan && this.pendingPlan.version === ctx.runbook.version) {
      this.revisions.push({
        version: this.pendingPlan.version,
        plan: this.pendingPlan.plan,
        review: structuredClone(out),
      });
      this.pendingPlan = null;
    }
    return out;
  }

  async replanOnFailure(ctx: ReplanContext): Promise<AdapterPlanOutput> {
    if (this.inner.replanOnFailure) {
      return this.inner.replanOnFailure(ctx);
    }
    return new RulesAgentAdapter().replanOnFailure(ctx);
  }
}

/**
 * Replays recorded agent reasoning, Runbook drafts, and review decisions
 * while Twin Sandbox and Production Physics execute completely live.
 */
export class ReplayAgentAdapter implements FactoryAgentAdapter {
  readonly mode = "REPLAY" as const;
  private readonly recording: ReplayRecording;

  constructor(recording: ReplayRecording) {
    this.recording = ReplayRecordingSchema.parse(recording);
  }

  getRecording(): ReplayRecording {
    return structuredClone(this.recording);
  }

  async triage(_ctx: TriageContext): Promise<AdapterTriageOutput> {
    return structuredClone(this.recording.triage);
  }

  async diagnose(_ctx: DiagnosisContext): Promise<AdapterDiagnosisOutput> {
    return structuredClone(this.recording.diagnosis);
  }

  async planRunbook(ctx: PlanContext): Promise<AdapterPlanOutput> {
    const rev =
      this.recording.revisions.find((r) => r.version === ctx.version) ??
      this.recording.revisions[this.recording.revisions.length - 1];
    if (!rev) {
      throw new Error("Replay recording contains no runbook revisions");
    }
    return structuredClone(rev.plan);
  }

  async reviewRunbook(ctx: ReviewContext): Promise<AdapterReviewOutput> {
    const rev =
      this.recording.revisions.find((r) => r.version === ctx.runbook.version) ??
      this.recording.revisions[this.recording.revisions.length - 1];
    if (!rev) {
      throw new Error("Replay recording contains no review decisions");
    }
    return structuredClone(rev.review);
  }

  async replanOnFailure(ctx: ReplanContext): Promise<AdapterPlanOutput> {
    return new RulesAgentAdapter().replanOnFailure(ctx);
  }
}
