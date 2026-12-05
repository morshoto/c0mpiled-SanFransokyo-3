import * as THREE from "three/webgpu";
import type { Facility, Frame, NetworkEdge, RobotRole, Rover, RoverId, WorldSnapshot } from "../../../packages/contracts/src/index.ts";
import { extraFacilitySites } from "./expansion.ts";
import { buildLabel, buildState, raisedHeight } from "./construction.ts";
import { LunarModels, networkColor, roverColor } from "./world-models.ts";

export type MapLayer = "all" | "power" | "heat" | "surface";
export type CameraProjection = "perspective" | "orthographic";
export type Selection = { kind: "facility"; id: string } | { kind: "rover"; id: RoverId };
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
  rovers: Partial<Record<RoverId, HTMLElement>>;
  /** Container the scene adds its own construction-site pins to. */
  layer?: HTMLElement;
}

type Humanoid = ReturnType<LunarModels["humanoid"]>;

type BuildSiteVisual = {
  center: THREE.Vector3;
  height: number;
  pallet: THREE.Vector3;
  building: THREE.Group;
  blueprint: THREE.LineSegments;
  stakes: THREE.Group;
  scaffold: THREE.Group;
  deck: THREE.Group;
  sparks: THREE.Mesh[];
  doneRing: THREE.Mesh;
  doneMaterial: THREE.MeshBasicMaterial;
  halfDepth: number;
  drop: THREE.Vector3;
  deckSpot: THREE.Vector3;
  walkFrom: THREE.Vector3;
  carrier: Humanoid;
  builder: Humanoid;
  lift: THREE.Mesh;
  pin: HTMLElement | null;
  bubble: HTMLElement | null;
};

type FacilityVisual = {
  group: THREE.Group;
  beacon: THREE.Mesh;
  heat: THREE.Group;
  heatFill: THREE.MeshBasicMaterial;
  heatOutline: THREE.MeshBasicMaterial;
  alertRings: { mesh: THREE.Mesh; material: THREE.MeshBasicMaterial }[];
  alertPillar: THREE.Mesh;
  alertPillarMat: THREE.MeshBasicMaterial;
  alertMotes: THREE.Mesh[];
  abnormal: boolean;
  overheated: boolean;
};

type RoverVisual = {
  role: RobotRole;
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
  working: boolean;
  workTarget: THREE.Vector3 | null;
  workFx: THREE.Group;
  sparks: THREE.Mesh[];
  scanBeam: THREE.Mesh;
  scanMat: THREE.MeshBasicMaterial;
  transferRing: THREE.Mesh;
  transferMat: THREE.MeshBasicMaterial;
};

type SwarmVisual = {
  bots: THREE.Group[];
  site: THREE.Vector3 | null;
  lastSite: THREE.Vector3;
  blend: number;
  lastAt: number;
};

type RouteVisual = {
  kind: NetworkEdge["kind"];
  material: THREE.MeshBasicMaterial;
  beads: THREE.Mesh[];
  path: THREE.CurvePath<THREE.Vector3>;
  active: boolean;
};

type RecoveryWave = {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  startedAt: number;
};

