import { describe, expect, it } from "vitest";
import {
  ExecutionModeSchema,
  FactoryEventSchema,
  RunbookSchema,
  computeRunbookHash,
  createRunbook,
  validateRunbookDag,
  verifyRunbookIntegrity,
  type RunbookStep,
} from "../../src/domain/index.js";

const validParallelSteps: RunbookStep[] = [
  {
    step_id: "step_1_isolate",
    assigned_agent: "GRID",
    action_type: "ISOLATE_SUBCIRCUIT",
    target_building: "compute_block_a",
    params: { circuit: "sub_a" },
    depends_on: [],
    safety_preconditions: [],
  },
  {
    step_id: "step_2_dispatch_pump",
    assigned_agent: "CARGO",
    action_type: "DISPATCH_SPARE_PART",
    target_building: "compute_block_a",
    params: { part_type: "cooling_pump", source_building: "warehouse" },
    depends_on: [],
    safety_preconditions: [],
  },
  {
    step_id: "step_3_replace_pump",
    assigned_agent: "THERMAL",
    action_type: "REPLACE_COOLING_PUMP",
    target_building: "compute_block_a",
    params: {},
    depends_on: ["step_1_isolate", "step_2_dispatch_pump"],
    safety_preconditions: [
      {
        type: "POWER_ISOLATED",
        target_building: "compute_block_a",
        expected: true,
      },
      {
        type: "SPARE_PART_DELIVERED",
        target_building: "compute_block_a",
        part_type: "cooling_pump",
      },
    ],
  },
  {
    step_id: "step_4_check_battery",
    assigned_agent: "GRID",
    action_type: "CHECK_BATTERY_RESERVE",
    target_building: "solar_array",
    params: { min_pct: 25 },
    depends_on: ["step_3_replace_pump"],
    safety_preconditions: [
      {
        type: "BATTERY_RESERVE_MIN_PCT",
        min_pct: 25,
      },
    ],
  },
  {
    step_id: "step_5_staged_power",
    assigned_agent: "GRID",
    action_type: "STAGED_REENERGIZE",
    target_building: "compute_block_a",
    params: { stages_pct: [40, 75, 100] },
    depends_on: ["step_4_check_battery"],
    safety_preconditions: [
      {
        type: "PUMP_STATUS",
        target_building: "compute_block_a",
        expected: "NOMINAL",
      },
    ],
  },
  {
    step_id: "step_6_inspect",
    assigned_agent: "INSPECTOR",
    action_type: "VERIFY_THERMAL_AND_VOLTAGE",
    target_building: "compute_block_a",
    params: {},
    depends_on: ["step_5_staged_power"],
    safety_preconditions: [],
  },
];

