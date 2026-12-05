import { describe, expect, it, vi } from "vitest";
import { buildFactoryAgentSuite } from "../../src/agents/factoryAgents.js";
import type { FactoryEvent, RunbookStep } from "../../src/domain/index.js";
import { SoftwareFactoryPipeline } from "../../src/factory/index.js";
import {
  LiveAgentAdapter,
  RulesAgentAdapter,
  type LiveStructuredRunner,
} from "../../src/modes/index.js";
import {
  createInitialWorldState,
  defaultIncidentRegistry,
} from "../../src/sim/index.js";

const validStagedSteps: RunbookStep[] = [
  {
    step_id: "s1",
    assigned_agent: "GRID",
    action_type: "ISOLATE_SUBCIRCUIT",
    target_building: "compute_block_a",
    params: { circuit: "compute_sub_a" },
    depends_on: [],
    safety_preconditions: [],
  },
  {
    step_id: "s2",
    assigned_agent: "CARGO",
    action_type: "DISPATCH_SPARE_PART",
    target_building: "compute_block_a",
    params: { part_type: "cooling_pump", source_building: "warehouse" },
    depends_on: [],
    safety_preconditions: [],
  },
  {
    step_id: "s3",
    assigned_agent: "THERMAL",
    action_type: "REPLACE_COOLING_PUMP",
    target_building: "compute_block_a",
    params: { pump_slot: "pump_b" },
    depends_on: ["s1", "s2"],
    safety_preconditions: [
      { type: "POWER_ISOLATED", target_building: "compute_block_a", expected: true },
      {
        type: "SPARE_PART_DELIVERED",
        target_building: "compute_block_a",
        part_type: "cooling_pump",
      },
    ],
  },
  {
    step_id: "s4",
    assigned_agent: "GRID",
    action_type: "CHECK_BATTERY_RESERVE",
    target_building: "solar_array",
    params: { min_pct: 25 },
    depends_on: ["s3"],
    safety_preconditions: [{ type: "BATTERY_RESERVE_MIN_PCT", min_pct: 25 }],
  },
  {
    step_id: "s5",
    assigned_agent: "GRID",
    action_type: "STAGED_REENERGIZE",
    target_building: "compute_block_a",
    params: { stages_pct: [40, 75, 100] },
    depends_on: ["s4"],
    safety_preconditions: [
      { type: "PUMP_STATUS", target_building: "compute_block_a", expected: "NOMINAL" },
    ],
  },
  {
    step_id: "s6",
    assigned_agent: "INSPECTOR",
    action_type: "VERIFY_THERMAL_AND_VOLTAGE",
    target_building: "compute_block_a",
    params: {},
    depends_on: ["s5"],
    safety_preconditions: [],
  },
];

