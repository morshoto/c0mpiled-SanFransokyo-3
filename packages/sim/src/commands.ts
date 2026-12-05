import { ALL_ROBOTS, ROBOTS, TICK_SECONDS, planSchema, robotRoleOf } from "../../contracts/src/index";
import type {
  CommandReceipt, EngineCommand, EngineOperation, RecoveryPlan, RecoveryStep, RobotRole, RoverId, WorldEvent,
} from "../../contracts/src/index";
import {
  ALL_ROVER_STATIONS, CELL_METERS, PART_PRICE_USD, PUMP_ID, ROVER_DRIVE_WATTS, ROVER_IDLE_WATTS, ROVER_SPEED_METERS_PER_SECOND,
  ROVER_TOOL_WATTS, SWITCHBOARD_ID, THERMAL_RESUME_K, WAREHOUSE_ID,
} from "./scenario";
import { canTransferHabitatLoad, primaryCoolingFlow } from "./physics";
import { canHop, cellKey, distance, findPath, reservedRoadCells, roadIsClosed, sameCell } from "./roads";
import { changeResource, facility, inventory, nowSeconds, updateCash } from "./state";
import type { RegisteredPlan, RoverRuntime, RoverTask, WorldState } from "./state";

const VALID_ID = /^[\w.-]{1,96}$/;
const PLAN_HASH = /^[a-f\d]{64}$/;
const LEASE_SECONDS = 65;
const DRIVE_EDGE_JOULES = ROVER_DRIVE_WATTS * CELL_METERS / ROVER_SPEED_METERS_PER_SECOND;
const WORK_SECONDS: Record<EngineOperation, number> = {
  move: 0, isolate: 1.4, reroute: 1.8, pickup: 1.2, deliver: 1.2, repair: 4, test_power: 6,
  inspect: 1.8, resume_service: 1.4,
};
const ROLE_BY_OPERATION: Record<EngineOperation, readonly RobotRole[]> = {
  move: ROBOTS, inspect: ["INSPECTOR", "THERMAL"], isolate: ["GRID"], reroute: ["GRID"],
  pickup: ["CARGO"], deliver: ["CARGO"], repair: ["THERMAL"], test_power: ["GRID"], resume_service: ["GRID"],
};

interface Admission { accepted: boolean; reason?: string }

function versionsMatch(world: WorldState, expected: Record<string, number>): boolean {
  const actual = world.resourceVersions;
  const keys = Object.keys(actual);
  return Object.keys(expected).length === keys.length && keys.every((id) => actual[id] === expected[id]);
}

export function registerPlan(world: WorldState, hash: string, proposal: RecoveryPlan): Admission {
  const reject = (reason: string): Admission => ({ accepted: false, reason });
  const validated = planSchema.safeParse(proposal);
  if (!validated.success || !PLAN_HASH.test(hash)) return reject("Invalid plan or plan hash");
  const plan = validated.data;
  const incident = world.incident;
  if (plan.simulationId !== world.simulationId || incident?.id !== plan.incidentId || incident.status !== "diagnosed") {
    return reject("Plan does not address the diagnosed incident in this simulation");
  }
  const existing = world.authority;
  if (existing) {
    return existing.hash === hash && JSON.stringify(existing.plan) === JSON.stringify(plan)
      ? { accepted: true }
      : reject("An approved plan already holds the incident lease");
  }
  if (plan.limits.expiresAtSimTime <= nowSeconds(world) || plan.basedOnTick > world.tick) return reject("Plan time window has expired or is invalid");
  if (!versionsMatch(world, plan.resourceVersions)) return reject("Plan resource versions are stale");
  if (plan.goal.baselineDemand !== incident.baselineDemand || plan.goal.contractIds.length !== incident.contractIds.length
    || !incident.contractIds.every((id) => plan.goal.contractIds.includes(id))) {
    return reject("Recovery goal differs from the fixed affected contracts");
  }
  world.authority = {
    hash, plan, versions: { ...plan.resourceVersions }, completed: [], startingPartsCost: world.metrics.partsCost, stableTicks: 0,
  };
  return { accepted: true };
}

export function revokePlan(world: WorldState, hash: string): void {
  if (world.authority?.hash === hash) world.authority = null;
}

function currentStep(plan: RegisteredPlan, command: EngineCommand): RecoveryStep | undefined {
  if (command.authorization.kind !== "approved") return undefined;
  const { stepId } = command.authorization;
  return plan.plan.steps.find((step) => step.id === stepId);
}

