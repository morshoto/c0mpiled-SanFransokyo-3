import { describe, expect, it } from "vitest";
import { createWorld } from "../../../packages/sim/src/index.ts";
import { hopLoops, roadLoops, sample } from "./fleet.ts";

describe("support fleet loops", () => {
  const world = createWorld(1, "fleet-test");
  const roads = new Set(world.roads.map(({ x, z }) => `${x},${z}`));
  const facilities = new Set(world.facilities.map(({ x, z }) => `${x},${z}`));

  it("builds closed road loops of adjacent road cells, the same for every viewer", () => {
    const loops = roadLoops(world.roads, 12, 42);
    expect(loops).toHaveLength(12);
    expect(roadLoops(world.roads, 12, 42)).toEqual(loops);
    for (const loop of loops) {
      expect(loop.points.every(({ x, z }) => roads.has(`${x},${z}`))).toBe(true);
      expect(loop.lengths.every((length) => length === 1)).toBe(true);
    }
  });

  it("keeps hopper waypoints off facilities and samples positions along the loop", () => {
    const [loop] = hopLoops(32, world.facilities, 1, 9);
    expect(loop.points.some(({ x, z }) => facilities.has(`${x},${z}`))).toBe(false);
    const start = sample(loop, 0);
    expect(start).toMatchObject({ x: loop.points[0].x, z: loop.points[0].z });
    expect(sample(loop, loop.total)).toMatchObject({ x: start.x, z: start.z });
  });
});
