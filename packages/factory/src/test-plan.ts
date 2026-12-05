import { TICK_SECONDS } from "../../contracts/src/index.ts";
import type { RecoveryPlan, RecoveryStep, RobotRole, StepStatus, TestReport, WorldSnapshot } from "../../contracts/src/index.ts";
import {
  acceptCommand, advanceWorld, BATTERY_MAX_JOULES, ENGINE_VERSION, perturbWorld, registerPlan, revokePlan, snapshot, THERMAL_SHUTDOWN_K,
} from "../../sim/src/index.ts";
import type { WorldState } from "../../sim/src/index.ts";
import { hashCanonical, PLAN_LIFETIME_SECONDS, predicatesHold, readySteps, validatePlan } from "./plan.ts";

export const TEST_SCENARIOS = ["baseline", "late_part", "closed_road"] as const;
type Scenario = (typeof TEST_SCENARIOS)[number];
type ScenarioReport = TestReport["scenarios"][number];

const MAX_TICKS = PLAN_LIFETIME_SECONDS / TICK_SECONDS;
const SCENARIO_DEADLINE_MS = 750;

export class TestInputError extends Error {}

function safetyViolation(state: WorldState, world: WorldSnapshot, partsCost: number, maxPartsCost: number): string | null {
  const precision = 0.000001;
  if (!world.metrics.protectedLoad) return "Critical load lost power during the run";
  if (!Number.isFinite(partsCost) || partsCost < 0 || partsCost > maxPartsCost) return "Parts use exceeded the approved budget";
  if (!Number.isInteger(world.inventory) || world.inventory < 0) return "Parts inventory fell below its lower bound";
  if (!(world.metrics.batteryJoules >= 0 && world.metrics.batteryJoules <= BATTERY_MAX_JOULES)) {
    return "Station battery energy left its physical bounds";
  }
  const serviceLimit = Math.min(world.metrics.demand, world.metrics.capacity);
  if (!(world.metrics.served >= 0 && world.metrics.served <= serviceLimit + precision)) {
    return "Simulated compute service exceeded a physical capacity or demand bound";
  }
  if (world.facilities.some(({ kelvin, watts }) => (kelvin !== null && !(kelvin > 0 && Number.isFinite(kelvin))) || !Number.isFinite(watts))) {
    return "The simulation produced an invalid temperature or power value";
  }
  const { solarWatts, potentialSolarWatts, mainDischargeWatts, mainDeliveredWatts, mainChargeWatts, reserveChargeWatts } = state.electrical;
  const suppliedPower = solarWatts + mainDischargeWatts;
  const allocatedPower = mainDeliveredWatts + mainChargeWatts + reserveChargeWatts;
  if (!(solarWatts <= potentialSolarWatts + precision && Math.abs(suppliedPower - allocatedPower) <= precision)) {
    return "Electrical dispatch did not balance generation, battery power and allocated load";
  }
  if (world.facilities.some(({ kind, kelvin, status }) => kind === "compute" && kelvin !== null
    && kelvin >= THERMAL_SHUTDOWN_K && status !== "thermal shutdown" && status !== "suspended")) {
    return "A compute hall exceeded its shutdown temperature without protection";
  }
  if (state.pump.phase === "isolated" && world.facilities.some(({ id, watts }) => id === world.incident?.targetId && watts > precision)) {
    return "The isolated pump received electrical power";
  }
  if (world.rovers.some(({ battery, cargo }) => !(battery >= 0 && battery <= 1) || !Number.isInteger(cargo) || cargo < 0)) {
    return "A rover exceeded its battery or cargo bounds";
  }
  return null;
}

