import { beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_SEED, TICK_SECONDS } from "../../contracts/src/index.ts";
import type { PlanArtifact, RecoveryPlan, StepStatus, TestReport } from "../../contracts/src/index.ts";
import { acceptCommand, advanceWorld, createWorld, PART_PRICE_USD, snapshot } from "../../sim/src/index.ts";
import type { WorldState } from "../../sim/src/index.ts";
import validator from "../../../apps/validator/src/index.ts";
import { activatePlan, assemblePlan, authorizeStep, availableSteps, builtInDraft, hashCanonical, issueApproval, operationScopes, testPlan, validatePlan } from "./index.ts";

let world: WorldState;
let plan: RecoveryPlan;
let report: TestReport;
let planHash: string;
let reportHash: string;

function diagnosedWorld(): WorldState {
  const state = createWorld(DEFAULT_SEED, "factory-test");
  let current = snapshot(state);
  for (let tick = 0; tick < 1_200 && !current.incident; tick++) {
    advanceWorld(state);
    current = snapshot(state);
  }
  if (!current.incident) throw new Error("Seed did not produce the pump incident");
  const receipt = acceptCommand(state, {
    commandId: "initial-diagnosis", simulationId: current.simulationId, role: "INSPECTOR", op: "inspect",
    targetId: current.incident.targetId, authorization: { kind: "diagnostic" },
  });
  if (!receipt.accepted) throw new Error(receipt.reason);
  for (let tick = 0; tick < 1_200 && current.incident?.status !== "diagnosed"; tick++) {
    advanceWorld(state);
    current = snapshot(state);
  }
  if (current.incident?.status !== "diagnosed") throw new Error("Inspector did not finish the field diagnosis");
  return state;
}

function reviewArtifact(): PlanArtifact {
  const steps = Object.fromEntries(plan.steps.map(({ id }) => [id, "pending" as StepStatus]));
  return structuredClone({ plan, hash: planHash, phase: "IN_REVIEW", author: "planner-session", report, reportHash, approval: null, steps, reason: null });
}

function review(artifact: PlanArtifact, reviewer = "reviewer-session", state = snapshot(world)) {
  return issueApproval(artifact, reviewer, "Verified the exchange and its perturbation reports", state, "2026-12-05T00:00:00Z");
}

beforeAll(async () => {
  world = diagnosedWorld();
  const current = snapshot(world);
  plan = assemblePlan(builtInDraft(current), current, 1);
  planHash = await hashCanonical(plan);
  report = await testPlan({ world, plan, planHash });
  reportHash = await hashCanonical(report);
}, 15_000);

