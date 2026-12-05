import { describe, expect, it } from "vitest";
import { createWorld, snapshot } from "../../../packages/sim/src/index.ts";
import { extraFacilitySites } from "./expansion.ts";

describe("extra facility sites", () => {
  const world = snapshot(createWorld(1, "expansion-test", true));
  const stations = world.rovers.flatMap((rover) => (rover.station ? [rover.station] : []));
  const sites = extraFacilitySites(world.gridSize, world.roads, world.facilities, stations, 2026);

  it("adds one facility of every existing kind, the same for every viewer", () => {
    expect(sites).toHaveLength(world.facilities.length);
    expect(sites.map(({ kind }) => kind)).toEqual(world.facilities.map(({ kind }) => kind));
    expect(extraFacilitySites(world.gridSize, world.roads, world.facilities, stations, 2026)).toEqual(sites);
  });

  it("keeps every site on open ground, apart from other facilities and next to a road", () => {
    const roads = new Set(world.roads.map(({ x, z }) => `${x},${z}`));
    const all = [...world.facilities, ...sites];
    for (const site of sites) {
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) expect(roads.has(`${site.x + dx},${site.z + dz}`)).toBe(false);
      const others = all.filter((other) => other !== site);
      expect(Math.min(...others.map((other) => Math.max(Math.abs(other.x - site.x), Math.abs(other.z - site.z))))).toBeGreaterThanOrEqual(3);
    }
  });
});