const SELECT_COLOR = "#f4cb8b";
const ALERT_COLOR = "#ff8b74";
const RECOVERY_COLOR = "#7ce0b2";
const WORK_RING_SEGMENTS = 24;
const BEADS_PER_ROUTE = 3;
const DEFAULT_PITCH_3D = 0.56;
const DEFAULT_PITCH_ORTHO = Math.atan(1 / Math.SQRT2);
const MIN_PITCH = 0.30;
const MAX_PITCH = 1.24;
/** Seed for the decorative facilities that double the live campus build-out. */
const EXPANSION_SEED = 2026;
const HOP_HEIGHT = 0.42;
/** The rover that releases small service bots around the facility it repairs. */
const SWARM_ROLE: RobotRole = "THERMAL";
const SWARM_SIZE = 5;
/** How close (in cells) a service bot may come to the centre of a facility it is not repairing. */
const BOT_CLEARANCE = 1.35;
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
  private orthoCamera = new THREE.OrthographicCamera(-18, 18, 18, -18, 0.1, 350);
  private perspectiveCamera = new THREE.PerspectiveCamera(34, 1.6, 0.5, 500);
  private projectionMode: CameraProjection = "perspective";
  private cameraCenter = new THREE.Vector3(15.5, 0.35, 15.5);
  private cameraRight = new THREE.Vector3();
  private cameraUp = new THREE.Vector3();
  private yaw = Math.PI / 4;
  private targetYaw = this.yaw;
  private pitch = DEFAULT_PITCH_3D;
  private targetPitch = DEFAULT_PITCH_3D;
  private autoOrbit = false;
  private zoom = 1;
  private lastDrawAt = 0;
  private cursor = new THREE.Vector2();
  private projection = new THREE.Vector3();
  private raycaster = new THREE.Raycaster();
  private worldGroup = new THREE.Group();
  private assets: LunarModels | null = null;
  private facilities = new Map<string, FacilityVisual>();
  private rovers = new Map<RoverId, RoverVisual>();
  private swarm: SwarmVisual | null = null;
  private buildSites: BuildSiteVisual[] = [];
  /** Facility centres (real and decorative) that service bots keep clear of. */
  private obstacles: THREE.Vector3[] = [];
  private routes = new Map<string, RouteVisual>();
  private recoveryWave: RecoveryWave | null = null;
  private lastIncidentStatus: string | null = null;
  private pickable: THREE.Object3D[] = [];
  private selectionTile: THREE.Group | null = null;
  private selection: Selection | null = null;
  private layer: MapLayer = "all";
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
  private pointer: { id: number; x: number; y: number; moved: boolean; mode: "pan" | "orbit" } | null = null;
  private touches = new Map<number, { x: number; y: number }>();
  private reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  private terrain: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>[] = [];
  private pinLocations: { left: number; right: number; top: number; bottom: number }[] = [];

  private get activeCamera(): THREE.Camera {
    return this.projectionMode === "perspective" ? this.perspectiveCamera : this.orthoCamera;
  }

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

    // Subtle dust apron that grounds the campus into the lunar regolith without creating a hard perimeter.
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const context = canvas.getContext("2d")!;
    const gradient = context.createRadialGradient(128, 128, 36, 128, 128, 128);
    gradient.addColorStop(0, "rgba(44,44,42,0.34)");
    gradient.addColorStop(0.65, "rgba(44,44,42,0.14)");
    gradient.addColorStop(1, "rgba(44,44,42,0)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, 256, 256);
    const dust = new THREE.CanvasTexture(canvas);
    dust.colorSpace = THREE.SRGBColorSpace;
    const apron = new THREE.Mesh(
      new THREE.PlaneGeometry(54, 54),
      new THREE.MeshStandardMaterial({ map: dust, transparent: true, depthWrite: false, roughness: 1 }),
    );
    apron.rotation.x = -Math.PI / 2;
    apron.position.set(15.5, -0.005, 15.5);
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

  setProjection(mode: CameraProjection) {
    if (this.projectionMode === mode) return;
    this.projectionMode = mode;
    this.targetPitch = mode === "perspective" ? DEFAULT_PITCH_3D : DEFAULT_PITCH_ORTHO;
    if (this.reducedMotion) this.pitch = this.targetPitch;
    this.updateCamera();
  }

  setAutoOrbit(enabled: boolean) {
    this.autoOrbit = enabled;
  }

  update(frame: Frame) {
    const time = performance.now();
    if (frame.world.simulationId !== this.frame?.world.simulationId) {
      this.lastIncidentStatus = null;
      this.createWorld(frame.world, time);
    }
    const duration = THREE.MathUtils.clamp(time - this.previousFrameAt, 85, 330);
    const incident = frame.world.incident;
    if (incident?.status === "recovered" && this.lastIncidentStatus && this.lastIncidentStatus !== "recovered") {
      this.triggerRecoveryWave(incident.targetId, time);
    }
    this.lastIncidentStatus = incident?.status ?? null;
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
    this.addBuildSites(world, assets, extras);
    const heatDisk = assets.rememberGeometry(new THREE.CircleGeometry(1, 24));
    const heatRing = assets.rememberGeometry(new THREE.RingGeometry(0.94, 1, 25));
    const alertRingGeometry = assets.rememberGeometry(new THREE.RingGeometry(0.84, 1, 28));
    const alertPillarGeometry = assets.rememberGeometry(new THREE.CylinderGeometry(0.28, 0.44, 3.6, 16, 1, true));
    const moteGeometry = assets.rememberGeometry(new THREE.BoxGeometry(0.09, 0.09, 0.09));
    const sparkGeometry = assets.rememberGeometry(new THREE.BoxGeometry(0.065, 0.065, 0.065));
    const scanBeamGeometry = assets.rememberGeometry(new THREE.ConeGeometry(0.58, 1.45, 16, 1, true));
    const beaconGeometry = assets.rememberGeometry(new THREE.OctahedronGeometry(0.18));
    const beaconMaterial = assets.basic(ALERT_COLOR);
    const alertMoteMaterial = assets.basic("#ff9f72", 0.82);
    const sparkMaterial = assets.basic("#ffe79a", 0.92);

    for (const facility of world.facilities) {
      const group = assets.facility(facility.kind);
      group.position.set(facility.x, 0, facility.z);
      group.userData.selection = { kind: "facility", id: facility.id } satisfies Selection;
      this.worldGroup.add(group);
      this.pickable.push(group);
      const beacon = new THREE.Mesh(beaconGeometry, beaconMaterial);
      beacon.position.set(facility.x, 1.38, facility.z);
      this.worldGroup.add(beacon);

      const alertRings = [0, 1].map(() => {
        const material = assets.basic("#ff6b57", 0.65);
        const mesh = new THREE.Mesh(alertRingGeometry, material);
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.set(facility.x, 0.084, facility.z);
        mesh.visible = false;
        this.worldGroup.add(mesh);
        return { mesh, material };
      });
      const alertPillarMat = assets.basic("#ff7b64", 0.16);
      alertPillarMat.side = THREE.DoubleSide;
      const alertPillar = new THREE.Mesh(alertPillarGeometry, alertPillarMat);
      alertPillar.position.set(facility.x, 1.85, facility.z);
      alertPillar.visible = false;
      this.worldGroup.add(alertPillar);

      const alertMotes = Array.from({ length: 6 }, () => {
        const mote = new THREE.Mesh(moteGeometry, alertMoteMaterial);
        mote.position.set(facility.x, 0.7, facility.z);
        mote.visible = false;
        this.worldGroup.add(mote);
        return mote;
      });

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
      this.facilities.set(facility.id, {
        group, beacon, heat, heatFill, heatOutline,
        alertRings, alertPillar, alertPillarMat, alertMotes,
        abnormal: false, overheated: false,
      });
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
      group.userData.selection = { kind: "rover", id: rover.id } satisfies Selection;

      const workFx = new THREE.Group();
      workFx.visible = false;
      const sparks = Array.from({ length: 8 }, () => {
        const spark = new THREE.Mesh(sparkGeometry, sparkMaterial);
        spark.visible = false;
        workFx.add(spark);
        return spark;
      });
      const scanMat = assets.basic("#8cf0c8", 0.22);
      scanMat.side = THREE.DoubleSide;
      const scanBeam = new THREE.Mesh(scanBeamGeometry, scanMat);
      scanBeam.rotation.x = Math.PI / 2;
      scanBeam.visible = false;
      workFx.add(scanBeam);
      const transferMat = assets.basic("#7fd4ff", 0.6);
      const transferRing = new THREE.Mesh(alertRingGeometry, transferMat);
      transferRing.rotation.x = -Math.PI / 2;
      transferRing.visible = false;
      workFx.add(transferRing);
      this.worldGroup.add(workFx);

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
      this.rovers.set(rover.id, {
        role: rover.role, group, payload, workRing, station,
        from: group.position.clone(), to: group.position.clone(), start: time, duration: 1,
        hull, flame, last: group.position.clone(), travelled: 0, lastMoveAt: 0,
        working: false, workTarget: null, workFx, sparks, scanBeam, scanMat, transferRing, transferMat,
      });
    }
    const bots = Array.from({ length: SWARM_SIZE }, () => {
      const bot = assets.minibot(SWARM_ROLE);
      bot.visible = false;
      this.worldGroup.add(bot);
      return bot;
    });
    this.swarm = { bots, site: null, lastSite: new THREE.Vector3(), blend: 0, lastAt: 0 };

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
      const routeBeads = Array.from({ length: BEADS_PER_ROUTE }, () => {
        const bead = assets.point(beads[edge.kind], 0.165);
        network.add(bead);
        return bead;
      });
      this.routes.set(routeId(edge), { kind: edge.kind, material, beads: routeBeads, path, active: edge.active });
    }

    const recoveryMat = assets.basic(RECOVERY_COLOR, 0);
    const recoveryMesh = new THREE.Mesh(alertRingGeometry, recoveryMat);
    recoveryMesh.rotation.x = -Math.PI / 2;
    recoveryMesh.position.set(15.5, 0.09, 15.5);
    recoveryMesh.visible = false;
    this.worldGroup.add(recoveryMesh);
    this.recoveryWave = { mesh: recoveryMesh, material: recoveryMat, startedAt: 0 };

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

  private triggerRecoveryWave(targetId: string, now: number) {
    const wave = this.recoveryWave;
    const site = this.facilities.get(targetId)?.group.position;
    if (!wave || !site) return;
    wave.mesh.position.set(site.x, 0.09, site.z);
    wave.startedAt = now;
    wave.mesh.visible = true;
  }

  private updateFacility(facility: Facility) {
    const visual = this.facilities.get(facility.id);
    if (!visual) return;
    const abnormal = facility.health < 0.98 || /warning|throttled|shutdown|isolated|offline|damaged|suspended|no power/i.test(facility.status);
    visual.abnormal = abnormal;
    visual.overheated = facility.kelvin !== null && facility.kelvin >= 340;
    visual.beacon.visible = abnormal;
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
    const visual = this.rovers.get(rover.id);
    if (!visual) return;
    visual.station.visible = Boolean(rover.station);
    if (rover.station) visual.station.position.set(rover.station.x, 0, rover.station.z);
    visual.payload.visible = rover.cargo > 0;
    const targetPos = rover.targetId ? this.facilities.get(rover.targetId)?.group.position : undefined;
    visual.working = rover.state === "working";
    visual.workTarget = visual.working && targetPos ? targetPos.clone() : null;
    if (rover.id === SWARM_ROLE && this.swarm) {
      const site = visual.working ? targetPos : undefined;
      this.swarm.site = site ? site.clone() : null;
      if (site) this.swarm.lastSite.copy(site);
    }
    visual.workRing.visible = visual.working;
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
    const showPower = this.layer === "all" || this.layer === "power";
    const showCooling = this.layer === "all" || this.layer === "heat";
    for (const visual of this.facilities.values()) visual.heat.visible = showCooling;
    for (const route of this.routes.values()) {
      const highlighted = (showPower && route.kind === "power") || (showCooling && route.kind === "cooling");
      route.material.opacity = highlighted ? (route.active ? 0.78 : 0.22) : (route.active ? 0.14 : 0.05);
      for (const bead of route.beads) bead.visible = highlighted && route.active;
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
    this.orthoCamera.left = -span * aspect / 2;
    this.orthoCamera.right = span * aspect / 2;
    this.orthoCamera.top = span / 2;
    this.orthoCamera.bottom = -span / 2;
    this.orthoCamera.updateProjectionMatrix();
    this.perspectiveCamera.aspect = aspect;
    this.perspectiveCamera.updateProjectionMatrix();
    this.orientCamera(size);
  }

  private orientCamera(size = this.frame?.world.gridSize ?? 32) {
    const distance = this.projectionMode === "perspective"
      ? (size * 1.48) / this.zoom
      : size * 1.42;
    const horizontal = Math.cos(this.pitch) * distance;
    const x = this.cameraCenter.x + Math.sin(this.yaw) * horizontal;
    const y = this.cameraCenter.y + Math.sin(this.pitch) * distance;
    const z = this.cameraCenter.z + Math.cos(this.yaw) * horizontal;
    for (const cam of [this.orthoCamera, this.perspectiveCamera]) {
      cam.position.set(x, y, z);
      cam.lookAt(this.cameraCenter);
      cam.updateMatrixWorld();
    }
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
    this.targetPitch = this.projectionMode === "perspective" ? DEFAULT_PITCH_3D : DEFAULT_PITCH_ORTHO;
    this.updateCamera();
  }

  private pan(dx: number, dy: number) {
    const cam = this.activeCamera;
    let unitsPerPixel: number;
    if (this.projectionMode === "perspective") {
      const dist = this.perspectiveCamera.position.distanceTo(this.cameraCenter);
      unitsPerPixel = (2 * dist * Math.tan(THREE.MathUtils.degToRad(this.perspectiveCamera.fov / 2))) / (this.height || 1);
    } else {
      unitsPerPixel = (this.orthoCamera.top - this.orthoCamera.bottom) / (this.height || 1);
    }
    this.cameraRight.setFromMatrixColumn(cam.matrixWorld, 0);
    this.cameraUp.setFromMatrixColumn(cam.matrixWorld, 1);
    this.cameraUp.y = 0;
    if (this.cameraUp.lengthSq() > 1e-6) this.cameraUp.normalize();
    this.cameraUp.multiplyScalar(1 / Math.max(0.35, Math.sin(this.pitch)));
    this.cameraCenter.addScaledVector(this.cameraRight, -dx * unitsPerPixel);
    this.cameraCenter.addScaledVector(this.cameraUp, dy * unitsPerPixel);
    const size = this.frame?.world.gridSize ?? 32;
    this.cameraCenter.x = THREE.MathUtils.clamp(this.cameraCenter.x, -size / 4, size * 1.25);
    this.cameraCenter.z = THREE.MathUtils.clamp(this.cameraCenter.z, -size / 4, size * 1.25);
    this.orientCamera();
  }

  private orbitBy(dx: number, dy: number) {
    this.targetYaw -= dx * 0.007;
    this.targetPitch = THREE.MathUtils.clamp(this.targetPitch + dy * 0.0055, MIN_PITCH, MAX_PITCH);
  }

  private pick(x: number, y: number) {
    if (!this.drawing || !this.frame) return;
    const bounds = this.host.getBoundingClientRect();
    this.cursor.set((x - bounds.left) / bounds.width * 2 - 1, -(y - bounds.top) / bounds.height * 2 + 1);
    this.raycaster.setFromCamera(this.cursor, this.activeCamera);
    const hit = this.raycaster.intersectObjects(this.pickable, true)[0];
    let object: THREE.Object3D | null | undefined = hit?.object;
    while (object && !object.userData.selection) object = object.parent;
    this.select((object?.userData.selection as Selection | undefined) ?? null);
  }

  private bindInput() {
    const signal = this.inputs.signal;
    this.host.addEventListener("contextmenu", (event) => {
      if (this.drawing) event.preventDefault();
    }, { signal });
    this.host.addEventListener("wheel", (event) => {
      if (!this.drawing) return;
      event.preventDefault();
      this.zoomBy(Math.exp(THREE.MathUtils.clamp(-event.deltaY * 0.0014, -0.28, 0.28)));
    }, { passive: false, signal });
    this.host.addEventListener("pointerdown", (event) => {
      if (!this.drawing) return;
      if (event.button !== 0 && event.button !== 2) return;
      const { clientX: x, clientY: y, pointerId: id } = event;
      this.host.setPointerCapture(id);
      if (event.pointerType === "touch") this.touches.set(id, { x, y });
      const mode: "pan" | "orbit" = event.button === 2 || event.shiftKey || event.altKey ? "orbit" : "pan";
      if (!this.pointer) this.pointer = { id, x, y, moved: false, mode };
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
      if (pointer.mode === "orbit") this.orbitBy(x - pointer.x, y - pointer.y);
      else this.pan(x - pointer.x, y - pointer.y);
      pointer.x = x;
      pointer.y = y;
      pointer.moved = true;
    }, { signal });
    const release = (event: PointerEvent) => {
      this.touches.delete(event.pointerId);
      if (this.pointer?.id !== event.pointerId) return;
      if (!this.pointer.moved && this.pointer.mode === "pan" && event.type === "pointerup") this.pick(event.clientX, event.clientY);
      const remaining = this.touches.entries().next().value;
      this.pointer = remaining ? { id: remaining[0], ...remaining[1], moved: true, mode: "pan" } : null;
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

  /**
   * Expansion sites start as bare ground with stakes; a pair of humanoid construction robots surveys,
   * raises and commissions them one after another (see construction.ts). The carrier walks modules from
   * a pallet and hoists them up; the builder rides the scaffold deck and welds them in. Display-only: the
   * simulation never sees these sites.
   */
  private addBuildSites(_world: WorldSnapshot, assets: LunarModels, extras: readonly { x: number; z: number; kind: Facility["kind"] }[]) {
    const bounds = new THREE.Box3();
    const size = new THREE.Vector3();
    for (const site of extras) {
      const building = assets.facility(site.kind);
      building.traverse((object) => { object.raycast = () => {}; });
      bounds.setFromObject(building).getSize(size);
      const width = Math.min(1.9, Math.max(0.7, size.x));
      const depth = Math.min(1.9, Math.max(0.7, size.z));
      const height = Math.min(2.4, Math.max(0.5, size.y));
      building.position.set(site.x, 0, site.z);
      const kit = assets.constructionKit(width, depth, height);
      kit.blueprint.position.x = site.x;
      kit.blueprint.position.z = site.z;
      kit.stakes.position.set(site.x, 0, site.z);
      kit.scaffold.position.set(site.x, 0, site.z);
      kit.doneRing.position.set(site.x, 0.04, site.z);
      const pallet = new THREE.Vector3(site.x + width / 2 + 0.55, 0, site.z + depth / 2 + 0.3);
      for (const [dx, dy, dz] of [[0, 0.06, 0], [0.18, 0.06, 0.02], [0.08, 0.18, 0.01]] as const) {
        const stock = assets.module();
        stock.position.set(pallet.x + dx + 0.12, dy, pallet.z + dz);
        kit.stakes.attach(stock);
      }
      const carrier = assets.humanoid();
      const builder = assets.humanoid();
      const lift = assets.module();
      this.worldGroup.add(building, kit.blueprint, kit.stakes, kit.scaffold, kit.doneRing, carrier.group, builder.group, lift);

      let pin: HTMLElement | null = null;
      let bubble: HTMLElement | null = null;
      if (this.markers.layer) {
        pin = document.createElement("span");
        pin.className = "map-pin build-pin";
        pin.dataset.pinText = "+";
        pin.hidden = true;
        pin.textContent = "+";
        bubble = document.createElement("span");
        bubble.className = "rover-bubble is-build";
        pin.appendChild(bubble);
        this.markers.layer.appendChild(pin);
      }
      this.buildSites.push({
        center: new THREE.Vector3(site.x, 0, site.z),
        height,
        pallet,
        building,
        blueprint: kit.blueprint,
        stakes: kit.stakes,
        scaffold: kit.scaffold,
        deck: kit.deck,
        sparks: kit.sparks,
        doneRing: kit.doneRing,
        doneMaterial: kit.doneMaterial,
        halfDepth: depth / 2,
        drop: new THREE.Vector3(site.x + width * 0.22, 0, site.z + depth / 2 + 0.34),
        deckSpot: new THREE.Vector3(site.x - width * 0.12, 0, site.z + depth / 2 + 0.06),
        walkFrom: new THREE.Vector3(site.x + width / 2 + 2.4, 0, site.z + depth / 2 + 1.7),
        carrier, builder, lift, pin, bubble,
      });
    }
  }

  /** Walk (or stand) a humanoid from one point to another; returns true while it is moving. */
  private stride(robot: Humanoid, from: THREE.Vector3, to: THREE.Vector3, t: number, clock: number, carrying: boolean, motion: number) {
    const clamped = THREE.MathUtils.clamp(t, 0, 1);
    robot.group.position.lerpVectors(from, to, clamped);
    const moving = clamped > 0 && clamped < 1 && from.distanceToSquared(to) > 1e-4;
    if (moving) robot.group.rotation.y = Math.atan2(to.x - from.x, to.z - from.z);
    const swing = moving ? Math.sin(clock * 11) * 0.6 * motion : 0;
    robot.legL.rotation.x = swing;
    robot.legR.rotation.x = -swing;
    robot.armL.rotation.x = carrying ? -1.15 : -swing * 0.8;
    robot.armR.rotation.x = carrying ? -1.15 : swing * 0.8;
    robot.group.position.y += moving ? Math.abs(Math.sin(clock * 11)) * 0.015 * motion : 0;
    robot.armR.rotation.z = 0;
    robot.held.visible = carrying;
    return moving;
  }

  private face(robot: Humanoid, target: THREE.Vector3) {
    robot.group.rotation.y = Math.atan2(target.x - robot.group.position.x, target.z - robot.group.position.z);
  }

  private updateConstruction(simTime: number, clock: number) {
    const motion = this.reducedMotion ? 0 : 1;
    const ease = (t: number) => {
      const c = THREE.MathUtils.clamp(t, 0, 1);
      return c * c * (3 - 2 * c);
    };
    this.buildSites.forEach((site, index) => {
      const state = buildState(index, simTime);
      const { stage, local } = state;
      const active = stage === "survey" || stage === "raise" || stage === "finish";
      const blueprintMaterial = site.blueprint.material as THREE.LineBasicMaterial;
      const raised = stage === "raise" ? raisedHeight(local) : 1;
      const top = site.height * raised;

      site.building.visible = stage === "raise" || stage === "finish" || stage === "built";
      site.building.scale.y = Math.max(0.02, raised);

      site.blueprint.visible = stage !== "planned" && stage !== "built" && !(stage === "finish" && local > 0.6);
      blueprintMaterial.opacity = stage === "survey" ? 0.35 + 0.3 * (0.5 + 0.5 * Math.sin(clock * 6 * motion))
        : stage === "raise" ? 0.32 : 0.32 * (1 - local / 0.6);
      site.stakes.visible = stage === "planned" || stage === "survey" || stage === "raise";

      site.scaffold.visible = stage === "raise" || (stage === "finish" && local < 0.35);
      const scaffoldTop = stage === "raise" ? Math.max(0.12, top + 0.12)
        : stage === "finish" ? (site.height + 0.12) * Math.max(0, 1 - local / 0.35) : 0;
      if (site.scaffold.visible) {
        site.scaffold.scale.y = Math.max(0.01, scaffoldTop);
        site.deck.position.y = 1;
      }

      site.doneRing.visible = stage === "finish";
      if (site.doneRing.visible) {
        site.doneRing.scale.setScalar(0.7 + local * 1.4);
        site.doneMaterial.opacity = 0.85 * (1 - local);
      }

      site.carrier.group.visible = active;
      site.builder.group.visible = active;
      site.lift.visible = false;
      let welding = false;
      if (!active) {
        for (const spark of site.sparks) spark.visible = false;
        return;
      }

      const lookAt = new THREE.Vector3(site.center.x, 0, site.center.z);
      if (stage === "survey") {
        // Both walk in from the road side; the carrier then points out the footprint.
        this.stride(site.carrier, site.walkFrom, site.drop, local / 0.6, clock, false, motion);
        this.stride(site.builder, site.walkFrom, site.deckSpot, (local - 0.08) / 0.6, clock, false, motion);
        if (local >= 0.6) {
          this.face(site.carrier, lookAt);
          this.face(site.builder, lookAt);
          site.carrier.armR.rotation.x = -1.5 - 0.25 * Math.sin(clock * 3) * motion;
          site.carrier.armR.rotation.z = 0.25 * Math.sin(clock * 1.7) * motion;
        }
      } else if (stage === "raise") {
        const cycle = (((state.since % 3.4) + 3.4) % 3.4) / 3.4;
        const placeAt = new THREE.Vector3(site.center.x, Math.max(0.06, top - 0.04), site.center.z + site.halfDepth - 0.14);
        site.carrier.armR.rotation.z = 0;
        if (cycle < 0.36) {
          this.stride(site.carrier, site.pallet, site.drop, ease(cycle / 0.36), clock, true, motion);
        } else if (cycle < 0.6) {
          // Hoist: arms sweep overhead and the module rises to the builder on the deck.
          this.stride(site.carrier, site.drop, site.drop, 1, clock, false, motion);
          this.face(site.carrier, lookAt);
          const hoist = ease((cycle - 0.36) / 0.12);
          site.carrier.armL.rotation.x = site.carrier.armR.rotation.x = -1.15 - 1.75 * hoist;
          site.carrier.held.visible = hoist < 0.5;
          if (hoist >= 0.5) {
            const rise = ease((cycle - 0.42) / 0.18);
            const hands = new THREE.Vector3(site.drop.x, 0.66, site.drop.z);
            site.lift.position.lerpVectors(hands, placeAt, rise);
            site.lift.position.y += Math.sin(rise * Math.PI) * 0.25;
            site.lift.visible = rise < 1;
          }
        } else {
          this.stride(site.carrier, site.drop, site.pallet, ease((cycle - 0.6) / 0.36), clock, false, motion);
        }

        const deck = site.deckSpot.clone();
        deck.y = scaffoldTop;
        this.stride(site.builder, deck, deck, 1, clock, false, motion);
        this.face(site.builder, lookAt);
        if (cycle >= 0.5 && cycle < 0.62) {
          site.builder.armL.rotation.x = site.builder.armR.rotation.x = -1.6;
        } else if (cycle >= 0.62 && cycle < 0.9) {
          welding = true;
          site.builder.armL.rotation.x = -0.9;
          site.builder.armR.rotation.x = -1.25 + 0.12 * Math.sin(clock * 14) * motion;
        }
      } else {
        // Ride the scaffold deck down, then both walk back out to the road.
        const deck = site.deckSpot.clone();
        deck.y = scaffoldTop;
        if (local < 0.35) {
          this.stride(site.builder, deck, deck, 1, clock, false, motion);
          this.stride(site.carrier, site.drop, site.drop, 1, clock, false, motion);
          this.face(site.builder, lookAt);
          this.face(site.carrier, lookAt);
        } else {
          const t = (local - 0.35) / 0.6;
          this.stride(site.builder, site.deckSpot, site.walkFrom, t, clock, false, motion);
          this.stride(site.carrier, site.drop, site.walkFrom, t - 0.06, clock, false, motion);
        }
        site.carrier.armR.rotation.z = 0;
      }

      site.sparks.forEach((spark, sparkIndex) => {
        spark.visible = welding && motion > 0 && Math.sin(clock * 37 + sparkIndex * 2.1) > 0.1;
        if (spark.visible) {
          const angle = clock * 9 + sparkIndex * 1.26;
          const level = scaffoldTop > 0 ? Math.max(0.02, top - 0.02) / scaffoldTop : 1;
          spark.position.set(site.deckSpot.x - site.center.x + Math.cos(angle) * 0.07, level, site.halfDepth - 0.16 + Math.sin(angle) * 0.05);
        }
      });
    });
  }

  private draw = (now: number) => {
    if (!this.drawing || !this.active || !this.width || !this.height || document.hidden) return;
    try {
      const dt = this.lastDrawAt ? Math.min(0.08, (now - this.lastDrawAt) / 1000) : 0;
      this.lastDrawAt = now;
      if (this.autoOrbit && !this.pointer && !this.reducedMotion) {
        this.targetYaw += dt * 0.18;
        if (this.projectionMode === "perspective") {
          this.targetPitch = DEFAULT_PITCH_3D + Math.sin(now * 0.00035) * 0.06;
        }
      }
      const turn = shortestTurn(this.targetYaw - this.yaw);
      const pitchDelta = this.targetPitch - this.pitch;
      if (Math.abs(turn) > 0.0005 || Math.abs(pitchDelta) > 0.0005) {
        const blend = this.reducedMotion ? 1 : 0.22;
        this.yaw += turn * blend;
        this.pitch += pitchDelta * blend;
        this.orientCamera();
      }
      for (const rover of this.rovers.values()) {
        const alpha = THREE.MathUtils.clamp((now - rover.start) / rover.duration, 0, 1);
        rover.group.position.lerpVectors(rover.from, rover.to, alpha);
        if (rover.hull) this.hop(rover, now);
      }
      const sinceSnapshot = THREE.MathUtils.clamp((now - this.previousFrameAt) / 1000, 0, 0.4);
      const simTime = this.frame ? this.frame.world.simTime + sinceSnapshot * this.frame.speed : 0;
      const clock = now / 1000;
      let phase = 0;
      for (const route of this.routes.values()) {
        route.beads.forEach((bead, beadIndex) => {
          if (bead.visible) {
            const offset = beadIndex / route.beads.length;
            route.path.getPoint((simTime * 0.48 + clock * 0.12 + phase + offset) % 1, bead.position);
            bead.position.y = 0.105;
          }
        });
        phase += 0.37;
      }
      this.animateEffects(now, clock);
      this.moveSwarm(now, simTime);
      this.updateConstruction(simTime, clock);
      this.updateMarkers();
      this.renderer.render(this.scene, this.activeCamera);
      if (this.frame) this.measure(now);
    } catch (error) {
      this.fail("error", backendError(error));
    }
  };

  private animateEffects(now: number, clock: number) {
    for (const visual of this.facilities.values()) {
      if (visual.beacon.visible) visual.beacon.rotation.y = this.reducedMotion ? 0 : now / 680;
      const showAlert = visual.abnormal;
      visual.alertPillar.visible = showAlert;
      if (showAlert) {
        const pulse = this.reducedMotion ? 0.16 : 0.11 + 0.11 * (0.5 + 0.5 * Math.sin(clock * 4.2));
        visual.alertPillarMat.opacity = pulse;
      }
      visual.alertRings.forEach((ring, index) => {
        ring.mesh.visible = showAlert;
        if (!showAlert) return;
        const cycle = this.reducedMotion ? 0.45 : (clock * 0.65 + index * 0.5) % 1;
        const scale = 0.9 + cycle * 2.2;
        ring.mesh.scale.set(scale, scale, 1);
        ring.material.opacity = (1 - cycle) * 0.68;
      });
      const showMotes = (showAlert || visual.overheated) && !this.reducedMotion;
      visual.alertMotes.forEach((mote, index) => {
        mote.visible = showMotes;
        if (!showMotes) return;
        const cycle = (clock * 0.85 + index / visual.alertMotes.length) % 1;
        const angle = index * 1.7 + clock * 1.4;
        const radius = 0.25 + cycle * 0.45;
        mote.position.set(
          visual.group.position.x + Math.cos(angle) * radius,
          0.65 + cycle * 2.0,
          visual.group.position.z + Math.sin(angle) * radius,
        );
        const s = 1 - cycle * 0.65;
        mote.scale.setScalar(s);
      });
    }

    for (const rover of this.rovers.values()) {
      const active = rover.working && rover.workTarget !== null;
      rover.workFx.visible = active;
      if (!active || !rover.workTarget) continue;
      const origin = rover.group.position;
      const target = rover.workTarget;
      const midX = (origin.x + target.x) * 0.5;
      const midZ = (origin.z + target.z) * 0.5;
      const isScanner = rover.role === "INSPECTOR";
      const isCargo = rover.role === "CARGO";
      const isSparks = !isScanner && !isCargo;

      rover.scanBeam.visible = isScanner;
      if (isScanner) {
        const sweep = this.reducedMotion ? 0 : Math.sin(clock * 5.2) * 0.28;
        const heading = Math.atan2(target.x - origin.x, target.z - origin.z) + sweep;
        rover.scanBeam.position.set(midX, 0.52, midZ);
        rover.scanBeam.rotation.set(Math.PI / 2, 0, -heading);
        rover.scanMat.opacity = this.reducedMotion ? 0.2 : 0.16 + 0.12 * Math.sin(clock * 8);
      }

      rover.transferRing.visible = isCargo;
      if (isCargo) {
        const cycle = this.reducedMotion ? 0.4 : (clock * 1.1) % 1;
        rover.transferRing.position.set(origin.x + (target.x - origin.x) * cycle, 0.14 + Math.sin(cycle * Math.PI) * 0.26, origin.z + (target.z - origin.z) * cycle);
        const s = 0.35 + Math.sin(cycle * Math.PI) * 0.32;
        rover.transferRing.scale.set(s, s, 1);
        rover.transferMat.opacity = Math.sin(cycle * Math.PI) * 0.72;
      }

      rover.sparks.forEach((spark, index) => {
        spark.visible = isSparks && !this.reducedMotion;
        if (!spark.visible) return;
        const cycle = (clock * 2.4 + index / rover.sparks.length) % 1;
        const angle = index * 2.399 + Math.floor(clock * 3) * 0.7;
        const spread = cycle * 0.72;
        spark.position.set(
          midX + Math.cos(angle) * spread,
          0.42 + Math.sin(cycle * Math.PI) * 0.65,
          midZ + Math.sin(angle) * spread,
        );
        spark.scale.setScalar(1 - cycle * 0.75);
      });
    }

    const wave = this.recoveryWave;
    if (wave && wave.mesh.visible) {
      const progress = (now - wave.startedAt) / 1800;
      if (progress >= 1) {
        wave.mesh.visible = false;
      } else {
        const scale = 0.8 + progress * 6.8;
        wave.mesh.scale.set(scale, scale, 1);
        wave.material.opacity = (1 - progress) * 0.8;
      }
    }
  }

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
    this.projection.set(at.x, y, at.z).project(this.activeCamera);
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
    const sinceSnapshot = THREE.MathUtils.clamp((performance.now() - this.previousFrameAt) / 1000, 0, 0.4);
    const simTime = this.frame ? this.frame.world.simTime + sinceSnapshot * this.frame.speed : 0;
    this.buildSites.forEach((site, index) => {
      if (!site.pin || !site.bubble) return;
      const label = buildLabel(buildState(index, simTime));
      if (site.bubble.textContent !== label) site.bubble.textContent = label;
      this.marker(site.pin, label ? site.center : undefined, site.height + 0.35);
    });
  }

  private clearMarkers() {
    this.markers.asset.hidden = true;
    this.markers.incident.hidden = true;
    for (const marker of Object.values(this.markers.rovers)) marker.hidden = true;
    for (const site of this.buildSites) if (site.pin) site.pin.hidden = true;
  }

  private dropWorld() {
    this.worldGroup.traverse((object) => {
      if (object instanceof THREE.InstancedMesh) object.dispose();
    });
    this.assets?.dispose();
    this.worldGroup.clear();
    this.swarm = null;
    for (const site of this.buildSites) site.pin?.remove();
    this.buildSites = [];
    this.obstacles = [];
    this.recoveryWave = null;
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
