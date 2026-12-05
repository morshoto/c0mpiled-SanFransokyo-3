import { Agent, run } from "@openai/agents";
import { z } from "zod";
import {
  BuildingIdSchema,
  FieldAgentRoleSchema,
  ReviewDecisionStatusSchema,
  RunbookActionTypeSchema,
  SafetyPreconditionSchema,
  TriageResultSchema,
  type RunbookStep,
} from "../domain/index.js";
import type {
  AdapterDiagnosisOutput,
  AdapterPlanOutput,
  AdapterReviewOutput,
  AdapterTriageOutput,
  DiagnosisContext,
  FactoryAgentAdapter,
  PlanContext,
  ReviewContext,
  TriageContext,
} from "../factory/adapter.js";

export class MissingOpenAiApiKeyError extends Error {
  constructor() {
    super(
      "OPENAI_API_KEY is required to run ORBIT FOUNDRY in LIVE mode (switch to REPLAY or RULES mode, or configure a fallbackAdapter)."
    );
    this.name = "MissingOpenAiApiKeyError";
  }
}

// Strict OpenAI Structured Outputs schemas (explicit keys, no open z.record)
const TriageAgentOutputSchema = TriageResultSchema.extend({
  thought: z.string().min(1),
});

const ThermalFieldOutputSchema = z.object({
  thermal_report: z.string().min(1),
  failed_component: z.string().min(1),
  thought: z.string().min(1),
});

const GridFieldOutputSchema = z.object({
  grid_report: z.string().min(1),
  requires_power_isolation: z.boolean(),
  thought: z.string().min(1),
});

const StrictStepParamsSchema = z.object({
  circuit: z.string().nullable(),
  part_type: z.enum(["cooling_pump"]).nullable(),
  source_building: BuildingIdSchema.nullable(),
  pump_slot: z.string().nullable(),
  min_pct: z.number().nullable(),
  stages_pct: z.array(z.number()).nullable(),
  target_pct: z.number().nullable(),
});

const StrictRunbookStepSchema = z.object({
  step_id: z.string().min(1),
  assigned_agent: FieldAgentRoleSchema,
  action_type: RunbookActionTypeSchema,
  target_building: BuildingIdSchema,
  params: StrictStepParamsSchema,
  depends_on: z.array(z.string()),
  safety_preconditions: z.array(SafetyPreconditionSchema),
});

const PlannerAgentOutputSchema = z.object({
  rationale: z.string().min(1),
  thought: z.string().min(1),
  steps: z.array(StrictRunbookStepSchema).min(1),
});

const ReviewerAgentOutputSchema = z.object({
  status: ReviewDecisionStatusSchema,
  reviewer_comment: z.string().min(1),
  missing_checks: z.array(z.string()),
  thought: z.string().min(1),
});

export interface LiveRunnerRequest<TOutput> {
  agentName: string;
  instructions: string;
  prompt: string;
  model: string;
  outputSchema: z.ZodType<TOutput>;
}

export type LiveStructuredRunner = <TOutput>(
  req: LiveRunnerRequest<TOutput>
) => Promise<TOutput>;

export interface LiveAgentAdapterOptions {
  apiKey?: string;
  model?: string;
  fallbackAdapter?: FactoryAgentAdapter;
  runner?: LiveStructuredRunner;
}

function normalizeStepParams(
  raw: Record<string, unknown>
): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (val !== null && val !== undefined) {
      clean[key] = val;
    }
  }
  return clean;
}

async function defaultOpenAiAgentsRunner<TOutput>(
  req: LiveRunnerRequest<TOutput>
): Promise<TOutput> {
  const agent = new Agent({
    name: req.agentName,
    model: req.model,
    instructions: req.instructions,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    outputType: req.outputSchema as any,
  });

  const result = await run(agent, req.prompt);
  if (!result.finalOutput) {
    throw new Error(`Agent ${req.agentName} returned no structured output`);
  }
  return req.outputSchema.parse(result.finalOutput);
}

/**
 * LIVE mode adapter powered by @openai/agents with Zod Structured Outputs.
 * Runs distinct agent personas (TRIAGE, THERMAL_FIELD, GRID_FIELD, PLANNER, REVIEWER)
 * and passes rejection feedback across planner revisions.
 */
export class LiveAgentAdapter implements FactoryAgentAdapter {
  readonly mode = "LIVE" as const;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly fallbackAdapter?: FactoryAgentAdapter;
  private readonly runner: LiveStructuredRunner;
  private readonly plannerHistory: string[] = [];

  constructor(options: LiveAgentAdapterOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.OPENAI_API_KEY ?? "";
    this.model = options.model ?? process.env.OPENAI_MODEL ?? "gpt-4.1-mini";
    this.fallbackAdapter = options.fallbackAdapter;
    this.runner = options.runner ?? defaultOpenAiAgentsRunner;
  }

  private ensureKeyOrFallback(): FactoryAgentAdapter | null {
    if (this.apiKey.trim().length > 0) {
      return null;
    }
    if (this.fallbackAdapter) {
      return this.fallbackAdapter;
    }
    throw new MissingOpenAiApiKeyError();
  }

