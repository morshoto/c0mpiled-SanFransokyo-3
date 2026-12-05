import type { Cell, RobotRole, RoverId } from "../../contracts/src/index";
import { ALL_ROBOTS, HOPPERS, robotRoleOf } from "../../contracts/src/index";
import { GRID_SIZE } from "./scenario";
import type { WorldState } from "./state";

const directions: readonly Cell[] = [{ x: 1, z: 0 }, { x: -1, z: 0 }, { x: 0, z: 1 }, { x: 0, z: -1 }];

export function cellKey(cell: Cell): number {
  return cell.z * GRID_SIZE + cell.x;
}

export function sameCell(a: Cell, b: Cell): boolean {
  return a.x === b.x && a.z === b.z;
}

export function distance(a: Cell, b: Cell): number {
  return Math.abs(a.x - b.x) + Math.abs(a.z - b.z);
}

export function reservedRoadCells(world: WorldState, selfId: RoverId): Set<number> {
  const reserved = new Set<number>();
  for (const otherId of ALL_ROBOTS) {
    if (otherId === selfId) continue;
    const rover = world.rovers[otherId];
    reserved.add(cellKey(rover.cell));
    if (rover.nextCell) reserved.add(cellKey(rover.nextCell));
  }
  return reserved;
}

export function roadIsClosed(world: WorldState, cell: Cell): boolean {
  return world.closedRoads.some((closed) => sameCell(closed, cell));
}

interface SearchNode {
  cell: Cell;
  parent: SearchNode | null;
  steps: number;
  score: number;
}

function tracePath(node: SearchNode): Cell[] {
  const reverse: Cell[] = [];
  let current = node;
  while (current.parent) {
    reverse.push(current.cell);
    current = current.parent;
  }
  return reverse.reverse();
}

export function canHop(role: RobotRole | RoverId): boolean {
  return HOPPERS.has(robotRoleOf(role));
}

function hopCells(world: WorldState): Set<number> {
  const cells = new Set<number>();
  for (let z = 0; z < GRID_SIZE; z++) for (let x = 0; x < GRID_SIZE; x++) cells.add(z * GRID_SIZE + x);
  for (const facility of world.facilities) cells.delete(cellKey(facility));
  return cells;
}

export function findPath(world: WorldState, origin: Cell, target: Cell, reserved: ReadonlySet<number>, exactTarget = false, hop = false): Cell[] | null {
  const allowed = hop ? hopCells(world) : new Set(world.roads.map(cellKey));
  if (!hop) for (const closed of world.closedRoads) allowed.delete(cellKey(closed));
  for (const key of reserved) allowed.delete(key);

  const destinations = exactTarget ? [target] : directions.map(({ x, z }) => ({ x: target.x + x, z: target.z + z }));
  const ports = destinations.filter((cell) => allowed.has(cellKey(cell)));
  if (ports.length === 0) return null;

  const heuristic = (cell: Cell) => Math.min(...ports.map((port) => distance(cell, port)));
  const open: SearchNode[] = [{ cell: origin, parent: null, steps: 0, score: heuristic(origin) }];
  const best = new Map<number, number>([[cellKey(origin), 0]]);
  while (open.length > 0) {
    open.sort((first, second) => first.score - second.score || second.steps - first.steps || cellKey(first.cell) - cellKey(second.cell));
    const current = open.shift()!;
    if (best.get(cellKey(current.cell)) !== current.steps) continue;
    if (ports.some((port) => sameCell(port, current.cell))) return tracePath(current);

    for (const { x, z } of directions) {
      const cell = { x: current.cell.x + x, z: current.cell.z + z };
      const key = cellKey(cell);
      const steps = current.steps + 1;
      if (!allowed.has(key) || steps >= (best.get(key) ?? Infinity)) continue;
      best.set(key, steps);
      open.push({ cell, parent: current, steps, score: steps + heuristic(cell) });
    }
  }
  return null;
}