function predicateFailure(world: WorldState, step: RecoveryStep): boolean {
  return step.preconditions.some(({ field, op, value }) => {
    const actual = field === "inventory" ? inventory(world) : world.metrics[field];
    if (op === "eq") return actual !== value;
    if (typeof actual !== "number" || typeof value !== "number") return true;
    return op === "gte" ? actual < value : actual > value;
  });
}

function authorizationIssue(world: WorldState, command: EngineCommand, checkPredicates: boolean): string | null {
  const { authorization, op, role } = command;
  if (!Object.hasOwn(ROLE_BY_OPERATION, op) || !ROLE_BY_OPERATION[op].includes(role)) return "Rover lacks the tools for this operation";
  if (authorization.kind === "diagnostic") {
    if (op === "move") return null;
    return op === "inspect" && world.incident?.targetId === command.targetId && world.incident.status !== "recovered"
      ? null : "This action requires an approved recovery step";
  }

  const approved = world.authority;
  if (!approved || approved.hash !== authorization.planHash) return "Recovery authorization is absent or has been revoked";
  if (world.incident?.id !== approved.plan.incidentId || world.incident.status !== "diagnosed") return "Incident authorization is no longer current";
  if (nowSeconds(world) >= approved.plan.limits.expiresAtSimTime) return "Recovery authorization has expired";
  if (!versionsMatch(world, approved.versions)) return "A recovery resource changed outside the approved plan";
  const step = currentStep(approved, command);
  if (!step || step.op !== op || step.role !== role || step.targetId !== command.targetId) return "Command does not match the approved step";
  if (approved.completed.includes(step.id)) return "Approved step has already completed";
  if (!step.dependsOn.every((id) => approved.completed.includes(id))) return "An approved dependency has not completed";
  return checkPredicates && predicateFailure(world, step) ? "An approved precondition is no longer true" : null;
}

function repairWithinBudget(world: WorldState): boolean {
  const authority = world.authority;
  return !!authority && world.metrics.partsCost + PART_PRICE_USD - authority.startingPartsCost <= authority.plan.limits.maxPartsCostUsd;
}

function operationIssue(world: WorldState, command: EngineCommand, finishing = false): string | null {
  const { op, targetId, authorization, role } = command;
  if (authorization.kind === "diagnostic") return null;
  const pump = facility(world, PUMP_ID);
  const { phase, rerouted, testPassed, fieldVerified } = world.pump;
  if (op === "pickup") {
    if (targetId !== WAREHOUSE_ID) return "Pickup must occur at the parts depot";
    if (world.parts.some(({ location }) => location === "cargo" || location === "field")) return "A module is already assigned to this incident";
    const hasPart = finishing ? world.parts.some(({ reservedFor, location }) => location === "reserved" && reservedFor === command.commandId) : inventory(world) > 0;
    if (!hasPart) return "No spare pump module is available";
    return null;
  }
  if (op === "reroute") {
    if (targetId !== SWITCHBOARD_ID || phase !== "isolated") return "Switchboard reroute requires isolated Pump A";
    if (!world.metrics.protectedLoad || !canTransferHabitatLoad(world)) return "Insufficient reserve for critical habitat loads";
    return null;
  }
  if (targetId !== world.incident?.targetId || targetId !== PUMP_ID) return "Operation does not target the affected cooling loop";
  if (op === "isolate") return null;
  if (op === "deliver") {
    if (!world.parts.some(({ location }) => location === "cargo")) return "Cargo rover does not have a reserved module";
    return phase === "isolated" ? null : "Part handoff requires an isolated worksite";
  }
  if (op === "repair") {
    if (phase !== "isolated" || pump.watts > 0 || !rerouted) return "Repair requires electrical isolation and the critical-load bypass";
    if (!world.metrics.protectedLoad) return "Critical habitat load is not protected";
    if (pump.health >= 1) return "Pump module does not need replacement";
    if (!world.parts.some(({ location }) => location === "field")) return "The replacement module has not reached the worksite";
    return repairWithinBudget(world) ? null : "Replacement exceeds the approved parts cost";
  }
  if (op === "test_power") {
    if (phase !== (finishing ? "test" : "isolated") || !rerouted || pump.health < 1 || !world.metrics.protectedLoad) {
      return "Electrical test requires an intact replacement, isolated compute load and a protected habitat";
    }
    return finishing && !primaryCoolingFlow(world) ? "The isolated test feed did not establish coolant flow" : null;
  }
  if (op === "inspect") {
    return role === "INSPECTOR" && phase === "test" && testPassed && primaryCoolingFlow(world)
      ? null : "Field verification requires the inspector and a successful electrical test";
  }
  if (op === "resume_service") {
    if (phase !== "test" || !testPassed || !fieldVerified || !world.metrics.protectedLoad || !primaryCoolingFlow(world)) return "Resume requires field verification, coolant circulation and protected loads";
    return world.thermal[0].computeKelvin <= THERMAL_RESUME_K ? null : "Compute A is too hot to restore customer load";
  }
  return "Unknown recovery operation";
}

