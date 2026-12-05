import { TICK_SECONDS } from "../../../../packages/contracts/src/index.ts";
import type { Frame, HistoryPoint, NetworkKind } from "../../../../packages/contracts/src/index.ts";
import { CREDIT_USD_PER_UNSERVED_HOUR } from "../../../../packages/sim/src/scenario.ts";
import { celsius, integer, kw, kwh, one, pct, roleName, temperature, titleCase } from "../format.ts";

// Thresholds aligned with packages/sim/src/scenario.ts and packages/sim/src/physics.ts
export const WARNING_CELSIUS = 336 - 273.15;
export const THROTTLE_CELSIUS = 343 - 273.15;
export const SHUTDOWN_CELSIUS = 358 - 273.15;
export const MAINS_LIMIT_KW = 460;
export const BATTERY_MAX_KWH = 270_000_000 / 3_600_000;
export const BATTERY_LOW_KWH = BATTERY_MAX_KWH * 0.2;
export const OUTAGE_SERVICE_FRACTION = 0.85;
export const SLO_TARGET = 0.99;
export const SLO_WINDOW_SECONDS = 3_600;
export const SLO_BUDGET_SECONDS = SLO_WINDOW_SECONDS * (1 - SLO_TARGET); // 36.0 s

export type TimeWindow = "all" | 300 | 120 | 60 | 30;
export const TIME_WINDOWS: { id: TimeWindow; label: string }[] = [
  { id: "all", label: "All" },
  { id: 300, label: "5m" },
  { id: 120, label: "2m" },
  { id: 60, label: "1m" },
  { id: 30, label: "30s" },
];

export interface SeriesStats {
  current: number;
  min: number;
  avg: number;
  max: number;
}

export interface ChartAnnotation {
  time: number;
  label: string;
  tone: "alert" | "warn" | "good" | "accent";
  detail: string;
}

export type AlertSeverity = "firing" | "warning" | "ok";

export interface AlertPolicy {
  id: string;
  name: string;
  category: "thermal" | "compute" | "cooling" | "power" | "fleet" | "ai";
  severity: AlertSeverity;
  condition: string;
  currentValue: string;
  thresholdValue: string;
  resource: string;
  detail: string;
  triggeredAt: number | null;
  action?: "factory" | "diagnostics";
}

export interface SloSummary {
  availability: number;
  fulfillment: number;
  target: number;
  outageSeconds: number;
  budgetSeconds: number;
  budgetRemainingSeconds: number;
  budgetRemainingRatio: number;
  burnState: "healthy" | "burning" | "exhausted";
}

export interface NetworkSummary {
  kind: NetworkKind;
  label: string;
  active: number;
  total: number;
}

export interface RecoveryEconomics {
  avoidedRevenueUsd: number;
  avoidedCreditsUsd: number;
  windowAvoidedLossUsd: number;
  avoidedLossPerHourUsd: number;
  avoided24hLossUsd: number;
  repairCostUsd: number;
  paybackMinutes: number | null;
  roi24hMultiple: number | null;
}

export function computeRecoveryEconomics(frame: Frame): RecoveryEconomics | null {
  const { comparison } = frame;
  if (!comparison) return null;
  const avoidedRevenueUsd = comparison.revenueDeltaUsd;
  const avoidedCreditsUsd = comparison.unservedHours * CREDIT_USD_PER_UNSERVED_HOUR;
  const windowAvoidedLossUsd = avoidedRevenueUsd + avoidedCreditsUsd;
  const savedHours = comparison.outageSeconds / 3_600;
  const avoidedLossPerHourUsd = savedHours > 0 ? windowAvoidedLossUsd / savedHours : 0;
  const avoided24hLossUsd = avoidedLossPerHourUsd * 24;
  const repairCostUsd = comparison.repairCostUsd;
  const paybackMinutes = avoidedLossPerHourUsd > 0 && repairCostUsd > 0
    ? (repairCostUsd / avoidedLossPerHourUsd) * 60
    : null;
  const roi24hMultiple = repairCostUsd > 0 && avoided24hLossUsd > 0
    ? avoided24hLossUsd / repairCostUsd
    : null;
  return {
    avoidedRevenueUsd,
    avoidedCreditsUsd,
    windowAvoidedLossUsd,
    avoidedLossPerHourUsd,
    avoided24hLossUsd,
    repairCostUsd,
    paybackMinutes,
    roi24hMultiple,
  };
}

