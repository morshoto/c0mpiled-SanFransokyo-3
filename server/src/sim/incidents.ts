import type {
  BuildingId,
  IncidentRecord,
  MidExecutionFaultRecord,
  MidExecutionFaultType,
  WorldState,
} from "../domain/index.js";
import { cloneWorldState } from "./world.js";

export interface IncidentDefinition {
  id: string;
  title: string;
  targetBuilding: BuildingId;
  summary: string;
  apply: (world: WorldState) => void;
}

export interface IncidentInjectionResult {
  world: WorldState;
  incident: IncidentRecord;
}

export class IncidentRegistry {
  private readonly definitions = new Map<string, IncidentDefinition>();
  private counter = 0;

  register(definition: IncidentDefinition): void {
    this.definitions.set(definition.id, definition);
  }

  get(id: string): IncidentDefinition | undefined {
    return this.definitions.get(id);
  }

  list(): IncidentDefinition[] {
    return Array.from(this.definitions.values());
  }

  inject(world: WorldState, scenarioId: string): IncidentInjectionResult {
    const def = this.definitions.get(scenarioId);
    if (!def) {
      throw new Error(`Unknown scenario "${scenarioId}"`);
    }

    const next = cloneWorldState(world);
    def.apply(next);

    this.counter += 1;
    const incident: IncidentRecord = {
      incident_id: `inc-${scenarioId}-${next.tick}-${this.counter}`,
      scenario_id: def.id,
      title: def.title,
      target_building: def.targetBuilding,
      status: "ACTIVE",
      triggered_at_tick: next.tick,
      resolved_at_tick: null,
      summary: def.summary,
    };

    next.activeIncident = incident;
    return { world: next, incident };
  }
}

export const COOLING_PUMP_FAILURE_SCENARIO: IncidentDefinition = {
  id: "cooling_pump_failure",
  title: "Compute Block A Cooling Pump B Seizure",
  targetBuilding: "compute_block_a",
  summary:
    "Radiator cooling pump B seized on Compute Block A. Thermal load is climbing rapidly and GPU capacity is throttling.",
  apply: (world) => {
    world.buildings.compute_block_a.coolingPumpStatus = "FAILED";
    world.buildings.compute_block_a.inspectorCleared = false;
    world.buildings.compute_block_a.sparePumpDelivered = false;
    world.buildings.radiator_bank.activeLoops = 1;
    world.buildings.radiator_bank.coolingCapacityKw = 180;
  },
};

export function createDefaultIncidentRegistry(): IncidentRegistry {
  const registry = new IncidentRegistry();
  registry.register(COOLING_PUMP_FAILURE_SCENARIO);
  return registry;
}

export const defaultIncidentRegistry = createDefaultIncidentRegistry();

export interface MidExecutionFaultDefinition {
  faultType: MidExecutionFaultType;
  title: string;
  summary: string;
  apply: (world: WorldState) => void;
}

export interface MidExecutionFaultInjectionResult {
  world: WorldState;
  fault: MidExecutionFaultRecord;
}

export const MID_EXECUTION_FAULTS: Record<
  MidExecutionFaultType,
  MidExecutionFaultDefinition
> = {
  battery_sag: {
    faultType: "battery_sag",
    title: "Lunar Battery Bank Voltage Sag",
    summary:
      "Battery reserve plunged to 18% mid-recovery, violating safe re-energization reserve margin.",
    apply: (world) => {
      world.powerGrid.batteryReservePct = 18;
      world.powerGrid.batteryChargeKwh = Number(
        (world.powerGrid.batteryCapacityKwh * 0.18).toFixed(2)
      );
    },
  },
  solar_flare: {
    faultType: "solar_flare",
    title: "Solar Flare Array Degradation",
    summary:
      "Solar Array Alpha efficiency dropped to 55% (660 kW). Non-critical facility load shedding and conservative staged ramp required.",
    apply: (world) => {
      world.buildings.solar_array.efficiency = 0.55;
      world.buildings.solar_array.outputKw = Number(
        (world.buildings.solar_array.maxOutputKw * 0.55).toFixed(2)
      );
      world.powerGrid.solarOutputKw = world.buildings.solar_array.outputKw;
    },
  },
  warehouse_stockout: {
    faultType: "warehouse_stockout",
    title: "Warehouse Cooling Pump Stockout",
    summary:
      "Logistics Warehouse cooling_pump stock depleted to 0 and primary transit unit failed inspection. Emergency part rerouting required.",
    apply: (world) => {
      world.buildings.warehouse.inventory.cooling_pump = 0;
      if (world.buildings.compute_block_a.coolingPumpStatus !== "NOMINAL") {
        world.buildings.compute_block_a.sparePumpDelivered = false;
        world.robots.CARGO.carryingPart = null;
      }
    },
  },
};

let faultCounter = 0;

export function injectMidExecutionFault(
  world: WorldState,
  faultType: MidExecutionFaultType
): MidExecutionFaultInjectionResult {
  const def = MID_EXECUTION_FAULTS[faultType];
  if (!def) {
    throw new Error(`Unknown mid-execution fault "${String(faultType)}"`);
  }

  const next = cloneWorldState(world);
  def.apply(next);

  faultCounter += 1;
  const fault: MidExecutionFaultRecord = {
    fault_id: `fault-${faultType}-${next.tick}-${faultCounter}`,
    fault_type: faultType,
    title: def.title,
    summary: def.summary,
    injected_at_tick: next.tick,
  };

  return { world: next, fault };
}