describe("Domain schemas & Runbook integrity", () => {
  it("validates ExecutionMode and FactoryEvent schemas", () => {
    expect(ExecutionModeSchema.parse("LIVE")).toBe("LIVE");
    expect(ExecutionModeSchema.parse("REPLAY")).toBe("REPLAY");
    expect(ExecutionModeSchema.parse("RULES")).toBe("RULES");
    expect(() => ExecutionModeSchema.parse("UNKNOWN")).toThrow();

    const evt = FactoryEventSchema.parse({
      id: "evt-1",
      type: "agent.thought",
      timestamp: "2026-12-05T00:00:00.000Z",
      payload: {
        agent: "PLANNER",
        message: "Drafting Runbook v1 for compute_block_a cooling loop.",
      },
    });
    expect(evt.type).toBe("agent.thought");
  });

  it("validates a valid parallel DAG and returns topological order", () => {
    const result = validateRunbookDag(validParallelSteps);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.topologicalOrder).toHaveLength(validParallelSteps.length);
    const idxIsolate = result.topologicalOrder.indexOf("step_1_isolate");
    const idxCargo = result.topologicalOrder.indexOf("step_2_dispatch_pump");
    const idxReplace = result.topologicalOrder.indexOf("step_3_replace_pump");
    const idxInspect = result.topologicalOrder.indexOf("step_6_inspect");
    expect(idxIsolate).toBeLessThan(idxReplace);
    expect(idxCargo).toBeLessThan(idxReplace);
    expect(idxReplace).toBeLessThan(idxInspect);
  });

  it("detects cycles in Runbook DAG", () => {
    const cyclicSteps: RunbookStep[] = [
      {
        step_id: "a",
        assigned_agent: "GRID",
        action_type: "ISOLATE_SUBCIRCUIT",
        target_building: "compute_block_a",
        params: {},
        depends_on: ["b"],
        safety_preconditions: [],
      },
      {
        step_id: "b",
        assigned_agent: "THERMAL",
        action_type: "REPLACE_COOLING_PUMP",
        target_building: "compute_block_a",
        params: {},
        depends_on: ["a"],
        safety_preconditions: [],
      },
    ];
    const result = validateRunbookDag(cyclicSteps);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.toLowerCase().includes("cycle"))).toBe(true);
  });

  it("detects unknown depends_on references and duplicate step_ids", () => {
    const badSteps: RunbookStep[] = [
      {
        step_id: "dup",
        assigned_agent: "GRID",
        action_type: "ISOLATE_SUBCIRCUIT",
        target_building: "compute_block_a",
        params: {},
        depends_on: ["missing_step"],
        safety_preconditions: [],
      },
      {
        step_id: "dup",
        assigned_agent: "CARGO",
        action_type: "DISPATCH_SPARE_PART",
        target_building: "compute_block_a",
        params: {},
        depends_on: [],
        safety_preconditions: [],
      },
    ];
    const result = validateRunbookDag(badSteps);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("dup"))).toBe(true);
    expect(result.errors.some((e) => e.includes("missing_step"))).toBe(true);
  });

  it("computes deterministic canonical SHA-256 content_hash regardless of param key order", () => {
    const stepA: RunbookStep = {
      step_id: "s1",
      assigned_agent: "CARGO",
      action_type: "DISPATCH_SPARE_PART",
      target_building: "compute_block_a",
      params: { a: 1, b: 2 },
      depends_on: [],
      safety_preconditions: [],
    };
    const stepB: RunbookStep = {
      ...stepA,
      params: { b: 2, a: 1 },
    };

    const hashA = computeRunbookHash({
      runbook_id: "rb-1",
      incident_id: "inc-1",
      version: 1,
      steps: [stepA],
    });
    const hashB = computeRunbookHash({
      runbook_id: "rb-1",
      incident_id: "inc-1",
      version: 1,
      steps: [stepB],
    });

    expect(hashA).toBe(hashB);
    expect(hashA).toMatch(/^[a-f0-9]{64}$/);
  });

  it("verifies integrity of a valid approved runbook and rejects tampered steps or mismatched approval hash", () => {
    const rb = createRunbook({
      runbook_id: "rb-cooling-1",
      incident_id: "inc-cooling-1",
      version: 2,
      steps: validParallelSteps,
    });
    expect(RunbookSchema.parse(rb).content_hash).toBe(rb.content_hash);
    expect(verifyRunbookIntegrity(rb).valid).toBe(true);

    // Approve with matching hash
    const approved = {
      ...rb,
      review_status: {
        status: "APPROVED" as const,
        reviewer_comment: "All checks passed.",
        missing_checks: [],
        approved_hash: rb.content_hash,
        reviewed_at: "2026-12-05T00:05:00.000Z",
      },
    };
    expect(verifyRunbookIntegrity(approved, { requireApproved: true }).valid).toBe(true);

    // Tamper with a step after approval
    const tampered = {
      ...approved,
      steps: approved.steps.map((s) =>
        s.step_id === "step_3_replace_pump" ? { ...s, safety_preconditions: [] } : s
      ),
    };
    const tamperedCheck = verifyRunbookIntegrity(tampered, { requireApproved: true });
    expect(tamperedCheck.valid).toBe(false);
    expect(tamperedCheck.errors.some((e) => e.toLowerCase().includes("hash"))).toBe(true);

    // Unapproved runbook fails requireApproved
    const unapprovedCheck = verifyRunbookIntegrity(rb, { requireApproved: true });
    expect(unapprovedCheck.valid).toBe(false);
  });
});
