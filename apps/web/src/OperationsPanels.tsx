import type { CSSProperties, ReactNode } from "react";
import { HOPPERS, TICK_SECONDS, robotRoleOf } from "../../../packages/contracts/src/index.ts";
import type { Facility, Frame, RobotRole, Rover, RoverId, TraceEntry } from "../../../packages/contracts/src/index.ts";
import { coordinate, elapsed, facilityKind, integer, kw, pct, recoveryTick, roleDuty, roleName, temperature, titleCase } from "./format.ts";
import { roverColor } from "./world-models.ts";
import type { Selection } from "./world-scene.ts";

export function roleStyle(role: RobotRole | RoverId) {
  return { "--rover-color": roverColor[robotRoleOf(role)] } as CSSProperties;
}

export function roverStep(rover: Rover, frame: Frame | null | undefined) {
  const plan = frame?.plan;
  return plan?.plan.steps.find((item) => {
    if (item.role !== rover.role) return false;
    const status = plan.steps[item.id];
    return rover.taskId ? status === "running" && item.targetId === rover.targetId : status === "pending" || status === "blocked";
  });
}

const workVerb: Record<string, string> = {
  inspect: "Inspecting",
  repair: "Fixing",
  isolate: "Isolating",
  reroute: "Rerouting",
  pickup: "Loading parts",
  deliver: "Unloading",
  test_power: "Testing power",
  resume_service: "Restarting",
};

const roleVerb: Record<RobotRole, string> = {
  GRID: "Isolating",
  THERMAL: "Fixing",
  CARGO: "Loading parts",
  INSPECTOR: "Inspecting",
};

export type Bubble = { text: string; tone: "work" | "travel" | "wait" | "alert" };

const waitText: Record<string, string> = {
  "awaiting part": "Waiting for parts", "waiting for site lease": "Waiting for site access", "waiting for route": "Road closed · waiting",
};

export function roverBubble(rover: Rover | undefined, frame: Frame | null | undefined, facilities: Facility[] | undefined): Bubble | null {
  if (!rover) return null;
  if (rover.state === "working") {
    const op = roverStep(rover, frame)?.op;
    return { text: (op && workVerb[op]) || roleVerb[rover.role], tone: "work" };
  }
  if (rover.state === "moving" || rover.state === "assigned") {
    if (!rover.taskId) return null;
    const target = facilities?.find((asset) => asset.id === rover.targetId)?.label;
    const verb = HOPPERS.has(rover.role) ? "Hopping to" : "Heading to";
    return { text: target ? `${verb} ${target}` : "On the way", tone: "travel" };
  }
  if (waitText[rover.state]) return { text: waitText[rover.state], tone: "wait" };
  if (rover.state === "blocked") return { text: "Blocked", tone: "alert" };
  return null;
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
        ["Crew en route / on site", tasks.length ? tasks.map((rover) => roleName[rover.id]).join(", ") : "None"],
      ]} />
    </>
  );
}

