import { TICK_SECONDS } from "../../contracts/src/index";
import type { Cell, FacilityKind, MissionCategory, NetworkEdge, RobotRole, RoverId } from "../../contracts/src/index";

export const ENGINE_VERSION = "orbit-foundry/sim@1";
export const GRID_SIZE = 32;
export const CELL_METERS = 8;
export const PUMP_ID = "pump-alpha";
export const WAREHOUSE_ID = "warehouse-1";
export const SWITCHBOARD_ID = "switchboard-1";
export const BACKUP_BATTERY_ID = "battery-backup";
export const HABITAT_ID = "habitat-1";

export const SOLAR_IRRADIANCE_W_M2 = 1361;
export const STEFAN_BOLTZMANN_W_M2_K4 = 5.670374419e-8;
export const DEMO_HAZARD_MULTIPLIER = 1500;
export const PART_PRICE_USD = 4_800;
export const HOURLY_PRICE_USD = 18;
export const THERMAL_SHUTDOWN_K = 358;
export const THERMAL_RESUME_K = 341;

// All engineering and economic coefficients below are scenario assumptions
// calibrated for a mission-critical lunar edge & power outpost.
export const UNIT_WATTS = 1_000;
export const MAINS_LIMIT_WATTS = 460_000;
export const HABITAT_WATTS = 32_000;
export const RELAY_WATTS = 4_000;
export const WAREHOUSE_WATTS = 1_000;
export const OPERATING_USD_PER_HOUR = 120;
export const OPERATING_USD_PER_KWH = 0.85;
export const CREDIT_USD_PER_UNSERVED_HOUR = 12;
export const ROVER_BATTERY_JOULES = 7_200_000;
export const ROVER_SPEED_METERS_PER_SECOND = 4;
export const ROVER_DRIVE_WATTS = 1_800;
export const ROVER_TOOL_WATTS = 400;
export const ROVER_IDLE_WATTS = 60;

export const FACILITIES = [
  { id: "solar-1", label: "Helios West", kind: "solar", x: 5, z: 8 },
  { id: "solar-2", label: "Helios East", kind: "solar", x: 24, z: 8 },
  { id: "battery-1", label: "Main Battery", kind: "battery", x: 11, z: 10 },
  { id: BACKUP_BATTERY_ID, label: "Habitat Reserve", kind: "battery", x: 24, z: 22 },
  { id: SWITCHBOARD_ID, label: "Grid Control", kind: "switchboard", x: 12, z: 14 },
  { id: "compute-1", label: "Edge Node A", kind: "compute", x: 17, z: 16 },
  { id: "compute-2", label: "Edge Node B", kind: "compute", x: 23, z: 16 },
  { id: PUMP_ID, label: "Pump A", kind: "pump", x: 16, z: 14 },
  { id: "pump-beta", label: "Pump B", kind: "pump", x: 22, z: 17 },
  { id: "radiator-1", label: "Radiator A", kind: "radiator", x: 18, z: 10 },
  { id: "radiator-2", label: "Radiator B", kind: "radiator", x: 24, z: 14 },
  { id: WAREHOUSE_ID, label: "FRU Parts Depot", kind: "warehouse", x: 20, z: 18 },
  { id: "relay-1", label: "Optical Relay West", kind: "relay", x: 10, z: 20 },
  { id: "relay-2", label: "Optical Relay East", kind: "relay", x: 26, z: 16 },
  { id: HABITAT_ID, label: "Kepler Habitat", kind: "habitat", x: 25, z: 22 },
] as const satisfies readonly ({ id: string; label: string; kind: FacilityKind } & Cell)[];

export const SOLAR_ARRAYS = [
  { id: "solar-1", squareMeters: 695, efficiency: 0.28, normal: { x: 0, y: 0.8, z: 0.6 } },
  { id: "solar-2", squareMeters: 605, efficiency: 0.28, normal: { x: 0, y: 0.8, z: 0.6 } },
];

export const BATTERIES = {
  main: { id: "battery-1", capacityJoules: 180_000_000, chargeWatts: 95_000, dischargeWatts: 410_000 },
  habitat: { id: BACKUP_BATTERY_ID, capacityJoules: 90_000_000, chargeWatts: 22_000, dischargeWatts: 40_000 },
};
export const BATTERY_MAX_JOULES = BATTERIES.main.capacityJoules + BATTERIES.habitat.capacityJoules;
export const BATTERY_CHARGE_EFFICIENCY = 0.94;
export const BATTERY_DISCHARGE_EFFICIENCY = 0.93;

