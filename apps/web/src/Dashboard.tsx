import { useMemo, useState } from "react";
import { TICK_SECONDS } from "../../../packages/contracts/src/index.ts";
import type { Frame } from "../../../packages/contracts/src/index.ts";
import { available, celsius, elapsed, integer, kw, kwh, one, pct, recoveryTick, shortUsd, temperature, titleCase, usd } from "./format.ts";
import { Readouts, RecoveryOperationsCard, RoverFleetCard, AssetInspectorPanel, TraceLog } from "./OperationsPanels.tsx";
import type { Selection } from "./world-scene.ts";
import {
  BATTERY_LOW_KWH,
  BATTERY_MAX_KWH,
  MAINS_LIMIT_KW,
  OUTAGE_SERVICE_FRACTION,
  SHUTDOWN_CELSIUS,
  THROTTLE_CELSIUS,
  TIME_WINDOWS,
  WARNING_CELSIUS,
  computeRecoveryEconomics,
  computeSloSummary,
  evaluateAlertPolicies,
  extractChartAnnotations,
  filterHistoryByWindow,
} from "./dashboard/telemetry.ts";
import type { TimeWindow } from "./dashboard/telemetry.ts";
import { TimeSeriesWidget } from "./dashboard/TimeSeriesWidget.tsx";
import type { ChartSeries, ChartThreshold } from "./dashboard/TimeSeriesWidget.tsx";
import {
  AlertPoliciesWidget,
  LogsExplorerWidget,
  MissionWorkloadsWidget,
  ResourceInventoryWidget,
  SectionGroup,
  SloAndGaugesStrip,
} from "./dashboard/MonitoringWidgets.tsx";

export type DashboardSection = "overview" | "metrics" | "alerts" | "infrastructure" | "logs";

const overviewViews = [
  ["health", "Health & operations"],
  ["business", "Business & recovery"],
  ["missions", "Missions & activity"],
] as const;
type OverviewView = (typeof overviewViews)[number][0];
type DashboardView = DashboardSection | OverviewView;
type ChartId = "compute" | "thermal" | "power" | "fulfillment" | "battery" | "revenue";
const overviewMetrics = [
  ["Compute & thermal", "compute", "thermal"],
  ["Power & revenue", "power", "revenue"],
] as const;

const computeSeries: ChartSeries[] = [
  { id: "served", label: "Served", color: "#8bd6b4", value: (metrics) => metrics.served, signal: { lag: 2.5, noise: 0.015 } },
  { id: "demand", label: "Demand", color: "#dfae78", value: (metrics) => metrics.demand, dashed: true, signal: { lag: 1, noise: 0.02 } },
];

const powerSeries: ChartSeries[] = [
  { id: "solar", label: "Solar output", color: "#ecc477", value: (metrics) => metrics.solarWatts / 1000, signal: { lag: 3, noise: 0.006 } },
  { id: "load", label: "Grid load", color: "#83bddd", value: (metrics) => metrics.demandWatts / 1000, dashed: true, signal: { lag: 1.5, noise: 0.025 } },
];

const thermalSeries: ChartSeries[] = [
  { id: "peak-temp", label: "Peak temp", color: "#f1937a", value: (metrics) => celsius(metrics.maxKelvin), signal: { lag: 5, noise: 0.004, floor: 20 } },
];

const fulfillmentSeries: ChartSeries[] = [
  { id: "fulfillment", label: "Fulfillment", color: "#9dd8b9", value: (metrics) => (metrics.demand > 0 ? Math.min(100, (metrics.served / metrics.demand) * 100) : 100), signal: { lag: 2.5, noise: 0.012, max: 100 } },
];

const batterySeries: ChartSeries[] = [
  { id: "battery", label: "Reserve", color: "#83bddd", value: (metrics) => metrics.batteryJoules / 3_600_000, signal: { lag: 2, noise: 0.002 } },
];

const revenueSeries: ChartSeries[] = [
  { id: "revenue", label: "Revenue", color: "#8bd6b4", value: (metrics) => metrics.revenue, signal: { cumulative: true, noise: 0.6 } },
  { id: "parts", label: "Parts", color: "#e1957e", value: (metrics) => metrics.partsCost, dashed: true },
  { id: "opex", label: "OpEx + credits", color: "#c2a8e8", value: (metrics) => metrics.operatingCost + metrics.serviceCredits, dashed: true, signal: { cumulative: true, noise: 0.4 } },
];