function validEnvelope(command: EngineCommand): boolean {
  const authorization = command.authorization;
  const unitId = command.roverId ?? command.role;
  return typeof command.commandId === "string" && VALID_ID.test(command.commandId)
    && typeof command.targetId === "string" && VALID_ID.test(command.targetId) && ROBOTS.includes(command.role)
    && ALL_ROBOTS.includes(unitId) && robotRoleOf(unitId) === command.role
    && !!authorization && (authorization.kind === "diagnostic"
      || (authorization.kind === "approved" && typeof authorization.planHash === "string" && PLAN_HASH.test(authorization.planHash)
        && typeof authorization.stepId === "string" && VALID_ID.test(authorization.stepId)));
}

export function acceptCommand(world: WorldState, command: EngineCommand): CommandReceipt {
  const { commandId } = command;
  const rejected = (reason: string): CommandReceipt => ({ commandId, accepted: false, reason });
  if (command.simulationId !== world.simulationId) return rejected("Command belongs to a different simulation");
  if (!validEnvelope(command)) return rejected("Invalid command envelope");

  const unitId: RoverId = command.roverId ?? command.role;
  const key = `command/${commandId}`;
  const authorization = command.authorization;
  const signature = JSON.stringify([
    command.role, command.roverId ?? null, command.op, command.targetId, authorization.kind,
    authorization.kind === "approved" ? [authorization.planHash, authorization.stepId] : null,
  ]);
  const previous = world.receipts[key];
  if (previous) return previous.signature === signature ? { ...previous.receipt } : rejected("Command ID already belongs to another request");
  const record = (receipt: CommandReceipt) => {
    world.receipts[key] = { signature, receipt: { ...receipt } };
    return receipt;
  };

  const target = world.facilities.find(({ id }) => id === command.targetId);
  if (!target) return record(rejected("Target facility does not exist"));
  const issue = authorizationIssue(world, command, true) ?? operationIssue(world, command);
  if (issue) return record(rejected(issue));

  const rover = world.rovers[unitId];
  if (rover.task || (rover.nextCell && !world.roleStations)) return record(rejected("Rover is already under assignment"));
  const staticRoute = findPath(world, rover.nextCell ?? rover.cell, target, new Set(), false, canHop(unitId));
  if (!staticRoute) return record(rejected("No passable road reaches the target"));
  const workTicks = Math.ceil(WORK_SECONDS[command.op] / TICK_SECONDS);
  const minimumJoules = (staticRoute.length + (rover.nextCell ? 1 - rover.distanceOnEdgeMeters / CELL_METERS : 0)) * DRIVE_EDGE_JOULES
    + workTicks * TICK_SECONDS * ROVER_TOOL_WATTS;
  if (rover.batteryJoules < minimumJoules) return record(rejected("Rover battery cannot support the route and work"));
  const leaseUntilTick = world.tick + Math.ceil(LEASE_SECONDS / TICK_SECONDS);
  rover.task = {
    command: { ...command, authorization: { ...authorization } }, leaseUntilTick, phase: "travel",
    path: [], workStartedTick: 0, workTicks, partId: null,
  };
  rover.state = "assigned";
  return record({ commandId, accepted: true });
}

function finish(world: WorldState, rover: RoverRuntime, task: RoverTask, events: WorldEvent[], problem?: string): void {
  const { commandId, targetId, op, role, authorization } = task.command;
  if (world.locks[targetId] === commandId) delete world.locks[targetId];
  if (problem && op === "pickup" && task.partId) {
    const part = world.parts.find(({ id, reservedFor }) => id === task.partId && reservedFor === commandId);
    if (part) {
      part.location = "warehouse";
      part.reservedFor = null;
      changeResource(world, "inventory", world.authority?.hash === (authorization.kind === "approved" ? authorization.planHash : null));
    }
  }
  if (problem && op === "test_power" && task.phase === "work" && world.pump.phase === "test" && !world.pump.testPassed) {
    world.pump.phase = "isolated";
    changeResource(world, PUMP_ID, world.authority?.hash === (authorization.kind === "approved" ? authorization.planHash : null));
  }
  if (!problem && authorization.kind === "approved") world.authority?.completed.push(authorization.stepId);
  rover.task = null;
  rover.state = problem ? "blocked" : "standby";
  events.push({ tick: world.tick, type: problem ? "command.failed" : "command.completed", commandId, targetId, role, roverId: rover.id,
    message: problem ?? `${rover.id} completed ${op.replaceAll("_", " ")} at ${facility(world, targetId).label}` });
}

