import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { ROBOTS, TICK_SECONDS } from "../../../packages/contracts/src/index.ts";
import type { Facility, Frame, RobotRole, Rover, TraceEntry } from "../../../packages/contracts/src/index.ts";
import { coordinate, elapsed, facilityKind, integer, kw, pct, recoveryTick, roleDuty, roleName, temperature, titleCase } from "./format.ts";
import type { OperationsStream } from "./stream.ts";
import { roverColor } from "./world-models.ts";
import { WorldScene, startingGraphics } from "./world-scene.ts";
import type { GraphicsState, MapLayer, Selection } from "./world-scene.ts";

export const graphicsLabel: Record<GraphicsState["backend"], string> = {
  starting: "Initializing GPU", webgpu: "WebGPU", webgl: "WebGL 2 fallback", lost: "Graphics device lost", error: "Graphics unavailable",
};

const layers: { id: MapLayer; label: string }[] = [
  { id: "surface", label: "Surface" }, { id: "power", label: "Power" }, { id: "heat", label: "Heat" },
];

interface WorldProps {
  active: boolean;
  frame: Frame | null;
  stream: OperationsStream;
  graphics: GraphicsState;
  setGraphics: (state: GraphicsState) => void;
  attempt: number;
  retryGraphics: () => void;
  openFactory: () => void;
}

interface MapProps extends Omit<WorldProps, "openFactory"> {
  selection: Selection | null;
  select: (value: Selection | null) => void;
}

function roleStyle(role: RobotRole) {
  return { "--rover-color": roverColor[role] } as CSSProperties;
}