const thermalThresholds: ChartThreshold[] = [
  { value: WARNING_CELSIUS, label: `Warn ${one(WARNING_CELSIUS)}°`, tone: "warn", includeInScale: true },
  { value: THROTTLE_CELSIUS, label: `Throttle ${one(THROTTLE_CELSIUS)}°`, tone: "alert", includeInScale: true },
  { value: SHUTDOWN_CELSIUS, label: `Trip ${one(SHUTDOWN_CELSIUS)}°`, tone: "alert" },
];

const powerThresholds: ChartThreshold[] = [
  { value: MAINS_LIMIT_KW, label: `Mains ${MAINS_LIMIT_KW} kW`, tone: "warn", includeInScale: true },
];

const fulfillmentThresholds: ChartThreshold[] = [
  { value: 99, label: "SLO 99%", tone: "good" },
  { value: OUTAGE_SERVICE_FRACTION * 100, label: "Outage 85%", tone: "alert", includeInScale: true },
];

const batteryThresholds: ChartThreshold[] = [
  { value: BATTERY_LOW_KWH, label: `Low ${one(BATTERY_LOW_KWH)} kWh`, tone: "alert", includeInScale: true },
];

const FULFILLMENT_BOUNDS = { min: 0, max: 100 };
const BATTERY_BOUNDS = { min: 0, max: BATTERY_MAX_KWH };

function BusinessLedgerCard({ frame }: { frame: Frame }) {
  const { metrics } = frame.world;
  const annualRunRate = metrics.served * metrics.hourlyPriceUsd * 8760;
  return (
    <section className="panel cm-summary-card" aria-labelledby="ledger-heading">
      <div className="panel-heading">
        <h3 id="ledger-heading">Business ledger</h3>
        <span className="technical">USD</span>
      </div>
      <div className={`cash-readout${metrics.cash < 0 ? " negative" : ""}`}>
        <span className="metric-name">Cash balance</span>
        <strong>{usd(metrics.cash)}</strong>
      </div>
      <Readouts rows={[
        ["Booked revenue", usd(metrics.revenue)],
        ["FRU spare parts", usd(metrics.partsCost)],
        ["Operating expenses", usd(metrics.operatingCost)],
        ["Mission SLA credits", usd(metrics.serviceCredits)],
        ["Revenue run-rate", `${shortUsd(annualRunRate)} / yr`],
      ]} />
    </section>
  );
}

function RecoveryMetrics({ frame, openFactory }: { frame: Frame; openFactory: () => void }) {
  const { plan, previousPlans, world, comparison } = frame;
  const steps = plan?.plan.steps ?? [];
  const completed = steps.filter((step) => plan?.steps[step.id] === "completed").length;
  const approval = plan?.approval;
  const incident = world.incident;
  const recovered = recoveryTick(frame);
  const recoveryTime = incident && recovered !== null ? `${one((recovered - incident.detectedTick) * TICK_SECONDS)} s` : "Unavailable";
  const economics = computeRecoveryEconomics(frame);
  return (
    <section className="panel cm-summary-card" aria-labelledby="recovery-metrics-heading">
      <div className="panel-heading">
        <h3 id="recovery-metrics-heading">Recovery performance</h3>
        <button type="button" className="text-button" onClick={openFactory}>Factory ↗</button>
      </div>
      <Readouts rows={[
        ["Incident status", world.incident ? titleCase(world.incident.status) : "Monitoring"],
        ["Service outage", elapsed(world.metrics.outageSeconds)],
        ["Recovery time", incident ? recoveryTime : "No incident"],
        ["Completed tasks", `${completed} / ${steps.length}`],
        ["Runbook versions", integer(new Set([...previousPlans.map((version) => version.version), ...(plan ? [plan.plan.version] : [])]).size)],
        ["Review", approval ? `Approved (${approval.reviewer})` : plan?.phase === "REVISION_REQUIRED" ? "Revision requested" : "Pending"],
      ]} />
      {comparison && economics && (
        <div className="comparison">
          <h3>Protection-only delta</h3>
          <Readouts rows={[
            ["Outage saved", `${one(comparison.outageSeconds)} s`],
            ["Window loss avoided", usd(economics.windowAvoidedLossUsd)],
            ["24h avoided loss", `${shortUsd(economics.avoided24hLossUsd)}${economics.roi24hMultiple ? ` (${one(economics.roi24hMultiple)}× FRU)` : ""}`],
            ["FRU payback time", economics.paybackMinutes !== null ? `${one(economics.paybackMinutes)} min` : "Unavailable"],
          ]} />
        </div>
      )}
    </section>
  );
}

