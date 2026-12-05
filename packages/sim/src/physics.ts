import { TICK_SECONDS } from "../../contracts/src/index";
import type { NetworkEdge, WorldEvent } from "../../contracts/src/index";
import {
  BACKUP_BATTERY_ID, BATTERIES, BATTERY_CHARGE_EFFICIENCY, BATTERY_DISCHARGE_EFFICIENCY,
  CREDIT_USD_PER_UNSERVED_HOUR, HABITAT_ID, HABITAT_RESERVE_EDGE, HABITAT_WATTS, LOOPS, MAINS_LIMIT_WATTS,
  OPERATING_USD_PER_HOUR, OPERATING_USD_PER_KWH, PUMP_ID, RELAY_WATTS, SOLAR_ARRAYS, SOLAR_IRRADIANCE_W_M2,
  STEFAN_BOLTZMANN_W_M2_K4, SWITCHBOARD_ID, THERMAL_SHUTDOWN_K, UNIT_WATTS,
  WAREHOUSE_ID, WAREHOUSE_WATTS, environmentAt,
} from "./scenario";
import { edgeKey, facility, nowSeconds, updateCash } from "./state";
import type { ElectricalDispatch, ThermalProtection, WorldState } from "./state";

const RESERVE_LINK = edgeKey(HABITAT_RESERVE_EDGE);
const RADIATOR_EMISSIVITY = 0.9; // Scenario assumption, dimensionless.
const GROUND_VIEW_FACTOR = 0.2; // Scenario assumption, dimensionless.
const PUMP_WASTE_TO_COMPUTE = 0.65; // Scenario assumption, dimensionless.
const THROTTLE_FRACTION = 0.31; // Scenario assumption, fractions of installed capacity.
const WARNING_K = 336;
const THROTTLE_K = 343;
const OUTAGE_SERVICE_FRACTION = 0.85;

function linked(world: WorldState, edge: NetworkEdge): boolean {
  if (world.disconnectedLinks.includes(edgeKey(edge))) return false;
  return facility(world, edge.from).health > 0 && facility(world, edge.to).health > 0;
}

function mainsReachable(world: WorldState, useReserveFeed: boolean): Set<string> {
  const mains = new Set<string>();
  if (facility(world, SWITCHBOARD_ID).health === 0) return mains;

  const links = world.network.filter((edge) => {
    if (edge.kind !== "power" || edgeKey(edge) === RESERVE_LINK || !linked(world, edge)) return false;
    if (edge.to === PUMP_ID && world.pump.phase === "isolated") return false;
    return !(edge.to === HABITAT_ID && useReserveFeed);
  });
  const pending = [SWITCHBOARD_ID];
  mains.add(SWITCHBOARD_ID);
  for (const source of pending) {
    for (const link of links) {
      const destination = link.from === source ? link.to : link.to === source ? link.from : null;
      if (!destination || mains.has(destination)) continue;
      mains.add(destination);
      pending.push(destination);
    }
  }
  return mains;
}

function maxDischarge(storedJoules: number, ratedWatts: number): number {
  return Math.min(ratedWatts, storedJoules * BATTERY_DISCHARGE_EFFICIENCY / TICK_SECONDS);
}

function maxCharge(storedJoules: number, capacityJoules: number, ratedWatts: number): number {
  return Math.min(ratedWatts, Math.max(0, capacityJoules - storedJoules) / (TICK_SECONDS * BATTERY_CHARGE_EFFICIENCY));
}

function batteryStep(energy: number, capacity: number, chargeWatts: number, drawnWatts: number): number {
  const delta = TICK_SECONDS * (chargeWatts * BATTERY_CHARGE_EFFICIENCY - drawnWatts / BATTERY_DISCHARGE_EFFICIENCY);
  return Math.max(0, Math.min(capacity, energy + delta));
}

function thermalCapacity(protection: ThermalProtection, installedUnits: number): number {
  if (protection === "shutdown") return 0;
  if (protection === "throttled") return installedUnits * THROTTLE_FRACTION;
  return installedUnits;
}