  async triage(ctx: TriageContext): Promise<AdapterTriageOutput> {
    const fallback = this.ensureKeyOrFallback();
    if (fallback) return fallback.triage(ctx);

    this.plannerHistory.length = 0;

    const out = await this.runner({
      agentName: "ORBIT_TRIAGE",
      model: this.model,
      instructions:
        "You are ORBIT FOUNDRY Triage AI. Classify lunar infrastructure incidents rapidly into urgency, probable_cause, field_diagnosis_required, summary, and a concise thought.",
      prompt: JSON.stringify({
        incident: ctx.incident,
        compute_block_a: ctx.world.buildings.compute_block_a,
        radiator_bank: ctx.world.buildings.radiator_bank,
        power_grid: ctx.world.powerGrid,
      }),
      outputSchema: TriageAgentOutputSchema,
    });

    return {
      result: {
        urgency: out.urgency,
        probable_cause: out.probable_cause,
        field_diagnosis_required: out.field_diagnosis_required,
        summary: out.summary,
      },
      thoughts: [{ agent: "PLANNER", message: out.thought }],
    };
  }

  async diagnose(ctx: DiagnosisContext): Promise<AdapterDiagnosisOutput> {
    const fallback = this.ensureKeyOrFallback();
    if (fallback) return fallback.diagnose(ctx);

    const [thermalOut, gridOut] = await Promise.all([
      this.runner({
        agentName: "THERMAL_FIELD",
        model: this.model,
        instructions:
          "You are THERMAL field AI on the lunar surface. Inspect cooling telemetry and report thermal_report, failed_component, and thought.",
        prompt: JSON.stringify({
          incident: ctx.incident,
          triage: ctx.triage,
          compute_block_a: ctx.world.buildings.compute_block_a,
          radiator_bank: ctx.world.buildings.radiator_bank,
        }),
        outputSchema: ThermalFieldOutputSchema,
      }),
      this.runner({
        agentName: "GRID_FIELD",
        model: this.model,
        instructions:
          "You are GRID field AI on the lunar surface. Inspect electrical circuits and battery reserve and report grid_report, requires_power_isolation, and thought.",
        prompt: JSON.stringify({
          incident: ctx.incident,
          compute_block_a: ctx.world.buildings.compute_block_a,
          power_grid: ctx.world.powerGrid,
        }),
        outputSchema: GridFieldOutputSchema,
      }),
    ]);

    return {
      result: {
        thermal_report: thermalOut.thermal_report,
        grid_report: gridOut.grid_report,
        failed_component: thermalOut.failed_component,
        requires_power_isolation: gridOut.requires_power_isolation,
        measured_temp_c: ctx.world.buildings.compute_block_a.temperatureC,
        measured_battery_reserve_pct: ctx.world.powerGrid.batteryReservePct,
      },
      thoughts: [
        { agent: "THERMAL", message: thermalOut.thought },
        { agent: "GRID", message: gridOut.thought },
      ],
    };
  }

  async planRunbook(ctx: PlanContext): Promise<AdapterPlanOutput> {
    const fallback = this.ensureKeyOrFallback();
    if (fallback) return fallback.planRunbook(ctx);

    const promptPayload = {
      version: ctx.version,
      incident: ctx.incident,
      triage: ctx.triage,
      diagnosis: ctx.diagnosis,
      warehouse_inventory: ctx.world.buildings.warehouse.inventory,
      previous_history: this.plannerHistory,
      previous_review_feedback: ctx.previousFeedback ?? null,
    };

    const out = await this.runner({
      agentName: "ORBIT_PLANNER",
      model: this.model,
      instructions:
        "You are PLANNER in ORBIT FOUNDRY Software Factory. Produce a valid DAG of Runbook steps using GRID, CARGO, THERMAL, INSPECTOR. Always parallelize independent steps (power isolation + spare part dispatch), enforce POWER_ISOLATED and SPARE_PART_DELIVERED safety preconditions before pump replacement, and incorporate any REVIEWER rejection feedback immediately.",
      prompt: JSON.stringify(promptPayload),
      outputSchema: PlannerAgentOutputSchema,
    });

    this.plannerHistory.push(
      `v${ctx.version} rationale: ${out.rationale}; previous feedback: ${ctx.previousFeedback?.status ?? "NONE"}`
    );

    const steps: RunbookStep[] = out.steps.map((s) => ({
      ...s,
      params: normalizeStepParams(s.params as Record<string, unknown>),
    }));

    return {
      steps,
      rationale: out.rationale,
      thoughts: [{ agent: "PLANNER", message: out.thought }],
    };
  }

  async reviewRunbook(ctx: ReviewContext): Promise<AdapterReviewOutput> {
    const fallback = this.ensureKeyOrFallback();
    if (fallback) return fallback.reviewRunbook(ctx);

    const out = await this.runner({
      agentName: "ORBIT_REVIEWER",
      model: this.model,
      instructions:
        "You are independent REVIEWER in ORBIT FOUNDRY. You never write Runbook code. Strictly audit the Runbook and Twin Sandbox result for electrical isolation preconditions, battery reserve verification (CHECK_BATTERY_RESERVE), staged load-limited re-energization (STAGED_REENERGIZE), zero blackouts, and INSPECTOR sign-off. REJECT if any check fails.",
      prompt: JSON.stringify({
        incident: ctx.incident,
        diagnosis: ctx.diagnosis,
        runbook: ctx.runbook,
        sandbox_test_result: ctx.sandboxResult,
      }),
      outputSchema: ReviewerAgentOutputSchema,
    });

    return {
      decision: {
        status: out.status,
        reviewer_comment: out.reviewer_comment,
        missing_checks: out.missing_checks,
      },
      thoughts: [{ agent: "REVIEWER", message: out.thought }],
    };
  }
}
