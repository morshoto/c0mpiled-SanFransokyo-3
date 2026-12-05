import { useEffect, useRef } from "react";
import { TICK_SECONDS } from "../../../packages/contracts/src/index.ts";
import type { Frame, HistoryPoint, Metrics } from "../../../packages/contracts/src/index.ts";
import { available, celsius, elapsed, integer, kw, kwh, one, pct, recoveryTick, shortUsd, temperature, titleCase, usd } from "./format.ts";
import { Readouts } from "./World.tsx";

type Series = { label: string; color: string; value: (metrics: Metrics) => number; dashed?: boolean };

const computeSeries: Series[] = [
  { label: "Served", color: "#8bd6b4", value: (metrics) => metrics.served },
  { label: "Demand", color: "#dfae78", value: (metrics) => metrics.demand, dashed: true },
];
const powerSeries: Series[] = [
  { label: "Solar output", color: "#ecc477", value: (metrics) => metrics.solarWatts / 1000 },
  { label: "Load", color: "#83bddd", value: (metrics) => metrics.demandWatts / 1000, dashed: true },
];
const thermalSeries: Series[] = [
  { label: "Peak temperature", color: "#f1937a", value: (metrics) => celsius(metrics.maxKelvin) },
];
const revenueSeries: Series[] = [
  { label: "Accrued revenue", color: "#8bd6b4", value: (metrics) => metrics.revenue },
  { label: "Parts cost", color: "#e1957e", value: (metrics) => metrics.partsCost, dashed: true },
];

interface ChartProps {
  title: string;
  unit: string;
  history: HistoryPoint[];
  series: Series[];
  summary: string;
  axis: (value: number) => string;
}

function drawChart(canvas: HTMLCanvasElement, history: HistoryPoint[], series: Series[], axis: ChartProps["axis"]) {
  const { clientWidth: width, clientHeight: height } = canvas;
  if (!width || !height || !history.length) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pixelsWide = Math.round(width * dpr);
  const pixelsHigh = Math.round(height * dpr);
  if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
  if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, width, height);
  context.font = "10px ui-monospace, Menlo, monospace";

  const sampled = series.map((item) => history.map((point) => item.value(point.metrics)));
  const values = sampled.flat();
  const minimum = Math.min(...values);
  const maximum = Math.max(...values);
  const spread = Math.max(maximum - minimum, Math.abs(maximum) * 0.12, 0.5);
  const lower = minimum >= 0 ? Math.max(0, minimum - spread * 0.15) : minimum - spread * 0.15;
  const upper = Math.max(maximum + spread * 0.15, lower + spread);
  const ticks = [0, 1 / 3, 2 / 3, 1].map((ratio) => axis(upper - (upper - lower) * ratio));
  const left = Math.max(34, ...ticks.map((tick) => context.measureText(tick).width + 10));
  const top = 10;
  const right = width - 6;
  const bottom = height - 23;
  const start = history[0].time;
  const end = history[history.length - 1].time;
  const duration = Math.max(0.2, end - start);
  const xAt = (time: number) => left + (time - start) / duration * (right - left);
  const yAt = (value: number) => bottom - (value - lower) / (upper - lower) * (bottom - top);

  context.lineWidth = 1;
  context.textAlign = "right";
  context.textBaseline = "middle";
  context.fillStyle = "#9aa6ae";
  context.strokeStyle = "#2c343a";
  ticks.forEach((tick, index) => {
    const y = top + index / (ticks.length - 1) * (bottom - top);
    context.beginPath();
    context.moveTo(left, y);
    context.lineTo(right, y);
    context.stroke();
    context.fillText(tick, left - 8, y);
  });
  context.textBaseline = "top";
  context.textAlign = "left";
  context.fillText(elapsed(start), left, bottom + 9);
  if (end > start) {
    context.textAlign = "right";
    context.fillText(elapsed(end), right, bottom + 9);
  }

  series.forEach((item, index) => {
    const ys = sampled[index];
    if (!item.dashed && history.length > 1) {
      const paint = context.createLinearGradient(0, top, 0, bottom);
      paint.addColorStop(0, `${item.color}46`);
      paint.addColorStop(1, `${item.color}04`);
      context.beginPath();
      context.moveTo(xAt(start), bottom);
      history.forEach((point, pointIndex) => context.lineTo(xAt(point.time), yAt(ys[pointIndex])));
      context.lineTo(xAt(end), bottom);
      context.closePath();
      context.fillStyle = paint;
      context.fill();
    }
    context.beginPath();
    history.forEach((point, pointIndex) => {
      const x = xAt(point.time);
      const y = yAt(ys[pointIndex]);
      if (pointIndex === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });
    context.lineWidth = 1.7;
    context.strokeStyle = item.color;
    context.setLineDash(item.dashed ? [4, 4] : []);
    context.stroke();
    context.setLineDash([]);
    context.beginPath();
    context.arc(xAt(end), yAt(ys[ys.length - 1]), 2.6, 0, 2 * Math.PI);
    context.fillStyle = item.color;
    context.fill();
  });
}