function performOperation(world: WorldState, task: RoverTask, events: WorldEvent[]): void {
  const { op, authorization, role, targetId } = task.command;
  if (authorization.kind === "diagnostic") {
    const incident = world.incident;
    if (op === "inspect" && incident?.status === "detected") {
      const message = "Field diagnosis: impact dent and stalled impeller. Replace Pump A's cartridge under electrical isolation.";
      incident.observations.push(message);
      incident.status = "diagnosed";
      changeResource(world, "incident");
      events.push({ tick: world.tick, type: "observation", role, targetId, message });
    }
    return;
  }

  switch (op) {
    case "isolate":
      if (world.pump.phase !== "isolated") {
        world.pump.phase = "isolated";
        world.pump.testPassed = false;
        world.pump.fieldVerified = false;
        changeResource(world, PUMP_ID, true);
      }
      break;
    case "reroute":
      if (!world.pump.rerouted) {
        world.pump.rerouted = true;
        changeResource(world, SWITCHBOARD_ID, true);
      }
      break;
    case "pickup": {
      const part = world.parts.find(({ id }) => id === task.partId)!;
      part.location = "cargo";
      part.reservedFor = null;
      changeResource(world, WAREHOUSE_ID, true);
      changeResource(world, "inventory", true);
      break;
    }
    case "deliver":
      world.parts.find(({ location }) => location === "cargo")!.location = "field";
      changeResource(world, "inventory", true);
      break;
    case "repair":
      world.parts.find(({ location }) => location === "field")!.location = "installed";
      facility(world, PUMP_ID).health = 1;
      world.metrics.partsCost += PART_PRICE_USD;
      updateCash(world.metrics);
      changeResource(world, "inventory", true);
      changeResource(world, PUMP_ID, true);
      break;
    case "test_power":
      world.pump.testPassed = true;
      changeResource(world, PUMP_ID, true);
      break;
    case "inspect": {
      world.pump.fieldVerified = true;
      changeResource(world, PUMP_ID, true);
      const message = "Field verification: replacement runs on the test feed and coolant temperature is responding.";
      world.incident?.observations.push(message);
      events.push({ tick: world.tick, type: "observation", role, targetId, message });
      break;
    }
    case "resume_service":
      world.pump.phase = "online";
      world.pump.rerouted = false;
      changeResource(world, PUMP_ID, true);
      changeResource(world, SWITCHBOARD_ID, true);
      break;
  }
}

function advanceEdge(world: WorldState, rover: RoverRuntime, task?: RoverTask): void {
  rover.batteryJoules = Math.max(0, rover.batteryJoules - TICK_SECONDS * ROVER_DRIVE_WATTS);
  if (roadIsClosed(world, rover.nextCell!)) {
    rover.distanceOnEdgeMeters = Math.max(0, rover.distanceOnEdgeMeters - ROVER_SPEED_METERS_PER_SECOND * TICK_SECONDS);
    if (rover.distanceOnEdgeMeters <= 1e-8) {
      rover.distanceOnEdgeMeters = 0;
      rover.nextCell = null;
      if (task) task.path = [];
    }
    return;
  }
  rover.distanceOnEdgeMeters += ROVER_SPEED_METERS_PER_SECOND * TICK_SECONDS;
  if (rover.distanceOnEdgeMeters + 1e-8 < CELL_METERS) return;
  rover.cell = rover.nextCell!;
  rover.nextCell = null;
  rover.distanceOnEdgeMeters = 0;
}

function idleRover(rover: RoverRuntime): void {
  rover.batteryJoules = Math.max(0, rover.batteryJoules - TICK_SECONDS * ROVER_IDLE_WATTS);
}