function Viewport({ active, frame, stream, graphics, setGraphics, attempt, retryGraphics, selection, select }: MapProps) {
  const [layer, setLayer] = useState<MapLayer>("surface");
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<WorldScene | null>(null);
  const selectedMarker = useRef<HTMLSpanElement>(null);
  const incidentMarker = useRef<HTMLSpanElement>(null);
  const roverMarkers = useRef<Partial<Record<RobotRole, HTMLElement>>>({});
  const options = useRef({ active, layer, selection });

  useLayoutEffect(() => {
    options.current = { active, layer, selection };
    scene.current?.setActive(active);
    scene.current?.setSelection(selection);
    scene.current?.setLayer(layer);
  }, [active, layer, selection]);

  useEffect(() => {
    if (!host.current || !selectedMarker.current || !incidentMarker.current) return;
    setGraphics(startingGraphics);
    let world: WorldScene;
    try {
      world = new WorldScene(host.current, {
        asset: selectedMarker.current, incident: incidentMarker.current, rovers: roverMarkers.current,
      }, select, setGraphics);
    } catch (error) {
      setGraphics({ ...startingGraphics, backend: "error", detail: error instanceof Error ? error.message : "Unable to initialize the graphics device." });
      return;
    }
    scene.current = world;
    world.setActive(options.current.active);
    world.setLayer(options.current.layer);
    world.setSelection(options.current.selection);
    const unsubscribe = stream.listenToFrames((next) => world.update(next));
    return () => {
      unsubscribe();
      world.dispose();
      scene.current = null;
    };
  }, [attempt, select, setGraphics, stream]);

  const snapshot = frame?.world;
  const facility = snapshot?.facilities.find((asset) => selection?.kind === "facility" && asset.id === selection.id);
  const incident = snapshot?.incident && snapshot.incident.status !== "recovered" ? snapshot.incident : null;
  const incidentAsset = snapshot?.facilities.find((asset) => asset.id === incident?.targetId);
  const ready = graphics.backend === "webgpu" || graphics.backend === "webgl";
  const warning = graphics.backend === "webgl" || graphics.backend === "lost" || graphics.backend === "error";

  return (
    <section className="map-panel" aria-labelledby="map-heading">
      <div className="map-heading">
        <div className="map-title">
          <span className="section-mark" aria-hidden="true" />
          <div>
            <h2 id="map-heading">Lunar surface</h2>
            <span className="technical map-coordinate">{snapshot ? `${snapshot.gridSize} × ${snapshot.gridSize} grid · ${snapshot.cellMeters} m per cell` : "Awaiting world data"}</span>
          </div>
        </div>
        <div className="segment map-layers" role="group" aria-label="Map overlay">
          {layers.map(({ id, label }) => (
            <button key={id} type="button" aria-pressed={layer === id} disabled={!ready || !snapshot} onClick={() => setLayer(id)}>
              <span className={`layer-mark ${id}`} aria-hidden="true" />{label}
            </button>
          ))}
        </div>
      </div>
      <div className="viewport">
        <div className="world-host" ref={host} tabIndex={0} role="region" aria-label="Orthographic lunar map. Use the arrow keys to pan. Select assets from the inspector." />
        <div className="map-markers" aria-hidden="true">
          <span className="map-pin asset-pin" ref={selectedMarker} hidden>{facility?.id ?? (selection?.kind === "rover" ? roleName[selection.id] : "")}</span>
          <span className="map-pin incident-pin" ref={incidentMarker} hidden><b>!</b> {incidentAsset?.id ?? incident?.targetId}</span>
          {ROBOTS.map((role) => (
            <span key={role} className="map-pin rover-pin" style={roleStyle(role)} hidden ref={(node) => {
              if (node) roverMarkers.current[role] = node;
              else delete roverMarkers.current[role];
            }}>{role.slice(0, 1)}</span>
          ))}
        </div>
        <div className="map-corner" aria-hidden="true"><span /><span /><span /><span /></div>
        {ready && snapshot && (
          <div className="map-controls" role="group" aria-label="Map camera">
            <div className="control-stack">
              <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => scene.current?.zoomBy(1.24)}>+</button>
              <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => scene.current?.zoomBy(1 / 1.24)}>−</button>
            </div>
            <div className="control-stack">
              <button type="button" aria-label="Rotate right 90 degrees" title="Rotate right 90°" onClick={() => scene.current?.rotate(1)}>↻</button>
              <button type="button" aria-label="Show whole map" title="Show whole map" onClick={() => scene.current?.overview()}><span className="fit-icon" aria-hidden="true" /></button>
            </div>
          </div>
        )}
        {(!ready || !snapshot) && (
          <div className="map-empty" role="status">
            <div className="empty-orbit" aria-hidden="true" />
            <b>{!ready ? graphicsLabel[graphics.backend] : "Waiting for telemetry"}</b>
            <p>{graphics.detail ?? (snapshot ? "Preparing the orthographic surface view." : "The lunar map appears when mission control provides a world snapshot.")}</p>
            {warning && <button type="button" className="secondary-button" onClick={retryGraphics}>Retry graphics</button>}
          </div>
        )}
        {graphics.backend === "webgl" && (
          <div className="map-notification" role="status"><span>WebGL 2 fallback</span><button type="button" onClick={retryGraphics}>Retry WebGPU</button></div>
        )}
        {ready && snapshot && <span className="map-projection technical">Orthographic <i /> 35.3° elevation</span>}
      </div>
      <div className="map-footer">
        <div className="map-legend" aria-label="Map legend">
          <span><i className="legend-line road" />Road</span>
          {snapshot?.rovers.some((rover) => rover.station) && <span><i className="legend-station" />Rover station</span>}
          {layer === "power" && <span><i className="legend-line power" />Power route</span>}
          {layer === "heat" && <span><i className="legend-line cooling" />Cooling loop</span>}
          {layer === "heat" && <span><i className="legend-line heat" />Thermal level</span>}
          <span><i className="legend-diamond" />Abnormal status</span>
        </div>
        <span className="map-input-help">Drag to pan · Scroll to zoom</span>
        <div className={`graphics-indicator ${ready && graphics.backend === "webgpu" ? "good" : warning ? "warn" : ""}`}>
          <i className="status-dot" /> {graphicsLabel[graphics.backend]}{graphics.fps !== null ? ` · ${graphics.fps} FPS` : ""}
        </div>
      </div>
    </section>
  );
}