function availableHabitatReserve(world: WorldState): number {
  const reserveEdge = world.network.find((edge) => edgeKey(edge) === RESERVE_LINK);
  return reserveEdge && linked(world, reserveEdge) ? maxDischarge(world.batteries.habitat, BATTERIES.habitat.dischargeWatts) : 0;
}

export function canTransferHabitatLoad(world: WorldState): boolean {
  return world.batteries.habitat >= 1_200_000 && availableHabitatReserve(world) >= HABITAT_WATTS;
}

function coolingLinks(world: WorldState, pumpId: string): NetworkEdge[] {
  return world.network.filter((edge) => edge.kind === "cooling" && (edge.from === pumpId || edge.to === pumpId));
}

function coolingIntact(world: WorldState, links: NetworkEdge[]): boolean {
  return links.length === 2 && links.every((edge) => linked(world, edge));
}

export function primaryCoolingFlow(world: WorldState): boolean {
  return facility(world, PUMP_ID).watts > 0 && coolingIntact(world, coolingLinks(world, PUMP_ID));
}

function dispatchPower(world: WorldState, demandUnits: number, environment: ReturnType<typeof environmentAt>): ElectricalDispatch {
  const reserveLimit = availableHabitatReserve(world);
  const mains = mainsReachable(world, world.pump.rerouted && reserveLimit >= HABITAT_WATTS);
  const sunlight = environment.visibility * SOLAR_IRRADIANCE_W_M2;
  const solarSources = SOLAR_ARRAYS.map(({ id, normal, squareMeters, efficiency }) => {
    const { direction } = environment;
    const cosIncidence = normal.x * direction.x + normal.y * direction.y + normal.z * direction.z;
    return mains.has(id) ? sunlight * Math.max(0, cosIncidence) * squareMeters * efficiency * facility(world, id).health : 0;
  });
  const potentialSolarWatts = solarSources.reduce((sum, watts) => sum + watts, 0);
  const gridLimit = MAINS_LIMIT_WATTS * facility(world, SWITCHBOARD_ID).health;
  const mainBatteryAvailable = mains.has(BATTERIES.main.id);
  const mainBatteryLimit = mainBatteryAvailable ? maxDischarge(world.batteries.main, BATTERIES.main.dischargeWatts) : 0;
  const mainSupply = Math.min(gridLimit, potentialSolarWatts + mainBatteryLimit);
  let remainingSupply = mainSupply;
  const allocate = (id: string, requestWatts: number, requireFull = false): number => {
    if (!mains.has(id) || (requireFull && remainingSupply < requestWatts)) return 0;
    const watts = Math.min(remainingSupply, requestWatts);
    remainingSupply -= watts;
    return watts;
  };

  const habitatMainWatts = allocate(HABITAT_ID, HABITAT_WATTS);
  const reserveDischargeWatts = Math.min(HABITAT_WATTS - habitatMainWatts, reserveLimit);
  const protectedWatts = habitatMainWatts + reserveDischargeWatts;
  const habitat = facility(world, HABITAT_ID);
  habitat.watts = protectedWatts;
  habitat.status = protectedWatts < HABITAT_WATTS ? "load limited" : reserveDischargeWatts > 0 ? "reserve feed" : "protected";

  const communications = new Set<string>();
  for (const [index, loop] of LOOPS.entries()) {
    const relay = facility(world, loop.relayId);
    relay.watts = allocate(relay.id, RELAY_WATTS, true);
    relay.status = relay.watts > 0 ? "linked" : "offline";
    const signal = world.network.find((edge) => edge.kind === "communications" && edge.to === loop.computeId);
    if (relay.watts > 0 && signal && linked(world, signal)) communications.add(loop.computeId);

    const pump = facility(world, loop.pumpId);
    const running = index > 0 || world.pump.phase !== "isolated";
    pump.watts = running ? allocate(pump.id, loop.pumpWatts, true) : 0;
  }
  const warehouse = facility(world, WAREHOUSE_ID);
  warehouse.watts = allocate(warehouse.id, WAREHOUSE_WATTS, true);
  warehouse.status = warehouse.watts > 0 ? "online" : "offline";

  let unassignedUnits = demandUnits;
  let thermalServiceLimit = 0;
  for (const [index, loop] of LOOPS.entries()) {
    const compute = facility(world, loop.computeId);
    const admitted = index > 0 || world.pump.phase === "online";
    const thermalLimit = admitted ? thermalCapacity(world.thermal[index].protection, loop.installedUnits) * compute.health : 0;
    thermalServiceLimit += thermalLimit;
    const pumpWatts = facility(world, loop.pumpId).watts;
    const operational = communications.has(compute.id) && pumpWatts > 0 && coolingIntact(world, coolingLinks(world, loop.pumpId));
    const serviceLimit = operational ? Math.min(loop.communicationsUnits, thermalLimit) : 0;
    compute.watts = allocate(compute.id, Math.min(unassignedUnits, serviceLimit) * UNIT_WATTS);
    unassignedUnits -= compute.watts / UNIT_WATTS;
  }
  const gridLimitedUnits = Math.max(0, Math.min(demandUnits, thermalServiceLimit) - (demandUnits - unassignedUnits));
  world.powerLimited = gridLimitedUnits > 0.01;

  const mainDeliveredWatts = mainSupply - remainingSupply;
  const mainDischargeWatts = Math.max(0, mainDeliveredWatts - potentialSolarWatts);
  let spare = Math.max(0, Math.min(gridLimit, potentialSolarWatts) - mainDeliveredWatts);
  const store = (available: boolean, joules: number, battery: typeof BATTERIES.main): number => {
    if (!available) return 0;
    const chargeWatts = Math.min(spare, maxCharge(joules, battery.capacityJoules, battery.chargeWatts));
    spare -= chargeWatts;
    return chargeWatts;
  };
  const reserveChargeWatts = store(mains.has(BACKUP_BATTERY_ID) && !world.pump.rerouted && reserveDischargeWatts === 0, world.batteries.habitat, BATTERIES.habitat);
  const mainChargeWatts = store(mainBatteryAvailable && mainDischargeWatts === 0, world.batteries.main, BATTERIES.main);
  const solarWatts = mainDeliveredWatts - mainDischargeWatts + mainChargeWatts + reserveChargeWatts;

  for (const [index, source] of SOLAR_ARRAYS.entries()) {
    const panel = facility(world, source.id);
    panel.watts = potentialSolarWatts > 0 ? solarWatts * solarSources[index] / potentialSolarWatts : 0;
    panel.status = panel.watts > 0 ? "generating" : mains.has(panel.id) ? "standby" : "offline";
  }
  const switchboard = facility(world, SWITCHBOARD_ID);
  switchboard.watts = mainDeliveredWatts + mainChargeWatts + reserveChargeWatts;
  switchboard.status = mains.size === 0 ? "offline" : world.pump.rerouted ? "service bypass" : "online";
  for (const [battery, charge, drawn] of [
    [BATTERIES.main, mainChargeWatts, mainDischargeWatts],
    [BATTERIES.habitat, reserveChargeWatts, reserveDischargeWatts],
  ] as const) {
    const storage = facility(world, battery.id);
    storage.watts = drawn - charge;
    storage.status = drawn > 0 ? "discharging" : charge > 0 ? "charging" : "reserve";
  }

  for (const edge of world.network) {
    if (edge.kind === "communications") {
      edge.active = communications.has(edge.to);
    } else if (edge.kind === "power") {
      edge.active = linked(world, edge) && (edgeKey(edge) === RESERVE_LINK ? reserveDischargeWatts > 0 : mains.has(edge.to) && switchboard.watts > 0);
    }
  }

  return { potentialSolarWatts, solarWatts, mainChargeWatts, mainDischargeWatts, reserveChargeWatts, reserveDischargeWatts, mainDeliveredWatts, protectedWatts };
}