function RoverDetail({ rover, frame }: { rover: Rover; frame: Frame }) {
  const target = frame.world.facilities.find((asset) => asset.id === rover.targetId);
  const plan = frame.plan;
  const step = roverStep(rover, frame);
  const waiting = step?.dependsOn.filter((id) => plan?.steps[id] !== "completed");
  const working = rover.state === "working";
  const returning = rover.state === "returning to station";
  const moving = rover.state === "moving" || returning;
  const stationPosition = rover.station ? `${coordinate(rover.station.x)}, ${coordinate(rover.station.z)}` : null;
  const agent = frame.roles.find((entry) => entry.role === rover.id);
  return (
    <>
      <div className="inspector-title"><strong>{roleName[rover.id]}</strong><span className="technical">{roleDuty[rover.id]}</span></div>
      <Readouts rows={[
        ["Status", titleCase(rover.state)],
        ["Agent API", agent?.session ? `${titleCase(agent.status)} · ${agent.session}` : agent ? titleCase(agent.status) : "Unavailable"],
        ["Battery", pct(rover.battery)],
        ["Payload", `${integer(rover.cargo)} parts`],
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

export function AssetInspectorPanel({
  frame,
  selection,
  select,
  locateInWorld,
}: {
  frame: Frame | null;
  selection: Selection | null;
  select: (value: Selection | null) => void;
  locateInWorld?: (value: Selection) => void;
}) {
  const world = frame?.world;
  const facility = world?.facilities.find((asset) => selection?.kind === "facility" && asset.id === selection.id);
  const rover = world?.rovers.find((asset) => selection?.kind === "rover" && asset.id === selection.id);
  const value = facility ? `facility:${facility.id}` : rover ? `rover:${rover.id}` : "";
  const activeSelection: Selection | null = facility
    ? { kind: "facility", id: facility.id }
    : rover
      ? { kind: "rover", id: rover.id }
      : null;

  return (
    <section className="panel asset-inspector" aria-labelledby="inspector-heading">
      <div className="panel-heading">
        <h3 id="inspector-heading">Asset inspector</h3>
        <div className="panel-heading-meta">
          <span className="technical">{facility ? `X ${facility.x} / Z ${facility.z}` : rover ? `X ${coordinate(rover.x)} / Z ${coordinate(rover.z)}` : "Grid assets"}</span>
          {activeSelection && locateInWorld && (
            <button type="button" className="text-button" onClick={() => locateInWorld(activeSelection)}>Locate ↗</button>
          )}
        </div>
      </div>
      <select className="asset-picker" aria-label="Inspect asset" value={value} disabled={!world} onChange={(event) => {
        const next = event.target.value;
        if (next.startsWith("facility:")) select({ kind: "facility", id: next.slice(9) });
        else if (next.startsWith("rover:")) select({ kind: "rover", id: next.slice(6) as RoverId });
        else select(null);
      }}>
        <option value="">Select a facility or rover</option>
        <optgroup label="Facilities">{world?.facilities.map((asset) => <option value={`facility:${asset.id}`} key={asset.id}>{asset.label}</option>)}</optgroup>
        <optgroup label="Rovers">{world?.rovers.map((asset) => <option value={`rover:${asset.id}`} key={asset.id}>{roleName[asset.id]}</option>)}</optgroup>
      </select>
      {facility && frame ? <EquipmentDetail asset={facility} frame={frame} /> :
        rover && frame ? <RoverDetail rover={rover} frame={frame} /> :
          <p className="empty-copy">{world ? "Select a facility or rover to inspect power, temperature, condition, or active tasks." : "Asset telemetry is pending."}</p>}
    </section>
  );
}

export function RoverFleetCard({
  frame,
  selection,
  select,
  onInspectRover,
}: {
  frame: Frame | null;
  selection: Selection | null;
  select: (value: Selection | null) => void;
  onInspectRover?: (id: RoverId) => void;
}) {
  return (
    <section className="panel fleet-panel" aria-labelledby="fleet-heading">
      <div className="panel-heading">
        <h3 id="fleet-heading">Rover fleet</h3>
        <span className="technical">{frame ? `${frame.world.rovers.length} on grid` : "Awaiting link"}</span>
      </div>
      {frame ? <div className="rover-list">
        {frame.world.rovers.map((rover) => (
          <button
            className="rover-entry"
            style={roleStyle(rover.id)}
            key={rover.id}
            type="button"
            aria-pressed={selection?.kind === "rover" && selection.id === rover.id}
            onClick={() => {
              select({ kind: "rover", id: rover.id });
              onInspectRover?.(rover.id);
            }}
          >
            <span className="rover-icon" aria-hidden="true">{rover.role[0]}</span>
            <span className="rover-name"><strong>{roleName[rover.id]}</strong><small>{roleDuty[rover.id]}</small></span>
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

export function TraceLog({ entries, limit = 8, label }: { entries: TraceEntry[]; limit?: number; label?: string }) {
  if (!entries.length) return <p className="empty-copy">Activity will appear as the simulation reports events.</p>;
  return (
    <ol className="trace-log" aria-label={label} tabIndex={label ? 0 : undefined}>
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

export function RecoveryOperationsCard({
  frame,
  openFactory,
  locateInWorld,
}: {
  frame: Frame | null;
  openFactory: () => void;
  locateInWorld: (value: Selection) => void;
}) {
  const incident = frame?.world.incident;
  const asset = frame?.world.facilities.find((facility) => facility.id === incident?.targetId);
  const working = Boolean(incident && incident.status !== "recovered");
  const protectedLoad = frame?.world.metrics.protectedLoad;
  const process = frame?.roles.filter((role) => role.role === "PLANNER" || role.role === "REVIEWER") ?? [];
  const recovered = frame ? recoveryTick(frame) : null;
  return (
    <section className={`panel recovery-panel${working ? " has-incident" : ""}`} aria-labelledby="recovery-heading">
      <div className="panel-heading">
        <h3 id="recovery-heading">Recovery operations</h3>
        <span className={`status-text ${working ? "alert" : ""}`}><i className="status-dot" />{working ? "Incident active" : incident ? "Recovered" : frame ? "Monitoring" : "Standby"}</span>
      </div>
      <div className="recovery-summary">
        <div className={`incident-symbol ${working ? "alert" : ""}`} aria-hidden="true">{working ? "!" : "↟"}</div>
        <div>
          <strong>{asset?.label ?? (incident ? incident.targetId : "Infrastructure status")}</strong>
          <span>{recovered !== null ? `Recovered at ${elapsed(recovered * TICK_SECONDS)}` :
            incident ? `Detected at ${elapsed(incident.detectedTick * TICK_SECONDS)}` : frame ? "No active incident" : "Waiting for world data"}</span>
        </div>
        {asset && <button type="button" className="text-button" onClick={() => locateInWorld({ kind: "facility", id: asset.id })}>Locate in World ↗</button>}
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
