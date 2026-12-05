import { draftSchema, OPS, planSchema } from "../../contracts/src/index.ts";
import type { Draft, Operation, RecoveryPlan, RecoveryStep, RobotRole, StepStatus, WorldSnapshot } from "../../contracts/src/index.ts";
import { PART_PRICE_USD, THERMAL_RESUME_K } from "../../sim/src/index.ts";

export const PLAN_LIFETIME_SECONDS = 240;

const operationRoles: Record<Operation, RobotRole> = {
  isolate: "GRID",
  reroute: "GRID",
  pickup: "CARGO",
  deliver: "CARGO",
  repair: "THERMAL",
  test_power: "GRID",
  inspect: "INSPECTOR",
  resume_service: "GRID",
};

const requiredDependencies: Partial<Record<Operation, Operation[]>> = {
  reroute: ["isolate"],
  deliver: ["isolate", "pickup"],
  repair: ["deliver", "reroute"],
  test_power: ["repair"],
  inspect: ["test_power"],
  resume_service: ["inspect"],
};

function allowedTargets(op: Operation, world: WorldSnapshot): string[] {
  const kind = op === "pickup" ? "warehouse" : op === "reroute" ? "switchboard" : "pump";
  return world.facilities.filter((facility) => facility.kind === kind
    && (kind !== "pump" || facility.id === world.incident?.targetId)).map(({ id }) => id);
}

export function operationScopes(world: WorldSnapshot) {
  return OPS.map((op) => ({ op, role: operationRoles[op], targetIds: allowedTargets(op, world),
    requires: requiredDependencies[op] ?? [] }));
}

function canonicalJson(value: unknown, depth = 0): string {
  if (depth > 64) throw new TypeError("Artifact exceeds the JSON nesting limit");
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${Array.from(value, (entry) => canonicalJson(entry, depth + 1)).join(",")}]`;
  if (typeof value === "object" && value) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype === null || prototype === Object.prototype) {
      const record = value as Record<string, unknown>;
      const members = Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key], depth + 1)}`);
      return `{${members.join(",")}}`;
    }
  }
  throw new TypeError("Artifact contains a value outside the JSON data model");
}

export async function hashCanonical(value: unknown): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(value)));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function assemblePlan(draft: Draft, world: WorldSnapshot, version: number): RecoveryPlan {
  if (!world.incident || world.incident.status === "recovered") throw new Error("There is no active incident");
  return planSchema.parse({
    schemaVersion: 1,
    simulationId: world.simulationId,
    incidentId: world.incident.id,
    version,
    basedOnTick: world.tick,
    resourceVersions: world.resourceVersions,
    goal: {
      contractIds: world.incident.contractIds,
      baselineDemand: world.incident.baselineDemand,
      serviceFraction: 0.9,
      stableForSeconds: 8,
    },
    limits: { maxPartsCostUsd: PART_PRICE_USD, expiresAtSimTime: world.simTime + PLAN_LIFETIME_SECONDS },
    steps: draftSchema.parse(draft).steps,
  });
}

export function matchesVersions(pinned: Record<string, number>, current: Record<string, number>): boolean {
  return Object.keys(pinned).length === Object.keys(current).length
    && Object.entries(pinned).every(([key, value]) => Object.hasOwn(current, key) && current[key] === value);
}

export function predicatesHold(step: RecoveryStep, world: WorldSnapshot): boolean {
  return step.preconditions.every(({ field, op, value }) => {
    const actual = field === "inventory" ? world.inventory : world.metrics[field];
    if (op === "eq") return actual === value;
    if (typeof actual !== "number" || typeof value !== "number") return false;
    return op === "gte" ? actual >= value : actual <= value;
  });
}