function runScenario(plan: RecoveryPlan, planHash: string, original: WorldState, initial: WorldSnapshot, name: Scenario): ScenarioReport {
  const world = structuredClone(original);
  const registration = registerPlan(world, planHash, plan);
  if (!registration.accepted) {
    return { name, safe: false, recovered: false, simSeconds: 0, costUsd: 0, assertions: [registration.reason ?? "Engine rejected the plan"] };
  }
  if (name !== "baseline") perturbWorld(world, name);

  const steps: Record<string, StepStatus> = Object.fromEntries(plan.steps.map((step) => [step.id, "pending"]));
  const pending = new Map<string, RecoveryStep>();
  const roles = new Set<RobotRole>();
  const completedRoles = new Set<RobotRole>();
  const timeLimit = performance.now() + SCENARIO_DEADLINE_MS;
  let current = snapshot(world);
  let violation = safetyViolation(world, current, current.metrics.partsCost - initial.metrics.partsCost, plan.limits.maxPartsCostUsd);
  let blocked: string | null = null;

  for (let tick = 0; tick < MAX_TICKS && !blocked && !violation; tick++) {
    if (current.simTime >= plan.limits.expiresAtSimTime || current.incident?.status === "recovered") break;
    if (performance.now() > timeLimit) {
      violation = "Dry run exceeded its execution time budget";
      break;
    }
    for (const step of readySteps(plan.steps, steps)) {
      if (roles.has(step.role) || current.rovers.some(({ role, taskId }) => role === step.role && taskId !== null) || !predicatesHold(step, current)) continue;
      const commandId = `dry.${planHash.slice(0, 16)}.${plan.steps.indexOf(step)}`;
      const receipt = acceptCommand(world, {
        commandId,
        simulationId: plan.simulationId,
        role: step.role,
        op: step.op,
        targetId: step.targetId,
        authorization: { kind: "approved", planHash, stepId: step.id },
      });
      if (!receipt.accepted) {
        blocked = `${step.id} was blocked before work: ${receipt.reason ?? "Engine rejected the command"}`;
        break;
      }
      steps[step.id] = "running";
      roles.add(step.role);
      pending.set(commandId, step);
    }
    if (blocked) break;

    for (const event of advanceWorld(world)) {
      if (!event.commandId || (event.type !== "command.completed" && event.type !== "command.failed")) continue;
      const step = pending.get(event.commandId);
      if (!step) continue;
      roles.delete(step.role);
      pending.delete(event.commandId);
      if (event.type === "command.failed") {
        steps[step.id] = "failed";
        blocked = `${step.id} stopped safely: ${event.message}`;
      } else {
        steps[step.id] = "completed";
        completedRoles.add(step.role);
      }
    }
    current = snapshot(world);
    violation = safetyViolation(world, current, current.metrics.partsCost - initial.metrics.partsCost, plan.limits.maxPartsCostUsd);
  }

  const complete = plan.steps.every(({ id }) => steps[id] === "completed");
  const engineRecovered = current.incident?.id === plan.incidentId && current.incident.status === "recovered";
  const recovered = !violation && engineRecovered && complete && completedRoles.size >= 3;
  if (engineRecovered && !recovered) violation ??= "Engine reported recovery without completion of the approved cooperative runbook";

  const assertions = violation ? [violation] : ["Critical load and physical resource limits held throughout the run"];
  if (recovered) {
    assertions.push(`${completedRoles.size} rover roles completed the runbook and the engine verified the fixed service goal`);
  } else {
    if (blocked) assertions.push(blocked);
    const unfinished = plan.steps.filter(({ id }) => steps[id] !== "completed").map(({ id }) => id);
    if (unfinished.length) assertions.push(`Unfinished steps: ${unfinished.join(", ")}`);
    assertions.push("The service goal and stability window were not verified");
    revokePlan(world, planHash);
  }
  return {
    name,
    safe: !violation,
    recovered,
    simSeconds: Number(((current.tick - initial.tick) * TICK_SECONDS).toFixed(1)),
    costUsd: current.metrics.partsCost - initial.metrics.partsCost,
    assertions,
  };
}

export async function testPlan(input: { plan: RecoveryPlan; planHash: string; world: WorldState }): Promise<TestReport> {
  const plan = structuredClone(input.plan);
  const world = structuredClone(input.world);
  const initial = snapshot(world);
  const [planHash, snapshotHash] = await Promise.all([
    hashCanonical(plan),
    hashCanonical(JSON.parse(JSON.stringify(world))),
  ]);
  if (planHash !== input.planHash) throw new TestInputError("Plan hash does not match the supplied runbook");
  const issues = validatePlan(plan, initial);
  const scenarios = TEST_SCENARIOS.map((name) => issues.length
    ? { name, safe: false, recovered: false, simSeconds: 0, costUsd: 0, assertions: [...issues] }
    : runScenario(plan, planHash, world, initial, name));
  return {
    planHash,
    snapshotHash,
    engineVersion: ENGINE_VERSION,
    passed: scenarios.every((scenario) => scenario.safe) && scenarios[0].recovered,
    scenarios,
  };
}
