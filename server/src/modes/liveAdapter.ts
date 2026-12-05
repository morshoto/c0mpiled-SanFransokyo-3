import {
  AGENT_INSTRUCTIONS,
  buildFactoryAgentSuite,
  CargoFieldOutputSchema,
  defaultOpenAiAgentsRunner,
  GridFieldOutputSchema,
  InspectorFieldOutputSchema,
  normalizeStepParams,
  PlannerAgentOutputSchema,
  ReviewerAgentOutputSchema,
  ThermalFieldOutputSchema,
  TriageAgentOutputSchema,
  type LiveRunnerRequest,
  type LiveStructuredRunner,
} from "../agents/factoryAgents.js";
import type { FieldAgentRole, RunbookStep } from "../domain/index.js";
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

export type { LiveRunnerRequest, LiveStructuredRunner };

export class MissingOpenAiApiKeyError extends Error {
  constructor() {
    super(
      "OPENAI_API_KEY is required to run ORBIT FOUNDRY in LIVE mode (switch to REPLAY or RULES mode, or configure a fallbackAdapter)."
    );
    this.name = "MissingOpenAiApiKeyError";
  }
}

export interface LiveAgentAdapterOptions {
  apiKey?: string;
  model?: string;
  fallbackAdapter?: FactoryAgentAdapter;
  runner?: LiveStructuredRunner;
}

