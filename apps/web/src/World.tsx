import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ROBOTS } from "../../../packages/contracts/src/index.ts";
import type { Frame, RobotRole } from "../../../packages/contracts/src/index.ts";
import { elapsed, roleName, titleCase } from "./format.ts";
import type { OperationsStream } from "./stream.ts";
import { ARRIVAL_ZOOM, MoonGlobe, globeRadius, siteVector } from "./moon-globe.ts";
import type { GlobeView, ImageryState } from "./moon-globe.ts";
import { BASES, baseFrame, baseWorld } from "./moon-sites.ts";
import { Readouts, TraceLog, roleStyle, roverBubble } from "./OperationsPanels.tsx";
import { WorldScene, startingGraphics } from "./world-scene.ts";
import type { CameraProjection, GraphicsState, MapLayer, Selection } from "./world-scene.ts";

export { Readouts, TraceLog };

export const graphicsLabel: Record<GraphicsState["backend"], string> = {
  starting: "Initializing GPU",
  webgpu: "WebGPU",
  webgl: "WebGL 2 fallback",
  lost: "Graphics device lost",
  error: "Graphics unavailable",
};

const layers: { id: MapLayer; label: string }[] = [
  { id: "all", label: "Power & Heat" },
  { id: "power", label: "Power" },
  { id: "heat", label: "Heat" },
  { id: "surface", label: "Surface" },
];

export interface WorldProps {
  active: boolean;
  frame: Frame | null;
  stream: OperationsStream;
  graphics: GraphicsState;
  setGraphics: (state: GraphicsState) => void;
  attempt: number;
  retryGraphics: () => void;
  selection: Selection | null;
  select: (value: Selection | null) => void;
  focusSeq: number;
  inspectInDashboard: (value: Selection) => void;
  controls: ReactNode;
  alertBanner?: ReactNode;
}

const GLOBE_START: GlobeView = { zoom: 0.12, lonC: BASES[0].lon, latC: BASES[0].lat };

