import { ALL_ROBOTS, robotRoleOf, type FacilityKind, type Frame, type RobotRole, type Role } from "../../../packages/contracts/src/index.ts";

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const compactDollars = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2,
});
const rounded = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const usd = (value: number) => dollars.format(value);
export const shortUsd = (value: number) => compactDollars.format(value);
export const stableUsd = (value: number) => Math.abs(value) < 1000 ? dollars.format(value) : compactDollars.format(value);
export const integer = (value: number) => rounded.format(value);
export const one = (value: number) => decimal.format(value);
export const pct = (ratio: number) => `${one(ratio * 100)}%`;
export const celsius = (kelvin: number) => kelvin - 273.15;
export const kw = (watts: number) => `${one(watts / 1000)} kW`;
export const kwh = (joules: number) => `${one(joules / 3_600_000)} kWh`;
export const temperature = (kelvin: number) => `${one(celsius(kelvin))} °C`;
export const available = (value: number | null, format = integer) => value === null ? "Unavailable" : format(value);
export const titleCase = (value: string) => value.replace(/[._-]/g, " ").replace(/^./, (first) => first.toUpperCase());
export const coordinate = (value: number) => Number.isInteger(value) ? integer(value) : one(value);

export function recoveryTick(frame: Frame): number | null {
  const incident = frame.world.incident;
  if (incident?.status !== "recovered") return null;
  return frame.trace.findLast((event) => event.kind === "world" && event.label === "recovered" && event.tick >= incident.detectedTick)?.tick ?? null;
}

export function elapsed(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(Math.floor(total / 3600))}:${two(Math.floor(total / 60) % 60)}:${two(total % 60)}`;
}

const baseRoleName: Record<RobotRole, string> = {
  GRID: "Grid", THERMAL: "Thermal", CARGO: "Cargo", INSPECTOR: "Inspector",
};

const baseRoleDuty: Record<RobotRole, string> = {
  GRID: "Power isolation", THERMAL: "Thermal repair", CARGO: "Parts transport", INSPECTOR: "Field verification",
};

export const roleName: Record<Role, string> = {
  PLANNER: "Planner",
  REVIEWER: "Reviewer",
  ...(Object.fromEntries(ALL_ROBOTS.map((id) => {
    const base = robotRoleOf(id);
    const suffix = id.includes("-") ? ` ${id.slice(id.indexOf("-") + 1)}` : "";
    return [id, `${baseRoleName[base]}${suffix}`];
  })) as Record<Exclude<Role, "PLANNER" | "REVIEWER">, string>),
};

export const roleDuty: Record<Role, string> = {
  PLANNER: "Runbook design",
  REVIEWER: "Independent review",
  ...(Object.fromEntries(ALL_ROBOTS.map((id) => {
    const base = robotRoleOf(id);
    return [id, id === base ? baseRoleDuty[base] : `${baseRoleDuty[base]} · support`];
  })) as Record<Exclude<Role, "PLANNER" | "REVIEWER">, string>),
};

export const facilityKind: Record<FacilityKind, string> = {
  compute: "Edge compute node", solar: "Solar array", battery: "Battery storage", radiator: "Radiator",
  pump: "Cooling pump", switchboard: "Power distribution", warehouse: "FRU parts depot", relay: "Optical & RF relay",
  habitat: "Protected habitat",
};
