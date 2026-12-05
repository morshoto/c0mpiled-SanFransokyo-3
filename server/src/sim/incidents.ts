import type { BuildingId, IncidentRecord, WorldState } from "../domain/index.js";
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