function Chart({ title, unit, history, series, summary, axis }: ChartProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const draw = () => drawChart(canvas, history, series, axis);
    const size = new ResizeObserver(draw);
    size.observe(canvas);
    draw();
    return () => size.disconnect();
  }, [history, series, axis]);

  return (
    <section className="panel chart-panel" aria-label={title}>
      <div className="panel-heading"><h2>{title}</h2><span className="technical">{unit}</span></div>
      <strong className="chart-summary">{summary}</strong>
      {history.length ? <canvas className="history-chart" ref={ref} role="img"
        aria-label={`${title} history. ${summary}. ${history.length} samples.`} /> :
        <div className="chart-empty">Awaiting simulation history.</div>}
      <div className="chart-legend" aria-label="Chart series">{series.map((line) => <span key={line.label}><i style={{ backgroundColor: line.color }} />{line.label}</span>)}</div>
    </section>
  );
}

function Capacity({ frame }: { frame: Frame }) {
  const { capacity, served, hourlyPriceUsd } = frame.world.metrics;
  const utilization = capacity > 0 ? served / capacity : 0;
  const annualRunRate = served * hourlyPriceUsd * 8760;
  return (
    <section className="panel capacity-panel" aria-labelledby="capacity-heading">
      <div className="panel-heading"><h2 id="capacity-heading">Operating model</h2><span className="technical">Usage billed</span></div>
      <Readouts rows={[
        ["Capacity", `${integer(capacity)} units`], ["Capacity utilization", pct(utilization)],
        ["Unit price", `${usd(hourlyPriceUsd)} / unit-hour`], ["Facilities", integer(frame.world.facilities.length)],
      ]} />
      <div className="run-rate"><span className="metric-name">Operator revenue run-rate</span><strong>{shortUsd(annualRunRate)} <small>/ year</small></strong></div>
      <p className="formula">Capacity × utilization × hourly price × 8,760 hours. Assumes the current load and rate persist for a year.</p>
    </section>
  );
}

