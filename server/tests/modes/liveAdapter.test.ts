import { describe, expect, it, vi } from "vitest";
import type { RunbookStep } from "../../src/domain/index.js";
import {
  createInitialWorldState,
  defaultIncidentRegistry,
} from "../../src/sim/index.js";
import { SoftwareFactoryPipeline } from "../../src/factory/index.js";
import {
  LiveAgentAdapter,
  MissingOpenAiApiKeyError,
  RulesAgentAdapter,
  type LiveStructuredRunner,
} from "../../src/modes/index.js";

const mockV1Steps: RunbookStep[] = [
  {
    step_id: "s1",
    assigned_agent: "GRID",
    action_type: "ISOLATE_SUBCIRCUIT",
    target_building: "compute_block_a",
    params: {},
    depends_on: [],
    safety_preconditions: [],
  },
  {
    step_id: "s2",
    assigned_agent: "CARGO",
    action_type: "DISPATCH_SPARE_PART",
    target_building: "compute_block_a",
    params: { part_type: "cooling_pump" },
    depends_on: [],
    safety_preconditions: [],
  },
  {
    step_id: "s3",
    assigned_agent: "THERMAL",
    action_type: "REPLACE_COOLING_PUMP",
    target_building: "compute_block_a",
    params: {},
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
    action_type: "FULL_REENERGIZE",
    target_building: "compute_block_a",
    params: {},
    depends_on: ["s3"],
    safety_preconditions: [],
  },
  {
    step_id: "s5",
    assigned_agent: "INSPECTOR",
    action_type: "VERIFY_THERMAL_AND_VOLTAGE",
    target_building: "compute_block_a",
    params: {},
    depends_on: ["s4"],
    safety_preconditions: [],
  },
];

const mockV2Steps: RunbookStep[] = [
  ...mockV1Steps.slice(0, 3),
  {
    step_id: "s4_battery",
    assigned_agent: "GRID",
    action_type: "CHECK_BATTERY_RESERVE",
    target_building: "solar_array",
    params: { min_pct: 25 },
    depends_on: ["s3"],
    safety_preconditions: [{ type: "BATTERY_RESERVE_MIN_PCT", min_pct: 25 }],
  },
  {
    step_id: "s5_staged",
    assigned_agent: "GRID",
    action_type: "STAGED_REENERGIZE",
    target_building: "compute_block_a",
    params: { stages_pct: [40, 75, 100] },
    depends_on: ["s4_battery"],
    safety_preconditions: [
      { type: "PUMP_STATUS", target_building: "compute_block_a", expected: "NOMINAL" },
    ],
  },
  {
    step_id: "s6_inspect",
    assigned_agent: "INSPECTOR",
    action_type: "VERIFY_THERMAL_AND_VOLTAGE",
    target_building: "compute_block_a",
    params: {},
    depends_on: ["s5_staged"],
    safety_preconditions: [],
  },
];

describe("LIVE Mode (@openai/agents LiveAgentAdapter)", () => {
  it("throws MissingOpenAiApiKeyError when OPENAI_API_KEY is absent and no fallback is given", async () => {
    const adapter = new LiveAgentAdapter({ apiKey: "" });
    const { world, incident } = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    );

    await expect(adapter.triage({ world, incident })).rejects.toBeInstanceOf(
      MissingOpenAiApiKeyError
    );
  });

  it("falls back safely when apiKey is missing and fallbackAdapter is configured", async () => {
    const adapter = new LiveAgentAdapter({
      apiKey: "",
      fallbackAdapter: new RulesAgentAdapter(),
    });
    const { world, incident } = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    );

    const out = await adapter.triage({ world, incident });
    expect(out.result.urgency).toBe("CRITICAL");
  });

  it("orchestrates structured agent outputs across v1 rejection and v2 approval using injected runner", async () => {
    const promptsSeen: Array<{ agentName: string; prompt: string }> = [];

    const mockRunner: LiveStructuredRunner = vi.fn(async (spec) => {
      promptsSeen.push({ agentName: spec.agentName, prompt: spec.prompt });

      switch (spec.agentName) {
        case "ORBIT_TRIAGE":
          return {
            urgency: "CRITICAL",
            probable_cause: "COOLING_LOOP",
            field_diagnosis_required: true,
            summary: "LLM triage: Compute Block A thermal spike.",
            thought: "Thermal slope indicates cooling pump seizure.",
          };
        case "THERMAL_FIELD":
          return {
            thermal_report: "Pump B impeller seized on site.",
            failed_component: "cooling_pump_b",
            thought: "Measured motor lock on pump B.",
          };
        case "GRID_FIELD":
          return {
            grid_report: "Subcircuit A live; isolation required prior to swap.",
            requires_power_isolation: true,
            thought: "Confirmed breaker readiness and battery reserve.",
          };
        case "ORBIT_PLANNER": {
          const isRevision = spec.prompt.includes("REJECTED");
          return {
            rationale: isRevision
              ? "Added battery check and staged ramp."
              : "Initial quick recovery draft.",
            thought: isRevision
              ? "Revising to v2 with staged power ramp."
              : "Drafting v1 runbook.",
            steps: isRevision ? mockV2Steps : mockV1Steps,
          };
        }
        case "ORBIT_REVIEWER": {
          const hasStaged = spec.prompt.includes("STAGED_REENERGIZE");
          return {
            status: hasStaged ? "APPROVED" : "REJECTED",
            reviewer_comment: hasStaged
              ? "Approved v2 after sandbox confirmation."
              : "Rejected v1: missing staged re-energize and battery check.",
            missing_checks: hasStaged
              ? []
              : ["CHECK_BATTERY_RESERVE", "STAGED_REENERGIZE"],
            thought: hasStaged
              ? "All safety gates satisfied."
              : "Blocking un-staged re-energize.",
          };
        }
        default:
          throw new Error(`Unexpected agent: ${spec.agentName}`);
      }
    });

    const adapter = new LiveAgentAdapter({
      apiKey: "test-key",
      runner: mockRunner,
    });
    const pipeline = new SoftwareFactoryPipeline({ adapter });

    const { world } = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    );

    const { runbooks, approvedRunbook } = await pipeline.processIncident(world);

    expect(runbooks).toHaveLength(2);
    expect(runbooks[0]!.review_status.status).toBe("REJECTED");
    expect(approvedRunbook.version).toBe(2);
    expect(approvedRunbook.review_status.status).toBe("APPROVED");

    // Verify planner received rejection feedback on second call
    const plannerCalls = promptsSeen.filter(
      (p) => p.agentName === "ORBIT_PLANNER"
    );
    expect(plannerCalls).toHaveLength(2);
    expect(plannerCalls[1]!.prompt).toContain("REJECTED");
  });
});