export type TelemetryTone = "good" | "warn" | "alert" | "neutral";
export type NoticeTone = "success" | "alert" | "warning" | "info";
export interface NoticeClassification {
  tone: NoticeTone;
  action?: "factory" | "replay";
}

export function fulfillmentTone(ratio: number | undefined): TelemetryTone {
  if (ratio === undefined) return "neutral";
  if (ratio >= 0.97) return "good";
  if (ratio >= OUTAGE_SERVICE_FRACTION) return "warn";
  return "alert";
}

export function runFinished(frame: Frame | null): boolean {
  return frame?.speed === 0 && /recovery evidence saved|run window ended|replay matched/i.test(frame.message ?? "");
}

export function classifyNotice(frame: Frame): NoticeClassification {
  const message = frame.message ?? "";
  if (/recovery evidence saved|replay matched|service recovered/i.test(message)) {
    return {
      tone: "success",
      action: frame.replayAvailable && runFinished(frame) ? "replay" : undefined,
    };
  }
  if (/anomaly|shortfall|exhausted|runtime error|failed|shutdown/i.test(message)) {
    return { tone: "alert", action: "factory" };
  }
  if (/fixture|cycle|revision|stale|paused|ended|throttl|warning/i.test(message)) {
    return {
      tone: "warning",
      action: /fixture|cycle|revision|stale/i.test(message) || Boolean(frame.plan) ? "factory" : undefined,
    };
  }
  return { tone: "info" };
}

export function filterHistoryByWindow(history: HistoryPoint[], windowSec: TimeWindow): HistoryPoint[] {
  if (windowSec === "all" || history.length <= 2) return history;
  const end = history[history.length - 1].time;
  const cutoff = end - windowSec;
  const filtered = history.filter((point) => point.time >= cutoff);
  return filtered.length >= 2 ? filtered : history.slice(-2);
}

export function computeSeriesStats(values: number[]): SeriesStats | null {
  if (!values.length) return null;
  let min = values[0];
  let max = values[0];
  let sum = 0;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
    sum += value;
  }
  return {
    current: values[values.length - 1],
    min,
    avg: sum / values.length,
    max,
  };
}

export function extractChartAnnotations(frame: Frame): ChartAnnotation[] {
  const annotations: ChartAnnotation[] = [];
  const incident = frame.world.incident;

  if (incident) {
    annotations.push({
      time: incident.detectedTick * TICK_SECONDS,
      label: "Incident",
      tone: "alert",
      detail: `Detected on ${incident.targetId}`,
    });
  }

  for (const entry of frame.trace) {
    const time = entry.tick * TICK_SECONDS;
    if (entry.kind === "world" && entry.label === "recovered") {
      annotations.push({ time, label: "Recovered", tone: "good", detail: entry.detail });
    } else if (entry.kind === "world" && entry.label === "protection" && /throttl|shutdown/i.test(entry.detail)) {
      annotations.push({ time, label: "Throttle", tone: "warn", detail: entry.detail });
    } else if (entry.kind === "factory" && /approved/i.test(`${entry.label} ${entry.detail}`)) {
      annotations.push({ time, label: "Approved", tone: "accent", detail: entry.detail });
    }
  }

  annotations.sort((a, b) => a.time - b.time);
  const deduped: ChartAnnotation[] = [];
  for (const item of annotations) {
    const duplicate = deduped.some((existing) => existing.label === item.label && Math.abs(existing.time - item.time) < 2);
    if (!duplicate) deduped.push(item);
  }
  return deduped;
}

