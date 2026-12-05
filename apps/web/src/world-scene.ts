import * as THREE from "three/webgpu";
import type { Cell, Facility, Frame, NetworkEdge, RobotRole, Rover, WorldSnapshot } from "../../../packages/contracts/src/index.ts";
import { HOPPERS, ROBOTS } from "../../../packages/contracts/src/index.ts";
import { extraFacilitySites } from "./expansion.ts";
import { type FleetLoop, hopLoops, roadLoops, sample } from "./fleet.ts";
import { LunarModels, networkColor, roverColor } from "./world-models.ts";

export type MapLayer = "surface" | "power" | "heat";
export type Selection = { kind: "facility"; id: string } | { kind: "rover"; id: RobotRole };
export type GraphicsState = {
  backend: "starting" | "webgpu" | "webgl" | "lost" | "error";
  detail: string | null;
  fps: number | null;
  width: number | null;
  height: number | null;
};
export const startingGraphics: GraphicsState = { backend: "starting", detail: null, fps: null, width: null, height: null };

export interface MapMarkers {
  asset: HTMLElement;
  incident: HTMLElement;
  rovers: Partial<Record<RobotRole, HTMLElement>>;
}

type FacilityVisual = {
  group: THREE.Group;
  beacon: THREE.Mesh;
  heat: THREE.Group;
  heatFill: THREE.MeshBasicMaterial;
  heatOutline: THREE.MeshBasicMaterial;
};

type RoverVisual = {
  group: THREE.Group;
  payload: THREE.Mesh;
  workRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  station: THREE.Group;
  from: THREE.Vector3;
  to: THREE.Vector3;
  start: number;
  duration: number;
  hull?: THREE.Group;
  flame?: THREE.Mesh;
  last: THREE.Vector3;
  travelled: number;
  lastMoveAt: number;
};

type SwarmVisual = {
  bots: THREE.Group[];
  site: THREE.Vector3 | null;
  lastSite: THREE.Vector3;
  blend: number;
  lastAt: number;
};

type FleetUnit = { group: THREE.Group; hull?: THREE.Group; loop: FleetLoop; offset: number; speed: number };

type RouteVisual = {
  kind: NetworkEdge["kind"];
  material: THREE.MeshBasicMaterial;
  bead: THREE.Mesh;
  path: THREE.CurvePath<THREE.Vector3>;
  active: boolean;
};

const SELECT_COLOR = "#f4cb8b";
const ALERT_COLOR = "#ff8b74";
const WORK_RING_SEGMENTS = 24;
/** Seed for the decorative facilities that double the live campus build-out. */
const EXPANSION_SEED = 2026;
const HOP_HEIGHT = 0.42;
/** The rover that releases small service bots around the facility it repairs. */
const SWARM_ROLE: RobotRole = "THERMAL";
const SWARM_SIZE = 5;
/** How close (in cells) a service bot may come to the centre of a facility it is not repairing. */
const BOT_CLEARANCE = 1.35;
/** Extra decorative units per role on the live campus, so the map shows five times the rovers. */
const FLEET_PER_ROLE = 4;
const FLEET_SPEED = 0.85;
const routeId = (edge: NetworkEdge) => `${edge.kind}:${edge.from}:${edge.to}`;
const shortestTurn = (radians: number) => Math.atan2(Math.sin(radians), Math.cos(radians));

function backendError(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string") return error.message;
  return "The graphics device reported an unexpected error.";
}