export function Readouts({ rows }: { rows: [label: string, value: ReactNode][] }) {
  return (
    <dl className="readouts">
      {rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  );
}

function EquipmentDetail({ asset, frame }: { asset: Facility; frame: Frame }) {
  const tasks = frame.world.rovers.filter((rover) => rover.targetId === asset.id);
  const routes = frame.world.network.filter((edge) => edge.kind === "power" && (edge.from === asset.id || edge.to === asset.id));
  const activeRoutes = routes.filter((edge) => edge.active).length;
  return (
    <>
      <div className="inspector-title"><strong>{asset.label}</strong><span className="technical">{asset.id}</span></div>
      <Readouts rows={[
        ["Class", facilityKind[asset.kind]],
        ["Status", <span className={asset.health < 0.98 || /throttled|warning|isolated|offline|shutdown/i.test(asset.status) ? "text-alert" : undefined}>{titleCase(asset.status)}</span>],
        ["Health", pct(asset.health)],
        ["Temperature", asset.kelvin === null ? "Unavailable" : temperature(asset.kelvin)],
        ["Power", kw(asset.watts)],
        ["Power links", routes.length ? `${activeRoutes} / ${routes.length} active` : "None"],
        ["Crew en route / on site", tasks.length ? tasks.map((rover) => roleName[rover.role]).join(", ") : "None"],
      ]} />
    </>
  );
}

function RoverDetail({ rover, frame }: { rover: Rover; frame: Frame }) {
  const target = frame.world.facilities.find((asset) => asset.id === rover.targetId);
  const plan = frame.plan;
  const step = plan?.plan.steps.find((item) => {
    if (item.role !== rover.role) return false;
    const status = plan.steps[item.id];
    return rover.taskId ? status === "running" && item.targetId === rover.targetId : status === "pending" || status === "blocked";
  });
  const waiting = step?.dependsOn.filter((id) => plan?.steps[id] !== "completed");
  const working = rover.state === "working";
  const returning = rover.state === "returning to station";
  const moving = rover.state === "moving" || returning;
  const stationPosition = rover.station ? `${coordinate(rover.station.x)}, ${coordinate(rover.station.z)}` : null;
  return (
    <>
      <div className="inspector-title"><strong>{roleName[rover.role]}</strong><span className="technical">{roleDuty[rover.role]}</span></div>
      <Readouts rows={[
        ["Status", titleCase(rover.state)], ["Battery", pct(rover.battery)], ["Payload", `${integer(rover.cargo)} parts`],
        ["Grid position", `${coordinate(rover.x)}, ${coordinate(rover.z)}`],
        ...(stationPosition ? [["Role station", stationPosition] satisfies [string, ReactNode]] : []),
        ["Destination", returning && stationPosition ? "Role station" : target?.label ?? rover.targetId ?? "None"],
        [moving ? "Current cell transit" : "Work progress", working || moving ? pct(rover.progress) : "Idle"],
        ["Task", step ? `${step.id} · ${titleCase(step.op)}` : rover.taskId ?? "None"],
        ["Waiting on", waiting?.length ? waiting.join(", ") : "None"],
      ]} />
    </>
  );
}

function AssetInspector({ frame, selection, select }: Pick<MapProps, "frame" | "selection" | "select">) {
  const world = frame?.world;
  const facility = world?.facilities.find((asset) => selection?.kind === "facility" && asset.id === selection.id);
  const rover = world?.rovers.find((asset) => selection?.kind === "rover" && asset.role === selection.id);
  const value = facility ? `facility:${facility.id}` : rover ? `rover:${rover.role}` : "";
  return (
    <section className="panel asset-inspector" aria-labelledby="inspector-heading">
      <div className="panel-heading">
        <h2 id="inspector-heading">Asset inspector</h2>
        <span className="technical">{facility ? `X ${facility.x} / Z ${facility.z}` : rover ? `X ${coordinate(rover.x)} / Z ${coordinate(rover.z)}` : "Grid assets"}</span>
      </div>
      <select className="asset-picker" aria-label="Inspect asset" value={value} disabled={!world} onChange={(event) => {
        const next = event.target.value;
        if (next.startsWith("facility:")) select({ kind: "facility", id: next.slice(9) });
        else if (next.startsWith("rover:")) select({ kind: "rover", id: next.slice(6) as RobotRole });
        else select(null);
      }}>
        <option value="">Select a facility or rover</option>
        <optgroup label="Facilities">{world?.facilities.map((asset) => <option value={`facility:${asset.id}`} key={asset.id}>{asset.label}</option>)}</optgroup>
        <optgroup label="Rovers">{world?.rovers.map((asset) => <option value={`rover:${asset.role}`} key={asset.role}>{roleName[asset.role]}</option>)}</optgroup>
      </select>
      {facility && frame ? <EquipmentDetail asset={facility} frame={frame} /> :
        rover && frame ? <RoverDetail rover={rover} frame={frame} /> :
          <p className="empty-copy">{world ? "Select an asset to view power, temperature, condition or rover work." : "Asset telemetry is pending."}</p>}
    </section>
  );
}

function Fleet({ frame, selection, select }: Pick<MapProps, "frame" | "selection" | "select">) {
  return (
    <section className="panel fleet-panel" aria-labelledby="fleet-heading">
      <div className="panel-heading"><h2 id="fleet-heading">Rover fleet</h2><span className="technical">{frame ? `${frame.world.rovers.length} on grid` : "Awaiting link"}</span></div>
      {frame ? <div className="rover-list">
        {frame.world.rovers.map((rover) => (
          <button className="rover-entry" style={roleStyle(rover.role)} key={rover.role} type="button"
            aria-pressed={selection?.kind === "rover" && selection.id === rover.role}
            onClick={() => select({ kind: "rover", id: rover.role })}>
            <span className="rover-icon" aria-hidden="true">{rover.role[0]}</span>
            <span className="rover-name"><strong>{roleName[rover.role]}</strong><small>{roleDuty[rover.role]}</small></span>
            <span className="rover-status">
              <span>{titleCase(rover.state)}{rover.state === "working" ? ` · ${pct(rover.progress)}` : ""}</span>
              <span className="battery-track" title={`Battery ${pct(rover.battery)}`}><i style={{ width: `${Math.max(0, Math.min(rover.battery * 100, 100))}%` }} /></span>
            </span>
          </button>
        ))}
      </div> : <p className="empty-copy">Rover positions are pending.</p>}
    </section>
  );
}

export function TraceLog({ entries, limit = 8 }: { entries: TraceEntry[]; limit?: number }) {
  if (!entries.length) return <p className="empty-copy">Activity will appear as the simulation reports events.</p>;
  return (
    <ol className="trace-log">
      {entries.slice(-limit).reverse().map((entry) => (
        <li key={entry.id}>
          <time className="technical">{elapsed(entry.tick * TICK_SECONDS)}</time>
          <span className={`trace-mark ${entry.kind}`} aria-hidden="true" />
          <span className="trace-body"><strong>{entry.label}</strong><span>{entry.detail}</span></span>
          <span className="trace-source technical">{entry.role ? roleName[entry.role] : entry.kind}</span>
        </li>
      ))}
    </ol>
  );
}

function RecoveryPanel({ frame, openFactory, select }: Pick<WorldProps, "frame" | "openFactory"> & Pick<MapProps, "select">) {
  const incident = frame?.world.incident;
  const asset = frame?.world.facilities.find((facility) => facility.id === incident?.targetId);
  const working = Boolean(incident && incident.status !== "recovered");
  const protectedLoad = frame?.world.metrics.protectedLoad;
  const process = frame?.roles.filter((role) => role.role === "PLANNER" || role.role === "REVIEWER") ?? [];
  const recovered = frame ? recoveryTick(frame) : null;
  return (
    <section className={`panel recovery-panel${working ? " has-incident" : ""}`} aria-labelledby="recovery-heading">
      <div className="panel-heading"><h2 id="recovery-heading">Recovery operations</h2><span className={`status-text ${working ? "alert" : ""}`}><i className="status-dot" />{working ? "Incident active" : incident ? "Recovered" : frame ? "Monitoring" : "Standby"}</span></div>
      <div className="recovery-summary">
        <div className={`incident-symbol ${working ? "alert" : ""}`} aria-hidden="true">{working ? "!" : "↟"}</div>
        <div>
          <strong>{asset?.label ?? (incident ? incident.targetId : "Infrastructure status")}</strong>
          <span>{recovered !== null ? `Recovered at ${elapsed(recovered * TICK_SECONDS)}` :
            incident ? `Detected at ${elapsed(incident.detectedTick * TICK_SECONDS)}` : frame ? "No active incident" : "Waiting for world data"}</span>
        </div>
        {asset && <button type="button" className="text-button" onClick={() => select({ kind: "facility", id: asset.id })}>Locate ↗</button>}
      </div>
      <div className="critical-load">
        <span>Protected habitat load</span>
        <span className={protectedLoad === true ? "text-good" : protectedLoad === false ? "text-alert" : undefined}>{protectedLoad === true ? "Supplied" : protectedLoad === false ? "Unserved" : "Unavailable"}</span>
      </div>
      {Boolean(frame?.world.queuedIncidents) && <div className="critical-load"><span>Queued incidents</span><span>{frame?.world.queuedIncidents}</span></div>}
      {process.length > 0 && <div className="role-strip">{process.map((role) => <span key={role.role}><strong>{roleName[role.role]}</strong><small>{titleCase(role.status)}</small></span>)}</div>}
      <button type="button" className="factory-button" aria-label="Open Factory" onClick={openFactory}>
        <span className="factory-icon" aria-hidden="true"><i /><i /><i /></span>
        <span><strong>Open Factory</strong><small>{frame?.plan ? `Runbook v${frame.plan.plan.version} · ${titleCase(frame.plan.phase.toLowerCase())}` : "Runbooks, tests and approvals"}</small></span>
        <span className="factory-arrow" aria-hidden="true">↗</span>
      </button>
    </section>
  );
}

export function World(props: WorldProps) {
  const { active, frame, openFactory } = props;
  const [selection, select] = useState<Selection | null>(null);
  const simulation = frame?.world.simulationId;
  const initialAsset = frame?.world.facilities.find((facility) => facility.kind === "compute")?.id;

  useEffect(() => {
    if (simulation && initialAsset) select({ kind: "facility", id: initialAsset });
  }, [simulation, initialAsset]);

  return (
    <section role="tabpanel" id="world-panel" aria-labelledby="world-tab" hidden={!active}>
      <div className="world-layout">
        <div className="world-primary">
          <Viewport {...props} selection={selection} select={select} />
          <section className="panel activity-panel" aria-labelledby="activity-heading">
            <div className="panel-heading"><h2 id="activity-heading">Mission activity</h2><span className="technical">Simulation time</span></div>
            <TraceLog entries={frame?.trace ?? []} limit={6} />
          </section>
        </div>
        <aside className="world-sidebar" aria-label="Field operations">
          <RecoveryPanel frame={frame} openFactory={openFactory} select={select} />
          <Fleet frame={frame} selection={selection} select={select} />
          <AssetInspector frame={frame} selection={selection} select={select} />
        </aside>
      </div>
    </section>
  );
}