/**
 * LIVE mode adapter powered by @openai/agents with Function Tools, Handoffs,
 * and Zod Structured Outputs. Delegates agent/tool construction to factoryAgents.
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

    const suite = buildFactoryAgentSuite({
      model: this.model,
      world: ctx.world,
      incidentId: ctx.incident.incident_id,
      constraints: ctx.constraints,
      trace: ctx.trace,
    });

    const out = await this.runner({
      agentName: "ORBIT_TRIAGE",
      model: this.model,
      instructions: AGENT_INSTRUCTIONS.TRIAGE,
      tools: suite.triage.tools as LiveRunnerRequest<unknown>["tools"],
      handoffs: suite.triageHandoffs,
      prompt: JSON.stringify({
        incident: ctx.incident,
        compute_block_a: ctx.world.buildings.compute_block_a,
        radiator_bank: ctx.world.buildings.radiator_bank,
        power_grid: ctx.world.powerGrid,
        warehouse: ctx.world.buildings.warehouse,
      }),
      outputSchema: TriageAgentOutputSchema,
    });

    const handoffRoles: FieldAgentRole[] | undefined = Array.isArray(
      out.handoff_roles
    )
      ? out.handoff_roles
      : undefined;

    for (const target of handoffRoles ?? ["THERMAL", "GRID"]) {
      ctx.trace?.onHandoff?.({
        from: "PLANNER",
        to: target,
        reason: `Triage delegated ${ctx.incident.scenario_id} inspection to ${target}`,
      });
    }

    return {
      result: {
        urgency: out.urgency,
        probable_cause: out.probable_cause,
        field_diagnosis_required: out.field_diagnosis_required,
        summary: out.summary,
        ...(handoffRoles ? { handoff_roles: handoffRoles } : {}),
      },
      thoughts: [{ agent: "PLANNER", message: out.thought }],
    };
  }

  async diagnose(ctx: DiagnosisContext): Promise<AdapterDiagnosisOutput> {
    const fallback = this.ensureKeyOrFallback();
    if (fallback) return fallback.diagnose(ctx);

    const suite = buildFactoryAgentSuite({
      model: this.model,
      world: ctx.world,
      incidentId: ctx.incident.incident_id,
      constraints: ctx.constraints,
      trace: ctx.trace,
    });

    const requestedHandoffs = ctx.triage.handoff_roles;
    const includeCargo = requestedHandoffs?.includes("CARGO") ?? false;
    const includeInspector = requestedHandoffs !== undefined;

    const [thermalOut, gridOut, cargoOut, inspectorOut] = await Promise.all([
      this.runner({
        agentName: "THERMAL_FIELD",
        model: this.model,
        instructions: AGENT_INSTRUCTIONS.THERMAL,
        tools: suite.thermal.tools as LiveRunnerRequest<unknown>["tools"],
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
        instructions: AGENT_INSTRUCTIONS.GRID,
        tools: suite.grid.tools as LiveRunnerRequest<unknown>["tools"],
        prompt: JSON.stringify({
          incident: ctx.incident,
          compute_block_a: ctx.world.buildings.compute_block_a,
          power_grid: ctx.world.powerGrid,
        }),
        outputSchema: GridFieldOutputSchema,
      }),
      includeCargo
        ? this.runner({
            agentName: "CARGO_FIELD",
            model: this.model,
            instructions: AGENT_INSTRUCTIONS.CARGO,
            tools: suite.cargo.tools as LiveRunnerRequest<unknown>["tools"],
            prompt: JSON.stringify({
              incident: ctx.incident,
              warehouse: ctx.world.buildings.warehouse,
              cargo_rover: ctx.world.robots.CARGO,
            }),
            outputSchema: CargoFieldOutputSchema,
          })
        : Promise.resolve(null),
      includeInspector
        ? this.runner({
            agentName: "INSPECTOR_FIELD",
            model: this.model,
            instructions: AGENT_INSTRUCTIONS.INSPECTOR,
            tools: suite.inspector.tools as LiveRunnerRequest<unknown>["tools"],
            prompt: JSON.stringify({
              incident: ctx.incident,
              compute_block_a: ctx.world.buildings.compute_block_a,
              power_grid: ctx.world.powerGrid,
              constraints: ctx.constraints ?? [],
            }),
            outputSchema: InspectorFieldOutputSchema,
          })
        : Promise.resolve(null),
    ]);

    const thoughts: AdapterDiagnosisOutput["thoughts"] = [
      { agent: "THERMAL", message: thermalOut.thought },
      { agent: "GRID", message: gridOut.thought },
    ];
    if (cargoOut) {
      thoughts.push({ agent: "CARGO", message: cargoOut.thought });
    }
    if (inspectorOut) {
      thoughts.push({ agent: "INSPECTOR", message: inspectorOut.thought });
    }

    return {
      result: {
        thermal_report: thermalOut.thermal_report,
        grid_report: gridOut.grid_report,
        ...(cargoOut ? { cargo_report: cargoOut.cargo_report } : {}),
        ...(inspectorOut
          ? { inspector_criteria: inspectorOut.inspector_criteria }
          : {}),
        failed_component: thermalOut.failed_component,
        requires_power_isolation: gridOut.requires_power_isolation,
        measured_temp_c: ctx.world.buildings.compute_block_a.temperatureC,
        measured_battery_reserve_pct: ctx.world.powerGrid.batteryReservePct,
      },
      thoughts,
    };
  }

  async planRunbook(ctx: PlanContext): Promise<AdapterPlanOutput> {
    const fallback = this.ensureKeyOrFallback();
    if (fallback) return fallback.planRunbook(ctx);

    const suite = buildFactoryAgentSuite({
      model: this.model,
      world: ctx.world,
      incidentId: ctx.incident.incident_id,
      constraints: ctx.constraints,
      trace: ctx.trace,
    });

    const promptPayload = {
      version: ctx.version,
      incident: ctx.incident,
      triage: ctx.triage,
      diagnosis: ctx.diagnosis,
      warehouse_inventory: ctx.world.buildings.warehouse.inventory,
      operator_constraints: ctx.constraints ?? [],
      previous_history: this.plannerHistory,
      previous_review_feedback: ctx.previousFeedback ?? null,
    };

    const out = await this.runner({
      agentName: "ORBIT_PLANNER",
      model: this.model,
      instructions: AGENT_INSTRUCTIONS.PLANNER,
      tools: suite.planner.tools as LiveRunnerRequest<unknown>["tools"],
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

    const suite = buildFactoryAgentSuite({
      model: this.model,
      world: ctx.world,
      incidentId: ctx.incident.incident_id,
      constraints: ctx.constraints,
      trace: ctx.trace,
    });

    const out = await this.runner({
      agentName: "ORBIT_REVIEWER",
      model: this.model,
      instructions: AGENT_INSTRUCTIONS.REVIEWER,
      tools: suite.reviewer.tools as LiveRunnerRequest<unknown>["tools"],
      prompt: JSON.stringify({
        incident: ctx.incident,
        diagnosis: ctx.diagnosis,
        runbook: ctx.runbook,
        sandbox_test_result: ctx.sandboxResult,
        operator_constraints: ctx.constraints ?? [],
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

  async replanOnFailure(ctx: ReplanContext): Promise<AdapterPlanOutput> {
    const fallback = this.ensureKeyOrFallback();
    if (fallback?.replanOnFailure) {
      return fallback.replanOnFailure(ctx);
    }

    const suite = buildFactoryAgentSuite({
      model: this.model,
      world: ctx.world,
      incidentId: ctx.incident.incident_id,
      constraints: ctx.constraints,
      trace: ctx.trace,
    });

    const out = await this.runner({
      agentName: "ORBIT_PLANNER",
      model: this.model,
      instructions: `${AGENT_INSTRUCTIONS.PLANNER} You are performing ADAPTIVE REPLANNING mid-execution. Inspect live telemetry, exclude already-completed physical changes, and use SHED_NON_CRITICAL_LOAD, RECHARGE_BATTERY_BUFFER, or REROUTE_SPARE_PART when needed to overcome mid-execution faults.`,
      tools: suite.planner.tools as LiveRunnerRequest<unknown>["tools"],
      prompt: JSON.stringify({
        mode: "ADAPTIVE_REPLAN",
        version: ctx.version,
        incident: ctx.incident,
        anomaly_reason: ctx.anomalyReason,
        execution_progress: ctx.executionProgress,
        failed_runbook: ctx.failedRunbook,
        world_buildings: ctx.world.buildings,
        power_grid: ctx.world.powerGrid,
        operator_constraints: ctx.constraints ?? [],
        previous_review_feedback: ctx.previousFeedback ?? null,
      }),
      outputSchema: PlannerAgentOutputSchema,
    });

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
}
