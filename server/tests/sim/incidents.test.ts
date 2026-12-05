import { describe, expect, it } from "vitest";
import {
  createInitialWorldState,
  defaultIncidentRegistry,
  IncidentRegistry,
} from "../../src/sim/index.js";

describe("IncidentRegistry & cooling_pump_failure scenario", () => {
  it("lists cooling_pump_failure as a registered scenario", () => {
    const scenarios = defaultIncidentRegistry.list();
    expect(scenarios.some((s) => s.id === "cooling_pump_failure")).toBe(true);
  });

  it("injects cooling_pump_failure on compute_block_a without mutating original state", () => {
    const initial = createInitialWorldState();
    const { world, incident } = defaultIncidentRegistry.inject(
      initial,
      "cooling_pump_failure"
    );

    // Original state unchanged
    expect(initial.buildings.compute_block_a.coolingPumpStatus).toBe("NOMINAL");
    expect(initial.activeIncident).toBeNull();

    // New state reflects pump failure
    expect(world.buildings.compute_block_a.coolingPumpStatus).toBe("FAILED");
    expect(world.buildings.radiator_bank.activeLoops).toBeLessThan(
      initial.buildings.radiator_bank.activeLoops
    );
    expect(world.activeIncident).not.toBeNull();
    expect(incident.scenario_id).toBe("cooling_pump_failure");
    expect(incident.target_building).toBe("compute_block_a");
    expect(incident.status).toBe("ACTIVE");
  });

  it("supports registering custom scenarios cleanly", () => {
    const registry = new IncidentRegistry();
    registry.register({
      id: "solar_dust_storm",
      title: "Solar Array Efficiency Drop",
      targetBuilding: "solar_array",
      summary: "Lunar regolith dust lowered solar output.",
      apply: (world) => {
        world.buildings.solar_array.efficiency = 0.45;
      },
    });

    const initial = createInitialWorldState();
    const { world, incident } = registry.inject(initial, "solar_dust_storm");
    expect(world.buildings.solar_array.efficiency).toBe(0.45);
    expect(incident.scenario_id).toBe("solar_dust_storm");
  });

  it("throws on unknown scenario id", () => {
    const initial = createInitialWorldState();
    expect(() =>
      defaultIncidentRegistry.inject(initial, "nonexistent_chaos")
    ).toThrow(/unknown scenario/i);
  });
});