describe("runbook compilation", () => {
  it("publishes the exact allowed facility and dependencies for service restart", () => {
    const current = snapshot(world);
    expect(operationScopes(current).find(({ op }) => op === "resume_service")).toEqual({
      op: "resume_service", role: "GRID", targetIds: [current.incident?.targetId], requires: ["inspect"],
    });
  });

  it("produces canonical hashes without changing array order", async () => {
    const first = await hashCanonical({ z: [1, 2], a: { x: true, y: "moon" } });
    const reordered = await hashCanonical({ a: { y: "moon", x: true }, z: [1, 2] });
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).toBe(reordered);
    expect(first).not.toBe(await hashCanonical({ z: [2, 1], a: { x: true, y: "moon" } }));
    await expect(hashCanonical({ invalid: Infinity })).rejects.toThrow(/JSON/);
  });

  it("pins the incident contracts and resource versions while allowing ordinary telemetry updates", () => {
    const current = snapshot(world);
    expect(plan.goal.contractIds).toEqual(current.incident?.contractIds);
    expect(plan.goal.baselineDemand).toBe(current.incident?.baselineDemand);
    expect(plan.resourceVersions).toEqual(current.resourceVersions);
    const progressed = { ...current, tick: current.tick + 1, simTime: current.simTime + TICK_SECONDS, metrics: { ...current.metrics, maxKelvin: current.metrics.maxKelvin + 1 } };
    expect(validatePlan(plan, progressed)).toEqual([]);
    expect(validatePlan({ ...plan, goal: { ...plan.goal, baselineDemand: 1 } }, current)).toContain("Recovery goal must use incident-time demand and the affected contracts");
  });

  it("checks scope, role capability, strict operation arguments, predicate types and the dependency graph", () => {
    const current = snapshot(world);
    const invalid = structuredClone(plan);
    const repair = invalid.steps.find(({ op }) => op === "repair")!;
    const isolate = invalid.steps.find(({ op }) => op === "isolate")!;
    const power = invalid.steps.find(({ op }) => op === "test_power")!;

    power.dependsOn = [];
    expect(validatePlan(invalid, current)).toContain("test_power: repair must complete before test_power");
    power.dependsOn = [repair.id];
    isolate.dependsOn = [repair.id];
    expect(validatePlan(invalid, current)).toContain("Step dependencies contain a cycle");
    isolate.dependsOn = [];
    repair.role = "GRID";
    repair.targetId = "nowhere";
    repair.preconditions = [{ field: "protectedLoad", op: "gte", value: 1 }];
    expect(validatePlan(invalid, current)).toEqual(expect.arrayContaining([
      "repair: GRID cannot perform repair",
      "repair: nowhere is outside the operation scope",
      "repair: invalid comparison for protectedLoad",
    ]));
    const unrecognizedParams = { ...invalid, steps: invalid.steps.map((step) => step === repair ? { ...step, params: { bypass: true } } : step) };
    expect(validatePlan(unrecognizedParams, current).join(" ")).toMatch(/params/);
  });
});

describe("isolated checks", () => {
  it("runs nominal and perturbed copies without changing the authoritative simulation", async () => {
    const before = JSON.stringify(world);
    const next = await testPlan({ world, plan, planHash });
    expect(JSON.stringify(world)).toBe(before);
    expect(next).toEqual(report);
    expect(report.passed, JSON.stringify(report.scenarios)).toBe(true);
    expect(report.scenarios.map(({ name, safe }) => ({ name, safe }))).toEqual([
      { name: "baseline", safe: true }, { name: "late_part", safe: true }, { name: "closed_road", safe: true },
    ]);
    expect(report.scenarios[0]).toMatchObject({ recovered: true, costUsd: PART_PRICE_USD });
    expect(report.scenarios[1].simSeconds).toBeGreaterThan(report.scenarios[0].simSeconds);
  });

  it("keeps a safe perturbation hold distinct from recovery", async () => {
    const bounded = structuredClone(plan);
    bounded.limits.expiresAtSimTime = snapshot(world).simTime + report.scenarios[0].simSeconds + TICK_SECONDS;
    const perturbed = await testPlan({ world, plan: bounded, planHash: await hashCanonical(bounded) });
    expect(perturbed.passed, JSON.stringify(perturbed.scenarios)).toBe(true);
    expect(perturbed.scenarios[0]).toMatchObject({ recovered: true });
    expect(perturbed.scenarios[1]).toMatchObject({ safe: true, recovered: false });
  });

  it("produces actionable failure evidence for a bad runbook and rejects a mismatched hash", async () => {
    const invalid = structuredClone(plan);
    invalid.steps.find(({ op }) => op === "test_power")!.dependsOn = [];
    const failed = await testPlan({ world, plan: invalid, planHash: await hashCanonical(invalid) });
    expect(failed.passed).toBe(false);
    expect(failed.scenarios[0]).toMatchObject({ safe: false, recovered: false, simSeconds: 0 });
    expect(failed.scenarios[0].assertions[0]).toMatch(/repair must complete before test_power/);
    await expect(testPlan({ world, plan: invalid, planHash })).rejects.toThrow(/Plan hash/);
  });
});

