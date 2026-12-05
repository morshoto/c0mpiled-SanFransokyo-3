import { Agent, handoff, run, type FunctionTool, type Handoff } from "@openai/agents";
import { z } from "zod";
import {
  BuildingIdSchema,
  FieldAgentRoleSchema,
  ReviewDecisionStatusSchema,
  RunbookActionTypeSchema,
  SafetyPreconditionSchema,
  TriageResultSchema,
  type OperatorConstraint,
  type WorldState,
} from "../domain/index.js";
import { createFactoryTools, type AgentTraceCallbacks } from "./tools.js";

// Strict OpenAI Structured Outputs schemas (explicit keys, no open z.record)
export const TriageAgentOutputSchema = TriageResultSchema.extend({
  handoff_roles: z.array(FieldAgentRoleSchema).min(1),
  thought: z.string().min(1),
});

export const ThermalFieldOutputSchema = z.object({
  thermal_report: z.string().min(1),
  failed_component: z.string().min(1),
  thought: z.string().min(1),
});

export const GridFieldOutputSchema = z.object({
  grid_report: z.string().min(1),
  requires_power_isolation: z.boolean(),
  thought: z.string().min(1),
});

export const CargoFieldOutputSchema = z.object({
  cargo_report: z.string().min(1),
  spare_available: z.boolean(),
  thought: z.string().min(1),
});

export const InspectorFieldOutputSchema = z.object({
  inspector_criteria: z.string().min(1),
  thought: z.string().min(1),
});

export const StrictStepParamsSchema = z.object({
  circuit: z.string().nullable(),
  part_type: z.enum(["cooling_pump"]).nullable(),
  source_building: BuildingIdSchema.nullable(),
  pump_slot: z.string().nullable(),
  min_pct: z.number().nullable(),
  stages_pct: z.array(z.number()).nullable(),
  target_pct: z.number().nullable(),
  target_base_kw: z.number().nullable().optional(),
});

export const StrictRunbookStepSchema = z.object({
  step_id: z.string().min(1),
  assigned_agent: FieldAgentRoleSchema,
  action_type: RunbookActionTypeSchema,
  target_building: BuildingIdSchema,
  params: StrictStepParamsSchema,
  depends_on: z.array(z.string()),
  safety_preconditions: z.array(SafetyPreconditionSchema),
});

export const PlannerAgentOutputSchema = z.object({
  rationale: z.string().min(1),
  thought: z.string().min(1),
  steps: z.array(StrictRunbookStepSchema).min(1),
});