function nextProtection(kelvin: number, previous: ThermalProtection, faulted: boolean): ThermalProtection {
  if (kelvin >= THERMAL_SHUTDOWN_K || (previous === "shutdown" && (kelvin > 334 || faulted))) return "shutdown";
  if (kelvin >= THROTTLE_K || (previous === "throttled" && kelvin > 337)) return "throttled";
  if (kelvin >= WARNING_K || (previous !== "normal" && kelvin > 332)) return "warning";
  return "normal";
}

function updateThermal(world: WorldState, environment: ReturnType<typeof environmentAt>, events: WorldEvent[], substeps: number): void {
  const incidentObservations = world.incident?.observations;
  const absorbedIrradiance = SOLAR_IRRADIANCE_W_M2 * environment.visibility * Math.max(0, environment.direction.y);
  const integrationSeconds = TICK_SECONDS / Math.max(substeps, 1);
  for (const [index, loop] of LOOPS.entries()) {
    const state = world.thermal[index];
    const compute = facility(world, loop.computeId);
    const radiator = facility(world, loop.radiatorId);
    const pump = facility(world, loop.pumpId);
    const links = coolingLinks(world, pump.id);
    const intact = coolingIntact(world, links);
    const conductance = intact && pump.watts > 0 ? loop.conductanceWattsPerKelvin * pump.health : 0;

    for (let step = 0; step < substeps; step++) {
      const transported = conductance * (state.computeKelvin - state.radiatorKelvin);
      const outgoing = RADIATOR_EMISSIVITY * STEFAN_BOLTZMANN_W_M2_K4 * loop.radiatorAreaMetersSquared * (
        (1 - GROUND_VIEW_FACTOR) * (state.radiatorKelvin ** 4 - environment.skyKelvin ** 4)
        + GROUND_VIEW_FACTOR * (state.radiatorKelvin ** 4 - environment.groundKelvin ** 4)
      );
      const computeInput = compute.watts + pump.watts * PUMP_WASTE_TO_COMPUTE
        + loop.computeSolarWattsPerIrradiance * absorbedIrradiance;
      const radiatorInput = pump.watts * (1 - PUMP_WASTE_TO_COMPUTE)
        + loop.radiatorSolarWattsPerIrradiance * absorbedIrradiance;
      state.computeKelvin += integrationSeconds * (computeInput - transported) / loop.computeJoulesPerKelvin;
      state.radiatorKelvin += integrationSeconds * (transported + radiatorInput - outgoing) / loop.radiatorJoulesPerKelvin;
    }

    const next = nextProtection(state.computeKelvin, state.protection, pump.health < 1);
    if (next !== state.protection) {
      const description = `${compute.label} thermal protection: ${next} at ${state.computeKelvin.toFixed(1)} K`;
      events.push({ tick: world.tick, type: "protection", targetId: compute.id, message: description });
      if (world.incident && world.incident.status !== "recovered" && index === 0) incidentObservations?.push(description);
    }
    state.protection = next;

    compute.kelvin = state.computeKelvin;
    radiator.kelvin = state.radiatorKelvin;
    radiator.status = conductance > 0 ? "radiating" : "loop isolated";
    for (const edge of links) edge.active = conductance > 0;
    pump.kelvin = state.radiatorKelvin + (state.computeKelvin - state.radiatorKelvin) * 0.4;
    const maintenance = index === 0 && world.pump.phase !== "online";
    pump.status = maintenance ? (world.pump.phase === "test" ? "energized test" : "isolated")
      : pump.health < 1 ? (world.incident?.status === "detected" ? "flow anomaly" : "module damaged")
        : pump.watts > 0 ? "circulating" : "no power";
    compute.status = maintenance ? "suspended"
      : state.protection === "shutdown" ? "thermal shutdown"
        : state.protection === "throttled" ? "throttled"
          : state.protection === "warning" ? "thermal warning"
            : compute.watts > 0 ? "serving" : "standby";
  }
}