describe("review and authorization", () => {
  it("rejects self-approval, stale versions, exhausted parts, expiry and another simulation", async () => {
    const artifact = reviewArtifact();
    const current = snapshot(world);
    const resourceId = Object.keys(current.resourceVersions)[0];
    const resources = { ...current.resourceVersions, [resourceId]: current.resourceVersions[resourceId] + 1 };
    await expect(review(artifact, ` ${artifact.author} `)).rejects.toThrow(/independent/);
    await expect(review(artifact, "reviewer", { ...current, resourceVersions: resources })).rejects.toThrow(/resources changed/);
    await expect(review(artifact, "reviewer", { ...current, inventory: 0 })).rejects.toThrow(/replacement/);
    await expect(review(artifact, "reviewer", { ...current, simTime: plan.limits.expiresAtSimTime })).rejects.toThrow(/expired/);
    await expect(review(artifact, "reviewer", { ...current, simulationId: "prior-simulation" })).rejects.toThrow(/different simulation/);
  });

  it("rejects a changed runbook or changed test evidence", async () => {
    const alteredPlan = reviewArtifact();
    alteredPlan.plan.version += 1;
    await expect(review(alteredPlan)).rejects.toThrow(/Plan hash mismatch/);
    const alteredEvidence = reviewArtifact();
    alteredEvidence.report!.scenarios[0].assertions.push("Unverified evidence");
    await expect(review(alteredEvidence)).rejects.toThrow(/Test report hash mismatch/);
  });

  it("binds the activated plan to its proof and checks role, dependency and current preconditions", async () => {
    const artifact = reviewArtifact();
    const current = snapshot(world);
    expect(availableSteps(artifact, current)).toEqual([]);
    artifact.approval = await review(artifact);
    artifact.phase = "APPROVED";
    expect(artifact.approval).toMatchObject({ planHash, reportHash, author: "planner-session", reviewer: "reviewer-session" });
    expect(availableSteps(artifact, current).map(({ id }) => id)).toEqual(["isolate", "pickup"]);
    expect(availableSteps(artifact, current, "CARGO").map(({ id }) => id)).toEqual(["pickup"]);
    await expect(activatePlan(structuredClone(world), artifact)).resolves.toBeUndefined();
    const pausedWorld = structuredClone(world);
    await expect(activatePlan(pausedWorld, artifact, () => false)).resolves.toBe(false);
    expect(pausedWorld).toEqual(world);
    expect(() => authorizeStep(artifact, current, "CARGO", "isolate")).toThrow(/not authorized/);
    expect(() => authorizeStep(artifact, current, "THERMAL", "repair")).toThrow(/unfinished dependencies/);
    artifact.steps.pickup = "claimed";
    expect(authorizeStep(artifact, current, "CARGO", "pickup").op).toBe("pickup");
    expect(() => authorizeStep(artifact, { ...current, inventory: 0 }, "CARGO", "pickup")).toThrow(/preconditions/);
    artifact.hash = "0".repeat(64);
    await expect(activatePlan(structuredClone(world), artifact)).rejects.toThrow(/matching approval/);
  });
});

describe("validator request boundary", () => {
  function post(body: string) {
    return validator.fetch(new Request("https://validator.internal/test", { method: "POST", headers: { "Content-Type": "application/json" }, body }));
  }

  it("returns precisely the same test report for the serialized clone", async () => {
    const response = await post(JSON.stringify({ plan, planHash, world }));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual(report);
  });

  it("rejects unsupported methods, malformed, oversized and mismatched requests", async () => {
    expect((await validator.fetch(new Request("https://validator.internal/test"))).status).toBe(405);
    expect((await post("[")).status).toBe(400);
    expect((await post(JSON.stringify({ plan, planHash, world: {} }))).status).toBe(400);
    expect((await post(" ".repeat(256 * 1024 + 1))).status).toBe(413);
    expect((await post(JSON.stringify({ plan, planHash: "0".repeat(64), world }))).status).toBe(422);
  });
});