export const LOOPS = [
  {
    computeId: "compute-1", pumpId: PUMP_ID, radiatorId: "radiator-1", relayId: "relay-1",
    installedUnits: 240, communicationsUnits: 250, pumpWatts: 8_000,
    computeJoulesPerKelvin: 151_000, radiatorJoulesPerKelvin: 430_000,
    conductanceWattsPerKelvin: 12_500, radiatorAreaMetersSquared: 565,
    computeSolarWattsPerIrradiance: 2.8, radiatorSolarWattsPerIrradiance: 4.3,
    initialComputeKelvin: 329, initialRadiatorKelvin: 309,
  },
  {
    computeId: "compute-2", pumpId: "pump-beta", radiatorId: "radiator-2", relayId: "relay-2",
    installedUnits: 120, communicationsUnits: 130, pumpWatts: 4_000,
    computeJoulesPerKelvin: 110_000, radiatorJoulesPerKelvin: 265_000,
    conductanceWattsPerKelvin: 7_500, radiatorAreaMetersSquared: 315,
    computeSolarWattsPerIrradiance: 1.6, radiatorSolarWattsPerIrradiance: 2.2,
    initialComputeKelvin: 296, initialRadiatorKelvin: 286,
  },
];
export const CAPACITY_UNITS = LOOPS.reduce((sum, loop) => sum + loop.installedUnits, 0);

export const HABITAT_RESERVE_EDGE = { from: BACKUP_BATTERY_ID, to: HABITAT_ID, kind: "power" } as const;

export const NETWORK: readonly Omit<NetworkEdge, "active">[] = [
  ...FACILITIES.filter(({ id, kind }) => id !== SWITCHBOARD_ID && kind !== "radiator").map(({ id }) => ({
    from: SWITCHBOARD_ID, to: id, kind: "power" as const,
  })),
  HABITAT_RESERVE_EDGE,
  ...LOOPS.flatMap(({ computeId, pumpId, radiatorId, relayId }) => [
    { from: computeId, to: pumpId, kind: "cooling" as const },
    { from: pumpId, to: radiatorId, kind: "cooling" as const },
    { from: relayId, to: computeId, kind: "communications" as const },
  ]),
];

export const ROVER_START: Record<RobotRole, Cell> = {
  GRID: { x: 10, z: 15 },
  THERMAL: { x: 17, z: 12 },
  CARGO: { x: 21, z: 21 },
  INSPECTOR: { x: 15, z: 11 },
};

// Marked bays beside the service roads keep parked rovers clear of the main routes.
export const ROVER_STATIONS: Record<RobotRole, Cell> = {
  GRID: { x: 10, z: 16 },
  THERMAL: { x: 19, z: 10 },
  CARGO: { x: 23, z: 22 },
  INSPECTOR: { x: 13, z: 10 },
};

const SUPPORT_WHEELED_BAYS: Record<Exclude<RoverId, RobotRole | `INSPECTOR-${number}`>, Cell> = {
  "GRID-2": { x: 4, z: 10 },
  "GRID-3": { x: 8, z: 10 },
  "GRID-4": { x: 26, z: 10 },
  "GRID-5": { x: 10, z: 8 },
  "THERMAL-2": { x: 16, z: 8 },
  "THERMAL-3": { x: 20, z: 14 },
  "THERMAL-4": { x: 26, z: 14 },
  "THERMAL-5": { x: 14, z: 20 },
  "CARGO-2": { x: 20, z: 8 },
  "CARGO-3": { x: 8, z: 20 },
  "CARGO-4": { x: 26, z: 20 },
  "CARGO-5": { x: 16, z: 26 },
};

const SUPPORT_HOPPER_BAYS: Record<`INSPECTOR-${2 | 3 | 4 | 5}`, Cell> = {
  "INSPECTOR-2": { x: 6, z: 12 },
  "INSPECTOR-3": { x: 22, z: 6 },
  "INSPECTOR-4": { x: 6, z: 24 },
  "INSPECTOR-5": { x: 25, z: 25 },
};

export const ALL_ROVER_START: Record<RoverId, Cell> = {
  ...ROVER_START,
  ...SUPPORT_WHEELED_BAYS,
  ...SUPPORT_HOPPER_BAYS,
};

export const ALL_ROVER_STATIONS: Record<RoverId, Cell> = {
  ...ROVER_STATIONS,
  ...SUPPORT_WHEELED_BAYS,
  ...SUPPORT_HOPPER_BAYS,
};

const avenues = [3, 9, 15, 21, 27];
const primaryServiceRoad = [
  { x: 16, z: 12 }, { x: 16, z: 13 }, { x: 17, z: 12 }, { x: 17, z: 13 }, { x: 17, z: 14 },
];

