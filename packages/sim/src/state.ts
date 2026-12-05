import { ALL_ROBOTS, TICK_SECONDS, robotRoleOf } from "../../contracts/src/index";
import type {
  Cell, CommandReceipt, EngineCommand, Facility, Incident, Metrics, NetworkEdge, RecoveryPlan, RobotRole, RoverId,
} from "../../contracts/src/index";
import {
  ALL_ROVER_START, ALL_ROVER_STATIONS, BATTERIES, CAPACITY_UNITS, FACILITIES, HOURLY_PRICE_USD, LOOPS, NETWORK, PUMP_ID,
  ROVER_BATTERY_JOULES, SWITCHBOARD_ID, WAREHOUSE_ID, makeCustomers, makeHazards, makeRoads,
} from "./scenario";
import type { CustomerContract } from "./scenario";

export type ThermalProtection = "normal" | "warning" | "throttled" | "shutdown";

export interface ThermalLoop {
  computeKelvin: number;
  radiatorKelvin: number;
  protection: ThermalProtection;
}

export interface RoverTask {
  command: EngineCommand;
  leaseUntilTick: number;
  phase: "travel" | "work";
  path: Cell[];
  workStartedTick: number;
  workTicks: number;
  partId: string | null;
}

export interface RoverRuntime {
  id: RoverId;
  role: RobotRole;
  cell: Cell;
  nextCell: Cell | null;
  distanceOnEdgeMeters: number;
  batteryJoules: number;
  task: RoverTask | null;
  state: string;
}

export interface ReplacementPart {
  id: string;
  location: "warehouse" | "reserved" | "cargo" | "field" | "installed";
  readyTick: number;
  reservedFor: string | null;
}

export interface RegisteredPlan {
  hash: string;
  plan: RecoveryPlan;
  versions: Record<string, number>;
  completed: string[];
  startingPartsCost: number;
  stableTicks: number;
}

interface RecordedCommand {
  signature: string;
  receipt: CommandReceipt;
}

export interface ElectricalDispatch {
  potentialSolarWatts: number;
  solarWatts: number;
  mainChargeWatts: number;
  mainDischargeWatts: number;
  reserveChargeWatts: number;
  reserveDischargeWatts: number;
  mainDeliveredWatts: number;
  protectedWatts: number;
}

export interface WorldState {
  simulationId: string;
  seed: number;
  roleStations?: true;
  tick: number;
  facilities: Facility[];
  roads: Cell[];
  closedRoads: Cell[];
  network: NetworkEdge[];
  disconnectedLinks: string[];
  rovers: Record<RoverId, RoverRuntime>;
  metrics: Metrics;
  customers: CustomerContract[];
  sunVisibilityInput: number;
  sunVisibility: number;
  thermal: ThermalLoop[];
  batteries: { main: number; habitat: number };
  electrical: ElectricalDispatch;
  powerLimited: boolean;
  hazards: { ticks: number[]; next: number };
  incident: Incident | null;
  queue: Incident[];
  nextIncident: number;
  pump: {
    phase: "online" | "isolated" | "test";
    rerouted: boolean;
    testPassed: boolean;
    fieldVerified: boolean;
  };
  parts: ReplacementPart[];
  resourceVersions: Record<string, number>;
  authority: RegisteredPlan | null;
  receipts: Record<string, RecordedCommand>;
  locks: Record<string, string>;
}

export function initialState(seed: number, simulationId: string, roleStations?: true): WorldState {
  const rovers = Object.fromEntries(ALL_ROBOTS.map((id) => [id, {
    id,
    role: robotRoleOf(id),
    cell: { ...(roleStations ? ALL_ROVER_STATIONS : ALL_ROVER_START)[id] },
    nextCell: null,
    distanceOnEdgeMeters: 0,
    batteryJoules: ROVER_BATTERY_JOULES,
    task: null,
    state: roleStations ? "at station" : "standby",
  }])) as WorldState["rovers"];
  const batteries = {
    main: 0.72 * BATTERIES.main.capacityJoules,
    habitat: 0.9 * BATTERIES.habitat.capacityJoules,
  };
  const metrics: Metrics = {
    customerCount: 0, activeCustomers: 0, demand: 0, served: 0, billableHours: 0, unservedHours: 0,
    revenue: 0, partsCost: 0, operatingCost: 0, cash: 0, serviceCredits: 0, outageSeconds: 0,
    solarWatts: 0, demandWatts: 0, batteryJoules: batteries.main + batteries.habitat,
    maxKelvin: LOOPS[0].initialComputeKelvin, protectedLoad: true, hourlyPriceUsd: HOURLY_PRICE_USD,
    capacity: CAPACITY_UNITS,
  };
  return {
    seed,
    simulationId,
    ...(roleStations ? { roleStations } : {}),
    tick: 0,
    facilities: FACILITIES.map((definition) => ({ ...definition, health: 1, kelvin: null, watts: 0, status: "online" })),
    roads: makeRoads(roleStations),
    closedRoads: [],
    network: NETWORK.map((edge) => ({ ...edge, active: false })),
    disconnectedLinks: [],
    rovers,
    metrics,
    customers: makeCustomers(seed),
    sunVisibilityInput: 0.96,
    sunVisibility: 0.96,
    thermal: LOOPS.map((loop) => ({
      computeKelvin: loop.initialComputeKelvin, radiatorKelvin: loop.initialRadiatorKelvin, protection: "normal",
    })),
    batteries,
    electrical: {
      potentialSolarWatts: 0, solarWatts: 0, mainChargeWatts: 0, mainDischargeWatts: 0,
      reserveChargeWatts: 0, reserveDischargeWatts: 0, mainDeliveredWatts: 0, protectedWatts: 0,
    },
    powerLimited: false,
    hazards: { ticks: makeHazards(seed), next: 0 },
    incident: null,
    queue: [],
    nextIncident: 1,
    pump: { phase: "online", rerouted: false, testPassed: false, fieldVerified: false },
    parts: [1, 2].map((index) => ({
      id: `pump-module-${index}`, location: "warehouse", readyTick: 0, reservedFor: null,
    })),
    resourceVersions: { incident: 0, [PUMP_ID]: 0, [SWITCHBOARD_ID]: 0, [WAREHOUSE_ID]: 0, inventory: 0 },
    authority: null,
    receipts: {},
    locks: {},
  };
}

export function nowSeconds(world: WorldState): number {
  return world.tick * TICK_SECONDS;
}

export function facility(world: WorldState, id: string): Facility {
  const result = world.facilities.find((item) => item.id === id);
  if (!result) throw new Error(`Unknown simulation facility ${id}`);
  return result;
}

export function inventory(world: WorldState): number {
  return world.parts.filter(({ location }) => location === "warehouse").length;
}

export function changeResource(world: WorldState, id: string, expectedByPlan = false): void {
  world.resourceVersions[id] += 1;
  if (expectedByPlan && world.authority) world.authority.versions[id] = world.resourceVersions[id];
}

export function updateCash(metrics: Metrics): void {
  metrics.cash = metrics.revenue - metrics.partsCost - metrics.operatingCost - metrics.serviceCredits;
}

export function edgeKey(edge: Pick<NetworkEdge, "from" | "to" | "kind">): string {
  return `${edge.kind}/${edge.from}/${edge.to}`;
}