describe("Phase 1: Tool-Driven Factory Agents & Dynamic Handoffs", () => {
  it("constructs @openai/agents suite with role tools and TRIAGE -> specialist handoffs", () => {
    const { world } = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    );

    const suite = buildFactoryAgentSuite({
      model: "gpt-4.1-mini",
      world,
    });

    expect(suite.triage.name).toBe("ORBIT_TRIAGE");
    expect(suite.triage.handoffs.length).toBeGreaterThanOrEqual(3);
    expect(suite.thermal.name).toBe("THERMAL_FIELD");
    expect(suite.grid.name).toBe("GRID_FIELD");
    expect(suite.cargo.name).toBe("CARGO_FIELD");
    expect(suite.inspector.name).toBe("INSPECTOR_FIELD");
    expect(suite.planner.name).toBe("ORBIT_PLANNER");
    expect(suite.reviewer.name).toBe("ORBIT_REVIEWER");

    const plannerToolNames = suite.planner.tools.map((t) => t.name);
    expect(plannerToolNames).toContain("preview_runbook_in_sandbox");
    expect(plannerToolNames).toContain("inspect_active_constraints");

    const reviewerToolNames = suite.reviewer.tools.map((t) => t.name);
    expect(reviewerToolNames).not.toContain("preview_runbook_in_sandbox");
    expect(reviewerToolNames).toContain("inspect_active_constraints");
  });

  it("emits agent.tool_called, agent.tool_result, and agent.handoff SSE events in RULES mode", async () => {
    const events: FactoryEvent[] = [];
    const pipeline = new SoftwareFactoryPipeline({
      adapter: new RulesAgentAdapter(),
      onEvent: (evt) => events.push(evt),
    });

    const { world } = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    );

    const result = await pipeline.processIncident(world);
    expect(result.approvedRunbook.review_status.status).toBe("APPROVED");
    expect(result.diagnosis.cargo_report).toBeTruthy();
    expect(result.diagnosis.inspector_criteria).toBeTruthy();

    const toolCalledEvents = events.filter((e) => e.type === "agent.tool_called");
    const toolResultEvents = events.filter((e) => e.type === "agent.tool_result");
    const handoffEvents = events.filter((e) => e.type === "agent.handoff");

    expect(toolCalledEvents.length).toBeGreaterThanOrEqual(4);
    expect(toolResultEvents.length).toBe(toolCalledEvents.length);
    expect(handoffEvents.length).toBeGreaterThanOrEqual(2);

    const handoffTargets = handoffEvents.map((e) => e.payload.to);
    expect(handoffTargets).toContain("THERMAL");
    expect(handoffTargets).toContain("GRID");
    expect(handoffTargets).toContain("CARGO");
  });

  it("passes tools, handoffs, CARGO/INSPECTOR diagnosis, and sandbox preview hooks through LiveAgentAdapter", async () => {
    const seenAgents: string[] = [];
    const seenToolSets = new Map<string, string[]>();
    const events: FactoryEvent[] = [];

    const mockRunner: LiveStructuredRunner = vi.fn(async (req) => {
      seenAgents.push(req.agentName);
      if (req.tools) {
        seenToolSets.set(
          req.agentName,
          req.tools.map((t) => t.name)
        );
      }

      switch (req.agentName) {
        case "ORBIT_TRIAGE":
          return {
            urgency: "CRITICAL",
            probable_cause: "COOLING_LOOP",
            field_diagnosis_required: true,
            summary: "Compute Block A cooling pump failure.",
            handoff_roles: ["THERMAL", "GRID", "CARGO"],
            thought: "Handing off to THERMAL, GRID, and CARGO specialists.",
          };
        case "THERMAL_FIELD":
          return {
            thermal_report: "Pump B seized; loop thermal drop critical.",
            failed_component: "cooling_pump_b",
            thought: "Confirmed seized pump B.",
          };
        case "GRID_FIELD":
          return {
            grid_report: "Breaker isolation required; battery 76%.",
            requires_power_isolation: true,
            thought: "Confirmed electrical isolation path.",
          };
        case "CARGO_FIELD":
          return {
            cargo_report: "3 spare cooling pumps in warehouse; ETA 6 ticks.",
            spare_available: true,
            thought: "Spare pump stock verified in warehouse.",
          };
        case "INSPECTOR_FIELD":
          return {
            inspector_criteria:
              "Require NOMINAL pump status, zero blackouts, and temp <= 68C.",
            thought: "Set thermal and voltage clearance criteria.",
          };
        case "ORBIT_PLANNER":
          return {
            rationale: "Previewed staged recovery plan in Twin Sandbox.",
            thought: "Submitting verified staged Runbook.",
            steps: validStagedSteps,
          };
        case "ORBIT_REVIEWER":
          return {
            status: "APPROVED",
            reviewer_comment: "All safety checks and sandbox metrics passed.",
            missing_checks: [],
            thought: "Signing approved Runbook.",
          };
        default:
          throw new Error(`Unexpected agent: ${req.agentName}`);
      }
    });

    const adapter = new LiveAgentAdapter({
      apiKey: "test-key",
      runner: mockRunner,
    });
    const pipeline = new SoftwareFactoryPipeline({
      adapter,
      onEvent: (evt) => events.push(evt),
    });

    const { world } = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    );

    const res = await pipeline.processIncident(world);
    expect(res.approvedRunbook.version).toBe(1);
    expect(seenAgents).toContain("CARGO_FIELD");
    expect(seenAgents).toContain("INSPECTOR_FIELD");
    expect(seenToolSets.get("ORBIT_PLANNER")).toContain("preview_runbook_in_sandbox");
    expect(seenToolSets.get("CARGO_FIELD")).toContain("inspect_warehouse_inventory");

    const handoffEvents = events.filter((e) => e.type === "agent.handoff");
    expect(handoffEvents.map((e) => e.payload.to)).toEqual(
      expect.arrayContaining(["THERMAL", "GRID", "CARGO"])
    );
  });
});