function ServiceAndAiCard({ frame, showDiagnostics }: { frame: Frame; showDiagnostics: () => void }) {
  const { metrics } = frame.world;
  const utilization = metrics.capacity > 0 ? metrics.served / metrics.capacity : 0;
  return (
    <section className="panel cm-summary-card" aria-labelledby="service-ai-heading">
      <div className="panel-heading">
        <h3 id="service-ai-heading">Service &amp; AI runtime</h3>
        <button type="button" className="text-button" onClick={showDiagnostics}>Diagnostics ↗</button>
      </div>
      <Readouts rows={[
        ["Capacity utilization", `${pct(utilization)} (${integer(metrics.capacity)} u)`],
        ["Active missions", `${integer(metrics.activeCustomers)} / ${integer(metrics.customerCount)}`],
        ["Billable / unserved", `${one(metrics.billableHours)} / ${one(metrics.unservedHours)} u-h`],
        ["Protected habitat", <span className={metrics.protectedLoad ? "text-good" : "text-alert"}>{metrics.protectedLoad ? "Supplied" : "Unserved"}</span>],
        ["AI calls / errors", `${integer(frame.ai.calls)} / ${integer(frame.ai.errors)}`],
        ["Last latency", available(frame.ai.lastLatencyMs, (value) => `${integer(value)} ms`)],
      ]} />
      <p className="formula">{frame.ai.detail}</p>
    </section>
  );
}

export function AiReadouts({ frame }: { frame: Frame }) {
  const { ai } = frame;
  return (
    <Readouts rows={[
      ["API calls", integer(ai.calls)], ["API errors", integer(ai.errors)],
      ["Last latency", available(ai.lastLatencyMs, (value) => `${integer(value)} ms`)],
      ["Input tokens", available(ai.inputTokens)], ["Output tokens", available(ai.outputTokens)],
      ["Reported API cost", available(ai.costUsd, (value) => new Intl.NumberFormat("en-US", {
        style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 6,
      }).format(value))],
    ]} />
  );
}