export class WorldScene {
  private renderer = new THREE.WebGPURenderer({ antialias: true, powerPreference: "high-performance" });
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-18, 18, 18, -18, 0.1, 350);
  private cameraCenter = new THREE.Vector3(15.5, 0.35, 15.5);
  private cameraRight = new THREE.Vector3();
  private cameraUp = new THREE.Vector3();
  private yaw = Math.PI / 4;
  private targetYaw = this.yaw;
  private zoom = 1;
  private cursor = new THREE.Vector2();
  private projection = new THREE.Vector3();
  private raycaster = new THREE.Raycaster();
  private worldGroup = new THREE.Group();
  private assets: LunarModels | null = null;
  private facilities = new Map<string, FacilityVisual>();
  private rovers = new Map<RobotRole, RoverVisual>();
  private swarm: SwarmVisual | null = null;
  private fleet: FleetUnit[] = [];
  /** Facility centres (real and decorative) that service bots keep clear of. */
  private obstacles: THREE.Vector3[] = [];
  private routes = new Map<string, RouteVisual>();
  private pickable: THREE.Object3D[] = [];
  private selectionTile: THREE.Group | null = null;
  private selection: Selection | null = null;
  private layer: MapLayer = "surface";
  private graphics = startingGraphics;
  private previousFrameAt = 0;
  private frame: Frame | null = null;
  private drawing = false;
  private disposed = false;
  private active = true;
  private observer: ResizeObserver;
  private inputs = new AbortController();
  private width = 0;
  private height = 0;
  private sampleStart = 0;
  private sampleFrames = 0;
  private pointer: { id: number; x: number; y: number; moved: boolean } | null = null;
  private touches = new Map<number, { x: number; y: number }>();
  private reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  private terrain: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>[] = [];
  private pinLocations: { left: number; right: number; top: number; bottom: number }[] = [];

  constructor(
    private host: HTMLElement,
    private markers: MapMarkers,
    private select: (value: Selection | null) => void,
    private report: (state: GraphicsState) => void,
  ) {
    this.renderer.domElement.className = "world-canvas";
    this.renderer.domElement.setAttribute("aria-hidden", "true");
    this.host.appendChild(this.renderer.domElement);
    this.renderer.onDeviceLost = (info) => this.fail("lost", `${info.api} device lost. ${info.message}`);
    this.renderer.onError = (error: unknown) => this.fail("error", backendError(error));
    this.scene.background = new THREE.Color("#0b0d10");
    this.addTerrain();
    this.scene.add(this.worldGroup, new THREE.HemisphereLight("#dae7fb", "#67614a", 1.45));
    const sun = new THREE.DirectionalLight("#ffead0", 2.25);
    sun.position.set(-15, 27, 6);
    this.scene.add(sun);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.94;
    this.observer = new ResizeObserver(this.resize);
    this.observer.observe(host);
    this.bindInput();
    void this.initialize();
  }

  /** Lunar ground around the campus slab (NASA LRO WAC imagery), so the base reads as sitting on the Moon. */
  private addTerrain() {
    const texture = new THREE.TextureLoader().load(new URL("lunar-terrain.webp", document.baseURI).href);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = texture.wrapT = THREE.MirroredRepeatWrapping;
    texture.repeat.set(7, 7);
    texture.anisotropy = 8;
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(700, 700),
      new THREE.MeshStandardMaterial({ map: texture, roughness: 1, metalness: 0, color: new THREE.Color(0.58, 0.57, 0.55) }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(15.5, -0.012, 15.5);

    // Soft dust apron that blends the slab edge into the terrain.
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const context = canvas.getContext("2d")!;
    const gradient = context.createRadialGradient(128, 128, 70, 128, 128, 128);
    gradient.addColorStop(0, "rgba(70,69,66,0.85)");
    gradient.addColorStop(1, "rgba(70,69,66,0)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, 256, 256);
    const dust = new THREE.CanvasTexture(canvas);
    dust.colorSpace = THREE.SRGBColorSpace;
    const apron = new THREE.Mesh(
      new THREE.PlaneGeometry(58, 58),
      new THREE.MeshStandardMaterial({ map: dust, transparent: true, depthWrite: false, roughness: 1 }),
    );
    apron.rotation.x = -Math.PI / 2;
    apron.position.set(15.5, -0.006, 15.5);
    this.terrain = [ground, apron];
    this.scene.add(ground, apron);
  }

  private async initialize() {
    try {
      await this.renderer.init();
      if (this.disposed || this.graphics.backend === "lost" || this.graphics.backend === "error") return;
      const coordinateSystem = this.renderer.coordinateSystem;
      if (coordinateSystem !== THREE.WebGPUCoordinateSystem && coordinateSystem !== THREE.WebGLCoordinateSystem) {
        this.fail("error", `Unknown renderer coordinate system (${coordinateSystem}).`);
        return;
      }
      const webgpu = coordinateSystem === THREE.WebGPUCoordinateSystem;
      this.drawing = true;
      this.resize();
      this.setGraphics({
        backend: webgpu ? "webgpu" : "webgl",
        detail: webgpu ? null : "WebGPU was unavailable. The map is using the WebGL 2 fallback.",
      });
      await this.renderer.setAnimationLoop(this.draw);
    } catch (error) {
      if (!this.disposed) this.fail("error", backendError(error));
    }
  }

  private setGraphics(patch: Partial<GraphicsState>) {
    this.graphics = { ...this.graphics, ...patch };
    this.report(this.graphics);
  }

  private fail(backend: "lost" | "error", detail: string) {
    if (this.disposed) return;
    const wasDrawing = this.drawing;
    this.drawing = false;
    if (wasDrawing) void this.renderer.setAnimationLoop(null);
    this.clearMarkers();
    this.setGraphics({ backend, detail, fps: null });
  }

  setActive(active: boolean) {
    if (this.active === active) return;
    this.active = active;
    this.sampleStart = 0;
    this.sampleFrames = 0;
  }

  setSelection(selection: Selection | null) {
    this.selection = selection;
  }

  setLayer(layer: MapLayer) {
    this.layer = layer;
    this.updateRoutes();
  }

  update(frame: Frame) {
    const time = performance.now();
    if (frame.world.simulationId !== this.frame?.world.simulationId) this.createWorld(frame.world, time);
    const duration = THREE.MathUtils.clamp(time - this.previousFrameAt, 85, 330);
    this.frame = frame;
    this.previousFrameAt = time;

    for (const facility of frame.world.facilities) this.updateFacility(facility);
    for (const rover of frame.world.rovers) this.updateRover(rover, time, duration);
    for (const edge of frame.world.network) {
      const route = this.routes.get(routeId(edge));
      if (route) route.active = edge.active;
    }
    this.updateRoutes();
  }

  private createWorld(world: WorldSnapshot, time: number) {
    this.dropWorld();
    const assets = new LunarModels();
    this.assets = assets;
    const stations = world.rovers.flatMap((rover) => (rover.station ? [rover.station] : []));
    const extras = world.simulationId.includes("-base-") ? [] : extraFacilitySites(world.gridSize, world.roads, world.facilities, stations, EXPANSION_SEED);
    assets.ground(this.worldGroup, world.gridSize, world.roads, [...world.facilities, ...extras]);
    this.obstacles = [...world.facilities, ...extras].map(({ x, z }) => new THREE.Vector3(x, 0, z));
    for (const site of extras) {
      const group = assets.facility(site.kind);
      group.position.set(site.x, 0, site.z);
      group.traverse((object) => { object.raycast = () => {}; });
      this.worldGroup.add(group);
    }
    const heatDisk = assets.rememberGeometry(new THREE.CircleGeometry(1, 24));
    const heatRing = assets.rememberGeometry(new THREE.RingGeometry(0.94, 1, 25));
    const beaconGeometry = assets.rememberGeometry(new THREE.OctahedronGeometry(0.18));
    const beaconMaterial = assets.basic(ALERT_COLOR);

    for (const facility of world.facilities) {
      const group = assets.facility(facility.kind);
      group.position.set(facility.x, 0, facility.z);
      group.userData.selection = { kind: "facility", id: facility.id } satisfies Selection;
      this.worldGroup.add(group);
      this.pickable.push(group);
      const beacon = new THREE.Mesh(beaconGeometry, beaconMaterial);
      beacon.position.set(facility.x, 1.38, facility.z);
      this.worldGroup.add(beacon);

      const heat = new THREE.Group();
      const heatFill = assets.basic("#ff9871", 0.22);
      const heatOutline = assets.basic("#ff9871", 0.45);
      if (facility.kelvin !== null) {
        heat.position.set(facility.x, 0.069, facility.z);
        const disk = new THREE.Mesh(heatDisk, heatFill);
        disk.rotation.x = -Math.PI / 2;
        const outline = new THREE.Mesh(heatRing, heatOutline);
        outline.rotation.x = -Math.PI / 2;
        outline.position.y = 0.002;
        heat.add(disk, outline);
        this.worldGroup.add(heat);
      }
      this.facilities.set(facility.id, { group, beacon, heat, heatFill, heatOutline });
    }

    const stationDeck = assets.basic("#323940");
    for (const rover of world.rovers) {
      const { group, payload, hull, flame } = assets.rover(rover.role);
      const progressShape = assets.rememberGeometry(new THREE.RingGeometry(0.54, 0.62, WORK_RING_SEGMENTS));
      const workRing = new THREE.Mesh(progressShape, assets.basic(roverColor[rover.role]));
      workRing.rotation.x = -Math.PI / 2;
      workRing.position.y = 0.09;
      workRing.visible = false;
      group.add(workRing);
      group.position.set(rover.x, 0, rover.z);
      group.userData.selection = { kind: "rover", id: rover.role } satisfies Selection;

      const station = new THREE.Group();
      const base = assets.point(workRing.material, 1);
      base.scale.set(0.98, 0.04, 0.98);
      base.position.y = 0.054;
      const deck = assets.point(stationDeck, 1);
      deck.scale.set(0.48, 0.016, 0.48);
      deck.position.y = 0.075;
      station.add(base, deck);
      station.visible = false;

      this.worldGroup.add(group, station);
      this.pickable.push(group);
      this.rovers.set(rover.role, {
        group, payload, workRing, station, from: group.position.clone(), to: group.position.clone(), start: time, duration: 1,
        hull, flame, last: group.position.clone(), travelled: 0, lastMoveAt: 0,
      });
    }
    const bots = Array.from({ length: SWARM_SIZE }, () => {
      const bot = assets.minibot(SWARM_ROLE);
      bot.visible = false;
      this.worldGroup.add(bot);
      return bot;
    });
    this.swarm = { bots, site: null, lastSite: new THREE.Vector3(), blend: 0, lastAt: 0 };
    if (!world.simulationId.includes("-base-")) this.addFleet(world, assets, extras);

    const network = new THREE.Group();
    this.worldGroup.add(network);
    const beads = {
      power: assets.basic(networkColor.power), cooling: assets.basic(networkColor.cooling),
      communications: assets.basic(networkColor.communications),
    };
    for (const edge of world.network) {
      const from = this.facilities.get(edge.from)?.group.position;
      const to = this.facilities.get(edge.to)?.group.position;
      if (!from || !to || from.equals(to)) continue;
      const offset = edge.kind === "power" ? -0.16 : edge.kind === "cooling" ? 0.16 : 0.34;
      const source = new THREE.Vector3(from.x + offset, 0.062, from.z + offset);
      const destination = new THREE.Vector3(to.x + offset, 0.062, to.z + offset);
      const elbow = new THREE.Vector3(destination.x, 0.062, source.z);
      const material = assets.basic(networkColor[edge.kind], 0.15);
      const path = new THREE.CurvePath<THREE.Vector3>();
      if (!source.equals(elbow)) {
        assets.stripe(network, material, 0.084, source, elbow);
        path.add(new THREE.LineCurve3(source, elbow));
      }
      if (!destination.equals(elbow)) {
        assets.stripe(network, material, 0.084, elbow, destination);
        path.add(new THREE.LineCurve3(elbow, destination));
      }
      const bead = assets.point(beads[edge.kind], 0.152);
      network.add(bead);
      this.routes.set(routeId(edge), { kind: edge.kind, material, bead, path, active: edge.active });
    }

    const tile = new THREE.Group();
    const selectionMaterial = assets.basic(SELECT_COLOR);
    for (const x of [-1, 1]) {
      for (const z of [-1, 1]) {
        const corner = new THREE.Vector3(x, 0.083, z);
        assets.stripe(tile, selectionMaterial, 0.046, corner, new THREE.Vector3(x * 0.64, 0.083, z));
        assets.stripe(tile, selectionMaterial, 0.046, corner, new THREE.Vector3(x, 0.083, z * 0.64));
      }
    }
    tile.visible = false;
    this.selectionTile = tile;
    this.worldGroup.add(tile);
    const midpoint = (world.gridSize - 1) / 2;
    this.cameraCenter.set(midpoint, 0.35, midpoint);
    this.zoom = 1;
    this.updateCamera(world.gridSize);
  }

  private updateFacility(facility: Facility) {
    const visual = this.facilities.get(facility.id);
    if (!visual) return;
    visual.beacon.visible = facility.health < 0.98 || /warning|throttled|shutdown|isolated|offline|damaged|suspended|no power/i.test(facility.status);
    if (facility.kelvin === null) return;
    const intensity = THREE.MathUtils.clamp((facility.kelvin - 285) / 73, 0, 1);
    const color = new THREE.Color("#5fc9e4").lerp(new THREE.Color(ALERT_COLOR), intensity);
    visual.heat.scale.set(1.12 + intensity * 0.56, 1, 1.12 + intensity * 0.56);
    visual.heatFill.color.copy(color);
    visual.heatFill.opacity = 0.16 + intensity * 0.21;
    visual.heatOutline.color.copy(color);
    visual.heatOutline.opacity = 0.44 + intensity * 0.41;
  }

  private updateRover(rover: Rover, time: number, duration: number) {
    const visual = this.rovers.get(rover.role);
    if (!visual) return;
    visual.station.visible = Boolean(rover.station);
    if (rover.station) visual.station.position.set(rover.station.x, 0, rover.station.z);
    visual.payload.visible = rover.cargo > 0;
    if (rover.role === SWARM_ROLE && this.swarm) {
      const site = rover.state === "working" && rover.targetId ? this.facilities.get(rover.targetId)?.group.position : undefined;
      this.swarm.site = site ? site.clone() : null;
      if (site) this.swarm.lastSite.copy(site);
    }
    visual.workRing.visible = rover.state === "working";
    if (visual.workRing.visible) {
      const segments = THREE.MathUtils.clamp(Math.round(rover.progress * WORK_RING_SEGMENTS), 1, WORK_RING_SEGMENTS);
      visual.workRing.geometry.setDrawRange(0, segments * 6);
    }
    if (visual.to.x === rover.x && visual.to.z === rover.z) return;
    const facing = Math.atan2(rover.x - visual.to.x, rover.z - visual.to.z);
    visual.group.rotation.y = facing;
    visual.from.copy(visual.group.position);
    visual.to.set(rover.x, 0, rover.z);
    visual.start = time;
    visual.duration = this.reducedMotion ? 1 : duration;
  }

  private updateRoutes() {
    for (const visual of this.facilities.values()) visual.heat.visible = this.layer === "heat";
    for (const route of this.routes.values()) {
      const highlighted = (this.layer === "power" && route.kind === "power") ||
        (this.layer === "heat" && route.kind === "cooling");
      route.material.opacity = highlighted ? (route.active ? 0.78 : 0.24) : (route.active ? 0.14 : 0.05);
      route.bead.visible = highlighted && route.active;
    }
  }

  private resize = () => {
    const { clientWidth, clientHeight } = this.host;
    if (!clientWidth || !clientHeight) return;
    this.width = clientWidth;
    this.height = clientHeight;
    this.updateCamera();
    if (!this.drawing) return;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.setSize(clientWidth, clientHeight, false);
    this.setGraphics({ width: this.renderer.domElement.width, height: this.renderer.domElement.height });
  };

  private updateCamera(size = this.frame?.world.gridSize ?? 32) {
    const aspect = this.width / this.height || 1.6;
    const span = Math.max(size * 0.96, size * 1.62 / aspect) / this.zoom;
    this.camera.left = -span * aspect / 2;
    this.camera.right = span * aspect / 2;
    this.camera.top = span / 2;
    this.camera.bottom = -span / 2;
    this.camera.updateProjectionMatrix();
    this.orientCamera(size);
  }

  private orientCamera(size = this.frame?.world.gridSize ?? 32) {
    const distance = size * 1.42;
    this.camera.position.set(
      this.cameraCenter.x + Math.sin(this.yaw) * Math.SQRT2 * distance,
      this.cameraCenter.y + distance,
      this.cameraCenter.z + Math.cos(this.yaw) * Math.SQRT2 * distance,
    );
    this.camera.lookAt(this.cameraCenter);
    this.camera.updateMatrixWorld();
  }

  /** True when the camera is fully zoomed out, which the World panel uses to hand back to the globe. */
  get atMinimumZoom() {
    return this.zoom <= 0.645;
  }

  zoomBy(factor: number) {
    this.zoom = THREE.MathUtils.clamp(this.zoom * factor, 0.64, 4.2);
    this.updateCamera();
  }

  rotate(direction: -1 | 1) {
    this.targetYaw += direction * Math.PI / 2;
  }

  overview() {
    const middle = ((this.frame?.world.gridSize ?? 32) - 1) / 2;
    this.cameraCenter.set(middle, 0.35, middle);
    this.zoom = 1;
    this.targetYaw = Math.PI / 4;
    this.updateCamera();
  }

  private pan(dx: number, dy: number) {
    const unitsPerPixel = (this.camera.top - this.camera.bottom) / (this.height || 1);
    this.cameraRight.setFromMatrixColumn(this.camera.matrixWorld, 0);
    this.cameraUp.setFromMatrixColumn(this.camera.matrixWorld, 1);
    this.cameraUp.y = 0;
    this.cameraUp.multiplyScalar(3 / 2);
    this.cameraCenter.addScaledVector(this.cameraRight, -dx * unitsPerPixel);
    this.cameraCenter.addScaledVector(this.cameraUp, dy * unitsPerPixel);
    const size = this.frame?.world.gridSize ?? 32;
    this.cameraCenter.x = THREE.MathUtils.clamp(this.cameraCenter.x, -size / 4, size * 1.25);
    this.cameraCenter.z = THREE.MathUtils.clamp(this.cameraCenter.z, -size / 4, size * 1.25);
    this.orientCamera();
  }

  private pick(x: number, y: number) {
    if (!this.drawing || !this.frame) return;
    const bounds = this.host.getBoundingClientRect();
    this.cursor.set((x - bounds.left) / bounds.width * 2 - 1, -(y - bounds.top) / bounds.height * 2 + 1);
    this.raycaster.setFromCamera(this.cursor, this.camera);
    const hit = this.raycaster.intersectObjects(this.pickable, true)[0];
    let object: THREE.Object3D | null | undefined = hit?.object;
    while (object && !object.userData.selection) object = object.parent;
    this.select((object?.userData.selection as Selection | undefined) ?? null);
  }

  private bindInput() {
    const signal = this.inputs.signal;
    this.host.addEventListener("wheel", (event) => {
      if (!this.drawing) return;
      event.preventDefault();
      this.zoomBy(Math.exp(THREE.MathUtils.clamp(-event.deltaY * 0.0014, -0.28, 0.28)));
    }, { passive: false, signal });
    this.host.addEventListener("pointerdown", (event) => {
      if (!this.drawing || event.button !== 0) return;
      const { clientX: x, clientY: y, pointerId: id } = event;
      this.host.setPointerCapture(id);
      if (event.pointerType === "touch") this.touches.set(id, { x, y });
      if (!this.pointer) this.pointer = { id, x, y, moved: false };
    }, { signal });
    this.host.addEventListener("pointermove", (event) => {
      const pointer = this.pointer;
      if (!pointer) return;
      const { clientX: x, clientY: y, pointerId: id } = event;
      const oldTouch = this.touches.get(id);
      if (oldTouch) {
        const other = [...this.touches].find(([otherId]) => otherId !== id)?.[1];
        this.touches.set(id, { x, y });
        if (other) {
          const before = Math.hypot(oldTouch.x - other.x, oldTouch.y - other.y);
          const after = Math.hypot(x - other.x, y - other.y);
          if (before > 8 && after > 8) this.zoomBy(after / before);
          pointer.moved = true;
          pointer.x = x;
          pointer.y = y;
          return;
        }
      }
      if (pointer.id !== id) return;
      if (!pointer.moved && Math.hypot(x - pointer.x, y - pointer.y) < 4) return;
      this.host.classList.add("is-dragging");
      this.pan(x - pointer.x, y - pointer.y);
      pointer.x = x;
      pointer.y = y;
      pointer.moved = true;
    }, { signal });
    const release = (event: PointerEvent) => {
      this.touches.delete(event.pointerId);
      if (this.pointer?.id !== event.pointerId) return;
      if (!this.pointer.moved && event.type === "pointerup") this.pick(event.clientX, event.clientY);
      const remaining = this.touches.entries().next().value;
      this.pointer = remaining ? { id: remaining[0], ...remaining[1], moved: true } : null;
      this.host.classList.remove("is-dragging");
    };
    this.host.addEventListener("pointerup", release, { signal });
    this.host.addEventListener("pointercancel", release, { signal });
    this.host.addEventListener("lostpointercapture", release, { signal });
    this.host.addEventListener("keydown", (event) => {
      const direction: Record<string, [number, number]> = {
        ArrowLeft: [48, 0], ArrowRight: [-48, 0], ArrowUp: [0, 48], ArrowDown: [0, -48],
      };
      const offset = direction[event.key];
      if (!offset) return;
      event.preventDefault();
      this.pan(...offset);
    }, { signal });
  }

  private draw = (now: number) => {
    if (!this.drawing || !this.active || !this.width || !this.height || document.hidden) return;
    try {
      const turn = shortestTurn(this.targetYaw - this.yaw);
      if (Math.abs(turn) > 0.001) {
        this.yaw += turn * (this.reducedMotion ? 1 : 0.24);
        this.orientCamera();
      }
      for (const rover of this.rovers.values()) {
        const alpha = THREE.MathUtils.clamp((now - rover.start) / rover.duration, 0, 1);
        rover.group.position.lerpVectors(rover.from, rover.to, alpha);
        if (rover.hull) this.hop(rover, now);
      }
      const sinceSnapshot = THREE.MathUtils.clamp((now - this.previousFrameAt) / 1000, 0, 0.4);
      const simTime = this.frame ? this.frame.world.simTime + sinceSnapshot * this.frame.speed : 0;
      let phase = 0;
      for (const route of this.routes.values()) {
        if (route.bead.visible) {
          route.path.getPoint((simTime * 0.56 + phase) % 1, route.bead.position);
          route.bead.position.y = 0.105;
          phase += 0.37;
        }
      }
      for (const visual of this.facilities.values()) {
        if (visual.beacon.visible) visual.beacon.rotation.y = this.reducedMotion ? 0 : now / 680;
      }
      this.moveSwarm(now, simTime);
      this.moveFleet();
      this.updateMarkers();
      this.renderer.render(this.scene, this.camera);
      if (this.frame) this.measure(now);
    } catch (error) {
      this.fail("error", backendError(error));
    }
  };

  /** One leap per cell travelled: height follows the distance covered, so a hopper always lands on cell centres. */
  private hop(rover: RoverVisual, now: number) {
    const step = rover.group.position.distanceTo(rover.last);
    rover.last.copy(rover.group.position);
    if (step > 1e-4) {
      rover.travelled += step;
      rover.lastMoveAt = now;
    } else if (now - rover.lastMoveAt > 400) {
      rover.travelled = Math.round(rover.travelled);
    }
    const lift = this.reducedMotion ? 0 : HOP_HEIGHT * Math.abs(Math.sin(Math.PI * rover.travelled));
    rover.hull!.position.y = lift;
    if (rover.flame) rover.flame.visible = lift > 0.03 && lift < HOP_HEIGHT * 0.55 && now - rover.lastMoveAt < 120;
  }

  /** Small bots stream out of the Thermal rover to circle the facility under repair, then return to it. */
  private moveSwarm(now: number, simTime: number) {
    const swarm = this.swarm;
    const carrier = this.rovers.get(SWARM_ROLE);
    if (!swarm || !carrier) return;
    const dt = swarm.lastAt ? Math.min(0.1, (now - swarm.lastAt) / 1000) : 0;
    swarm.lastAt = now;
    const goal = swarm.site ? 1 : 0;
    swarm.blend = this.reducedMotion ? goal : swarm.blend + (goal - swarm.blend) * Math.min(1, dt * 2.2);
    const visible = swarm.blend > 0.02;
    const reach = swarm.blend * swarm.blend * (3 - 2 * swarm.blend);
    const origin = carrier.group.position;
    const site = swarm.site ?? swarm.lastSite;
    swarm.bots.forEach((bot, index) => {
      bot.visible = visible;
      if (!visible) return;
      const spin = this.reducedMotion ? 0 : simTime * 0.45;
      const angle = (index / swarm.bots.length) * Math.PI * 2 + spin;
      const radius = 1.02 + (this.reducedMotion ? 0 : 0.12 * Math.sin(simTime * 1.7 + index * 1.9));
      let x = site.x + Math.cos(angle) * radius;
      let z = site.z + Math.sin(angle) * radius;
      for (const other of this.obstacles) {
        if (other.x === site.x && other.z === site.z) continue;
        const dx = x - other.x, dz = z - other.z, gap = Math.hypot(dx, dz);
        if (gap >= BOT_CLEARANCE || gap < 1e-6) continue;
        x = other.x + (dx / gap) * BOT_CLEARANCE;
        z = other.z + (dz / gap) * BOT_CLEARANCE;
      }
      bot.position.set(origin.x + (x - origin.x) * reach, 0.03, origin.z + (z - origin.z) * reach);
      bot.rotation.y = -angle;
      bot.scale.setScalar(0.5 + 0.8 * reach);
    });
  }

  /** Decorative support units: client-only, not selectable, never part of the simulation. */
  private addFleet(world: WorldSnapshot, assets: LunarModels, extras: readonly Cell[]) {
    const blocked = [...world.facilities, ...extras, ...world.rovers.flatMap((rover) => (rover.station ? [rover.station] : []))];
    ROBOTS.forEach((role, roleIndex) => {
      const seed = 9001 + roleIndex * 97;
      const loops = HOPPERS.has(role) ? hopLoops(world.gridSize, blocked, FLEET_PER_ROLE, seed) : roadLoops(world.roads, FLEET_PER_ROLE, seed);
      loops.forEach((loop, index) => {
        const { group, hull } = assets.rover(role);
        group.traverse((object) => { object.raycast = () => {}; });
        this.worldGroup.add(group);
        this.fleet.push({ group, hull, loop, offset: loop.total * ((index * 0.37 + roleIndex * 0.11) % 1), speed: FLEET_SPEED * (0.85 + index * 0.08) });
      });
    });
  }

  private moveFleet() {
    const clock = Date.now() / 1000;
    for (const unit of this.fleet) {
      const travelled = clock * unit.speed + unit.offset;
      const { x, z, heading } = sample(unit.loop, travelled);
      unit.group.position.set(x, 0, z);
      unit.group.rotation.y = heading;
      if (unit.hull) unit.hull.position.y = this.reducedMotion ? 0 : HOP_HEIGHT * Math.abs(Math.sin(Math.PI * travelled));
    }
  }

  private measure(now: number) {
    if (!this.sampleStart) {
      this.sampleStart = now;
      return;
    }
    this.sampleFrames += 1;
    if (now - this.sampleStart >= 1500) {
      this.setGraphics({ fps: Math.round(this.sampleFrames * 1000 / (now - this.sampleStart)) });
      this.sampleStart = now;
      this.sampleFrames = 0;
    }
  }

  private marker(element: HTMLElement, at: THREE.Vector3 | undefined, y: number) {
    if (!at) {
      element.hidden = true;
      return;
    }
    this.projection.set(at.x, y, at.z).project(this.camera);
    const { x, y: screenY } = this.projection;
    element.hidden = Math.abs(x) > 0.96 || Math.abs(screenY) > 0.89;
    if (element.hidden) return;
    const screenX = (x + 1) * this.width / 2;
    const baseline = (-screenY + 1) * this.height / 2;
    const bubble = element.querySelector<HTMLElement>(".rover-bubble")?.textContent;
    const halfWidth = Math.max(14 + ((element.dataset.pinText ?? element.textContent)?.length ?? 0) * 7, bubble ? 30 + bubble.length * 6.5 : 0) / 2;
    const left = screenX - halfWidth;
    const right = screenX + halfWidth;
    const labelHeight = bubble ? 48 : 22;
    let bottom = baseline - 5;
    for (let pass = 0; pass < this.pinLocations.length; pass++) {
      const obstruction = this.pinLocations.find((pin) => left < pin.right && right > pin.left && bottom > pin.top && bottom - labelHeight < pin.bottom);
      if (!obstruction) break;
      bottom = obstruction.top - 2;
    }
    if (bottom < labelHeight) {
      element.hidden = true;
      return;
    }
    const rise = baseline - 5 - bottom;
    element.style.setProperty("--marker-position", `translate(${screenX}px, ${baseline - rise}px)`);
    element.style.setProperty("--marker-rise", `${rise}px`);
    this.pinLocations.push({ left, right, top: bottom - labelHeight, bottom });
  }

  private updateMarkers() {
    this.pinLocations.length = 0;
    const selection = this.selection;
    const selectedFacility = selection?.kind === "facility" ? this.facilities.get(selection.id) : undefined;
    const selectedRover = selection?.kind === "rover" ? this.rovers.get(selection.id) : undefined;
    const selected = selectedFacility?.group.position ?? selectedRover?.group.position;
    if (this.selectionTile) {
      this.selectionTile.visible = Boolean(selected);
      if (selected) {
        this.selectionTile.position.copy(selected);
        this.selectionTile.scale.setScalar(selectedFacility ? 1.1 : 0.54);
      }
    }
    this.marker(this.markers.asset, selected, selectedFacility ? 1.6 : 1.04);
    const incident = this.frame?.world.incident;
    const incidentFacility = incident && incident.status !== "recovered" ? this.facilities.get(incident.targetId) : undefined;
    this.marker(this.markers.incident, incidentFacility === selectedFacility ? undefined : incidentFacility?.group.position, 1.7);
    for (const [role, rover] of this.rovers) {
      const marker = this.markers.rovers[role];
      if (marker) this.marker(marker, rover === selectedRover ? undefined : rover.group.position, 0.96);
    }
  }

  private clearMarkers() {
    this.markers.asset.hidden = true;
    this.markers.incident.hidden = true;
    for (const marker of Object.values(this.markers.rovers)) marker.hidden = true;
  }

  private dropWorld() {
    this.worldGroup.traverse((object) => {
      if (object instanceof THREE.InstancedMesh) object.dispose();
    });
    this.assets?.dispose();
    this.worldGroup.clear();
    this.swarm = null;
    this.fleet = [];
    this.obstacles = [];
    this.facilities.clear();
    this.rovers.clear();
    this.routes.clear();
    this.pickable = [];
  }

  dispose() {
    this.disposed = true;
    this.drawing = false;
    this.inputs.abort();
    this.observer.disconnect();
    this.dropWorld();
    for (const mesh of this.terrain) {
      mesh.geometry.dispose();
      mesh.material.map?.dispose();
      mesh.material.dispose();
    }
    this.clearMarkers();
    this.renderer.domElement.remove();
    void this.renderer.dispose().catch(() => undefined);
  }
}
