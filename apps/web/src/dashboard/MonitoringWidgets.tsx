import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { TICK_SECONDS } from "../../../../packages/contracts/src/index.ts";
import type { Frame, MissionContract, TraceEntry } from "../../../../packages/contracts/src/index.ts";
import { celsius, elapsed, facilityKind, integer, kw, one, pct, roleDuty, roleName, temperature, titleCase } from "../format.ts";
import {
  BATTERY_LOW_KWH,
  BATTERY_MAX_KWH,
  MAINS_LIMIT_KW,
  SHUTDOWN_CELSIUS,
  THROTTLE_CELSIUS,
  WARNING_CELSIUS,
  computeNetworkSummary,
  fulfillmentTone,
} from "./telemetry.ts";
import type { AlertPolicy, AlertSeverity, SloSummary } from "./telemetry.ts";
import type { Selection } from "../world-scene.ts";

export function SectionGroup({
  title,
  subtitle,
  action,
  defaultOpen = true,
  children,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className={`cm-section${open ? "" : " is-collapsed"}`} aria-label={title}>
      <div className="cm-section-header">
        <button
          type="button"
          className="cm-section-toggle"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
        >
          <span className="cm-chevron" aria-hidden="true">{open ? "▾" : "▸"}</span>
          <h2>{title}</h2>
          {subtitle && <span className="cm-section-sub">{subtitle}</span>}
        </button>
        {action && <div className="cm-section-action">{action}</div>}
      </div>
      {open && <div className="cm-section-body">{children}</div>}
    </section>
  );
}