export function World({
  active,
  frame,
  stream,
  graphics,
  setGraphics,
  attempt,
  retryGraphics,
  selection,
  select,
  focusSeq,
  inspectInDashboard,
  controls,
  alertBanner,
}: WorldProps) {
  const [layer, setLayer] = useState<MapLayer>("all");
  const [projection, setProjection] = useState<CameraProjection>("perspective");
  const [autoOrbit, setAutoOrbit] = useState(false);
  const [mode, setMode] = useState<"globe" | "surface">("globe");
  const [base, setBase] = useState(0);
  const [baseSelection, setBaseSelection] = useState<Selection | null>(null);
  const [globeView, setGlobeView] = useState<GlobeView>(GLOBE_START);
  const [imagery, setImagery] = useState<ImageryState>("loading");
  const [size, setSize] = useState({ width: 0, height: 0 });
  const viewport = useRef<HTMLDivElement>(null);
  const globeLayer = useRef<HTMLDivElement>(null);
  const globeCanvas = useRef<HTMLCanvasElement>(null);
  const globe = useRef<MoonGlobe | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<WorldScene | null>(null);
  const latest = useRef<Frame | null>(null);
  const baseRef = useRef(0);
  const selectedMarker = useRef<HTMLSpanElement>(null);
  const incidentMarker = useRef<HTMLSpanElement>(null);
  const roverMarkers = useRef<Partial<Record<RobotRole, HTMLElement>>>({});
  const markerLayer = useRef<HTMLDivElement>(null);
  const shownSelection = base === 0 ? selection : baseSelection;
  const options = useRef({ active, layer, projection, autoOrbit, selection: shownSelection, mode });

  // Picks on a demo base stay local: Dashboard panels describe the live simulated campus.
  const pick = useCallback((value: Selection | null) => {
    if (baseRef.current === 0) select(value);
    else setBaseSelection(value);
  }, [select]);

  const arrive = useCallback((index: number) => {
    baseRef.current = index;
    setBase(index);
    setBaseSelection(null);
    setMode("surface");
    const world = scene.current;
    if (world && latest.current) world.update(baseFrame(latest.current, index));
    world?.overview();
  }, []);

  const leaveSurface = useCallback(() => {
    setMode("globe");
    globe.current?.showSite(baseRef.current);
  }, []);

  useEffect(() => {
    if (focusSeq === 0) return;
    arrive(0);
  }, [focusSeq, arrive]);

  useLayoutEffect(() => {
    options.current = { active, layer, projection, autoOrbit, selection: shownSelection, mode };
    scene.current?.setActive(active && mode === "surface");
    scene.current?.setSelection(shownSelection);
    scene.current?.setLayer(layer);
    scene.current?.setProjection(projection);
    scene.current?.setAutoOrbit(autoOrbit);
    globe.current?.setActive(active && mode === "globe");
  }, [active, layer, projection, autoOrbit, shownSelection, mode]);

  useEffect(() => {
    if (!active || mode !== "surface") return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if ((event.key === "o" || event.key === "O") && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        setAutoOrbit((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, mode]);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setSize({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    // Scrolling out past the surface camera's widest framing returns to the globe.
    let pull = 0;
    const onWheel = (event: WheelEvent) => {
      if (options.current.mode !== "surface") return;
      if (event.deltaY > 0 && scene.current?.atMinimumZoom) {
        pull += event.deltaY;
        if (pull > 160) { pull = 0; leaveSurface(); }
      } else pull = 0;
    };
    element.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener("wheel", onWheel);
    };
  }, [leaveSurface]);

  useEffect(() => {
    if (!globeCanvas.current || !globeLayer.current) return;
    const moon = new MoonGlobe(globeCanvas.current, globeLayer.current, {
      imageUrl: new URL("moon-lro-wac-2048.webp", document.baseURI).href,
      sites: BASES,
      view: GLOBE_START,
      onView: setGlobeView,
      onArrive: arrive,
      onImagery: setImagery,
    });
    globe.current = moon;
    moon.setActive(options.current.active && options.current.mode === "globe");
    return () => {
      moon.dispose();
      globe.current = null;
    };
  }, [arrive]);

  useEffect(() => {
    if (!host.current || !selectedMarker.current || !incidentMarker.current) return;
    setGraphics(startingGraphics);
    let world: WorldScene;
    try {
      world = new WorldScene(host.current, {
        asset: selectedMarker.current,
        incident: incidentMarker.current,
        rovers: roverMarkers.current,
        layer: markerLayer.current ?? undefined,
      }, pick, setGraphics);
    } catch (error) {
      setGraphics({
        ...startingGraphics,
        backend: "error",
        detail: error instanceof Error ? error.message : "Unable to initialize the graphics device.",
      });
      return;
    }
    scene.current = world;
    world.setActive(options.current.active && options.current.mode === "surface");
    world.setLayer(options.current.layer);
    world.setProjection(options.current.projection);
    world.setAutoOrbit(options.current.autoOrbit);
    world.setSelection(options.current.selection);
    const unsubscribe = stream.listenToFrames((next) => {
      latest.current = next;
      world.update(baseFrame(next, baseRef.current));
    });
    return () => {
      unsubscribe();
      world.dispose();
      scene.current = null;
    };
  }, [attempt, pick, setGraphics, stream]);

  const snapshot = frame?.world;
  const shownWorld = snapshot ? baseWorld(snapshot, base) : undefined;
  const facility = shownWorld?.facilities.find((asset) => shownSelection?.kind === "facility" && asset.id === shownSelection.id);
  const selectedRover = shownWorld?.rovers.find((rover) => shownSelection?.kind === "rover" && rover.id === shownSelection.id);
  const incident = snapshot?.incident && snapshot.incident.status !== "recovered" ? snapshot.incident : null;
  const incidentAsset = snapshot?.facilities.find((asset) => asset.id === incident?.targetId);
  const ready = graphics.backend === "webgpu" || graphics.backend === "webgl";
  const warning = graphics.backend === "webgl" || graphics.backend === "lost" || graphics.backend === "error";
  const onGlobe = mode === "globe";
  const radius = globeRadius(globeView.zoom, size.width, size.height);
  const pins = BASES.map((site, index) => {
    const [x, y, z] = siteVector(site, globeView);
    const opacity = z > 0.05 ? Math.min(1, (ARRIVAL_ZOOM - globeView.zoom) / 0.1, z / 0.2) : 0;
    const live = index === 0;
    const tone = live ? (incident ? "alert" : "good") : site.tone;
    const note = live ? (incident ? `Incident · ${incidentAsset?.label ?? incident.targetId}` : snapshot ? "Nominal" : "Awaiting telemetry") : site.note;
    return { site, index, tone, note, opacity, x: size.width / 2 + x * radius, y: size.height / 2 - y * radius };
  });

  return (
    <section role="tabpanel" id="world-panel" aria-labelledby="world-tab" className="world-stage" hidden={!active}>
      <div className={`viewport world-viewport${onGlobe ? " is-globe" : ""}`} ref={viewport}>
        <div
          className="world-host"
          ref={host}
          tabIndex={onGlobe ? -1 : 0}
          role="region"
          aria-label="Orthographic lunar map. Use the arrow keys to pan. Click a facility or rover to select it."
        />
        <div className="map-markers" aria-hidden="true" ref={markerLayer}>
          <span className="map-pin asset-pin" ref={selectedMarker} hidden>
            {facility?.id ?? (shownSelection?.kind === "rover" ? roleName[shownSelection.id] : "")}
          </span>
          <span className="map-pin incident-pin" ref={incidentMarker} hidden>
            <b>!</b> {incidentAsset?.id ?? incident?.targetId}
          </span>
          {ROBOTS.map((role) => {
            const bubble = roverBubble(shownWorld?.rovers.find((rover) => rover.id === role), frame, shownWorld?.facilities);
            return (
              <span
                key={role}
                className="map-pin rover-pin"
                style={roleStyle(role)}
                data-pin-text={role.slice(0, 1)}
                hidden
                ref={(node) => {
                  if (node) roverMarkers.current[role] = node;
                  else delete roverMarkers.current[role];
                }}
              >
                {role.slice(0, 1)}
                {bubble && (
                  <span className={`rover-bubble is-${bubble.tone}`}>
                    {bubble.text}{bubble.tone === "work" && <span className="rover-bubble-dots" />}
                  </span>
                )}
              </span>
            );
          })}
        </div>

        <div
          className={`globe-layer${onGlobe ? "" : " is-hidden"}`}
          ref={globeLayer}
          role="region"
          aria-hidden={!onGlobe}
          aria-label="Moon globe. Drag to rotate, scroll or pinch to zoom, and zoom in on a base to open its surface map."
        >
          <canvas className="globe-canvas" ref={globeCanvas} aria-hidden="true" />
          {pins.map((pin) => pin.opacity > 0.01 && (
            <button
              key={pin.site.name}
              type="button"
              className={`base-pin ${pin.tone}`}
              tabIndex={onGlobe ? 0 : -1}
              style={{ transform: `translate(${pin.x.toFixed(1)}px, ${pin.y.toFixed(1)}px) translate(-14px, -14px)`, opacity: pin.opacity }}
              aria-label={`Open ${pin.site.name}: ${pin.note}`}
              onClick={() => globe.current?.flyTo(0.9, pin.index)}
            >
              <i aria-hidden="true" /><span><strong>{pin.site.name}</strong> · {pin.note}</span>
            </button>
          ))}
        </div>

        <div className="map-corner" aria-hidden="true"><span /><span /><span /><span /></div>

        <div className="world-hud-top">
          <div className="world-hud-top-left">
            <div className="world-hud-pill world-site-pill">
              <span className="section-mark" aria-hidden="true" />
              <div>
                <strong id="map-heading">{onGlobe ? "Lunar globe" : BASES[base].name}</strong>
                <span className="technical">
                  {onGlobe
                    ? `Moon · ${BASES.length} bases`
                    : snapshot
                      ? `${snapshot.gridSize} × ${snapshot.gridSize} grid · ${snapshot.cellMeters} m/cell`
                      : "Awaiting telemetry"}
                </span>
              </div>
            </div>
            {!onGlobe && (
              <div className="segment map-layers world-hud-surface" role="group" aria-label="Map overlay">
                {layers.map(({ id, label }) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={layer === id}
                    disabled={!ready || !snapshot}
                    onClick={() => setLayer(id)}
                  >
                    <span className={`layer-mark ${id}`} aria-hidden="true" />{label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="world-hud-top-right">
            {frame && <span className="world-clock-pill technical">{elapsed(frame.world.simTime)}</span>}
            <div className="world-controls-float">{controls}</div>
          </div>
        </div>

        {alertBanner && <div className="world-hud-alerts">{alertBanner}</div>}

        {!onGlobe && (!ready || !snapshot) && (
          <div className="map-empty" role="status">
            <div className="empty-orbit" aria-hidden="true" />
            <b>{!ready ? graphicsLabel[graphics.backend] : "Waiting for telemetry"}</b>
            <p>{graphics.detail ?? (snapshot ? "Preparing the orthographic surface view." : "The lunar map appears when mission control provides a world snapshot.")}</p>
            {warning && <button type="button" className="secondary-button" onClick={retryGraphics}>Retry graphics</button>}
            <button type="button" className="secondary-button" onClick={leaveSurface}>Back to globe</button>
          </div>
        )}

        {!onGlobe && graphics.backend === "webgl" && (
          <div className="map-notification" role="status">
            <span>WebGL 2 fallback</span>
            <button type="button" onClick={retryGraphics}>Retry WebGPU</button>
          </div>
        )}

        <div className="world-hud-bottom-left">
          {!onGlobe && base === 0 && shownSelection && (facility || selectedRover) && (
            <div className="world-selection-chip">
              <span className="world-selection-meta">
                <strong>{facility ? facility.label : roleName[selectedRover!.id]}</strong>
                <span className="technical">{facility ? titleCase(facility.status) : titleCase(selectedRover!.state)}</span>
              </span>
              <button
                type="button"
                className="text-button"
                onClick={() => inspectInDashboard(shownSelection)}
              >
                Inspect in Dashboard ↗
              </button>
            </div>
          )}

          <div className="world-bottom-meta">
            {onGlobe ? (
              <span className="world-hud-chip technical">
                {imagery === "failed" ? "Orthographic globe · imagery unavailable" : <>Orthographic globe <i /> NASA/GSFC/ASU LRO WAC</>}
              </span>
            ) : ready && snapshot && (
              <span className="world-hud-chip technical">
                {projection === "perspective"
                  ? <>3D Perspective <i /> {autoOrbit ? "Auto-orbit" : "Right-drag to orbit"}</>
                  : <>Orthographic <i /> {autoOrbit ? "Auto-orbit" : "35.3° elevation"}</>}
              </span>
            )}

            <div className="world-hud-chip map-legend world-legend-chip" aria-label="Map legend">
              {onGlobe ? <>
                <span><i className="legend-base good" />Nominal</span>
                <span><i className="legend-base warn" />Warning</span>
                <span><i className="legend-base alert" />Incident</span>
              </> : <>
                <span><i className="legend-line road" />Road</span>
                {shownWorld?.rovers.some((rover) => rover.station) && <span><i className="legend-station" />Station</span>}
                {(layer === "all" || layer === "power") && <span><i className="legend-line power" />Power</span>}
                {(layer === "all" || layer === "heat") && <span><i className="legend-line cooling" />Cooling</span>}
                {(layer === "all" || layer === "heat") && <span><i className="legend-line heat" />Heat</span>}
                <span><i className="legend-diamond" />Abnormal</span>
              </>}
            </div>
          </div>
        </div>

        <div className="world-hud-bottom-right">
          {onGlobe ? (
            <div className="map-controls-inline" role="group" aria-label="Globe camera">
              <div className="control-stack">
                <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => globe.current?.zoomBy(0.15)}>+</button>
                <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => globe.current?.zoomBy(-0.15)}>−</button>
              </div>
            </div>
          ) : ready && snapshot && (
            <div className="map-controls-inline" role="group" aria-label="Map camera">
              <div className="control-stack">
                <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => scene.current?.zoomBy(1.24)}>+</button>
                <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => {
                  if (scene.current?.atMinimumZoom) leaveSurface();
                  else scene.current?.zoomBy(1 / 1.24);
                }}>−</button>
              </div>
              <div className="control-stack">
                <button
                  type="button"
                  aria-label="Toggle 360 degree demo orbit"
                  aria-pressed={autoOrbit}
                  title="Demo 360° orbit (O)"
                  onClick={() => setAutoOrbit((prev) => !prev)}
                >◎</button>
                <button
                  type="button"
                  className="control-text-btn"
                  aria-label="Toggle 3D perspective and orthographic projection"
                  aria-pressed={projection === "perspective"}
                  title={projection === "perspective" ? "Switch to Orthographic" : "Switch to 3D Perspective"}
                  onClick={() => setProjection((prev) => (prev === "perspective" ? "orthographic" : "perspective"))}
                >{projection === "perspective" ? "3D" : "2D"}</button>
                <button type="button" aria-label="Rotate right 90 degrees" title="Rotate right 90°" onClick={() => scene.current?.rotate(1)}>↻</button>
                <button type="button" aria-label="Show whole map" title="Show whole map" onClick={() => scene.current?.overview()}>
                  <span className="fit-icon" aria-hidden="true" />
                </button>
              </div>
              <div className="control-stack">
                <button type="button" aria-label="Back to the Moon globe" title="Back to globe" onClick={leaveSurface}>
                  <span className="globe-icon" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          <div className={`world-hud-chip graphics-indicator ${ready && graphics.backend === "webgpu" ? "good" : warning ? "warn" : ""}`}>
            <i className="status-dot" /> {graphicsLabel[graphics.backend]}{graphics.fps !== null ? ` · ${graphics.fps} FPS` : ""}
          </div>
        </div>
      </div>
    </section>
  );
}