export function stepPhysics(world: WorldState, events: WorldEvent[], accrue = true, thermalSubsteps = 2): void {
  const environment = environmentAt(nowSeconds(world), world.sunVisibilityInput);
  world.sunVisibility = environment.visibility;
  const activeContracts = world.customers.filter(({ startsTick, endsTick }) => startsTick <= world.tick && endsTick > world.tick);
  const demand = activeContracts.reduce((units, customer) => units + customer.demandUnits, 0);
  const wasPowerLimited = world.powerLimited;
  world.electrical = dispatchPower(world, demand, environment);
  if (accrue && wasPowerLimited !== world.powerLimited) {
    events.push({ tick: world.tick, type: "protection", targetId: SWITCHBOARD_ID, message: world.powerLimited
      ? "Dispatch reduced compute allocation under limited power, cooling or relay capacity"
      : "Network capacity returned to the available compute limit" });
  }

  const { mainChargeWatts, mainDischargeWatts, reserveChargeWatts, reserveDischargeWatts, mainDeliveredWatts, protectedWatts } = world.electrical;
  if (accrue) {
    world.batteries.main = batteryStep(world.batteries.main, BATTERIES.main.capacityJoules, mainChargeWatts, mainDischargeWatts);
    world.batteries.habitat = batteryStep(world.batteries.habitat, BATTERIES.habitat.capacityJoules, reserveChargeWatts, reserveDischargeWatts);
  }

  updateThermal(world, environment, events, accrue ? thermalSubsteps : 0);
  const served = LOOPS.reduce((sum, loop) => sum + facility(world, loop.computeId).watts / UNIT_WATTS, 0);
  let remaining = served;
  for (const customer of world.customers) customer.servedUnits = 0;
  for (const customer of activeContracts) {
    customer.servedUnits = Math.min(customer.demandUnits, remaining);
    remaining -= customer.servedUnits;
  }
  const activeCustomers = activeContracts.filter(({ servedUnits }) => servedUnits > 0).length;
  const metrics = world.metrics;
  const wasProtected = metrics.protectedLoad;
  Object.assign(metrics, {
    customerCount: activeContracts.length, activeCustomers, demand, served,
    solarWatts: world.electrical.solarWatts, batteryJoules: world.batteries.main + world.batteries.habitat,
    demandWatts: HABITAT_WATTS + LOOPS.length * RELAY_WATTS + WAREHOUSE_WATTS + demand * UNIT_WATTS
      + LOOPS.reduce((watts, loop) => watts + loop.pumpWatts, 0),
    maxKelvin: Math.max(...world.thermal.map((loop) => loop.computeKelvin)),
    protectedLoad: protectedWatts >= HABITAT_WATTS,
  });
  if (!accrue) return;
  if (wasProtected !== metrics.protectedLoad) {
    events.push({ tick: world.tick, type: "protection", targetId: HABITAT_ID,
      message: metrics.protectedLoad ? "Habitat priority load restored" : "Critical power shortfall: both available feeds are capacity-limited" });
  }

  const hours = TICK_SECONDS / 3_600;
  const lostUnits = Math.max(0, demand - served);
  metrics.billableHours += served * hours;
  metrics.unservedHours += lostUnits * hours;
  metrics.revenue += served * metrics.hourlyPriceUsd * hours;
  metrics.operatingCost += (OPERATING_USD_PER_HOUR + (mainDeliveredWatts + reserveDischargeWatts) / 1_000 * OPERATING_USD_PER_KWH) * hours;
  metrics.serviceCredits += lostUnits * CREDIT_USD_PER_UNSERVED_HOUR * hours;
  if (served < demand * OUTAGE_SERVICE_FRACTION) metrics.outageSeconds += TICK_SECONDS;
  updateCash(metrics);
}
