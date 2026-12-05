import { useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent } from "react";
import type { HistoryPoint, Metrics } from "../../../../packages/contracts/src/index.ts";
import { elapsed } from "../format.ts";
import { computeSeriesStats, findNearestHistoryIndex } from "./telemetry.ts";
import type { ChartAnnotation } from "./telemetry.ts";
import { shapeSeries } from "./signal.ts";
import type { SignalShape } from "./signal.ts";

export interface ChartSeries {
  id: string;
  label: string;
  color: string;
  value: (metrics: Metrics) => number;
  dashed?: boolean;
  fill?: boolean;
  /** Display-only telemetry shaping (lag, noise, uneven accrual). */
  signal?: SignalShape;
}

function seriesValues(item: ChartSeries, history: HistoryPoint[]): number[] {
  const raw = history.map((point) => item.value(point.metrics));
  return item.signal ? shapeSeries(item.id, history, raw, item.signal) : raw;
}

export interface ChartThreshold {
  value: number;
  label: string;
  tone: "warn" | "alert" | "good" | "muted";
  includeInScale?: boolean;
}

export interface TimeSeriesWidgetProps {
  title: string;
  metricName?: string;
  unit: string;
  history: HistoryPoint[];
  series: ChartSeries[];
  thresholds?: ChartThreshold[];
  annotations?: ChartAnnotation[];
  summary: string;
  axis: (value: number) => string;
  formatValue?: (value: number) => string;
  bounds?: { min?: number; max?: number };
  detailed?: boolean;
  activeTime: number | null;
  pinnedTime: number | null;
  onHoverTime: (time: number | null) => void;
  onPinTime: (time: number | null) => void;
  expanded: boolean;
  onToggleExpand: () => void;
}

const TONE_COLOR: Record<ChartThreshold["tone"] | ChartAnnotation["tone"], string> = {
  alert: "#f39a86",
  warn: "#edc280",
  good: "#9dd8b9",
  accent: "#e9bc81",
  muted: "#7c8b94",
};

interface PlotGeometry {
  left: number;
  top: number;
  right: number;
  bottom: number;
  start: number;
  end: number;
  duration: number;
  lower: number;
  upper: number;
}

function computeGeometry(
  width: number,
  height: number,
  context: CanvasRenderingContext2D,
  history: HistoryPoint[],
  sampled: number[][],
  thresholds: ChartThreshold[],
  axis: (value: number) => string,
  bounds?: { min?: number; max?: number },
): PlotGeometry {
  const flatValues = sampled.flat();
  for (const threshold of thresholds) {
    if (threshold.includeInScale) flatValues.push(threshold.value);
  }
  const rawMin = flatValues.length ? Math.min(...flatValues) : 0;
  const rawMax = flatValues.length ? Math.max(...flatValues) : 1;
  const spread = Math.max(rawMax - rawMin, Math.abs(rawMax) * 0.14, 0.5);
  const autoLower = rawMin >= 0 ? Math.max(0, rawMin - spread * 0.12) : rawMin - spread * 0.12;
  const autoUpper = Math.max(rawMax + spread * 0.14, autoLower + spread);
  const lower = bounds?.min !== undefined ? Math.min(bounds.min, rawMin) : autoLower;
  const upper = bounds?.max !== undefined ? Math.max(bounds.max, rawMax) : autoUpper;

  const tickLabels = [0, 1 / 3, 2 / 3, 1].map((ratio) => axis(upper - (upper - lower) * ratio));
  const left = Math.max(38, ...tickLabels.map((tick) => context.measureText(tick).width + 12));
  const top = height < 100 ? 14 : 18;
  const right = width - 8;
  const bottom = height - (height < 100 ? 17 : 22);
  const start = history[0].time;
  const end = history[history.length - 1].time;
  const duration = Math.max(0.2, end - start);

  return { left, top, right, bottom, start, end, duration, lower, upper };
}

