import { useEffect, useState, useSyncExternalStore } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MODES } from "../../../packages/contracts/src/index.ts";
import type { Frame, Mode } from "../../../packages/contracts/src/index.ts";
import { Dashboard } from "./Dashboard.tsx";
import { DiagnosticsDrawer, FactoryDrawer } from "./Drawers.tsx";
import { elapsed, integer, pct, shortUsd } from "./format.ts";
import { OperationsStream } from "./stream.ts";
import { World } from "./World.tsx";
import { startingGraphics } from "./world-scene.ts";

const telemetry = new OperationsStream();
type Page = "world" | "dashboard";
type Drawer = "factory" | "diagnostics";
type TelemetryState = ReturnType<OperationsStream["snapshot"]>;

const modeDescription: Record<Mode, string> = {
  "RULES": "Deterministic recovery · No provider calls",
  "LIVE AI": "Managed Agents and Decisions",
  "REPLAY": "Recorded operations · No new inference",
};

const connectionLabel: Record<TelemetryState["connection"], string> = {
  online: "Telemetry online", connecting: "Connecting", reconnecting: "Reconnecting", offline: "Telemetry offline",
};

function runFinished(frame: Frame | null) {
  return frame?.speed === 0 && /recovery evidence saved|run window ended|replay matched/i.test(frame.message ?? "");
}

function Masthead({ page, setPage, state, openDiagnostics }: {
  page: Page; setPage: (page: Page) => void; state: TelemetryState; openDiagnostics: () => void;
}) {
  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? "world" : event.key === "End" ? "dashboard" : page === "world" ? "dashboard" : "world";
    setPage(next);
    document.getElementById(`${next}-tab`)?.focus();
  }

  return (
    <header className="masthead">
      <div className="masthead-inner">
        <div className="wordmark">
          <span className="brand-symbol" aria-hidden="true"><i /><b /></span>
          <div><strong>ORBIT<span> FOUNDRY</span></strong><small>Lunar infrastructure</small></div>
        </div>
        <div className="primary-tabs" role="tablist" aria-label="Operations workspaces">
          <button type="button" id="world-tab" role="tab" aria-selected={page === "world"} aria-controls="world-panel" tabIndex={page === "world" ? 0 : -1}
            onClick={() => setPage("world")} onKeyDown={navigate}><span className="tab-icon world-icon" aria-hidden="true" />World</button>
          <button type="button" id="dashboard-tab" role="tab" aria-selected={page === "dashboard"} aria-controls="dashboard-panel" tabIndex={page === "dashboard" ? 0 : -1}
            onClick={() => setPage("dashboard")} onKeyDown={navigate}><span className="tab-icon dashboard-icon" aria-hidden="true" />Dashboard</button>
        </div>
        <div className="masthead-status">
          <span className={`connection-status ${state.connection}`} role="status"><i className="status-dot" />{connectionLabel[state.connection]}</span>
          <span className={`mode-badge ${state.frame?.mode === "LIVE AI" ? "live-ai" : ""}`} aria-label="Current execution mode">{state.frame?.mode ?? "MODE PENDING"}</span>
          <button type="button" className="icon-button diagnostic-button" aria-label="Diagnostics" title="Diagnostics" onClick={openDiagnostics}><span className="diagnostic-icon" aria-hidden="true" /></button>
        </div>
      </div>
    </header>
  );
}