function RecoveryMetrics({ frame }: { frame: Frame }) {
  const { plan, previousPlans, world, comparison } = frame;
  const steps = plan?.plan.steps ?? [];
  const completed = steps.filter((step) => plan?.steps[step.id] === "completed").length;
  const allDependencies = steps.flatMap((step) => step.dependsOn);
  const resolved = allDependencies.filter((id) => plan?.steps[id] === "completed").length;
  const approval = plan?.approval;
  const incident = world.incident;
  const recovered = recoveryTick(frame);
  const recoveryTime = incident && recovered !== null ? `${one((recovered - incident.detectedTick) * TICK_SECONDS)} s` : "Unavailable";
  return (
    <section className="panel dashboard-side-panel" aria-labelledby="recovery-metrics-heading">
      <div className="panel-heading"><h2 id="recovery-metrics-heading">Recovery performance</h2><span className="technical">{world.incident ? titleCase(world.incident.status) : "Monitoring"}</span></div>
      <Readouts rows={[
        ["Service outage", elapsed(world.metrics.outageSeconds)],
        ["Incident-to-recovery time", incident ? recoveryTime : "No incident"],
        ["Completed tasks", `${completed} / ${steps.length}`],
        ["Resolved dependencies", `${resolved} / ${allDependencies.length}`],
        ["Runbook versions", integer(new Set([...previousPlans.map((version) => version.version), ...(plan ? [plan.plan.version] : [])]).size)],
        ["Review", approval ? `Approved by ${approval.reviewer}` : plan?.phase === "REVISION_REQUIRED" ? "Revision requested" : "Pending"],
      ]} />
      <div className="comparison">
        <h3>Protection-only comparison</h3>
        {comparison ? <Readouts rows={[
          ["Outage reduction", `${one(comparison.outageSeconds)} s`], ["Unserved compute avoided", `${one(comparison.unservedHours)} unit-hours`],
          ["Additional parts cost", usd(comparison.repairCostUsd)], ["Revenue difference", usd(comparison.revenueDeltaUsd)],
        ]} /> : <p className="empty-copy">A matched baseline is unavailable for this run.</p>}
      </div>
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

export function Dashboard({ frame, active, showDiagnostics }: { frame: Frame | null; active: boolean; showDiagnostics: () => void }) {
  if (!active) return <section id="dashboard-panel" role="tabpanel" aria-labelledby="dashboard-tab" hidden />;
  if (!frame) {
    return <section id="dashboard-panel" role="tabpanel" aria-labelledby="dashboard-tab" className="panel dashboard-empty">
      <strong>Awaiting telemetry</strong><p>Metrics and charts appear after mission control provides a snapshot.</p>
    </section>;
  }
  const { metrics } = frame.world;
  return (
    <section id="dashboard-panel" role="tabpanel" aria-labelledby="dashboard-tab" className="dashboard-layout">
      <div className="dashboard-primary">
        <div className="dashboard-charts">
          <Chart title="Compute delivery" unit="Compute units" history={frame.history} series={computeSeries} axis={integer}
            summary={`${integer(metrics.served)} / ${integer(metrics.demand)} served`} />
          <Chart title="Power balance" unit="kW" history={frame.history} series={powerSeries} axis={integer}
            summary={`${kw(metrics.solarWatts)} generated`} />
          <Chart title="Thermal envelope" unit="°C" history={frame.history} series={thermalSeries} axis={one}
            summary={`${temperature(metrics.maxKelvin)} peak`} />
          <Chart title="Revenue and repairs" unit="USD" history={frame.history} series={revenueSeries} axis={shortUsd}
            summary={`${usd(metrics.revenue)} accrued`} />
        </div>
        <div className="dashboard-operations">
          <RecoveryMetrics frame={frame} />
          <section className="panel dashboard-side-panel" aria-labelledby="ai-metrics-heading">
            <div className="panel-heading"><h2 id="ai-metrics-heading">Agents and Decisions</h2><button type="button" className="text-button" onClick={showDiagnostics}>Diagnostics ↗</button></div>
            <AiReadouts frame={frame} />
            <p className="formula">{frame.ai.detail}</p>
          </section>
        </div>
      </div>
      <aside className="dashboard-sidebar" aria-label="Operating figures">
        <section className="panel dashboard-side-panel ledger-panel" aria-labelledby="ledger-heading">
          <div className="panel-heading"><h2 id="ledger-heading">Business ledger</h2><span className="technical">USD</span></div>
          <div className={`cash-readout${metrics.cash < 0 ? " negative" : ""}`}><span className="metric-name">Cash balance</span><strong>{usd(metrics.cash)}</strong></div>
          <Readouts rows={[
            ["Booked revenue", usd(metrics.revenue)], ["Repair parts", usd(metrics.partsCost)],
            ["Operating expenses", usd(metrics.operatingCost)], ["Service credits", usd(metrics.serviceCredits)],
          ]} />
        </section>
        <section className="panel dashboard-side-panel" aria-labelledby="capacity-state-heading">
          <div className="panel-heading"><h2 id="capacity-state-heading">Service commitments</h2><span className="technical">Current world</span></div>
          <Readouts rows={[
            ["Contracted enterprises", integer(metrics.customerCount)], ["Active customers", integer(metrics.activeCustomers)],
            ["Unserved demand", `${integer(Math.max(0, metrics.demand - metrics.served))} units`],
            ["Billable compute", `${one(metrics.billableHours)} unit-hours`], ["Unserved compute", `${one(metrics.unservedHours)} unit-hours`],
            ["Battery reserve", kwh(metrics.batteryJoules)],
            ["Protected habitat load", <span className={metrics.protectedLoad ? "text-good" : "text-alert"}>{metrics.protectedLoad ? "Supplied" : "Unserved"}</span>],
          ]} />
        </section>
        <Capacity frame={frame} />
      </aside>
    </section>
  );
}