export function computeSloSummary(frame: Frame): SloSummary {
  const { metrics, simTime } = frame.world;
  const fulfillment = metrics.demand > 0 ? Math.min(1, metrics.served / metrics.demand) : 1;
  const availability = simTime > 0 ? Math.max(0, Math.min(1, 1 - metrics.outageSeconds / simTime)) : 1;
  const budgetRemainingSeconds = Math.max(0, SLO_BUDGET_SECONDS - metrics.outageSeconds);
  const budgetRemainingRatio = budgetRemainingSeconds / SLO_BUDGET_SECONDS;
  const activelyBreaching = metrics.demand > 0 && fulfillment < OUTAGE_SERVICE_FRACTION;
  const burnState: SloSummary["burnState"] = budgetRemainingSeconds <= 0
    ? "exhausted"
    : activelyBreaching || budgetRemainingRatio < 0.5
      ? "burning"
      : "healthy";

  return {
    availability,
    fulfillment,
    target: SLO_TARGET,
    outageSeconds: metrics.outageSeconds,
    budgetSeconds: SLO_BUDGET_SECONDS,
    budgetRemainingSeconds,
    budgetRemainingRatio,
    burnState,
  };
}

export function computeNetworkSummary(frame: Frame): NetworkSummary[] {
  const kinds: { kind: NetworkKind; label: string }[] = [
    { kind: "power", label: "Power grid" },
    { kind: "cooling", label: "Cooling loops" },
    { kind: "communications", label: "Comms links" },
  ];
  return kinds.map(({ kind, label }) => {
    const edges = frame.world.network.filter((edge) => {
      if (edge.kind !== kind) return false;
      // Reserve feed (battery-backup -> habitat-1) stays on standby during nominal mains operation
      if (kind === "power" && edge.from === "battery-backup" && edge.to === "habitat-1" && !edge.active) {
        return false;
      }
      return true;
    });
    return {
      kind,
      label,
      active: edges.filter((edge) => edge.active).length,
      total: edges.length,
    };
  });
}

const SEVERITY_ORDER: Record<AlertSeverity, number> = { firing: 0, warning: 1, ok: 2 };