function Metric({ name, value, note, ratio }: { name: string; value: ReactNode; note?: ReactNode; ratio?: number }) {
  return (
    <div className="mission-metric">
      <span className="metric-name">{name}</span>
      <strong>{value}</strong>
      <span className="metric-note">{note}</span>
      {ratio !== undefined && <span className="metric-meter" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(1, ratio)) * 100}%` }} /></span>}
    </div>
  );
}

function MissionMetrics({ frame }: { frame: Frame | null }) {
  const metrics = frame?.world.metrics;
  const fulfilled = metrics && metrics.demand > 0 ? metrics.served / metrics.demand : undefined;
  return (
    <section className="mission-metrics" aria-label="Mission telemetry">
      <Metric name="Service delivered" ratio={fulfilled} value={fulfilled === undefined ? "—" : <span className={fulfilled > 0.97 ? "text-good" : "text-warn"}>{pct(fulfilled)}</span>}
        note={metrics ? (metrics.demand > 0 ? "Share of requested compute" : "No service demand") : "Share of requested compute"} />
      <Metric name="Enterprise customers" value={metrics ? integer(metrics.customerCount) : "—"}
        note={metrics ? `${integer(metrics.activeCustomers)} active` : "Contracts"} />
      <Metric name="Compute delivered" value={metrics ? integer(metrics.served) : "—"}
        note={metrics ? `of ${integer(metrics.demand)} requested units` : "Accelerator-equivalent units"} />
      <Metric name="Accrued revenue" value={metrics ? shortUsd(metrics.revenue) : "—"} note="Usage billed · USD" />
      <Metric name="Simulation time" value={frame ? elapsed(frame.world.simTime) : "—"}
        note={frame ? (runFinished(frame) ? "Run complete" : frame.speed === 0 ? (frame.world.tick === 0 ? "Ready to start" : "Paused") : `Running at ${frame.speed}×`) : "Mission clock"} />
    </section>
  );
}

function TimeControls({ state }: { state: TelemetryState }) {
  const [requestedMode, chooseMode] = useState<Mode | null>(null);
  const { frame } = state;
  const current = frame?.mode ?? "RULES";
  const mode = requestedMode ?? current;
  const enabled = Boolean(frame && state.operator && state.connection === "online" && !state.busy);
  const fresh = !frame || (frame.speed === 0 && frame.world.tick === 0 && frame.history.length === 0);
  const settled = runFinished(frame);
  const canStart = enabled && (fresh || settled || mode !== current) && (mode !== "REPLAY" || Boolean(frame?.replayAvailable));
  const canSetSpeed = enabled && !settled && !fresh;

  return (
    <div className="time-controls" aria-label="Simulation controls">
      <div className="segment speed-controls" role="group" aria-label="Simulation speed">
        <button type="button" aria-label="Pause" title="Pause" aria-pressed={frame?.speed === 0}
          disabled={!canSetSpeed} onClick={() => frame && void telemetry.apply({ action: "speed", speed: 0, simulationId: frame.world.simulationId })}>
          <span className="pause-icon" aria-hidden="true" />
        </button>
        {([1, 2] as const).map((speed) => (
          <button type="button" key={speed} aria-label={`${speed}× speed`} aria-pressed={frame?.speed === speed} disabled={!canSetSpeed}
            onClick={() => frame && void telemetry.apply({ action: "speed", speed, simulationId: frame.world.simulationId })}>{speed}×</button>
        ))}
      </div>
      <div className="run-controls">
        <select aria-label="Run mode" className="mode-select" value={mode} disabled={!enabled}
          title={frame && !state.operator ? "Operator access is required" : "Select a mode for the next run"}
          onChange={(event) => chooseMode(event.currentTarget.value as Mode)}>
          {MODES.map((value) => <option value={value} key={value} disabled={value === "REPLAY" && !frame?.replayAvailable}>{value}</option>)}
        </select>
        <button type="button" className="primary-button" disabled={!canStart} onClick={async () => {
          await telemetry.apply({ action: "start", mode });
          if (telemetry.snapshot().frame?.mode === mode && !telemetry.snapshot().controlError) chooseMode(null);
        }}><span className="play-icon" aria-hidden="true" />Start run</button>
      </div>
      <button type="button" className="icon-button reset-button" aria-label="Reset simulation" title="Reset simulation" disabled={!enabled || fresh}
        onClick={() => frame && void telemetry.apply({ action: "reset", simulationId: frame.world.simulationId })}>↺</button>
    </div>
  );
}

function App() {
  const state = useSyncExternalStore(telemetry.subscribe, telemetry.snapshot);
  const [page, setPage] = useState<Page>("world");
  const [drawer, showDrawer] = useState<Drawer | null>(null);
  const [graphics, setGraphics] = useState(startingGraphics);
  const [attempt, setAttempt] = useState(0);
  const retryGraphics = () => setAttempt((value) => value + 1);
  const { frame } = state;

  useEffect(() => {
    telemetry.start();
    return telemetry.stop;
  }, []);

  return (
    <>
      <a href="#workspace" className="skip-link">Skip to operations</a>
      <Masthead page={page} setPage={setPage} state={state} openDiagnostics={() => showDrawer("diagnostics")} />
      <main className="app-main" id="workspace">
        <div className="workspace-heading">
          <div><h1>{page === "world" ? "Surface operations" : "Operations dashboard"}</h1>
            <p>{frame ? modeDescription[frame.mode] : "Awaiting the mission feed"}{frame && !state.operator ? " · Observer access" : ""}</p></div>
          <TimeControls state={state} />
        </div>
        <MissionMetrics frame={frame} />
        {state.detail && <div className="notice notice-error" role="status">
          <span><i className="status-dot" />{frame ? "Showing the last received snapshot. " : "Mission feed unavailable. "}{state.detail}</span>
          <button type="button" className="text-button" onClick={telemetry.start}>Reconnect</button>
        </div>}
        {state.controlError && <p className="notice notice-error" role="alert"><span><i className="status-dot" />{state.controlError}</span></p>}
        {frame?.message && <p className="notice" role="status"><span><i className="status-dot" />{frame.message}</span></p>}
        <World active={page === "world"} frame={frame} stream={telemetry} graphics={graphics} setGraphics={setGraphics} attempt={attempt}
          retryGraphics={retryGraphics} openFactory={() => showDrawer("factory")} />
        <Dashboard active={page === "dashboard"} frame={frame} showDiagnostics={() => showDrawer("diagnostics")} />
      </main>
      {drawer === "factory" && <FactoryDrawer frame={frame} close={() => showDrawer(null)} />}
      {drawer === "diagnostics" && <DiagnosticsDrawer frame={frame} operator={state.operator} connection={state.connection} socketDetail={state.detail}
        graphics={graphics} retryGraphics={retryGraphics} close={() => showDrawer(null)} />}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
