import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { KeyboardEvent } from "react";
import { createRoot } from "react-dom/client";
import { MODES } from "../../../packages/contracts/src/index.ts";
import type { Frame, Mode } from "../../../packages/contracts/src/index.ts";
import { Dashboard } from "./Dashboard.tsx";
import type { DashboardSection } from "./Dashboard.tsx";
import { classifyNotice, runFinished } from "./dashboard/telemetry.ts";
import type { NoticeTone } from "./dashboard/telemetry.ts";
import { DiagnosticsDrawer, FactoryDrawer } from "./Drawers.tsx";
import { elapsed } from "./format.ts";
import { IntroBriefing } from "./IntroBriefing.tsx";
import { shouldShowIntro } from "./intro-state.ts";
import { OperationsStream } from "./stream.ts";
import { World } from "./World.tsx";
import { startingGraphics } from "./world-scene.ts";
import type { Selection } from "./world-scene.ts";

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
  online: "Telemetry online",
  connecting: "Connecting",
  reconnecting: "Reconnecting",
  offline: "Telemetry offline",
};

const noticeSymbol: Record<NoticeTone, string> = {
  success: "✓",
  alert: "!",
  warning: "▲",
  info: "•",
};

function Masthead({
  page,
  setPage,
  state,
  openFactory,
  openDiagnostics,
}: {
  page: Page;
  setPage: (page: Page) => void;
  state: TelemetryState;
  openFactory: () => void;
  openDiagnostics: () => void;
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
          <div><strong>ORBIT<span> FOUNDRY</span></strong><small>Lunar edge &amp; power outpost</small></div>
        </div>
        <div className="primary-tabs" role="tablist" aria-label="Operations workspaces">
          <button
            type="button"
            id="world-tab"
            role="tab"
            aria-selected={page === "world"}
            aria-controls="world-panel"
            tabIndex={page === "world" ? 0 : -1}
            onClick={() => setPage("world")}
            onKeyDown={navigate}
          >
            <span className="tab-icon world-icon" aria-hidden="true" />World
          </button>
          <button
            type="button"
            id="dashboard-tab"
            role="tab"
            aria-selected={page === "dashboard"}
            aria-controls="dashboard-panel"
            tabIndex={page === "dashboard" ? 0 : -1}
            onClick={() => setPage("dashboard")}
            onKeyDown={navigate}
          >
            <span className="tab-icon dashboard-icon" aria-hidden="true" />Dashboard
          </button>
        </div>
        <div className="masthead-status">
          <span className={`connection-status ${state.connection}`} role="status">
            <i className="status-dot" />{connectionLabel[state.connection]}
          </span>
          <span className={`mode-badge ${state.frame?.mode === "LIVE AI" ? "live-ai" : ""}`} aria-label="Current execution mode">
            {state.frame?.mode ?? "MODE PENDING"}
          </span>
          <button
            type="button"
            className="masthead-action-button"
            aria-label="Open Factory"
            title="Software Factory"
            onClick={openFactory}
          >
            <span className="factory-mini-icon" aria-hidden="true"><i /><i /><i /></span>
            <span>Factory</span>
          </button>
          <button
            type="button"
            className="icon-button diagnostic-button"
            aria-label="Diagnostics"
            title="Diagnostics"
            onClick={openDiagnostics}
          >
            <span className="diagnostic-icon" aria-hidden="true" />
          </button>
        </div>
      </div>
    </header>
  );
}

function SemanticNoticeBanner({
  frame,
  canReplay,
  openFactory,
  startReplay,
}: {
  frame: Frame;
  canReplay: boolean;
  openFactory: () => void;
  startReplay: () => void;
}) {
  if (!frame.message) return null;
  const { tone, action } = classifyNotice(frame);
  return (
    <div className={`notice notice-${tone}`} role="status">
      <span className="notice-content">
        <span className="notice-icon" aria-hidden="true">{noticeSymbol[tone]}</span>
        <span>{frame.message}</span>
      </span>
      {action === "factory" && (
        <button type="button" className="notice-action" onClick={openFactory}>Open Factory ↗</button>
      )}
      {action === "replay" && canReplay && (
        <button type="button" className="notice-action" onClick={startReplay}>Run Replay</button>
      )}
    </div>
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
        <button
          type="button"
          aria-label="Pause"
          title="Pause"
          aria-pressed={frame?.speed === 0}
          disabled={!canSetSpeed}
          onClick={() => frame && void telemetry.apply({ action: "speed", speed: 0, simulationId: frame.world.simulationId })}
        >
          <span className="pause-icon" aria-hidden="true" />
        </button>
        {([1, 2] as const).map((speed) => (
          <button
            type="button"
            key={speed}
            aria-label={`${speed}× speed`}
            aria-pressed={frame?.speed === speed}
            disabled={!canSetSpeed}
            onClick={() => frame && void telemetry.apply({ action: "speed", speed, simulationId: frame.world.simulationId })}
          >
            {speed}×
          </button>
        ))}
      </div>
      <div className="run-controls">
        <select
          aria-label="Run mode"
          className="mode-select"
          value={mode}
          disabled={!enabled}
          title={frame && !state.operator ? "Operator access is required" : "Select a mode for the next run"}
          onChange={(event) => chooseMode(event.currentTarget.value as Mode)}
        >
          {MODES.map((value) => (
            <option value={value} key={value} disabled={value === "REPLAY" && !frame?.replayAvailable}>{value}</option>
          ))}
        </select>
        <button
          type="button"
          className="primary-button"
          disabled={!canStart}
          onClick={async () => {
            await telemetry.apply({ action: "start", mode });
            if (telemetry.snapshot().frame?.mode === mode && !telemetry.snapshot().controlError) chooseMode(null);
          }}
        >
          <span className="play-icon" aria-hidden="true" />Start run
        </button>
      </div>
      <button
        type="button"
        className="icon-button reset-button"
        aria-label="Reset simulation"
        title="Reset simulation"
        disabled={!enabled || fresh}
        onClick={() => frame && void telemetry.apply({ action: "reset", simulationId: frame.world.simulationId })}
      >
        ↺
      </button>
    </div>
  );
}

