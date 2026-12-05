import type { Cell } from "../../../packages/contracts/src/index.ts";

/**
 * Decorative support fleet for the live campus map. These units are drawn only on the client and never
 * reach the simulation: each follows a fixed closed loop, and its position is a function of wall-clock
 * time so that every viewer sees roughly the same traffic.
 */

export type FleetLoop = { points: Cell[]; lengths: number[]; total: number };

const key = ({ x, z }: Cell) => z * 4096 + x;
const directions: readonly Cell[] = [{ x: 1, z: 0 }, { x: -1, z: 0 }, { x: 0, z: 1 }, { x: 0, z: -1 }];

function random(seed: number) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

function route(from: Cell, to: Cell, allowed: ReadonlySet<number>): Cell[] | null {
  const parent = new Map<number, Cell | null>([[key(from), null]]);
  const queue = [from];
  for (let head = 0; head < queue.length; head++) {
    const cell = queue[head];
    if (cell.x === to.x && cell.z === to.z) {
      const path: Cell[] = [];
      for (let step: Cell | null = cell; step; step = parent.get(key(step)) ?? null) path.push(step);
      return path.reverse();
    }
    for (const { x, z } of directions) {
      const next = { x: cell.x + x, z: cell.z + z };
      if (!allowed.has(key(next)) || parent.has(key(next))) continue;
      parent.set(key(next), cell);
      queue.push(next);
    }
  }
  return null;
}

export function measure(points: Cell[]): FleetLoop {
  const lengths = points.map((point, index) => {
    const next = points[(index + 1) % points.length];
    return Math.hypot(next.x - point.x, next.z - point.z);
  });
  return { points, lengths, total: lengths.reduce((sum, length) => sum + length, 0) };
}

/** Closed loops that stay on road cells, through three random waypoints each. */
export function roadLoops(roads: readonly Cell[], count: number, seed: number): FleetLoop[] {
  if (roads.length < 2) return [];
  const allowed = new Set(roads.map(key));
  const next = random(seed);
  const pick = () => roads[Math.floor(next() * roads.length)];
  const loops: FleetLoop[] = [];
  for (let attempt = 0; loops.length < count && attempt < count * 20; attempt++) {
    const stops = [pick(), pick(), pick()];
    const cells: Cell[] = [];
    let complete = true;
    for (let index = 0; index < stops.length; index++) {
      const leg = route(stops[index], stops[(index + 1) % stops.length], allowed);
      if (!leg) { complete = false; break; }
      cells.push(...leg.slice(0, -1));
    }
    if (complete && cells.length >= 12) loops.push(measure(cells));
  }
  return loops;
}

/** Straight-line loops for hoppers, between random open cells that are not facilities. */
export function hopLoops(gridSize: number, blocked: readonly Cell[], count: number, seed: number): FleetLoop[] {
  const taken = new Set(blocked.map(key));
  const next = random(seed);
  const margin = 3;
  const pick = (): Cell => {
    for (;;) {
      const cell = { x: margin + Math.floor(next() * (gridSize - margin * 2)), z: margin + Math.floor(next() * (gridSize - margin * 2)) };
      if (!taken.has(key(cell))) return cell;
    }
  };
  return Array.from({ length: count }, () => measure([pick(), pick(), pick(), pick()]));
}

/** Position and heading along a loop after travelling `distance` cells from its start. */
export function sample(loop: FleetLoop, distance: number) {
  let left = ((distance % loop.total) + loop.total) % loop.total;
  for (let index = 0; index < loop.points.length; index++) {
    const length = loop.lengths[index];
    if (left <= length || index === loop.points.length - 1) {
      const from = loop.points[index];
      const to = loop.points[(index + 1) % loop.points.length];
      const t = length ? Math.min(1, left / length) : 0;
      return { x: from.x + (to.x - from.x) * t, z: from.z + (to.z - from.z) * t, heading: Math.atan2(to.x - from.x, to.z - from.z) };
    }
    left -= length;
  }
  const first = loop.points[0];
  return { x: first.x, z: first.z, heading: 0 };
}