function drawTimeSeries(
  canvas: HTMLCanvasElement,
  history: HistoryPoint[],
  visibleSeries: ChartSeries[],
  sampled: number[][],
  thresholds: ChartThreshold[],
  annotations: ChartAnnotation[],
  axis: (value: number) => string,
  bounds: { min?: number; max?: number } | undefined,
  activeIndex: number,
  isPinned: boolean,
): PlotGeometry | null {
  const { clientWidth: width, clientHeight: height } = canvas;
  if (!width || !height || !history.length) return null;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pixelsWide = Math.round(width * dpr);
  const pixelsHigh = Math.round(height * dpr);
  if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
  if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;

  const context = canvas.getContext("2d");
  if (!context) return null;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, width, height);
  context.font = '10px "SFMono-Regular", Consolas, ui-monospace, Menlo, monospace';

  const geo = computeGeometry(width, height, context, history, sampled, thresholds, axis, bounds);
  const { left, top, right, bottom, start, end, duration, lower, upper } = geo;
  if (right <= left || bottom <= top) return null;
  const xAt = (time: number) => left + ((time - start) / duration) * (right - left);
  const yAt = (value: number) => bottom - ((value - lower) / Math.max(upper - lower, 1e-6)) * (bottom - top);

  // Clean horizontal gridlines
  context.lineWidth = 1;
  context.textAlign = "right";
  context.textBaseline = "middle";
  const yTicks = bottom - top >= 48 ? [0, 1 / 3, 2 / 3, 1] : [0, 1];
  yTicks.forEach((ratio) => {
    const val = upper - (upper - lower) * ratio;
    const y = Math.round(top + ratio * (bottom - top)) + 0.5;
    context.strokeStyle = ratio === 1 ? "#303d46" : "#212b32";
    context.beginPath();
    context.moveTo(left, y);
    context.lineTo(right, y);
    context.stroke();
    context.fillStyle = "#87959d";
    context.fillText(axis(val), left - 8, y);
  });

  // Minimal X-axis labels
  context.textBaseline = "top";
  const xTicks = end > start ? [0, 0.5, 1] : [0];
  xTicks.forEach((ratio) => {
    const time = start + duration * ratio;
    const x = xAt(time);
    context.fillStyle = "#87959d";
    context.textAlign = ratio === 0 ? "left" : ratio === 1 ? "right" : "center";
    context.fillText(elapsed(time), x, bottom + 7);
  });

  // Subtle event annotations
  let lastTagRight = left - 10;
  for (const note of annotations) {
    if (note.time < start || note.time > end) continue;
    const x = xAt(note.time);
    const color = TONE_COLOR[note.tone];
    context.save();
    context.strokeStyle = `${color}66`;
    context.lineWidth = 1;
    context.setLineDash([2, 3]);
    context.beginPath();
    context.moveTo(Math.round(x) + 0.5, top);
    context.lineTo(Math.round(x) + 0.5, bottom);
    context.stroke();
    context.setLineDash([]);

    const textW = context.measureText(note.label).width;
    const tagX = Math.max(left, Math.min(right - textW, x - textW / 2));
    if (tagX > lastTagRight + 8) {
      context.fillStyle = color;
      context.textAlign = "left";
      context.textBaseline = "top";
      context.fillText(note.label, tagX, 2);
      lastTagRight = tagX + textW;
    }
    context.restore();
  }

  // Horizontal threshold lines
  for (const threshold of thresholds) {
    if (threshold.value < lower || threshold.value > upper) continue;
    const y = Math.round(yAt(threshold.value)) + 0.5;
    const color = TONE_COLOR[threshold.tone];
    context.save();
    context.strokeStyle = `${color}88`;
    context.lineWidth = 1;
    context.setLineDash([4, 4]);
    context.beginPath();
    context.moveTo(left, y);
    context.lineTo(right, y);
    context.stroke();
    context.setLineDash([]);

    context.fillStyle = color;
    context.textAlign = "right";
    context.textBaseline = "bottom";
    context.fillText(threshold.label, right - 2, Math.max(top + 11, y - 3));
    context.restore();
  }

  // Series fills and lines
  visibleSeries.forEach((item, index) => {
    const ys = sampled[index];
    if (!ys?.length) return;
    if ((item.fill ?? !item.dashed) && history.length > 1) {
      const paint = context.createLinearGradient(0, top, 0, bottom);
      paint.addColorStop(0, `${item.color}2b`);
      paint.addColorStop(1, `${item.color}00`);
      context.beginPath();
      context.moveTo(xAt(history[0].time), bottom);
      history.forEach((point, pointIndex) => context.lineTo(xAt(point.time), yAt(ys[pointIndex])));
      context.lineTo(xAt(history[history.length - 1].time), bottom);
      context.closePath();
      context.fillStyle = paint;
      context.fill();
    }

    context.save();
    context.beginPath();
    history.forEach((point, pointIndex) => {
      const x = xAt(point.time);
      const y = yAt(ys[pointIndex]);
      if (pointIndex === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });
    context.lineWidth = item.dashed ? 1.4 : 1.9;
    context.strokeStyle = item.color;
    context.setLineDash(item.dashed ? [4, 4] : []);
    context.stroke();
    context.restore();
  });

  // Synchronized crosshair
  if (activeIndex >= 0 && activeIndex < history.length) {
    const point = history[activeIndex];
    const x = Math.round(xAt(point.time)) + 0.5;
    context.save();
    context.strokeStyle = isPinned ? "#e9bc81" : "#c9d0cf80";
    context.lineWidth = isPinned ? 1.3 : 1;
    context.setLineDash(isPinned ? [] : [3, 3]);
    context.beginPath();
    context.moveTo(x, top);
    context.lineTo(x, bottom);
    context.stroke();
    context.setLineDash([]);

    visibleSeries.forEach((item, index) => {
      const y = yAt(sampled[index][activeIndex]);
      context.beginPath();
      context.arc(x, y, 3.8, 0, 2 * Math.PI);
      context.fillStyle = "#171e24";
      context.fill();
      context.lineWidth = 2;
      context.strokeStyle = item.color;
      context.stroke();
    });
    context.restore();
  }

  return geo;
}