function App() {
  const state = useSyncExternalStore(telemetry.subscribe, telemetry.snapshot);
  const [page, setPage] = useState<Page>("world");
  const [dashboardSection, setDashboardSection] = useState<DashboardSection>("overview");
  const [drawer, showDrawer] = useState<Drawer | null>(null);
  const [showIntro, setShowIntro] = useState(() => shouldShowIntro(window.location.search));
  const [introRun, setIntroRun] = useState(0);
  const [graphics, setGraphics] = useState(startingGraphics);
  const [attempt, setAttempt] = useState(0);
  const [selection, select] = useState<Selection | null>(null);
  const [focusSeq, setFocusSeq] = useState(0);
  const retryGraphics = () => setAttempt((value) => value + 1);
  const completeIntro = useCallback(() => setShowIntro(false), []);
  const replayIntro = useCallback(() => {
    showDrawer(null);
    setIntroRun((value) => value + 1);
    setShowIntro(true);
  }, []);
  const { frame } = state;

  useEffect(() => {
    telemetry.start();
    return telemetry.stop;
  }, []);

  const simulation = frame?.world.simulationId;
  const initialAsset = frame?.world.facilities.find((facility) => facility.kind === "compute")?.id;
  useEffect(() => {
    if (simulation && initialAsset) select({ kind: "facility", id: initialAsset });
  }, [simulation, initialAsset]);

  const inspectInDashboard = useCallback((value: Selection) => {
    select(value);
    setDashboardSection("infrastructure");
    setPage("dashboard");
  }, []);

  const locateInWorld = useCallback((value: Selection) => {
    select(value);
    setPage("world");
    setFocusSeq((n) => n + 1);
  }, []);

  const canReplay = Boolean(frame?.replayAvailable && state.operator && state.connection === "online" && !state.busy);

  const errorAlerts = (state.detail || state.controlError) ? (
    <>
      {state.detail && (
        <div className="notice notice-alert" role="status">
          <span className="notice-content">
            <span className="notice-icon" aria-hidden="true">!</span>
            <span>{frame ? "Showing the last received snapshot. " : "Mission feed unavailable. "}{state.detail}</span>
          </span>
          <button type="button" className="notice-action" onClick={telemetry.start}>Reconnect</button>
        </div>
      )}
      {state.controlError && (
        <p className="notice notice-alert" role="alert">
          <span className="notice-content">
            <span className="notice-icon" aria-hidden="true">!</span>
            <span>{state.controlError}</span>
          </span>
        </p>
      )}
    </>
  ) : null;

  return (
    <>
      <a href="#workspace" className="skip-link">Skip to operations</a>
      <Masthead
        page={page}
        setPage={setPage}
        state={state}
        openFactory={() => showDrawer("factory")}
        openDiagnostics={() => showDrawer("diagnostics")}
      />
      <main className={`app-main ${page === "world" ? "is-world" : "is-dashboard"}`} id="workspace">
        {page === "dashboard" && (
          <div className="dashboard-header">
            <div className="workspace-heading">
              <div>
                <h1>Operations dashboard</h1>
                <p>
                  {frame ? `${modeDescription[frame.mode]} · Earth link 2.6s RTT · ${elapsed(frame.world.simTime)}` : "Awaiting the mission feed"}
                  {frame && !state.operator ? " · Observer access" : ""}
                </p>
              </div>
              <TimeControls state={state} />
            </div>
            {errorAlerts}
            {frame?.message && (
              <SemanticNoticeBanner
                frame={frame}
                canReplay={canReplay}
                openFactory={() => showDrawer("factory")}
                startReplay={() => void telemetry.apply({ action: "start", mode: "REPLAY" })}
              />
            )}
          </div>
        )}

        <World
          active={page === "world"}
          frame={frame}
          stream={telemetry}
          graphics={graphics}
          setGraphics={setGraphics}
          attempt={attempt}
          retryGraphics={retryGraphics}
          selection={selection}
          select={select}
          focusSeq={focusSeq}
          inspectInDashboard={inspectInDashboard}
          controls={<TimeControls state={state} />}
          alertBanner={errorAlerts}
        />

        <Dashboard
          active={page === "dashboard"}
          frame={frame}
          section={dashboardSection}
          setSection={setDashboardSection}
          selection={selection}
          select={select}
          locateInWorld={locateInWorld}
          showDiagnostics={() => showDrawer("diagnostics")}
          openFactory={() => showDrawer("factory")}
        />
      </main>
      {drawer === "factory" && <FactoryDrawer frame={frame} close={() => showDrawer(null)} />}
      {drawer === "diagnostics" && (
        <DiagnosticsDrawer
          frame={frame}
          operator={state.operator}
          connection={state.connection}
          socketDetail={state.detail}
          graphics={graphics}
          retryGraphics={retryGraphics}
          replayIntro={replayIntro}
          close={() => showDrawer(null)}
        />
      )}
      {showIntro && <IntroBriefing key={introRun} onComplete={completeIntro} />}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
