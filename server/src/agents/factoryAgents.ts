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
import { AGENT_INSTRUCTIONS } from "./prompts.js";
import { createFactoryTools, type AgentTraceCallbacks } from "./tools.js";

export { AGENT_INSTRUCTIONS };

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
  target_base_kw: z.number().nullable(),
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
  const agent =
    req.handoffs && req.handoffs.length > 0
      ? Agent.create({
          name: req.agentName,
          model: req.model,
          instructions: req.instructions,
          tools: req.tools ?? [],
          handoffs: req.handoffs,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          outputType: req.outputSchema as any,
        })
      : new Agent({
          name: req.agentName,
          model: req.model,
          instructions: req.instructions,
          tools: req.tools ?? [],
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          outputType: req.outputSchema as any,
        });

  const result = await run(agent, req.prompt);
  if (!result.finalOutput) {
    throw new Error(`Agent ${req.agentName} returned no structured output`);
  }
  return req.outputSchema.parse(result.finalOutput);
}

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