export const ReviewerAgentOutputSchema = z.object({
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
  tools?: FunctionTool<any, any, any>[];
  handoffs?: Handoff<any, any>[];
}

export type LiveStructuredRunner = <TOutput>(
  req: LiveRunnerRequest<TOutput>
) => Promise<TOutput>;

export function normalizeStepParams(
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

export async function defaultOpenAiAgentsRunner<TOutput>(
  req: LiveRunnerRequest<TOutput>
): Promise<TOutput> {
  const agent = new Agent({
    name: req.agentName,
    model: req.model,
    instructions: req.instructions,
    tools: req.tools ?? [],
    handoffs: req.handoffs ?? [],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    outputType: req.outputSchema as any,
  });

  const result = await run(agent, req.prompt);
  if (!result.finalOutput) {
    throw new Error(`Agent ${req.agentName} returned no structured output`);
  }
  return req.outputSchema.parse(result.finalOutput);
}

export const AGENT_INSTRUCTIONS = {
  TRIAGE:
    "You are ORBIT FOUNDRY Triage AI. Use your inspection tools to verify lunar campus telemetry before classifying urgency, probable_cause, field_diagnosis_required, handoff_roles (choose relevant field specialists among THERMAL, GRID, CARGO, INSPECTOR), summary, and a concise thought.",
  THERMAL:
    "You are THERMAL field AI on the lunar surface. Use inspect_building_telemetry and estimate_rover_eta to inspect cooling loops and report thermal_report, failed_component, and thought.",
  GRID:
    "You are GRID field AI on the lunar surface. Use inspect_power_grid and inspect_building_telemetry to verify electrical isolation requirements and battery reserve, reporting grid_report, requires_power_isolation, and thought.",
  CARGO:
    "You are CARGO logistics AI on the lunar surface. Use inspect_warehouse_inventory and estimate_rover_eta to verify spare part stock and delivery feasibility, reporting cargo_report, spare_available, and thought.",
  INSPECTOR:
    "You are INSPECTOR safety clearance AI. Use inspect_building_telemetry and inspect_power_grid to define explicit thermal, voltage, and zero-blackout verification criteria before service resumption.",
  PLANNER:
    "You are PLANNER in ORBIT FOUNDRY Software Factory. Always inspect_active_constraints and live telemetry tools as needed, produce a valid DAG of Runbook steps using GRID, CARGO, THERMAL, INSPECTOR, parallelize independent steps (power isolation + spare part dispatch), enforce POWER_ISOLATED and SPARE_PART_DELIVERED preconditions before pump replacement, use preview_runbook_in_sandbox to self-check before finalizing, and incorporate any REVIEWER feedback immediately.",
  REVIEWER:
    "You are independent REVIEWER in ORBIT FOUNDRY. You never write Runbook code. Use inspect_active_constraints and inspect_power_grid to audit the Runbook and Twin Sandbox result for electrical isolation preconditions, battery reserve verification (CHECK_BATTERY_RESERVE), staged load-limited re-energization (STAGED_REENERGIZE), zero blackouts, operator constraints, and INSPECTOR sign-off. REJECT if any check fails.",
} as const;

export interface FactoryAgentSuiteOptions {
  model: string;
  world: WorldState;
  incidentId?: string;
  constraints?: OperatorConstraint[];
  getConstraints?: () => OperatorConstraint[];
  trace?: AgentTraceCallbacks;
}

export interface FactoryAgentSuite {
  triage: Agent<any, any>;
  thermal: Agent<any, any>;
  grid: Agent<any, any>;
  cargo: Agent<any, any>;
  inspector: Agent<any, any>;
  planner: Agent<any, any>;
  reviewer: Agent<any, any>;
  triageHandoffs: Handoff<any, any>[];
}

export function buildFactoryAgentSuite(
  options: FactoryAgentSuiteOptions
): FactoryAgentSuite {
  const { model, world, incidentId, constraints, getConstraints, trace } = options;

  const thermalTools = createFactoryTools({
    agent: "THERMAL",
    world,
    incidentId,
    constraints,
    getConstraints,
    includeSandboxPreview: false,
    trace,
  });

  const gridTools = createFactoryTools({
    agent: "GRID",
    world,
    incidentId,
    constraints,
    getConstraints,
    includeSandboxPreview: false,
    trace,
  });

  const cargoTools = createFactoryTools({
    agent: "CARGO",
    world,
    incidentId,
    constraints,
    getConstraints,
    includeSandboxPreview: false,
    trace,
  });

  const inspectorTools = createFactoryTools({
    agent: "INSPECTOR",
    world,
    incidentId,
    constraints,
    getConstraints,
    includeSandboxPreview: false,
    trace,
  });

  const plannerTools = createFactoryTools({
    agent: "PLANNER",
    world,
    incidentId,
    constraints,
    getConstraints,
    includeSandboxPreview: true,
    maxSandboxPreviews: 2,
    trace,
  });

  const reviewerTools = createFactoryTools({
    agent: "REVIEWER",
    world,
    incidentId,
    constraints,
    getConstraints,
    includeSandboxPreview: false,
    trace,
  });

  const thermal = new Agent({
    name: "THERMAL_FIELD",
    model,
    instructions: AGENT_INSTRUCTIONS.THERMAL,
    tools: thermalTools,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    outputType: ThermalFieldOutputSchema as any,
  });

  const grid = new Agent({
    name: "GRID_FIELD",
    model,
    instructions: AGENT_INSTRUCTIONS.GRID,
    tools: gridTools,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    outputType: GridFieldOutputSchema as any,
  });

  const cargo = new Agent({
    name: "CARGO_FIELD",
    model,
    instructions: AGENT_INSTRUCTIONS.CARGO,
    tools: cargoTools,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    outputType: CargoFieldOutputSchema as any,
  });

  const inspector = new Agent({
    name: "INSPECTOR_FIELD",
    model,
    instructions: AGENT_INSTRUCTIONS.INSPECTOR,
    tools: inspectorTools,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    outputType: InspectorFieldOutputSchema as any,
  });

  const triageHandoffs: Handoff<any, any>[] = [
    handoff(thermal, {
      onHandoff: () =>
        trace?.onHandoff?.({
          from: "PLANNER",
          to: "THERMAL",
          reason: "Cooling loop thermal telemetry inspection",
        }),
    }),
    handoff(grid, {
      onHandoff: () =>
        trace?.onHandoff?.({
          from: "PLANNER",
          to: "GRID",
          reason: "Subcircuit isolation and battery reserve audit",
        }),
    }),
    handoff(cargo, {
      onHandoff: () =>
        trace?.onHandoff?.({
          from: "PLANNER",
          to: "CARGO",
          reason: "Warehouse spare parts stock and dispatch ETA check",
        }),
    }),
  ];

  const triageTools = createFactoryTools({
    agent: "PLANNER",
    world,
    incidentId,
    constraints,
    getConstraints,
    includeSandboxPreview: false,
    trace,
  });

  const triage = Agent.create({
    name: "ORBIT_TRIAGE",
    model,
    instructions: AGENT_INSTRUCTIONS.TRIAGE,
    tools: triageTools,
    handoffs: triageHandoffs,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    outputType: TriageAgentOutputSchema as any,
  });

  const planner = new Agent({
    name: "ORBIT_PLANNER",
    model,
    instructions: AGENT_INSTRUCTIONS.PLANNER,
    tools: plannerTools,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    outputType: PlannerAgentOutputSchema as any,
  });

  const reviewer = new Agent({
    name: "ORBIT_REVIEWER",
    model,
    instructions: AGENT_INSTRUCTIONS.REVIEWER,
    tools: reviewerTools,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    outputType: ReviewerAgentOutputSchema as any,
  });

  return {
    triage,
    thermal,
    grid,
    cargo,
    inspector,
    planner,
    reviewer,
    triageHandoffs,
  };
}