function returnToStation(world: WorldState, rover: RoverRuntime): boolean {
  if (!world.roleStations) return false;
  const station = ALL_ROVER_STATIONS[rover.id];
  if (rover.nextCell) {
    advanceEdge(world, rover);
    if (sameCell(rover.cell, station)) rover.state = "at station";
    return true;
  }
  if (sameCell(rover.cell, station)) {
    rover.state = "at station";
    return false;
  }
  const plan = world.authority;
  if (rover.id === rover.role && plan?.plan.steps.some((step) => step.role === rover.role && !plan.completed.includes(step.id))) return false;
  if (rover.batteryJoules < DRIVE_EDGE_JOULES) return false;
  const path = findPath(world, rover.cell, station, reservedRoadCells(world, rover.id), true, canHop(rover.id));
  if (!path?.length) return false;
  rover.state = "returning to station";
  rover.nextCell = path[0];
  advanceEdge(world, rover);
  return true;
}

function beginWork(world: WorldState, rover: RoverRuntime, task: RoverTask, events: WorldEvent[]): void {
  const { commandId, targetId, op } = task.command;
  const problem = authorizationIssue(world, task.command, true) ?? operationIssue(world, task.command);
  if (problem) return finish(world, rover, task, events, problem);
  if (op === "move") return finish(world, rover, task, events);
  if (world.locks[targetId]) {
    rover.state = "waiting for site lease";
    idleRover(rover);
    return;
  }
  if (task.workTicks * ROVER_TOOL_WATTS * TICK_SECONDS > rover.batteryJoules) return finish(world, rover, task, events, "Rover battery is too low for work");
  if (op === "pickup") {
    const part = world.parts.filter(({ location }) => location === "warehouse").sort((a, b) => a.readyTick - b.readyTick)[0]!;
    if (world.tick < part.readyTick) {
      rover.state = "awaiting part";
      idleRover(rover);
      return;
    }
    part.location = "reserved";
    part.reservedFor = commandId;
    task.partId = part.id;
    changeResource(world, "inventory", true);
  }
  if (op === "test_power") {
    world.pump.phase = "test";
    world.pump.testPassed = false;
    world.pump.fieldVerified = false;
    changeResource(world, PUMP_ID, true);
  }
  world.locks[targetId] = commandId;
  task.phase = "work";
  task.workStartedTick = world.tick;
  rover.state = "working";
}

function advanceRover(world: WorldState, rover: RoverRuntime, events: WorldEvent[]): void {
  const task = rover.task;
  if (!task) {
    if (!returnToStation(world, rover)) idleRover(rover);
    return;
  }
  if (rover.nextCell) {
    advanceEdge(world, rover, task);
    return;
  }
  const { command } = task;
  if (world.tick >= task.leaseUntilTick) return finish(world, rover, task, events, `Assignment lease expired while ${rover.state}`);
  const authorityProblem = authorizationIssue(world, command, false);
  if (authorityProblem) return finish(world, rover, task, events, authorityProblem);

  const target = facility(world, command.targetId);
  const adjacent = distance(rover.cell, target) === 1 && !roadIsClosed(world, rover.cell);
  if (task.phase === "work") {
    if (!adjacent || world.locks[target.id] !== command.commandId) return finish(world, rover, task, events, "Physical access or site lease was lost");
    rover.batteryJoules = Math.max(0, rover.batteryJoules - TICK_SECONDS * ROVER_TOOL_WATTS);
    if (world.tick - task.workStartedTick < task.workTicks) return;
    const problem = operationIssue(world, command, true);
    if (problem) return finish(world, rover, task, events, problem);
    performOperation(world, task, events);
    return finish(world, rover, task, events);
  }
  if (adjacent) return beginWork(world, rover, task, events);

  const blocked = reservedRoadCells(world, rover.id);
  if (!task.path.length || blocked.has(cellKey(task.path[0])) || (!canHop(rover.id) && roadIsClosed(world, task.path[0]))) {
    const path = findPath(world, rover.cell, target, blocked, false, canHop(rover.id));
    if (!path?.length) {
      rover.state = "waiting for route";
      idleRover(rover);
      return;
    }
    task.path = path;
  }
  if (rover.batteryJoules < DRIVE_EDGE_JOULES) {
    return finish(world, rover, task, events, "Rover battery cannot reach the next road cell");
  }
  rover.state = "moving";
  rover.nextCell = task.path.shift()!;
  advanceEdge(world, rover, task);
}

export function advanceRovers(world: WorldState, events: WorldEvent[]): void {
  for (const id of ALL_ROBOTS) advanceRover(world, world.rovers[id], events);
}