function graphIssues(plan: RecoveryPlan, world: WorldSnapshot): string[] {
  const issues: string[] = [];
  const stepsById = new Map(plan.steps.map((step) => [step.id, step]));
  const stepsByOperation = new Map(plan.steps.map((step) => [step.op, step]));
  if (stepsById.size !== plan.steps.length) issues.push("Step identifiers must be unique");
  if (stepsByOperation.size !== plan.steps.length) issues.push("Each operation may be performed once in this pump exchange");

  for (const step of plan.steps) {
    if (Object.hasOwn(Object.prototype, step.id) || step.id === "prototype") issues.push(`Reserved step ID: ${step.id}`);
    if (step.role !== operationRoles[step.op]) issues.push(`${step.id}: ${step.role} cannot perform ${step.op}`);
    if (!allowedTargets(step.op, world).includes(step.targetId)) issues.push(`${step.id}: ${step.targetId} is outside the operation scope`);
    if (new Set(step.dependsOn).size !== step.dependsOn.length) issues.push(`${step.id}: dependencies must be unique`);
    for (const dependency of step.dependsOn) {
      if (!stepsById.has(dependency)) issues.push(`${step.id}: unknown dependency ${dependency}`);
    }
    for (const predicate of step.preconditions) {
      const valid = predicate.field === "protectedLoad"
        ? predicate.op === "eq" && typeof predicate.value === "boolean"
        : typeof predicate.value === "number";
      if (!valid) issues.push(`${step.id}: invalid comparison for ${predicate.field}`);
    }
  }
  if (issues.length) return issues;

  const ordered: RecoveryStep[] = [];
  const visited = new Set<string>();
  for (;;) {
    const ready = plan.steps.filter((step) => !visited.has(step.id) && step.dependsOn.every((id) => visited.has(id)));
    if (ready.length === 0) break;
    for (const step of ready) visited.add(step.id);
    ordered.push(...ready);
  }
  if (ordered.length !== plan.steps.length) return ["Step dependencies contain a cycle"];

  const ancestors = new Map<string, Set<string>>();
  for (const step of ordered) {
    const dependencies = new Set(step.dependsOn);
    for (const id of step.dependsOn) {
      for (const ancestor of ancestors.get(id)!) dependencies.add(ancestor);
    }
    ancestors.set(step.id, dependencies);
    for (const prerequisite of requiredDependencies[step.op] ?? []) {
      const predecessor = stepsByOperation.get(prerequisite);
      if (!predecessor || !dependencies.has(predecessor.id)) issues.push(`${step.id}: ${prerequisite} must complete before ${step.op}`);
    }
  }
  if (!stepsByOperation.has("resume_service")) issues.push("The plan must restore customer service after verification");
  return issues;
}

export function validatePlan(input: unknown, world: WorldSnapshot): string[] {
  const result = planSchema.safeParse(input);
  if (!result.success) return result.error.issues.map(({ path, message }) => `${path.join(".") || "plan"}: ${message}`);

  const plan = result.data;
  const incident = world.incident;
  const issues = graphIssues(plan, world);
  if (plan.simulationId !== world.simulationId || !incident || incident.id !== plan.incidentId) {
    issues.push("Plan belongs to a different simulation or incident");
  } else {
    if (incident.status !== "diagnosed") issues.push("The incident requires a current field diagnosis");
    const expectedIds = [...incident.contractIds].sort();
    const contractIds = [...plan.goal.contractIds].sort();
    if (plan.goal.baselineDemand !== incident.baselineDemand || JSON.stringify(contractIds) !== JSON.stringify(expectedIds)) {
      issues.push("Recovery goal must use incident-time demand and the affected contracts");
    }
  }
  if (plan.basedOnTick > world.tick) issues.push("Plan was authored against a future tick");
  if (plan.limits.expiresAtSimTime <= world.simTime) issues.push("Plan has expired in simulation time");
  if (!matchesVersions(plan.resourceVersions, world.resourceVersions)) issues.push("Relevant resources changed; draft a new plan version");
  if (world.inventory < 1 || plan.limits.maxPartsCostUsd < PART_PRICE_USD) issues.push("The exchange needs an available replacement within the parts budget");
  if (!world.metrics.protectedLoad) issues.push("Critical load protection must be available before starting work");
  return issues;
}

export function readySteps(steps: RecoveryStep[], statuses: Record<string, StepStatus>): RecoveryStep[] {
  return steps.filter((step) => (
    (statuses[step.id] === "pending" || statuses[step.id] === "ready")
    && step.dependsOn.every((id) => statuses[id] === "completed")
  ));
}

export function builtInDraft(world: WorldSnapshot): Draft {
  const pump = world.incident?.targetId;
  const warehouse = world.facilities.find(({ kind }) => kind === "warehouse")?.id;
  const switchboard = world.facilities.find(({ kind }) => kind === "switchboard")?.id;
  if (!pump || !warehouse || !switchboard) throw new Error("RULES pump exchange requires a pump incident, warehouse and switchboard");

  function step(op: Operation, targetId: string, dependsOn: string[]): RecoveryStep {
    const preconditions: RecoveryStep["preconditions"] = [];
    if (op === "pickup") preconditions.push({ field: "inventory", op: "gte", value: 1 });
    if (op === "resume_service") preconditions.push({ field: "maxKelvin", op: "lte", value: THERMAL_RESUME_K });
    return {
      id: op,
      role: operationRoles[op],
      op,
      targetId,
      dependsOn,
      params: {},
      preconditions,
      onFailure: op === "test_power" || op === "resume_service" ? "safe_hold" : "stop_and_replan",
    };
  }

  return { steps: [
    step("isolate", pump, []),
    step("reroute", switchboard, ["isolate"]),
    step("pickup", warehouse, []),
    step("deliver", pump, ["isolate", "pickup"]),
    step("repair", pump, ["deliver", "reroute"]),
    step("test_power", pump, ["repair"]),
    step("inspect", pump, ["test_power"]),
    step("resume_service", pump, ["inspect"]),
  ] };
}
