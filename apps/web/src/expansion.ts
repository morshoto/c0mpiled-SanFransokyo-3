import type { Cell, FacilityKind } from "../../../packages/contracts/src/index.ts";

/**
 * Decorative facilities that double the visible build-out of the live campus. They are drawn only on
 * the client and never reach the simulation, so power, heat, compute and revenue are unchanged.
 */

export type ExtraSite = Cell & { kind: FacilityKind };

const key = ({ x, z }: Cell) => z * 4096 + x;
const chebyshev = (a: Cell, b: Cell) => Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z));

function random(seed: number) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

/**
 * One extra facility of each existing kind, placed on open ground: the 3 × 3 block around the site
 * holds no road or station, the site keeps clear of every other facility, and a road passes within two
 * cells so the building looks connected.
 */
export function extraFacilitySites(
  gridSize: number, roads: readonly Cell[], facilities: readonly (Cell & { kind: FacilityKind })[], keepClear: readonly Cell[], seed: number,
): ExtraSite[] {
  const road = new Set(roads.map(key));
  const clear = new Set(keepClear.map(key));
  const next = random(seed);
  const candidates: { cell: Cell; order: number }[] = [];
  for (let z = 2; z < gridSize - 2; z++) {
    for (let x = 2; x < gridSize - 2; x++) {
      const cell = { x, z };
      let open = true;
      let nearRoad = false;
      for (let dz = -2; dz <= 2; dz++) {
        for (let dx = -2; dx <= 2; dx++) {
          const around = key({ x: x + dx, z: z + dz });
          const inner = Math.abs(dx) <= 1 && Math.abs(dz) <= 1;
          if (inner && (road.has(around) || clear.has(around))) open = false;
          if (!inner && road.has(around)) nearRoad = true;
        }
      }
      if (open && nearRoad) candidates.push({ cell, order: next() });
    }
  }
  candidates.sort((first, second) => first.order - second.order);

  const placed: (Cell & { kind?: FacilityKind })[] = [...facilities];
  const sites: ExtraSite[] = [];
  for (const facility of facilities) {
    const spot = candidates.find(({ cell }) => placed.every((other) => chebyshev(other, cell) >= 3));
    if (!spot) break;
    const site = { ...spot.cell, kind: facility.kind };
    sites.push(site);
    placed.push(site);
  }
  return sites;
}