interface ArcGaugeProps {
  title: string;
  value: number;
  min: number;
  max: number;
  displayValue: string;
  unitLabel: string;
  statusLabel: string;
  tone: "good" | "warn" | "alert";
  warnAt?: number;
  alertAt?: number;
  invertThresholds?: boolean;
  footnote: string;
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = (angleDeg * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function describeArc(cx: number, cy: number, r: number, startAngle: number, endAngle: number) {
  const start = polarToCartesian(cx, cy, r, startAngle);
  const end = polarToCartesian(cx, cy, r, endAngle);
  const largeArc = Math.abs(endAngle - startAngle) > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

function GaugeCard({
  title,
  value,
  min,
  max,
  displayValue,
  unitLabel,
  statusLabel,
  tone,
  warnAt,
  alertAt,
  invertThresholds,
  footnote,
}: ArcGaugeProps) {
  const ratio = Math.max(0, Math.min(1, (value - min) / Math.max(max - min, 1e-6)));
  const startAngle = 155;
  const sweep = 230;
  const cx = 80;
  const cy = 70;
  const r = 52;
  const valueAngle = startAngle + ratio * sweep;

  const angleFor = (v: number) => startAngle + Math.max(0, Math.min(1, (v - min) / Math.max(max - min, 1e-6))) * sweep;
  const toneStroke = tone === "alert" ? "#f39a86" : tone === "warn" ? "#edc280" : "#9dd8b9";

  return (
    <section className="panel cm-kpi-card" aria-label={title}>
      <div className="cm-kpi-head">
        <h3>{title}</h3>
        <span className={`cm-state-text tone-${tone}`}>
          <i className="status-dot" />
          {statusLabel}
        </span>
      </div>
      <div className="cm-gauge-box">
        <svg viewBox="0 0 160 102" className="cm-gauge-svg" role="img" aria-label={`${title}: ${displayValue} ${unitLabel}, ${statusLabel}`}>
          <path d={describeArc(cx, cy, r, startAngle, startAngle + sweep)} className="cm-gauge-track" />
          {!invertThresholds && warnAt !== undefined && alertAt !== undefined && (
            <>
              <path d={describeArc(cx, cy, r, angleFor(warnAt), angleFor(alertAt))} className="cm-gauge-zone-warn" />
              <path d={describeArc(cx, cy, r, angleFor(alertAt), startAngle + sweep)} className="cm-gauge-zone-alert" />
            </>
          )}
          {invertThresholds && warnAt !== undefined && alertAt !== undefined && (
            <>
              <path d={describeArc(cx, cy, r, startAngle, angleFor(alertAt))} className="cm-gauge-zone-alert" />
              <path d={describeArc(cx, cy, r, angleFor(alertAt), angleFor(warnAt))} className="cm-gauge-zone-warn" />
            </>
          )}
          {ratio > 0.005 && (
            <path
              d={describeArc(cx, cy, r, startAngle, valueAngle)}
              fill="none"
              stroke={toneStroke}
              strokeWidth="7"
              strokeLinecap="round"
            />
          )}
          <text x={cx} y={cy + 2} textAnchor="middle" className="cm-gauge-value">{displayValue}</text>
          <text x={cx} y={cy + 17} textAnchor="middle" className="cm-gauge-unit">{unitLabel}</text>
        </svg>
      </div>
      <p className="cm-kpi-foot">{footnote}</p>
    </section>
  );
}

export function SloAndGaugesStrip({ frame, slo }: { frame: Frame; slo: SloSummary }) {
  const { metrics } = frame.world;
  const peakC = celsius(metrics.maxKelvin);
  const thermalTone = peakC >= THROTTLE_CELSIUS ? "alert" : peakC >= WARNING_CELSIUS ? "warn" : "good";
  const thermalStatus = peakC >= SHUTDOWN_CELSIUS ? "Shutdown" : peakC >= THROTTLE_CELSIUS ? "Throttled" : peakC >= WARNING_CELSIUS ? "Warning" : "Nominal";

  const loadKw = metrics.demandWatts / 1000;
  const solarKw = metrics.solarWatts / 1000;
  const loadRatio = loadKw / MAINS_LIMIT_KW;
  const loadTone = loadRatio >= 0.95 ? "alert" : loadRatio >= 0.85 ? "warn" : "good";
  const loadStatus = loadRatio >= 0.95 ? "Saturated" : loadRatio >= 0.85 ? "Elevated" : "Headroom";

  const batteryKwh = metrics.batteryJoules / 3_600_000;
  const batteryRatio = batteryKwh / BATTERY_MAX_KWH;
  const batteryTone = batteryRatio < 0.2 ? "alert" : batteryRatio < 0.35 ? "warn" : "good";
  const batteryStatus = batteryRatio < 0.2 ? "Low" : batteryRatio < 0.35 ? "Draining" : "Healthy";

  const fulfilled = metrics.demand > 0 ? metrics.served / metrics.demand : 1;
  const serviceTone = fulfillmentTone(fulfilled);
  const sloTone = slo.burnState === "exhausted" ? "alert" : slo.burnState === "burning" ? "warn" : "good";
  const headlineTone = serviceTone === "alert" || sloTone === "alert"
    ? "alert"
    : serviceTone === "warn" || sloTone === "warn"
      ? "warn"
      : "good";
  const sloStatus = serviceTone === "alert"
    ? "Degraded"
    : slo.burnState === "exhausted"
      ? "Budget exhausted"
      : slo.burnState === "burning"
        ? "Burning"
        : "Healthy";

  return (
    <div className="cm-kpi-strip" aria-label="Service health">
      <section className={`panel cm-kpi-card cm-slo-card tone-${headlineTone}`} aria-label="Service delivery and SLO">
        <div className="cm-kpi-head">
          <h3>Service &amp; SLO</h3>
          <span className={`cm-state-text tone-${headlineTone}`}>
            <i className="status-dot" />
            {sloStatus}
          </span>
        </div>

        <div className="cm-slo-body">
          <div className="cm-slo-primary-row">
            <strong className={`cm-slo-number tone-${serviceTone === "neutral" ? "good" : serviceTone}`}>
              {pct(fulfilled)}
            </strong>
            <span className="cm-slo-unit-meta">
              {integer(metrics.served)} / {integer(metrics.demand)} u · {integer(metrics.activeCustomers)}/{integer(metrics.customerCount)} cust
            </span>
          </div>
          <div className="cm-slo-bar-wrap">
            <div className="cm-slo-bar-labels">
              <span>SLO {pct(slo.availability)} (target {pct(slo.target)})</span>
              <span>Budget {pct(slo.budgetRemainingRatio)}</span>
            </div>
            <div className="cm-meter-track" role="progressbar" aria-valuenow={Math.round(slo.budgetRemainingRatio * 100)} aria-valuemin={0} aria-valuemax={100}>
              <i className={`tone-${sloTone}`} style={{ width: `${Math.max(0, Math.min(100, slo.budgetRemainingRatio * 100))}%` }} />
            </div>
          </div>
        </div>

        <p className="cm-kpi-foot">
          {one(slo.budgetRemainingSeconds)} s budget left · {one(slo.outageSeconds)} s outage
        </p>
      </section>

      <GaugeCard
        title="Peak temperature"
        value={peakC}
        min={0}
        max={95}
        displayValue={one(peakC)}
        unitLabel="°C"
        statusLabel={thermalStatus}
        tone={thermalTone}
        warnAt={WARNING_CELSIUS}
        alertAt={THROTTLE_CELSIUS}
        footnote={`Throttle ${one(THROTTLE_CELSIUS)} °C · Trip ${one(SHUTDOWN_CELSIUS)} °C`}
      />

      <GaugeCard
        title="Grid load"
        value={loadKw}
        min={0}
        max={MAINS_LIMIT_KW}
        displayValue={integer(loadKw)}
        unitLabel={`kW / ${MAINS_LIMIT_KW}`}
        statusLabel={loadStatus}
        tone={loadTone}
        warnAt={MAINS_LIMIT_KW * 0.85}
        alertAt={MAINS_LIMIT_KW * 0.95}
        footnote={`Solar ${one(solarKw)} kW · Sun ${pct(frame.world.sunVisibility)}`}
      />

      <GaugeCard
        title="Battery reserve"
        value={batteryKwh}
        min={0}
        max={BATTERY_MAX_KWH}
        displayValue={one(batteryKwh)}
        unitLabel={`kWh / ${integer(BATTERY_MAX_KWH)}`}
        statusLabel={batteryStatus}
        tone={batteryTone}
        warnAt={BATTERY_MAX_KWH * 0.35}
        alertAt={BATTERY_LOW_KWH}
        invertThresholds
        footnote={`${pct(batteryRatio)} SoC · Habitat ${metrics.protectedLoad ? "protected" : "unserved"}`}
      />
    </div>
  );
}

export function AlertPoliciesWidget({
  policies,
  onOpenFactory,
  onOpenDiagnostics,
}: {
  policies: AlertPolicy[];
  onOpenFactory: () => void;
  onOpenDiagnostics: () => void;
}) {
  const [filter, setFilter] = useState<"all" | AlertSeverity>("all");
  const counts = useMemo(() => ({
    all: policies.length,
    firing: policies.filter((p) => p.severity === "firing").length,
    warning: policies.filter((p) => p.severity === "warning").length,
    ok: policies.filter((p) => p.severity === "ok").length,
  }), [policies]);

  const visible = filter === "all" ? policies : policies.filter((policy) => policy.severity === filter);

  return (
    <section className="panel cm-table-panel" aria-labelledby="cm-alerts-heading">
      <div className="cm-table-header">
        <div>
          <h3 id="cm-alerts-heading">Alerting policies</h3>
          <span className="cm-table-sub">{counts.firing} firing · {counts.warning} warning · {counts.ok} ok</span>
        </div>
        <div className="cm-filter-bar" role="group" aria-label="Filter alert policies">
          {([
            ["all", `All (${counts.all})`],
            ["firing", `Firing (${counts.firing})`],
            ["warning", `Warning (${counts.warning})`],
            ["ok", `OK (${counts.ok})`],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className="cm-filter-btn"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="cm-table-wrap" role="region" aria-label="Alert policy list" tabIndex={0}>
        <table className="cm-table">
          <thead>
            <tr>
              <th>State</th>
              <th>Policy</th>
              <th>Resource</th>
              <th>Current</th>
              <th>Threshold</th>
              <th>Since</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {visible.length ? visible.map((policy) => {
              const tone = policy.severity === "firing" ? "alert" : policy.severity === "warning" ? "warn" : "good";
              return (
                <tr key={policy.id} className={policy.severity === "firing" ? "is-abnormal" : undefined}>
                  <td>
                    <span className={`cm-state-text tone-${tone}`}>
                      <i className="status-dot" />
                      {policy.severity === "firing" ? "Firing" : policy.severity === "warning" ? "Warning" : "OK"}
                    </span>
                  </td>
                  <td>
                    <div className="cm-res-name">
                      <strong>{policy.name}</strong>
                      <small>{policy.detail}</small>
                    </div>
                  </td>
                  <td className="cm-muted-cell">{policy.resource}</td>
                  <td className={`cm-mono-cell ${tone === "alert" ? "text-alert" : tone === "warn" ? "text-warn" : ""}`}>
                    {policy.currentValue}
                  </td>
                  <td className="cm-mono-cell cm-muted-cell">{policy.thresholdValue}</td>
                  <td className="cm-mono-cell cm-muted-cell">
                    {policy.triggeredAt !== null ? elapsed(policy.triggeredAt) : "—"}
                  </td>
                  <td className="cm-action-cell">
                    {policy.action === "factory" && (
                      <button type="button" className="text-button" onClick={onOpenFactory}>Factory ↗</button>
                    )}
                    {policy.action === "diagnostics" && (
                      <button type="button" className="text-button" onClick={onOpenDiagnostics}>Diagnostics ↗</button>
                    )}
                  </td>
                </tr>
              );
            }) : (
              <tr>
                <td colSpan={7} className="cm-empty-cell">No policies match the selected filter.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

type InventoryTab = "all" | "facilities" | "rovers" | "anomalies";
type SortColumn = "name" | "health" | "temp" | "power";

interface InventoryRow {
  id: string;
  selection: Selection;
  name: string;
  sub: string;
  kind: "facility" | "rover";
  category: string;
  status: string;
  abnormal: boolean;
  health: number;
  kelvin: number | null;
  watts: number | null;
  coord: string;
}

export function ResourceInventoryWidget({
  frame,
  selection,
  onSelect,
}: {
  frame: Frame;
  selection?: Selection | null;
  onSelect?: (value: Selection) => void;
}) {
  const [tab, setTab] = useState<InventoryTab>("all");
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<SortColumn>("health");
  const [sortAsc, setSortAsc] = useState(true);

  const networkSummary = useMemo(() => computeNetworkSummary(frame), [frame]);

  const rows = useMemo<InventoryRow[]>(() => {
    const facilityRows: InventoryRow[] = frame.world.facilities.map((asset) => ({
      id: asset.id,
      selection: { kind: "facility", id: asset.id },
      name: asset.label,
      sub: asset.id,
      kind: "facility",
      category: facilityKind[asset.kind],
      status: titleCase(asset.status),
      abnormal: asset.health < 0.99 || /anomaly|damaged|throttled|warning|isolated|offline|shutdown|limited|suspended/i.test(asset.status),
      health: asset.health,
      kelvin: asset.kelvin,
      watts: asset.watts,
      coord: `(${asset.x}, ${asset.z})`,
    }));

    const roverRows: InventoryRow[] = frame.world.rovers.map((rover) => ({
      id: `rover-${rover.id.toLowerCase()}`,
      selection: { kind: "rover", id: rover.id },
      name: `${roleName[rover.id]} Rover`,
      sub: roleDuty[rover.id],
      kind: "rover",
      category: "Field rover",
      status: titleCase(rover.state),
      abnormal: rover.battery < 0.25,
      health: rover.battery,
      kelvin: null,
      watts: null,
      coord: `(${one(rover.x)}, ${one(rover.z)})`,
    }));

    return [...facilityRows, ...roverRows];
  }, [frame.world.facilities, frame.world.rovers]);

  const anomalyCount = useMemo(() => rows.filter((row) => row.abnormal).length, [rows]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = rows.filter((row) => {
      if (tab === "facilities" && row.kind !== "facility") return false;
      if (tab === "rovers" && row.kind !== "rover") return false;
      if (tab === "anomalies" && !row.abnormal) return false;
      if (!q) return true;
      return (
        row.name.toLowerCase().includes(q)
        || row.sub.toLowerCase().includes(q)
        || row.category.toLowerCase().includes(q)
        || row.status.toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      let cmp = 0;
      if (sortBy === "name") cmp = a.name.localeCompare(b.name);
      else if (sortBy === "health") cmp = a.health - b.health;
      else if (sortBy === "temp") cmp = (b.kelvin ?? -1) - (a.kelvin ?? -1);
      else if (sortBy === "power") cmp = Math.abs(b.watts ?? 0) - Math.abs(a.watts ?? 0);
      return sortAsc ? cmp : -cmp;
    });
  }, [rows, tab, query, sortBy, sortAsc]);

  function toggleSort(column: SortColumn) {
    if (sortBy === column) setSortAsc((prev) => !prev);
    else {
      setSortBy(column);
      setSortAsc(column === "name" || column === "health");
    }
  }

  return (
    <section className="panel cm-table-panel" aria-labelledby="cm-inventory-heading">
      <div className="cm-table-header">
        <div>
          <h3 id="cm-inventory-heading">Resources &amp; fleet</h3>
          <span className="cm-table-sub">
            {networkSummary.map((item) => `${item.label} ${item.active}/${item.total}`).join(" · ")}
          </span>
        </div>
        <div className="cm-table-tools">
          <div className="cm-filter-bar" role="group" aria-label="Filter resources">
            {([
              ["all", `All (${rows.length})`],
              ["facilities", `Facilities (${frame.world.facilities.length})`],
              ["rovers", `Rovers (${frame.world.rovers.length})`],
              ["anomalies", `Anomalies (${anomalyCount})`],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className="cm-filter-btn"
                aria-pressed={tab === key}
                onClick={() => setTab(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <input
            type="search"
            className="cm-search-input"
            aria-label="Filter resources"
            placeholder="Filter assets…"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </div>
      </div>

      <div className="cm-table-wrap" role="region" aria-label="Resource inventory list" tabIndex={0}>
        <table className="cm-table">
          <thead>
            <tr>
              <th>
                <button type="button" className="cm-sort-btn" onClick={() => toggleSort("name")}>
                  Resource {sortBy === "name" ? (sortAsc ? "↑" : "↓") : ""}
                </button>
              </th>
              <th>Class</th>
              <th>Status</th>
              <th>
                <button type="button" className="cm-sort-btn" onClick={() => toggleSort("health")}>
                  Health / Batt {sortBy === "health" ? (sortAsc ? "↑" : "↓") : ""}
                </button>
              </th>
              <th>
                <button type="button" className="cm-sort-btn" onClick={() => toggleSort("temp")}>
                  Temp {sortBy === "temp" ? (sortAsc ? "↑" : "↓") : ""}
                </button>
              </th>
              <th>
                <button type="button" className="cm-sort-btn" onClick={() => toggleSort("power")}>
                  Power {sortBy === "power" ? (sortAsc ? "↑" : "↓") : ""}
                </button>
              </th>
              <th>Grid</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length ? filtered.map((row) => {
              const healthTone = row.health < 0.5 ? "alert" : row.health < 0.9 ? "warn" : "good";
              const tempC = row.kelvin !== null ? celsius(row.kelvin) : null;
              const tempTone = tempC !== null && tempC >= THROTTLE_CELSIUS ? "text-alert" : tempC !== null && tempC >= WARNING_CELSIUS ? "text-warn" : "";
              const selected = Boolean(
                selection
                && selection.kind === row.selection.kind
                && selection.id === row.selection.id,
              );
              const rowClass = [
                row.abnormal ? "is-abnormal" : "",
                selected ? "is-selected" : "",
                onSelect ? "is-clickable" : "",
              ].filter(Boolean).join(" ") || undefined;
              return (
                <tr
                  key={row.id}
                  className={rowClass}
                  aria-selected={onSelect ? selected : undefined}
                  onClick={onSelect ? () => onSelect(row.selection) : undefined}
                >
                  <td>
                    <div className="cm-res-name">
                      {onSelect ? (
                        <button
                          type="button"
                          className="cm-row-select"
                          onClick={(event) => {
                            event.stopPropagation();
                            onSelect(row.selection);
                          }}
                        >
                          <strong>{row.name}</strong>
                          <small>{row.sub}</small>
                        </button>
                      ) : (
                        <>
                          <strong>{row.name}</strong>
                          <small>{row.sub}</small>
                        </>
                      )}
                    </div>
                  </td>
                  <td className="cm-muted-cell">{row.category}</td>
                  <td>
                    <span className={`cm-state-text ${row.abnormal ? "tone-alert" : "tone-good"}`}>
                      <i className="status-dot" />
                      {row.status}
                    </span>
                  </td>
                  <td>
                    <div className="cm-health-cell">
                      <span>{pct(row.health)}</span>
                      <span className="cm-mini-bar"><i className={`tone-${healthTone}`} style={{ width: `${Math.max(0, Math.min(100, row.health * 100))}%` }} /></span>
                    </div>
                  </td>
                  <td className={`cm-mono-cell ${tempTone}`}>{row.kelvin !== null ? temperature(row.kelvin) : "—"}</td>
                  <td className="cm-mono-cell">{row.watts !== null ? kw(row.watts) : "—"}</td>
                  <td className="cm-mono-cell cm-muted-cell">{row.coord}</td>
                </tr>
              );
            }) : (
              <tr>
                <td colSpan={7} className="cm-empty-cell">No resources match the current filter.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

type LogKindFilter = "all" | TraceEntry["kind"];

export function LogsExplorerWidget({
  entries,
  pinnedTime,
  onHoverTime,
  onPinTime,
}: {
  entries: TraceEntry[];
  pinnedTime: number | null;
  onHoverTime: (time: number | null) => void;
  onPinTime: (time: number | null) => void;
}) {
  const [kind, setKind] = useState<LogKindFilter>("all");
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...entries].reverse().filter((entry) => {
      if (kind !== "all" && entry.kind !== kind) return false;
      if (!q) return true;
      return (
        entry.label.toLowerCase().includes(q)
        || entry.detail.toLowerCase().includes(q)
        || (entry.role ? roleName[entry.role].toLowerCase().includes(q) : false)
      );
    });
  }, [entries, kind, query]);

  return (
    <section className="panel cm-table-panel" aria-labelledby="cm-logs-heading">
      <div className="cm-table-header">
        <div>
          <h3 id="cm-logs-heading">Log stream</h3>
          <span className="cm-table-sub">{filtered.length} of {entries.length} entries · Click a row to pin charts</span>
        </div>
        <div className="cm-table-tools">
          <div className="cm-filter-bar" role="group" aria-label="Filter log stream">
            {(["all", "world", "factory", "agent", "decision", "system"] as const).map((item) => (
              <button
                key={item}
                type="button"
                className="cm-filter-btn"
                aria-pressed={kind === item}
                onClick={() => setKind(item)}
              >
                {item === "all" ? "All" : titleCase(item)}
              </button>
            ))}
          </div>
          <input
            type="search"
            className="cm-search-input"
            aria-label="Search telemetry logs"
            placeholder="Search logs…"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </div>
      </div>

      {filtered.length ? (
        <ol className="cm-log-list" onPointerLeave={() => onHoverTime(null)}>
          {filtered.map((entry) => {
            const entryTime = entry.tick * TICK_SECONDS;
            const isPinned = pinnedTime !== null && Math.abs(pinnedTime - entryTime) < 0.3;
            const severityTone = /failed|error|shutdown|shortfall|incident/i.test(`${entry.label} ${entry.detail}`)
              ? "alert"
              : /throttl|warning|revision|stale|protection/i.test(`${entry.label} ${entry.detail}`)
                ? "warn"
                : /recovered|approved|completed/i.test(`${entry.label} ${entry.detail}`)
                  ? "good"
                  : "neutral";
            return (
              <li key={entry.id}>
                <button
                  type="button"
                  className={`cm-log-row${isPinned ? " is-pinned" : ""}`}
                  onPointerEnter={() => onHoverTime(entryTime)}
                  onClick={() => onPinTime(isPinned ? null : entryTime)}
                >
                  <span className={`cm-log-sev tone-${severityTone}`} aria-hidden="true" />
                  <time className="cm-mono-cell cm-muted-cell">{elapsed(entryTime)}</time>
                  <span className={`cm-log-kind kind-${entry.kind}`}>{entry.kind}</span>
                  <span className="cm-log-body">
                    <strong>{entry.label}</strong>
                    <span>{entry.detail}</span>
                  </span>
                  <span className="cm-log-source cm-muted-cell">{entry.role ? roleName[entry.role] : `t${entry.tick}`}</span>
                </button>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="empty-copy">{entries.length ? "No log entries match your filter." : "Activity logs will stream here as the simulation runs."}</p>
      )}
    </section>
  );
}

const missionCategoryLabel: Record<MissionContract["category"], string> = {
  robotics: "Robotics",
  navigation: "Navigation",
  science: "Science",
  "life-support": "Life support",
  relay: "Optical relay",
  isru: "ISRU plant",
};

export function MissionWorkloadsWidget({ contracts }: { contracts: MissionContract[] }) {
  const activeContracts = contracts.filter((contract) => contract.active);
  const impactedCount = activeContracts.filter((contract) => contract.servedUnits + 0.01 < contract.demandUnits).length;

  return (
    <section className="panel cm-table-panel" aria-labelledby="cm-missions-heading">
      <div className="cm-table-header">
        <div>
          <h3 id="cm-missions-heading">Lunar edge workloads</h3>
          <span className="cm-table-sub">
            {activeContracts.length} active missions · {impactedCount > 0 ? `${impactedCount} throttled or unserved` : "all meeting lunar edge SLA"}
          </span>
        </div>
        <span className="technical">2.6s Earth RTT · local edge required</span>
      </div>

      <div className="cm-table-wrap" role="region" aria-label="Lunar mission list" tabIndex={0}>
        <table className="cm-table">
          <thead>
            <tr>
              <th>Status</th>
              <th>Mission &amp; Earth-link constraint</th>
              <th>Domain</th>
              <th>Served / Demand</th>
              <th>Fulfillment</th>
            </tr>
          </thead>
          <tbody>
            {activeContracts.length ? activeContracts.map((contract) => {
              const ratio = contract.demandUnits > 0 ? contract.servedUnits / contract.demandUnits : 1;
              const tone = fulfillmentTone(ratio);
              const label = ratio >= 0.99 ? "Served" : ratio > 0 ? "Degraded" : "Interrupted";
              return (
                <tr key={contract.id} className={tone === "alert" ? "is-abnormal" : undefined}>
                  <td>
                    <span className={`cm-state-text tone-${tone}`}>
                      <i className="status-dot" />
                      {label}
                    </span>
                  </td>
                  <td>
                    <div className="cm-res-name">
                      <strong>{contract.mission}</strong>
                      <small>{contract.earthConstraint}</small>
                    </div>
                  </td>
                  <td className="cm-muted-cell">{missionCategoryLabel[contract.category]}</td>
                  <td className="cm-mono-cell">
                    {one(contract.servedUnits)} / {integer(contract.demandUnits)} u
                  </td>
                  <td className={`cm-mono-cell ${tone === "alert" ? "text-alert" : tone === "warn" ? "text-warn" : ""}`}>
                    {pct(ratio)}
                  </td>
                </tr>
              );
            }) : (
              <tr>
                <td colSpan={5} className="cm-empty-cell">No active lunar edge missions in this snapshot.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