export function TimeSeriesWidget({
  title,
  metricName,
  unit,
  history,
  series,
  thresholds = [],
  annotations = [],
  summary,
  axis,
  formatValue,
  bounds,
  detailed = false,
  activeTime,
  pinnedTime,
  onHoverTime,
  onPinTime,
  expanded,
  onToggleExpand,
}: TimeSeriesWidgetProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const geometryRef = useRef<PlotGeometry | null>(null);
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);
  const [hoverLocal, setHoverLocal] = useState(false);

  const visibleSeries = useMemo(() => {
    const next = series.filter((item) => !hiddenIds.includes(item.id));
    return next.length ? next : series;
  }, [series, hiddenIds]);

  const sampled = useMemo(
    () => visibleSeries.map((item) => seriesValues(item, history)),
    [visibleSeries, history],
  );

  const allStats = useMemo(
    () => series.map((item) => ({
      item,
      hidden: hiddenIds.includes(item.id),
      stats: computeSeriesStats(seriesValues(item, history)),
    })),
    [series, history, hiddenIds],
  );

  const activeIndex = useMemo(() => {
    if (activeTime === null || !history.length) return -1;
    return findNearestHistoryIndex(history, activeTime);
  }, [activeTime, history]);

  const isPinned = pinnedTime !== null && activeTime === pinnedTime;
  const format = formatValue ?? axis;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const draw = () => {
      geometryRef.current = drawTimeSeries(
        canvas,
        history,
        visibleSeries,
        sampled,
        thresholds,
        annotations,
        axis,
        bounds,
        activeIndex,
        isPinned,
      );
    };
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    draw();
    return () => observer.disconnect();
  }, [history, visibleSeries, sampled, thresholds, annotations, axis, bounds, activeIndex, isPinned, expanded]);

  function timeFromPointer(event: PointerEvent<HTMLCanvasElement>): number | null {
    const canvas = canvasRef.current;
    const geo = geometryRef.current;
    if (!canvas || !geo || !history.length) return null;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const clamped = Math.max(geo.left, Math.min(geo.right, x));
    const ratio = (clamped - geo.left) / Math.max(1, geo.right - geo.left);
    const target = geo.start + ratio * geo.duration;
    const idx = findNearestHistoryIndex(history, target);
    return idx >= 0 ? history[idx].time : null;
  }

  function handlePointerMove(event: PointerEvent<HTMLCanvasElement>) {
    setHoverLocal(true);
    const time = timeFromPointer(event);
    if (time !== null) onHoverTime(time);
  }

  function handlePointerLeave() {
    setHoverLocal(false);
    onHoverTime(null);
  }

  function handleClick(event: PointerEvent<HTMLCanvasElement>) {
    const time = timeFromPointer(event);
    if (time === null) return;
    if (pinnedTime !== null && Math.abs(pinnedTime - time) < 0.5) onPinTime(null);
    else onPinTime(time);
  }

  function toggleSeries(id: string) {
    setHiddenIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (series.length - prev.length <= 1) return prev;
      return [...prev, id];
    });
  }

  const activePoint = activeIndex >= 0 ? history[activeIndex] : null;
  const geo = geometryRef.current;
  let tooltipLeftPct = 50;
  let alignRight = false;
  if (activePoint && geo && canvasRef.current?.clientWidth) {
    const x = geo.left + ((activePoint.time - geo.start) / geo.duration) * (geo.right - geo.left);
    tooltipLeftPct = (x / canvasRef.current.clientWidth) * 100;
    alignRight = tooltipLeftPct > 62;
  }

  const nearbyAnnotation = activePoint
    ? annotations.find((item) => Math.abs(item.time - activePoint.time) <= Math.max(2, (geo?.duration ?? 30) * 0.03))
    : undefined;

  return (
    <section className={`panel cm-chart-panel${expanded ? " is-expanded" : ""}`} aria-label={title}>
      <div className="cm-chart-head">
        <div className="cm-chart-title-wrap">
          <h3>{title}</h3>
          {detailed && metricName && <code className="cm-metric-id">{metricName}</code>}
        </div>
        <div className="cm-chart-head-right">
          <span className="cm-chart-value">{summary}</span>
          <button
            type="button"
            className="cm-ghost-btn"
            aria-label={expanded ? `Collapse ${title}` : `Expand ${title}`}
            title={expanded ? "Restore size" : "Expand full width"}
            aria-pressed={expanded}
            onClick={onToggleExpand}
          >
            {expanded ? "⤡" : "⤢"}
          </button>
        </div>
      </div>

      {history.length ? (
        <div className="cm-canvas-wrap">
          <canvas
            className={`cm-history-chart${expanded ? " is-expanded" : ""}`}
            ref={canvasRef}
            role="img"
            aria-label={`${title} history (${unit}). ${summary}. ${history.length} samples.`}
            onPointerMove={handlePointerMove}
            onPointerLeave={handlePointerLeave}
            onClick={handleClick}
          />
          {activePoint && (hoverLocal || isPinned) && (
            <div
              className={`cm-tooltip${alignRight ? " align-right" : ""}`}
              style={{ left: `${Math.max(8, Math.min(92, tooltipLeftPct))}%` }}
            >
              <div className="cm-tooltip-time">
                <span>{elapsed(activePoint.time)}</span>
                {isPinned && <span className="cm-pin-tag">PINNED</span>}
              </div>
              {visibleSeries.map((item, seriesIndex) => (
                <div className="cm-tooltip-row" key={item.id}>
                  <span><i style={{ backgroundColor: item.color }} />{item.label}</span>
                  <strong>{format(sampled[seriesIndex]?.[activeIndex] ?? item.value(activePoint.metrics))}</strong>
                </div>
              ))}
              {nearbyAnnotation && (
                <div className={`cm-tooltip-event tone-${nearbyAnnotation.tone}`}>
                  <strong>{nearbyAnnotation.label}</strong>
                  <span>{nearbyAnnotation.detail}</span>
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="chart-empty">Awaiting simulation history.</div>
      )}

      {detailed ? (
        <div className="cm-series-table" aria-label="Series statistics">
          <div className="cm-series-head">
            <span>Series</span>
            <span>Curr</span>
            <span>Min</span>
            <span>Avg</span>
            <span>Max</span>
          </div>
          {allStats.map(({ item, hidden, stats }) => (
            <button
              type="button"
              key={item.id}
              className={`cm-series-row${hidden ? " is-muted" : ""}`}
              onClick={() => toggleSeries(item.id)}
              title="Click to toggle series"
            >
              <span className="cm-series-name">
                <i
                  className={item.dashed ? "is-dashed" : undefined}
                  style={{ borderColor: item.color, backgroundColor: item.dashed ? "transparent" : item.color }}
                />
                {item.label}
              </span>
              <span>{stats ? format(stats.current) : "—"}</span>
              <span>{stats ? format(stats.min) : "—"}</span>
              <span>{stats ? format(stats.avg) : "—"}</span>
              <span>{stats ? format(stats.max) : "—"}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="cm-compact-legend" aria-label="Chart series">
          {allStats.map(({ item, hidden, stats }) => (
            <button
              type="button"
              key={item.id}
              className={`cm-legend-item${hidden ? " is-muted" : ""}`}
              onClick={() => toggleSeries(item.id)}
              title="Click to toggle series"
            >
              <i
                className={item.dashed ? "is-dashed" : undefined}
                style={{ borderColor: item.color, backgroundColor: item.dashed ? "transparent" : item.color }}
              />
              <span>{item.label}</span>
              {stats && <strong>{format(stats.current)}</strong>}
            </button>
          ))}
          <span className="cm-legend-unit">{unit}</span>
        </div>
      )}
    </section>
  );
}