export function Dashboard({
  frame,
  active,
  section,
  setSection,
  selection,
  select,
  locateInWorld,
  showDiagnostics,
  openFactory,
}: {
  frame: Frame | null;
  active: boolean;
  section: DashboardSection;
  setSection: (section: DashboardSection) => void;
  selection: Selection | null;
  select: (value: Selection | null) => void;
  locateInWorld: (value: Selection) => void;
  showDiagnostics: () => void;
  openFactory: () => void;
}) {
  const [windowSec, setWindowSec] = useState<TimeWindow>("all");
  const [overviewView, setOverviewView] = useState<OverviewView>("health");
  const [overviewMetric, setOverviewMetric] = useState(0);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [pinnedTime, setPinnedTime] = useState<number | null>(null);
  const [chartFocus, setChartFocus] = useState<{ view: DashboardView; id: ChartId } | null>(null);
  const view = section === "overview" ? overviewView : section;
  const expandedChart = chartFocus?.view === view ? chartFocus.id : null;

  const windowHistory = useMemo(
    () => (frame ? filterHistoryByWindow(frame.history, windowSec) : []),
    [frame, windowSec],
  );
  const annotations = useMemo(() => (frame ? extractChartAnnotations(frame) : []), [frame]);
  const slo = useMemo(() => (frame ? computeSloSummary(frame) : null), [frame]);
  const policies = useMemo(() => (frame ? evaluateAlertPolicies(frame) : []), [frame]);

  const computeThresholds = useMemo<ChartThreshold[]>(() => {
    const demand = frame?.world.metrics.demand ?? 0;
    if (demand <= 0) return [];
    const slaFloor = demand * OUTAGE_SERVICE_FRACTION;
    return [{ value: slaFloor, label: `SLA ${integer(slaFloor)}`, tone: "warn" }];
  }, [frame?.world.metrics.demand]);

  if (!active) return <section id="dashboard-panel" role="tabpanel" aria-labelledby="dashboard-tab" hidden />;
  if (!frame || !slo) {
    return (
      <section id="dashboard-panel" role="tabpanel" aria-labelledby="dashboard-tab" className="panel dashboard-empty">
        <strong>Awaiting telemetry</strong>
        <p>Metrics, SLOs, alerts, and logs appear after mission control provides a snapshot.</p>
      </section>
    );
  }

  const { metrics } = frame.world;
  const activeTime = hoverTime ?? pinnedTime;
  const firingCount = policies.filter((p) => p.severity === "firing").length;
  const fulfillmentRatio = metrics.demand > 0 ? metrics.served / metrics.demand : 1;

  const toggleExpand = (id: ChartId) => setChartFocus(expandedChart === id ? null : { view, id });

  const navigateTo = (next: DashboardSection) => {
    setChartFocus(null);
    setSection(next);
  };

  const sharedChartProps = {
    history: windowHistory,
    annotations,
    activeTime,
    pinnedTime,
    onHoverTime: setHoverTime,
    onPinTime: setPinnedTime,
  };

  const renderChart = (id: ChartId, detailed = false) => {
    switch (id) {
      case "compute":
        return (
          <TimeSeriesWidget
            {...sharedChartProps}
            detailed={detailed}
            title="Compute delivery"
            metricName="compute.campus/units_served"
            unit="units"
            series={computeSeries}
            thresholds={computeThresholds}
            axis={integer}
            summary={`${integer(metrics.served)} / ${integer(metrics.demand)}`}
            expanded={expandedChart === "compute"}
            onToggleExpand={() => toggleExpand("compute")}
          />
        );
      case "thermal":
        return (
          <TimeSeriesWidget
            {...sharedChartProps}
            detailed={detailed}
            title="Thermal envelope"
            metricName="thermal.loop/compute_peak_c"
            unit="°C"
            series={thermalSeries}
            thresholds={thermalThresholds}
            axis={one}
            formatValue={(v) => `${one(v)} °C`}
            summary={temperature(metrics.maxKelvin)}
            expanded={expandedChart === "thermal"}
            onToggleExpand={() => toggleExpand("thermal")}
          />
        );
      case "power":
        return (
          <TimeSeriesWidget
            {...sharedChartProps}
            detailed={detailed}
            title="Power balance"
            metricName="power.grid/dispatch_kw"
            unit="kW"
            series={powerSeries}
            thresholds={powerThresholds}
            axis={integer}
            formatValue={(v) => `${one(v)} kW`}
            summary={`${kw(metrics.solarWatts)} / ${kw(metrics.demandWatts)}`}
            expanded={expandedChart === "power"}
            onToggleExpand={() => toggleExpand("power")}
          />
        );
      case "fulfillment":
        return (
          <TimeSeriesWidget
            {...sharedChartProps}
            detailed={detailed}
            title="Service fulfillment"
            metricName="compute.sla/fulfillment_pct"
            unit="%"
            series={fulfillmentSeries}
            thresholds={fulfillmentThresholds}
            bounds={FULFILLMENT_BOUNDS}
            axis={(v) => `${integer(v)}%`}
            formatValue={(v) => `${one(v)}%`}
            summary={pct(fulfillmentRatio)}
            expanded={expandedChart === "fulfillment"}
            onToggleExpand={() => toggleExpand("fulfillment")}
          />
        );
      case "battery":
        return (
          <TimeSeriesWidget
            {...sharedChartProps}
            detailed={detailed}
            title="Battery storage"
            metricName="power.storage/reserve_kwh"
            unit="kWh"
            series={batterySeries}
            thresholds={batteryThresholds}
            bounds={BATTERY_BOUNDS}
            axis={one}
            formatValue={(v) => `${one(v)} kWh`}
            summary={kwh(metrics.batteryJoules)}
            expanded={expandedChart === "battery"}
            onToggleExpand={() => toggleExpand("battery")}
          />
        );
      case "revenue":
        return (
          <TimeSeriesWidget
            {...sharedChartProps}
            detailed={detailed}
            title="Revenue & costs"
            metricName="billing.ledger/cumulative_usd"
            unit="USD"
            series={revenueSeries}
            axis={shortUsd}
            formatValue={usd}
            summary={usd(metrics.revenue)}
            expanded={expandedChart === "revenue"}
            onToggleExpand={() => toggleExpand("revenue")}
          />
        );
    }
  };

  return (
    <section id="dashboard-panel" role="tabpanel" aria-labelledby="dashboard-tab" className="cm-console">
      <div className="cm-subnav" role="region" aria-label="Monitoring navigation">
        <div className="cm-tabs" role="tablist" aria-label="Monitoring views">
          {([
            ["overview", "Overview"],
            ["metrics", "Metrics Explorer"],
            ["alerts", "Alerts & SLO"],
            ["infrastructure", "Infrastructure"],
            ["logs", "Logs Explorer"],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={section === key}
              className="cm-tab"
              onClick={() => navigateTo(key)}
            >
              <span>{label}</span>
              {key === "alerts" && firingCount > 0 && (
                <span className="cm-tab-count" aria-label={`${firingCount} firing`}>{firingCount}</span>
              )}
            </button>
          ))}
        </div>

        <div className="cm-subnav-controls">
          {pinnedTime !== null && (
            <button
              type="button"
              className="cm-pin-pill"
              onClick={() => setPinnedTime(null)}
              title="Clear pinned timestamp"
            >
              Pinned {elapsed(pinnedTime)} ×
            </button>
          )}
          <div className="cm-time-range" role="group" aria-label="Time window">
            {TIME_WINDOWS.map((item) => (
              <button
                key={String(item.id)}
                type="button"
                aria-pressed={windowSec === item.id}
                onClick={() => setWindowSec(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {section === "overview" && (
        <div className="cm-overview-views cm-filter-bar" role="group" aria-label="Overview view">
          {overviewViews.map(([key, label]) => (
            <button key={key} type="button" className="cm-filter-btn" aria-pressed={overviewView === key}
              onClick={() => { setChartFocus(null); setOverviewView(key); }}>
              {label}
            </button>
          ))}
        </div>
      )}

      {view === "health" && (
        <div className="cm-stack cm-stack-health">
          <SectionGroup title="Service health">
            <SloAndGaugesStrip frame={frame} slo={slo} />
          </SectionGroup>

          <SectionGroup
            title="Field operations"
            action={<button type="button" className="text-button" onClick={() => navigateTo("infrastructure")}>Inspect assets →</button>}
          >
            <div className="cm-two-col">
              <RecoveryOperationsCard frame={frame} openFactory={openFactory} locateInWorld={locateInWorld} />
              <RoverFleetCard
                frame={frame}
                selection={selection}
                select={select}
                onInspectRover={() => navigateTo("infrastructure")}
              />
            </div>
          </SectionGroup>

          <SectionGroup
            title="Key metrics"
            action={<button type="button" className="text-button" onClick={() => navigateTo("metrics")}>All 6 metrics →</button>}
          >
            <div className="cm-overview-charts">
              <div className="cm-metric-pair-control cm-overview-views cm-filter-bar" role="group" aria-label="Key metrics">
                {overviewMetrics.map(([label], index) => (
                  <button key={label} type="button" className="cm-filter-btn" aria-pressed={overviewMetric === index}
                    onClick={() => { setChartFocus(null); setOverviewMetric(index); }}>
                    {label}
                  </button>
                ))}
              </div>
              {overviewMetrics.map(([label, first, second], index) => (
                <div key={label} className={`cm-charts-grid cm-metric-pair${overviewMetric === index ? "" : " is-inactive"}`}>
                  {renderChart(first)}
                  {renderChart(second)}
                </div>
              ))}
            </div>
          </SectionGroup>
        </div>
      )}

      {view === "business" && (
        <div className="cm-stack cm-stack-business">
          <SectionGroup title="Operations & business" subtitle="Financial ledger, FRU payback, recovery state, and AI runtime">
            <div className="cm-three-col">
              <BusinessLedgerCard frame={frame} />
              <RecoveryMetrics frame={frame} openFactory={openFactory} />
              <ServiceAndAiCard frame={frame} showDiagnostics={showDiagnostics} />
            </div>
          </SectionGroup>
        </div>
      )}

      {view === "missions" && (
        <div className="cm-stack cm-stack-missions">
          <SectionGroup title="Lunar edge missions">
            <MissionWorkloadsWidget contracts={frame.world.contracts ?? []} />
          </SectionGroup>

          <SectionGroup
            title="Mission activity"
            subtitle="Recent simulation events"
            action={<button type="button" className="text-button" onClick={() => navigateTo("logs")}>Open Logs Explorer →</button>}
          >
            <section className="panel activity-panel" aria-label="Mission activity">
              <TraceLog entries={frame.trace} limit={6} label="Recent mission events" />
            </section>
          </SectionGroup>
        </div>
      )}

      {section === "metrics" && (
        <div className="cm-stack cm-stack-metrics">
          <SectionGroup title="Metrics Explorer" subtitle={`${windowHistory.length} samples in window · click legend rows to isolate series`}>
            <div className="cm-charts-grid">
              {renderChart("compute", true)}
              {renderChart("thermal", true)}
              {renderChart("power", true)}
              {renderChart("fulfillment", true)}
              {renderChart("battery", true)}
              {renderChart("revenue", true)}
            </div>
          </SectionGroup>
        </div>
      )}

      {section === "alerts" && (
        <div className="cm-stack cm-stack-alerts">
          <SectionGroup title="Service level objectives">
            <SloAndGaugesStrip frame={frame} slo={slo} />
          </SectionGroup>

          <SectionGroup title="Alerting policies & incidents" subtitle="Live evaluation against simulation thresholds">
            <AlertPoliciesWidget
              policies={policies}
              onOpenFactory={openFactory}
              onOpenDiagnostics={showDiagnostics}
            />
          </SectionGroup>

          <SectionGroup title="Recovery & agents" defaultOpen={false}>
            <div className="dashboard-operations">
              <RecoveryMetrics frame={frame} openFactory={openFactory} />
              <section className="panel cm-summary-card" aria-labelledby="ai-metrics-heading">
                <div className="panel-heading">
                  <h3 id="ai-metrics-heading">Agents and Decisions</h3>
                  <button type="button" className="text-button" onClick={showDiagnostics}>Diagnostics ↗</button>
                </div>
                <AiReadouts frame={frame} />
                <p className="formula">{frame.ai.detail}</p>
              </section>
            </div>
          </SectionGroup>
        </div>
      )}

      {section === "infrastructure" && (
        <div className="cm-stack cm-stack-infrastructure">
          <SectionGroup
            title="Campus inventory & inspector"
            subtitle={`${frame.world.facilities.length} facilities · ${frame.world.rovers.length} rovers · click any row to inspect`}
          >
            <div className="cm-infra-layout">
              <ResourceInventoryWidget frame={frame} selection={selection} onSelect={select} />
              <AssetInspectorPanel
                frame={frame}
                selection={selection}
                select={select}
                locateInWorld={locateInWorld}
              />
            </div>
          </SectionGroup>

          <SectionGroup title="Thermal & power trends">
            <div className="cm-charts-grid">
              {renderChart("thermal")}
              {renderChart("power")}
            </div>
          </SectionGroup>
        </div>
      )}

      {section === "logs" && (
        <div className="cm-stack cm-stack-logs">
          <SectionGroup title="Correlated metrics" subtitle="Click any log entry below to pin its timestamp">
            <div className="cm-charts-grid">
              {renderChart("compute")}
              {renderChart("thermal")}
            </div>
          </SectionGroup>

          <SectionGroup title="Logs Explorer">
            <LogsExplorerWidget
              entries={frame.trace}
              pinnedTime={pinnedTime}
              onHoverTime={setHoverTime}
              onPinTime={setPinnedTime}
            />
          </SectionGroup>
        </div>
      )}
    </section>
  );
}