export function makeRoads(roleStations = false): Cell[] {
  const roads: Cell[] = [];
  for (let x = 3; x <= 27; x++) {
    for (let z = 3; z <= 27; z++) {
      if (avenues.includes(x) || avenues.includes(z)) roads.push({ x, z });
    }
  }
  return roads.concat(
    primaryServiceRoad,
    Object.values(SUPPORT_WHEELED_BAYS),
    roleStations ? Object.values(ROVER_STATIONS) : [],
  );
}

export interface CustomerContract {
  id: string;
  mission: string;
  category: MissionCategory;
  earthConstraint: string;
  demandUnits: number;
  startsTick: number;
  endsTick: number;
  servedUnits: number;
}

const MISSION_PROFILES: readonly { mission: string; category: MissionCategory; earthConstraint: string; baseUnits: number }[] = [
  { mission: "Shackleton Ice-Mining Fleet", category: "robotics", earthConstraint: "2.6s Earth RTT prevents real-time LiDAR obstacle avoidance", baseUnits: 64 },
  { mission: "Lunar Descent Hazard Radar", category: "navigation", earthConstraint: "Terminal landing guidance cannot wait for Earth round-trip", baseUnits: 56 },
  { mission: "Farside Radio Array Correlator", category: "science", earthConstraint: "Raw radio stream exceeds Earth downlink bandwidth by 100×", baseUnits: 48 },
  { mission: "Artemis Habitat Life-Support AI", category: "life-support", earthConstraint: "Must stay autonomous through Earth-link blackouts", baseUnits: 44 },
  { mission: "Cis-Lunar Optical Relay Routing", category: "relay", earthConstraint: "Local edge switching and compression for deep-space links", baseUnits: 38 },
  { mission: "Regolith ISRU Oxygen Plant", category: "isru", earthConstraint: "Closed-loop thermal & chemical control requires <50ms latency", baseUnits: 29 },
  { mission: "Polar Prospecting Rover Mesh", category: "robotics", earthConstraint: "Multi-rover shadowed-crater navigation without Earth LOS", baseUnits: 23 },
  { mission: "Orbital Gateway Docking Compute", category: "navigation", earthConstraint: "Proximity telemetry fusion during lunar-orbit handoff", baseUnits: 13 },
  { mission: "Solar Flare Dosimetry Forecast", category: "science", earthConstraint: "On-site particle burst classification for crew sheltering", baseUnits: 17 },
];

function randomSeries(seed: number, stream: number): () => number {
  let state = (seed ^ stream) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return (((value ^ (value >>> 14)) >>> 0) + 1) / 4_294_967_297;
  };
}

export function makeCustomers(seed: number): CustomerContract[] {
  const sample = randomSeries(seed, 0x731fa936);
  return MISSION_PROFILES.map((profile, index) => ({
    id: `contract-${index + 1}`,
    mission: profile.mission,
    category: profile.category,
    earthConstraint: profile.earthConstraint,
    demandUnits: profile.baseUnits + Math.floor(sample() * 7) - 3,
    startsTick: index < 7 ? 0 : Math.ceil((100 + index * 16 + 24 * sample()) / TICK_SECONDS),
    endsTick: Math.ceil((600 + index * 110 + 90 * sample()) / TICK_SECONDS),
    servedUnits: 0,
  }));
}

export function makeHazards(seed: number): number[] {
  const sample = randomSeries(seed, 0x48cb674d);
  const exposureRatePerSecond = 0.0001 * DEMO_HAZARD_MULTIPLIER;
  const laterRatePerSecond = 0.000003 * DEMO_HAZARD_MULTIPLIER;
  const firstSeconds = -Math.log1p(-sample()) / exposureRatePerSecond;
  const times = [Math.ceil(firstSeconds / TICK_SECONDS)];
  let seconds = firstSeconds + 240;
  while (seconds < 1_800) {
    seconds += -Math.log1p(-sample()) / laterRatePerSecond;
    if (seconds < 1_800) times.push(Math.ceil(seconds / TICK_SECONDS));
  }
  return times;
}

export function environmentAt(simSeconds: number, visibilityInput: number) {
  const phase = simSeconds / 1_080;
  const elevation = 0.89 + 0.08 * Math.cos(phase);
  const azimuth = 0.54 + phase * 0.22;
  const horizontal = Math.cos(elevation);
  const shadow = simSeconds >= 720 && simSeconds < 800 ? 0.44 : 1;
  return {
    visibility: Math.min(1, Math.max(0, visibilityInput * shadow)),
    direction: { x: horizontal * Math.sin(azimuth), y: Math.sin(elevation), z: horizontal * Math.cos(azimuth) },
    groundKelvin: 265,
    skyKelvin: 3,
  };
}
