import type { Facility, Frame, WorldSnapshot } from "../../../packages/contracts/src/index.ts";
import type { MoonSite } from "./moon-globe.ts";

export interface BaseSite extends MoonSite {
  /** Short status shown on the globe for demo bases; the first base reports the live incident instead. */
  note: string;
  tone: "good" | "warn" | "alert";
  /** Grid transform applied to the live layout: 0 identity, 1 mirror X, 2 rotate 90°, 3 mirror Z, 4 rotate 180°. */
  transform: 0 | 1 | 2 | 3 | 4;
  drop: readonly string[];
  overrides?: Record<string, Partial<Facility>>;
}

// The first base is the simulated campus. The other four are demo data derived from its live layout.
export const BASES: readonly BaseSite[] = [
  { name: "Kepler Campus", lon: 0.38, lat: -0.42, note: "", tone: "good", transform: 0, drop: [] },
  { name: "Tranquility Yard", lon: 0.41, lat: 0.06, note: "Nominal", tone: "good", transform: 1, drop: ["battery-backup"] },
  {
    name: "Copernicus Works", lon: -0.35, lat: 0.17, note: "Edge Node B warm", tone: "warn", transform: 2, drop: ["relay-2"],
    overrides: { "compute-2": { status: "warning", health: 0.9, kelvin: 336 }, "radiator-2": { status: "degraded", health: 0.72 } },
  },
  {
    name: "Shackleton Outpost", lon: 0, lat: -1.38, note: "Nominal · polar", tone: "good", transform: 3,
    drop: ["compute-2", "pump-beta", "radiator-2", "relay-2", "warehouse-1"],
  },
  {
    name: "Crisium Relay", lon: 1.03, lat: 0.3, note: "Relay 1 offline", tone: "alert", transform: 4, drop: ["habitat-1", "battery-backup"],
    overrides: { "relay-1": { status: "offline", health: 0.35 } },
  },
];

export function baseWorld(world: WorldSnapshot, index: number): WorldSnapshot {
  if (index === 0) return world;
  const base = BASES[index], n = world.gridSize - 1, drop = new Set(base.drop), overrides = base.overrides ?? {};
  const move = ([
    (x: number, z: number) => [x, z],
    (x: number, z: number) => [n - x, z],
    (x: number, z: number) => [z, n - x],
    (x: number, z: number) => [x, n - z],
    (x: number, z: number) => [n - x, n - z],
  ] as const)[base.transform];
  const offline = new Set(Object.entries(overrides).filter(([, patch]) => patch.status === "offline").map(([id]) => id));
  return {
    ...world,
    simulationId: `${world.simulationId}-base-${index}`,
    roads: world.roads.map(({ x, z }) => { const [mx, mz] = move(x, z); return { x: mx, z: mz }; }),
    facilities: world.facilities.filter((facility) => !drop.has(facility.id)).map((facility) => {
      const [x, z] = move(facility.x, facility.z);
      return { ...facility, x, z, health: 1, status: facility.kind === "solar" ? "generating" : "nominal", ...overrides[facility.id] };
    }),
    network: world.network.filter((edge) => !drop.has(edge.from) && !drop.has(edge.to))
      .map((edge) => ({ ...edge, active: !offline.has(edge.from) && !offline.has(edge.to) })),
    rovers: world.rovers.map((rover) => {
      const home = rover.station ?? { x: rover.x, z: rover.z }, [x, z] = move(home.x, home.z);
      return { ...rover, state: "at station", progress: 0, cargo: 0, targetId: null, taskId: null, station: { x, z }, x, z };
    }),
    incident: null,
    queuedIncidents: 0,
  };
}

export function baseFrame(frame: Frame, index: number): Frame {
  return index === 0 ? frame : { ...frame, world: baseWorld(frame.world, index) };
}