export function evaluateAlertPolicies(frame: Frame): AlertPolicy[] {
  const { metrics, facilities, network, rovers, incident } = frame.world;
  const incidentTime = incident ? incident.detectedTick * TICK_SECONDS : null;
  const peakC = celsius(metrics.maxKelvin);
  const fulfillment = metrics.demand > 0 ? metrics.served / metrics.demand : 1;
  const loadKw = metrics.demandWatts / 1000;
  const mainsRatio = loadKw / MAINS_LIMIT_KW;
  const batteryKwh = metrics.batteryJoules / 3_600_000;
  const batteryRatio = batteryKwh / BATTERY_MAX_KWH;

  const hottestCompute = facilities
    .filter((asset) => asset.kelvin !== null)
    .sort((a, b) => (b.kelvin ?? 0) - (a.kelvin ?? 0))[0];

  const degradedPumps = facilities.filter((asset) => asset.kind === "pump" && (asset.health < 0.99 || /anomaly|damaged|isolated|no power/i.test(asset.status)));
  const coolingEdges = network.filter((edge) => edge.kind === "cooling");
  const inactiveCooling = coolingEdges.filter((edge) => !edge.active);

  const habitat = facilities.find((asset) => asset.kind === "habitat");
  const lowestRover = [...rovers].sort((a, b) => a.battery - b.battery)[0];
  const erroredRoles = frame.roles.filter((role) => role.status === "error");

  const policies: AlertPolicy[] = [
    {
      id: "thermal-envelope",
      name: "Thermal envelope limit",
      category: "thermal",
      severity: peakC >= THROTTLE_CELSIUS ? "firing" : peakC >= WARNING_CELSIUS ? "warning" : "ok",
      condition: `peak_temp >= ${one(THROTTLE_CELSIUS)} °C (warn ${one(WARNING_CELSIUS)} °C)`,
      currentValue: temperature(metrics.maxKelvin),
      thresholdValue: `${one(THROTTLE_CELSIUS)} °C`,
      resource: hottestCompute ? `${hottestCompute.label} (${hottestCompute.id})` : "Edge compute nodes",
      detail: peakC >= SHUTDOWN_CELSIUS
        ? "Thermal shutdown threshold breached; edge compute loop suspended."
        : peakC >= THROTTLE_CELSIUS
          ? "Thermal protection active; edge compute throttled to 31% capacity."
          : peakC >= WARNING_CELSIUS
            ? "Approaching throttle threshold; monitor cooling conductance."
            : "All edge compute loops within nominal thermal envelope.",
      triggeredAt: peakC >= WARNING_CELSIUS ? incidentTime : null,
      action: "factory",
    },
    {
      id: "compute-sla",
      name: "Compute SLA fulfillment",
      category: "compute",
      severity: metrics.demand > 0 && fulfillment < OUTAGE_SERVICE_FRACTION
        ? "firing"
        : metrics.demand > 0 && fulfillment < 0.97
          ? "warning"
          : "ok",
      condition: "served / demand < 85.0% (warn < 97.0%)",
      currentValue: pct(fulfillment),
      thresholdValue: "85.0%",
      resource: `${integer(metrics.served)} / ${integer(metrics.demand)} units`,
      detail: metrics.demand > 0 && fulfillment < OUTAGE_SERVICE_FRACTION
        ? `Service outage accruing (${one(metrics.outageSeconds)} s total); mission SLA credits active.`
        : metrics.demand > 0 && fulfillment < 0.97
          ? "Partial demand shortfall detected across active lunar edge missions."
          : "All lunar edge missions fulfilled above SLA threshold.",
      triggeredAt: metrics.demand > 0 && fulfillment < OUTAGE_SERVICE_FRACTION ? incidentTime : null,
      action: "factory",
    },
    {
      id: "cooling-integrity",
      name: "Cooling loop integrity",
      category: "cooling",
      severity: inactiveCooling.length > 0 || (incident && incident.status !== "recovered")
        ? "firing"
        : degradedPumps.length > 0
          ? "warning"
          : "ok",
      condition: "cooling_links_down > 0 OR pump_health < 100%",
      currentValue: `${coolingEdges.length - inactiveCooling.length} / ${coolingEdges.length} links`,
      thresholdValue: `${coolingEdges.length} / ${coolingEdges.length} links`,
      resource: degradedPumps[0] ? `${degradedPumps[0].label} (${titleCase(degradedPumps[0].status)})` : "Primary & secondary loops",
      detail: inactiveCooling.length > 0
        ? `${inactiveCooling.length} cooling conduit(s) inactive; heat rejection interrupted.`
        : degradedPumps.length > 0
          ? `${degradedPumps[0].label} reporting ${pct(degradedPumps[0].health)} health.`
          : "All cooling pumps circulating at nominal conductance.",
      triggeredAt: inactiveCooling.length > 0 || degradedPumps.length > 0 ? incidentTime : null,
      action: "factory",
    },
    {
      id: "habitat-priority",
      name: "Protected habitat power",
      category: "power",
      severity: !metrics.protectedLoad
        ? "firing"
        : habitat?.status === "reserve feed"
          ? "warning"
          : "ok",
      condition: "habitat_power < 32.0 kW priority floor",
      currentValue: habitat ? kw(habitat.watts) : metrics.protectedLoad ? "Supplied" : "Unserved",
      thresholdValue: "32.0 kW",
      resource: habitat ? `${habitat.label} (${titleCase(habitat.status)})` : "Kepler Habitat",
      detail: !metrics.protectedLoad
        ? "Critical priority power shortfall on life-support habitat."
        : habitat?.status === "reserve feed"
          ? "Habitat operating on reserve battery feed during switchboard bypass."
          : "Habitat supplied on protected primary bus.",
      triggeredAt: !metrics.protectedLoad || habitat?.status === "reserve feed" ? incidentTime : null,
    },
    {
      id: "grid-headroom",
      name: "Grid mains capacity",
      category: "power",
      severity: mainsRatio >= 0.95 ? "firing" : mainsRatio >= 0.85 ? "warning" : "ok",
      condition: `demand_load >= ${integer(MAINS_LIMIT_KW * 0.95)} kW (warn >= ${integer(MAINS_LIMIT_KW * 0.85)} kW)`,
      currentValue: `${one(loadKw)} kW (${pct(mainsRatio)})`,
      thresholdValue: `${integer(MAINS_LIMIT_KW)} kW`,
      resource: "Grid Control (switchboard-1)",
      detail: mainsRatio >= 0.95
        ? "Mains bus near rated limit; compute dispatch may curtail."
        : mainsRatio >= 0.85
          ? "Elevated electrical load on switchboard bus."
          : `Mains headroom ${one(Math.max(0, MAINS_LIMIT_KW - loadKw))} kW available.`,
      triggeredAt: null,
    },
    {
      id: "battery-reserve",
      name: "Battery reserve floor",
      category: "power",
      severity: batteryRatio < 0.2 ? "firing" : batteryRatio < 0.35 ? "warning" : "ok",
      condition: `reserve < ${one(BATTERY_LOW_KWH)} kWh (20% SoC)`,
      currentValue: `${kwh(metrics.batteryJoules)} (${pct(batteryRatio)})`,
      thresholdValue: `${one(BATTERY_LOW_KWH)} kWh`,
      resource: "Main + Habitat Reserve",
      detail: batteryRatio < 0.2
        ? "Energy storage below 20% safety reserve."
        : batteryRatio < 0.35
          ? "Storage reserve depleting under net discharge."
          : `Combined storage healthy at ${pct(batteryRatio)} state of charge.`,
      triggeredAt: null,
    },
    {
      id: "fleet-and-agents",
      name: "Rover fleet & AI runtime",
      category: "ai",
      severity: erroredRoles.length > 0 || (lowestRover && lowestRover.battery < 0.15)
        ? "firing"
        : frame.ai.errors > 0 || (lowestRover && lowestRover.battery < 0.3)
          ? "warning"
          : "ok",
      condition: "agent_errors > 0 OR min_rover_battery < 15%",
      currentValue: erroredRoles.length > 0
        ? `${erroredRoles.length} role error`
        : lowestRover
          ? `Min batt ${pct(lowestRover.battery)}`
          : "Nominal",
      thresholdValue: "0 errors / >= 15%",
      resource: erroredRoles[0]
        ? `${roleName[erroredRoles[0].role]} agent`
        : lowestRover
          ? `${roleName[lowestRover.role]} rover`
          : "Operations crew",
      detail: erroredRoles.length > 0
        ? `${erroredRoles.map((r) => roleName[r.role]).join(", ")} reported a session error.`
        : frame.ai.errors > 0
          ? `${integer(frame.ai.errors)} API error(s) recorded across ${integer(frame.ai.calls)} call(s).`
          : `All ${rovers.length} rovers operational; ${integer(frame.ai.calls)} API calls (${integer(frame.ai.errors)} errors).`,
      triggeredAt: null,
      action: "diagnostics",
    },
  ];

  return policies.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}

export function findNearestHistoryIndex(history: HistoryPoint[], targetTime: number): number {
  if (!history.length) return -1;
  let low = 0;
  let high = history.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (history[mid].time < targetTime) low = mid + 1;
    else high = mid;
  }
  if (low > 0 && Math.abs(history[low - 1].time - targetTime) < Math.abs(history[low].time - targetTime)) {
    return low - 1;
  }
  return low;
}
