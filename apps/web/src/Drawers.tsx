import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { ROLES, TICK_SECONDS } from "../../../packages/contracts/src/index.ts";
import type { Frame, PlanArtifact, RecoveryStep, StepStatus, TestReport } from "../../../packages/contracts/src/index.ts";
import { available, elapsed, integer, one, pct, roleDuty, roleName, titleCase, usd } from "./format.ts";
import { AiReadouts } from "./Dashboard.tsx";
import { graphicsLabel, Readouts, TraceLog } from "./World.tsx";
import type { GraphicsState } from "./world-scene.ts";

function Drawer({ name, description, close, children, factory = false }: {
  name: string;
  description: string;
  close: () => void;
  children: ReactNode;
  factory?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement;
    dialog?.showModal();
    return () => {
      if (dialog?.open) dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);

  return (
    <dialog className={factory ? "drawer factory-drawer" : "drawer"} ref={ref} aria-labelledby="drawer-title"
      onCancel={(event) => { event.preventDefault(); close(); }} onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div className="drawer-shell">
        <header className="drawer-heading">
          <div><h2 id="drawer-title">{name}</h2><p>{description}</p></div>
          <button className="icon-button" type="button" aria-label={`Close ${name}`} onClick={close}>×</button>
        </header>
        <div className={factory ? "drawer-scroll factory-layout" : "drawer-scroll"}>{children}</div>
      </div>
    </dialog>
  );
}

function DrawerSection({ title, children, label }: { title: string; children: ReactNode; label?: string }) {
  return (
    <section className="drawer-section">
      <div className="panel-heading"><h3>{title}</h3>{label && <span className="technical">{label}</span>}</div>
      {children}
    </section>
  );
}

const stepColors: Record<StepStatus, string> = {
  pending: "", ready: "warn", claimed: "warn", running: "warn", completed: "good", blocked: "alert", failed: "alert",
};
const issuePhases: PlanArtifact["phase"][] = ["REVISION_REQUIRED", "STALE", "SAFE_HOLD", "FAILED"];

function StepRow({ step, artifact }: { step: RecoveryStep; artifact: PlanArtifact }) {
  const status = artifact.steps[step.id] ?? "pending";
  return (
    <li className="runbook-step">
      <span className={`step-indicator ${stepColors[status]}`} aria-hidden="true" />
      <div>
        <div className="step-title"><strong>{titleCase(step.op)}</strong><code>{step.id}</code></div>
        <p>{roleName[step.role]} · <code>{step.targetId}</code></p>
        {step.dependsOn.length > 0 && <p>Depends on {step.dependsOn.map((id) => <code key={id} className={artifact.steps[id] === "completed" ? "text-good" : undefined}>{id}</code>)}</p>}
      </div>
      <span className={`status-text ${stepColors[status]}`}>{titleCase(status)}</span>
    </li>
  );
}

function Differences({ artifact, versions }: { artifact: PlanArtifact; versions: Frame["previousPlans"] }) {
  const previous = versions.filter((entry) => entry.version < artifact.plan.version).reduce<Frame["previousPlans"][number] | undefined>(
    (latest, entry) => !latest || entry.version > latest.version ? entry : latest, undefined,
  );
  if (!previous) return <p className="empty-copy">No earlier runbook version.</p>;
  const old = new Map(previous.steps.map((step) => [step.id, step]));
  const next = new Map(artifact.plan.steps.map((step) => [step.id, step]));
  const added = artifact.plan.steps.filter((step) => !old.has(step.id));
  const changed = artifact.plan.steps.filter((step) => old.has(step.id) && JSON.stringify(step) !== JSON.stringify(old.get(step.id)));
  const removed = previous.steps.filter((step) => !next.has(step.id));
  return (
    <>
      <div className="factory-list" role="region" aria-label="Version difference readouts" tabIndex={0}>
        <Readouts rows={[
          ["Versions", `v${previous.version} → v${artifact.plan.version}`],
          ["Added", added.map((step) => step.id).join(", ") || "None"],
          ["Changed", changed.map((step) => step.id).join(", ") || "None"],
          ["Removed", removed.map((step) => step.id).join(", ") || "None"],
          ["Earlier outcome", titleCase(previous.phase.toLowerCase())],
        ]} />
        {previous.reason && <p className="formula">{previous.reason}</p>}
      </div>
      <details className="artifact-details"><summary>Previous version hashes and steps</summary>
        <ul className="factory-artifacts factory-list" aria-label="Previous versions" tabIndex={0}>
          {versions.map((entry) => <li className="historical-version" key={entry.hash}>
            <strong>v{entry.version} · {titleCase(entry.phase.toLowerCase())}</strong><code>{entry.hash}</code>
            <pre>{JSON.stringify(entry.steps, null, 2)}</pre>
          </li>)}
        </ul>
      </details>
    </>
  );
}

function TestDetails({ report, reportHash }: { report: TestReport | null; reportHash: string | null }) {
  if (!report) return <p className="empty-copy">No test report for this runbook version.</p>;
  return (
    <>
      <Readouts rows={[
        ["Test gate", <span className={report.passed ? "text-good" : "text-alert"}>{report.passed ? "Passed" : "Failed"}</span>],
        ["Report hash", reportHash ? <code>{reportHash}</code> : "Unavailable"],
        ["Snapshot hash", <code>{report.snapshotHash}</code>], ["Tested runbook", <code>{report.planHash}</code>],
        ["Engine version", <code>{report.engineVersion}</code>],
      ]} />
      <ul className="factory-artifacts factory-list" aria-label="Test scenarios" tabIndex={0}>
        {report.scenarios.map((scenario) => (
          <li key={scenario.name}>
            <details className="artifact-details test-detail">
              <summary><span>{scenario.name}</span><span className={scenario.safe ? "text-good" : "text-alert"}>{scenario.safe ? "Safe" : "Unsafe"}</span></summary>
              <Readouts rows={[
                ["Recovery target", scenario.recovered ? "Met" : "Unmet"],
                ["Simulated duration", `${one(scenario.simSeconds)} s`], ["Parts cost", usd(scenario.costUsd)],
              ]} />
              {scenario.assertions.length > 0 && <ul className="observation-list">{scenario.assertions.map((assertion, index) => <li key={index}>{assertion}</li>)}</ul>}
            </details>
          </li>
        ))}
      </ul>
    </>
  );
}

function Runbook({ artifact }: { artifact: PlanArtifact }) {
  const { plan, hash } = artifact;
  const problem = issuePhases.includes(artifact.phase);
  return (
    <DrawerSection title={`Runbook v${plan.version}`} label={`Tick ${plan.basedOnTick}`}>
      <div className={`runbook-phase ${problem ? "alert" : artifact.phase === "RECOVERED" ? "good" : "warn"}`}><i className="status-dot" />{titleCase(artifact.phase.toLowerCase())}</div>
      <Readouts rows={[
        ["Author", artifact.author], ["Plan hash", <code>{hash}</code>], ["Incident", <code>{plan.incidentId}</code>],
        ["Recovery target", `${pct(plan.goal.serviceFraction)} of ${integer(plan.goal.baselineDemand)} units for ${one(plan.goal.stableForSeconds)} s`],
        ["Parts budget", usd(plan.limits.maxPartsCostUsd)],
        ["Simulation deadline", elapsed(plan.limits.expiresAtSimTime)],
      ]} />
      <ul className="factory-artifacts factory-list" aria-label="Runbook artifacts" tabIndex={0}>
        {artifact.reason && <li><p className={problem ? "formula text-alert" : "formula"}>{artifact.reason}</p></li>}
        <li><details className="artifact-details"><summary>Full runbook JSON</summary><pre>{JSON.stringify(plan, null, 2)}</pre></details></li>
      </ul>
    </DrawerSection>
  );
}

function IndependentReview({ artifact }: { artifact: PlanArtifact }) {
  const { approval } = artifact;
  const problem = issuePhases.includes(artifact.phase);
  return (
    <DrawerSection title="Independent review">
      {approval ? <>
        <Readouts rows={[
          ["Reviewer", approval.reviewer], ["Author", approval.author], ["Approved at", approval.approvedAt],
          ["Plan hash", <code>{approval.planHash}</code>], ["Report hash", <code>{approval.reportHash}</code>],
        ]} />
        <ul className="factory-artifacts factory-list" aria-label="Review rationale" tabIndex={0}>
          <li><blockquote className="review-reason">{approval.reason}</blockquote></li>
        </ul>
      </> : problem && artifact.reason ? (
        <ul className="factory-artifacts factory-list" aria-label="Runbook issue" tabIndex={0}>
          <li><p className="empty-copy">{artifact.reason}</p></li>
        </ul>
      ) : <p className="empty-copy">This version has no approval on record.</p>}
    </DrawerSection>
  );
}

export function FactoryDrawer({ frame, close }: { frame: Frame | null; close: () => void }) {
  const incident = frame?.world.incident;
  const evidence = frame?.evidence;
  const artifact = frame?.plan;
  const facility = frame?.world.facilities.find((asset) => asset.id === incident?.targetId);
  const mode = frame?.mode;
  const description = mode === "LIVE AI" ? "Managed Agents runbooks and independent review" :
    mode === "REPLAY" ? "Recorded recovery evidence" : mode === "RULES" ? "Deterministic runbooks, tests and review" : "Runbooks, tests and review";
  return (
    <Drawer name="Software Factory" description={description} close={close} factory>
      <div className="factory-column">
        <DrawerSection title="Incident and evidence" label={mode}>
          {incident ? <Readouts rows={[
            ["Target", facility ? `${facility.label} · ${facility.id}` : incident.targetId],
            ["First detected", elapsed(incident.detectedTick * TICK_SECONDS)], ["State", titleCase(incident.status)],
            ["Baseline demand", `${integer(incident.baselineDemand)} units`],
          ]} /> : <p className="empty-copy">{frame ? "No incident evidence in this run." : "Waiting for a world snapshot."}</p>}
          {evidence && <details className="artifact-details" open>
            <summary>Decisions assessment</summary>
            <Readouts rows={[
              ["Status", titleCase(evidence.status)], ["Incident", evidence.incidentId], ["Observation tick", integer(evidence.observationTick)],
              ["Classification", titleCase(evidence.category)], ["Inspection probability", available(evidence.inspectionProbability, pct)],
              ["Priority score", available(evidence.priorityScore, one)], ["Model confidence", available(evidence.confidence, pct)],
              ["Request ID", evidence.requestId ? <code>{evidence.requestId}</code> : "Unavailable"],
            ]} />
            {evidence.reason && <p className="formula">{evidence.reason}</p>}
          </details>}
          {incident && incident.observations.length > 0 && <ul className="observation-list factory-list" aria-label="Incident observations" tabIndex={0}>
            {incident.observations.map((observation, index) => <li key={index}>{observation}</li>)}
          </ul>}
          {incident && !evidence && <p className="formula">{mode === "RULES" ? "Rules mode evaluates observations locally." : "No Decisions assessment is available for this incident."}</p>}
        </DrawerSection>
      </div>
      <div className="factory-column">
        {frame && artifact ? <>
          <Runbook artifact={artifact} />
          <DrawerSection title="Version changes"><Differences artifact={artifact} versions={frame.previousPlans} /></DrawerSection>
        </> : <DrawerSection title="Runbook"><p className="empty-copy">No runbook has been produced in this run.</p></DrawerSection>}
      </div>
      {artifact && <div className="factory-column">
        <DrawerSection title="Simulation tests"><TestDetails report={artifact.report} reportHash={artifact.reportHash} /></DrawerSection>
        <IndependentReview artifact={artifact} />
      </div>}
      <div className="factory-column factory-feed">
        {artifact && <DrawerSection title="Execution steps" label={`${artifact.plan.steps.filter((step) => artifact.steps[step.id] === "completed").length} / ${artifact.plan.steps.length} complete`}>
          <ol className="runbook-steps factory-list" aria-label="Execution step list" tabIndex={0}>
            {artifact.plan.steps.map((step) => <StepRow key={step.id} step={step} artifact={artifact} />)}
          </ol>
        </DrawerSection>}
        <DrawerSection title="Factory activity">
          <div className="factory-list" role="region" aria-label="Factory activity log" tabIndex={0}>
            <TraceLog entries={frame?.trace.filter((item) => ["factory", "agent", "decision"].includes(item.kind)) ?? []} limit={12} />
          </div>
        </DrawerSection>
      </div>
    </Drawer>
  );
}

interface DiagnosticsProps {
  frame: Frame | null;
  operator: boolean;
  connection: string;
  socketDetail: string | null;
  graphics: GraphicsState;
  retryGraphics: () => void;
  replayIntro?: () => void;
  close: () => void;
}

export function DiagnosticsDrawer({ frame, operator, connection, socketDetail, graphics, retryGraphics, replayIntro, close }: DiagnosticsProps) {
  const sessionCount = frame?.roles.filter((role) => Boolean(role.session)).length;
  return (
    <Drawer name="Diagnostics" description="Transport, renderer and dedicated agent sessions" close={close}>
      <DrawerSection title="World connection">
        <Readouts rows={[
          ["Telemetry", titleCase(connection)], ["Control access", operator ? "Operator" : "Observer"],
          ["Execution mode", frame?.mode ?? "Unavailable"], ["Simulation ID", frame ? <code>{frame.world.simulationId}</code> : "Unavailable"],
          ["Seed", frame ? integer(frame.world.seed) : "Unavailable"], ["Snapshot sequence", frame ? integer(frame.seq) : "Unavailable"],
          ["Hazard multiplier", frame ? `${integer(frame.world.hazardMultiplier)}× scenario input` : "Unavailable"],
          ["Replay", frame?.replayAvailable ? "Available" : "Unavailable"],
        ]} />
        {socketDetail && <p className="formula text-alert">{socketDetail}</p>}
        {replayIntro && (
          <button type="button" className="secondary-button" style={{ marginTop: 10 }} onClick={replayIntro}>
            Replay mission briefing
          </button>
        )}
      </DrawerSection>
      <DrawerSection title="Graphics">
        <Readouts rows={[
          ["Actual backend", graphicsLabel[graphics.backend]],
          ["Observed frame rate", graphics.fps === null ? "Unavailable" : `${graphics.fps} FPS`],
          ["Drawing buffer", graphics.width && graphics.height ? `${graphics.width} × ${graphics.height} px` : "Unavailable"],
          ["Secure context", window.isSecureContext ? "Yes" : "No"],
          ["Browser", navigator.userAgent],
        ]} />
        {graphics.detail && <p className="formula text-alert">{graphics.detail}</p>}
        {graphics.backend !== "starting" && <button type="button" className="secondary-button" onClick={retryGraphics}>Retry WebGPU</button>}
      </DrawerSection>
      <DrawerSection title="Managed Agents" label={frame ? `${sessionCount} / ${ROLES.length} connected` : undefined}>
        {frame && <p className="formula">{frame.mode === "RULES" ? "Rules mode does not open Managed Agents sessions." : frame.mode === "REPLAY" ? "Replay applies recorded events without requesting new inference." : frame.ai.detail}</p>}
        <div className="session-list">
          {ROLES.map((role) => {
            const session = frame?.roles.find((entry) => entry.role === role);
            return (
              <div className="session-row" key={role}>
                <div><strong>{roleName[role]}</strong><small>{roleDuty[role]}</small></div>
                <div className="session-info"><span className={`status-text ${session?.status === "error" ? "alert" : session?.session ? "good" : ""}`}>
                  <i className="status-dot" />{session ? titleCase(session.status) : "Unavailable"}</span>
                  {session?.session && <code>{session.session}</code>}{session?.detail && <small>{session.detail}</small>}
                </div>
              </div>
            );
          })}
        </div>
      </DrawerSection>
      <DrawerSection title="API telemetry">{frame ? <AiReadouts frame={frame} /> : <p className="empty-copy">API metrics are unavailable.</p>}</DrawerSection>
    </Drawer>
  );
}
