import * as THREE from "three/webgpu";
import type { Cell, FacilityKind, RobotRole } from "../../../packages/contracts/src/index.ts";
import { HOPPERS } from "../../../packages/contracts/src/index.ts";

type BoxSize = [width: number, height: number, depth: number];
type XYZ = [x: number, y: number, z: number];

export const roverColor: Record<RobotRole, string> = {
  GRID: "#ecc274", THERMAL: "#f49079", CARGO: "#92c8f1", INSPECTOR: "#9ee2ba",
};

export const networkColor = {
  power: "#f1c373", cooling: "#6fc9e7", communications: "#80ceb0",
};

function surfaceTexture(size: number, roads: readonly Cell[], facilities: readonly Cell[]) {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 1024;
  const context = canvas.getContext("2d")!;
  const pixels = context.createImageData(canvas.width, canvas.height);
  let seed = 134059;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const wave = Math.sin(x * 0.012 + Math.cos(y * 0.023)) * 4 + Math.sin(y * 0.017 + x * 0.011) * 5;
      const intensity = 58 + wave + (random() - 0.5) * 24;
      const index = (y * canvas.width + x) * 4;
      pixels.data[index] = intensity;
      pixels.data[index + 1] = intensity + 1;
      pixels.data[index + 2] = intensity + 3;
      pixels.data[index + 3] = 92;
    }
  }
  context.putImageData(pixels, 0, 0);

  const occupied = [...roads, ...facilities];
  const cellPixels = canvas.width / size;
  for (let i = 0; i < 43; i++) {
    const x = random() * size;
    const z = random() * size;
    const radius = 0.24 + random() ** 2 * 1.45;
    if (occupied.some((cell) => Math.hypot(x - cell.x - 0.5, z - cell.z - 0.5) < radius + 0.38)) continue;
    const cx = x * cellPixels;
    const cy = z * cellPixels;
    const r = radius * cellPixels;
    const crater = context.createRadialGradient(cx + r * 0.17, cy - r * 0.15, 0, cx, cy, r);
    crater.addColorStop(0, "rgba(5, 7, 11, .34)");
    crater.addColorStop(0.57, "rgba(10, 12, 15, .38)");
    crater.addColorStop(0.75, "rgba(117, 117, 120, .14)");
    crater.addColorStop(0.87, "rgba(141, 140, 135, .20)");
    crater.addColorStop(1, "rgba(141, 140, 135, 0)");
    context.fillStyle = crater;
    context.fillRect(cx - r, cy - r, r * 2, r * 2);
  }

  for (let i = 0; i < 1350; i++) {
    const r = 0.45 + random() * 1.1;
    const x = random() * canvas.width;
    const y = random() * canvas.height;
    context.fillStyle = "rgba(9, 11, 13, .24)";
    context.fillRect(x + 0.4, y + 0.8, r * 1.75, r);
    context.fillStyle = "rgba(143, 142, 140, .24)";
    context.fillRect(x, y, r, r * 0.75);
  }

  // Subtle campus grid that stays faint in the core and dissolves into the lunar regolith.
  context.strokeStyle = "rgba(182, 191, 202, .055)";
  context.lineWidth = 1;
  context.beginPath();
  for (let i = 1; i < size; i++) {
    const q = i * cellPixels;
    context.moveTo(q, 0);
    context.lineTo(q, canvas.height);
    context.moveTo(0, q);
    context.lineTo(canvas.width, q);
  }
  context.stroke();

  // Radial alpha feathering eliminates any hard square boundary against the surrounding lunar terrain.
  const center = canvas.width / 2;
  const mask = context.createRadialGradient(center, center, center * 0.32, center, center, center * 0.96);
  mask.addColorStop(0, "rgba(255, 255, 255, 1)");
  mask.addColorStop(0.58, "rgba(255, 255, 255, 0.82)");
  mask.addColorStop(0.82, "rgba(255, 255, 255, 0.24)");
  mask.addColorStop(1, "rgba(255, 255, 255, 0)");
  context.globalCompositeOperation = "destination-in";
  context.fillStyle = mask;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.globalCompositeOperation = "source-over";

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function shadowTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const context = canvas.getContext("2d")!;
  const gradient = context.createRadialGradient(32, 32, 4, 32, 32, 32);
  gradient.addColorStop(0, "rgba(3, 5, 9, .95)");
  gradient.addColorStop(0.5, "rgba(3, 5, 9, .7)");
  gradient.addColorStop(1, "rgba(3, 5, 9, 0)");
  context.fillStyle = gradient;
  context.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

export class LunarModels {
  private geometries = new Set<THREE.BufferGeometry>();
  private materials = new Set<THREE.Material>();
  private textures = new Set<THREE.Texture>();
  private cube = this.rememberGeometry(new THREE.BoxGeometry());
  private cylinder = this.rememberGeometry(new THREE.CylinderGeometry(0.5, 0.5, 1, 12));
  private plane = this.rememberGeometry(new THREE.PlaneGeometry());
  private cone = this.rememberGeometry(new THREE.ConeGeometry(0.5, 1, 10));
  private dome = this.rememberGeometry(new THREE.SphereGeometry(1, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2));
  private dish = this.rememberGeometry(new THREE.LatheGeometry([
    new THREE.Vector2(0, 0), new THREE.Vector2(0.2, 0.024), new THREE.Vector2(0.42, 0.088),
    new THREE.Vector2(0.62, 0.22), new THREE.Vector2(0.64, 0.245),
  ], 16));
  private body = this.standard("#d4cec2");
  private steel = this.standard("#8c969e");
  private white = this.standard("#e9e7dd");
  private dark = this.standard("#323940");
  private tire = this.standard("#20272c");
  private gold = this.standard("#cb9661");
  private teal = this.basic("#9cddcf");
  private orange = this.standard("#e0926e");
  private blueCell = this.standard("#456c9e");
  private blueCellLight = this.standard("#5b83ad");
  private foot = this.standard("#484a4c");
  private flame = this.basic("#ffd27a", 0.85);
  private shadow = this.makeShadow();

  rememberGeometry<T extends THREE.BufferGeometry>(geometry: T): T {
    this.geometries.add(geometry);
    return geometry;
  }

  private rememberMaterial<T extends THREE.Material>(material: T): T {
    this.materials.add(material);
    return material;
  }

  private standard(color: string) {
    return this.rememberMaterial(new THREE.MeshStandardMaterial({ color, roughness: 0.9 }));
  }

  basic(color: string, opacity = 1) {
    return this.rememberMaterial(new THREE.MeshBasicMaterial({
      color, opacity, transparent: opacity < 1, depthWrite: opacity === 1, toneMapped: false,
    }));
  }

  private makeShadow() {
    const map = shadowTexture();
    this.textures.add(map);
    return this.rememberMaterial(new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, opacity: 0.8 }));
  }

  private box(parent: THREE.Object3D, material: THREE.Material, size: BoxSize, position: XYZ) {
    return this.place(parent, this.cube, material, size, position);
  }

  private place(parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, scale: XYZ, position: XYZ) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.scale.set(...scale);
    mesh.position.set(...position);
    parent.add(mesh);
    return mesh;
  }

  private boxes(parent: THREE.Object3D, material: THREE.Material, size: BoxSize, positions: readonly XYZ[]) {
    if (!positions.length) return;
    const object = new THREE.Object3D();
    object.scale.set(...size);
    const mesh = new THREE.InstancedMesh(this.cube, material, positions.length);
    positions.forEach((position, index) => {
      object.position.set(...position);
      object.updateMatrix();
      mesh.setMatrixAt(index, object.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    parent.add(mesh);
  }

  private contact(parent: THREE.Object3D, width: number, depth: number) {
    const shadow = this.place(parent, this.plane, this.shadow, [width, depth, 1], [0.15, 0.024, 0.11]);
    shadow.rotation.x = -Math.PI / 2;
    shadow.raycast = () => {};
  }

  ground(parent: THREE.Group, size: number, roads: readonly Cell[], facilities: readonly Cell[]) {
    const middle = (size - 1) / 2;
    const map = surfaceTexture(size, roads, facilities);
    this.textures.add(map);
    const material = this.rememberMaterial(new THREE.MeshStandardMaterial({
      map, roughness: 1, transparent: true, depthWrite: false,
    }));
    const floor = this.place(parent, this.plane, material, [size, size, 1], [middle, 0.002, middle]);
    floor.rotation.x = -Math.PI / 2;

    const roadMaterial = this.standard("#555b61");
    const curbMaterial = this.standard("#686969");
    const lane = this.standard("#95815e");
    this.boxes(parent, curbMaterial, [0.91, 0.03, 0.91], roads.map(({ x, z }) => [x, 0.015, z]));
    this.boxes(parent, roadMaterial, [0.79, 0.035, 0.79], roads.map(({ x, z }) => [x, 0.023, z]));

    const cells = new Set(roads.map(({ x, z }) => `${x},${z}`));
    const east = roads.filter(({ x, z }) => cells.has(`${x - 1},${z}`) && cells.has(`${x + 1},${z}`));
    const south = roads.filter(({ x, z }) => cells.has(`${x},${z - 1}`) && cells.has(`${x},${z + 1}`));
    this.boxes(parent, lane, [0.21, 0.006, 0.027], east.map(({ x, z }) => [x, 0.047, z]));
    this.boxes(parent, lane, [0.027, 0.006, 0.21], south.map(({ x, z }) => [x, 0.047, z]));
  }

  facility(kind: FacilityKind) {
    const group = new THREE.Group();
    this.contact(group, 3.1, 2.65);
    this.box(group, this.foot, [1.86, 0.12, 1.58], [0, 0.08, 0]);
    switch (kind) {
      case "compute": {
        this.box(group, this.dark, [1.65, 0.72, 1.31], [0, 0.51, 0]);
        this.box(group, this.body, [1.68, 0.52, 1.35], [0, 0.49, 0]);
        this.box(group, this.steel, [1.73, 0.16, 1.39], [0, 0.82, 0]);
        this.box(group, this.teal, [1.2, 0.045, 0.014], [0, 0.58, 0.68]);
        this.box(group, this.gold, [0.015, 0.12, 1.21], [0.85, 0.36, 0]);
        this.boxes(group, this.dark, [0.27, 0.09, 0.86], [-0.53, 0, 0.53].map((x) => [x, 0.95, -0.02]));
        this.boxes(group, this.white, [0.19, 0.026, 0.043], [-0.53, 0, 0.53].flatMap((x) =>
          [-0.3, -0.18, -0.06, 0.06, 0.18, 0.3].map((z): XYZ => [x, 1, z])));
        break;
      }
      case "solar": {
        this.box(group, this.steel, [0.2, 0.46, 0.8], [0, 0.36, 0]);
        const panel = new THREE.Group();
        panel.position.y = 0.69;
        panel.rotation.z = -0.27;
        group.add(panel);
        this.box(panel, this.dark, [1.94, 0.09, 1.57], [0, 0, 0]);
        const positions = [-0.72, -0.24, 0.24, 0.72].flatMap((x) =>
          [-0.5, 0, 0.5].map((z): XYZ => [x, 0.057, z]));
        this.boxes(panel, this.blueCell, [0.43, 0.022, 0.45], positions.filter((_, index) => index % 2 === 0));
        this.boxes(panel, this.blueCellLight, [0.43, 0.022, 0.45], positions.filter((_, index) => index % 2 === 1));
        this.boxes(panel, this.steel, [0.017, 0.006, 0.45], positions.map(([x, , z]) => [x, 0.07, z]));
        break;
      }
      case "battery": {
        for (const x of [-0.48, 0, 0.48]) {
          this.place(group, this.cylinder, this.steel, [0.38, 0.65, 0.38], [x, 0.46, 0]);
          this.place(group, this.cylinder, this.teal, [0.39, 0.065, 0.39], [x, 0.63, 0]);
          this.place(group, this.cylinder, this.dark, [0.22, 0.08, 0.22], [x, 0.81, 0]);
        }
        this.box(group, this.body, [1.46, 0.17, 0.34], [0, 0.31, 0.42]);
        break;
      }
      case "radiator": {
        this.box(group, this.dark, [1.48, 0.26, 1.35], [0, 0.24, 0]);
        const fins = [-0.57, -0.38, -0.19, 0, 0.19, 0.38, 0.57].map((x): XYZ => [x, 0.59, 0]);
        this.boxes(group, this.white, [0.072, 0.68, 1.28], fins);
        this.boxes(group, this.steel, [0.09, 0.067, 1.31], fins.map(([x, , z]) => [x, 0.96, z]));
        this.box(group, this.steel, [1.51, 0.11, 0.095], [0, 0.47, 0.68]);
        break;
      }
      case "pump": {
        this.box(group, this.dark, [1.56, 0.24, 1.04], [0, 0.25, 0]);
        this.place(group, this.cylinder, this.orange, [0.78, 0.82, 0.78], [0, 0.57, 0]).rotation.z = Math.PI / 2;
        this.place(group, this.cylinder, this.body, [0.57, 0.1, 0.57], [0.47, 0.57, 0]).rotation.z = Math.PI / 2;
        this.place(group, this.cylinder, this.steel, [0.19, 1.27, 0.19], [0, 0.51, 0]).rotation.x = Math.PI / 2;
        this.box(group, this.gold, [0.34, 0.12, 0.49], [-0.19, 0.91, 0]);
        break;
      }
      case "switchboard": {
        this.box(group, this.dark, [1.54, 0.71, 0.71], [0, 0.49, -0.18]);
        this.boxes(group, this.body, [0.39, 0.73, 0.23], [-0.49, 0, 0.49].map((x) => [x, 0.5, 0.22]));
        this.boxes(group, this.teal, [0.16, 0.039, 0.035], [-0.49, 0, 0.49].map((x) => [x, 0.67, 0.34]));
        this.box(group, this.gold, [1.64, 0.062, 0.86], [0, 0.88, -0.08]);
        break;
      }
      case "warehouse": {
        this.box(group, this.body, [1.6, 0.84, 1.26], [0, 0.52, -0.09]);
        this.box(group, this.gold, [1.72, 0.14, 1.37], [0, 0.99, -0.09]);
        this.boxes(group, this.dark, [0.54, 0.51, 0.033], [-0.37, 0.37].map((x) => [x, 0.4, 0.55]));
        this.boxes(group, this.steel, [0.49, 0.028, 0.022], [-0.37, 0.37].flatMap((x) =>
          [0.25, 0.35, 0.45, 0.55].map((y): XYZ => [x, y, 0.578])));
        this.box(group, this.gold, [0.23, 0.21, 0.2], [0.17, 0.23, 0.7]);
        break;
      }
      case "relay": {
        this.box(group, this.steel, [0.8, 0.27, 0.73], [0, 0.3, 0]);
        this.place(group, this.cylinder, this.dark, [0.22, 1.08, 0.22], [0, 0.86, 0]);
        const antenna = new THREE.Group();
        antenna.position.y = 1.38;
        antenna.rotation.z = -0.62;
        group.add(antenna);
        const dishMaterial = this.rememberMaterial(new THREE.MeshStandardMaterial({
          color: "#c4cbd0", side: THREE.DoubleSide, roughness: 0.85,
        }));
        this.place(antenna, this.dish, dishMaterial, [1, 1, 1], [0, 0, 0]);
        this.place(antenna, this.cylinder, this.orange, [0.06, 0.34, 0.06], [0, 0.19, 0]);
        break;
      }
      case "habitat": {
        this.place(group, this.dome, this.white, [0.72, 0.78, 0.67], [-0.19, 0.22, 0]);
        this.place(group, this.dome, this.body, [0.35, 0.45, 0.43], [0.59, 0.22, 0]);
        this.box(group, this.dark, [0.39, 0.31, 0.22], [-0.17, 0.38, 0.6]);
        this.box(group, this.teal, [0.26, 0.052, 0.024], [-0.17, 0.46, 0.717]);
        break;
      }
    }
    return group;
  }

  rover(role: RobotRole): { group: THREE.Group; payload: THREE.Mesh; hull?: THREE.Group; flame?: THREE.Mesh } {
    if (HOPPERS.has(role)) return this.hopper(role);
    const group = new THREE.Group();
    this.contact(group, 1.04, 1.06);
    const paint = this.standard(roverColor[role]);
    this.box(group, this.dark, [0.55, 0.16, 0.67], [0, 0.23, 0]);
    this.box(group, paint, [0.48, 0.13, 0.63], [0, 0.37, 0]);
    this.box(group, this.steel, [0.34, 0.13, 0.23], [0, 0.46, 0.14]);
    this.box(group, this.teal, [0.21, 0.035, 0.025], [0, 0.47, 0.265]);
    this.box(group, paint, [0.05, 0.23, 0.05], [0.15, 0.52, -0.11]);
    for (const x of [-0.3, 0.3]) {
      for (const z of [-0.22, 0.22]) {
        this.place(group, this.cylinder, this.tire, [0.25, 0.155, 0.25], [x, 0.17, z]).rotation.z = Math.PI / 2;
        this.place(group, this.cylinder, this.steel, [0.097, 0.16, 0.097], [x, 0.17, z]).rotation.z = Math.PI / 2;
      }
    }
    const payload = this.box(group, this.gold, [0.36, 0.23, 0.28], [0, 0.54, -0.15]);
    payload.visible = false;
    return { group, payload };
  }

  /** Thruster hopper: a squat lander body on three legs that leaps from cell to cell. */
  hopper(role: RobotRole) {
    const group = new THREE.Group();
    this.contact(group, 0.92, 0.94);
    const hull = new THREE.Group();
    group.add(hull);
    const paint = this.standard(roverColor[role]);
    for (let leg = 0; leg < 3; leg++) {
      const angle = (leg / 3) * Math.PI * 2 + Math.PI / 6;
      const strut = this.place(hull, this.cylinder, this.steel, [0.045, 0.34, 0.045], [Math.sin(angle) * 0.25, 0.17, Math.cos(angle) * 0.25]);
      strut.rotation.set(Math.cos(angle) * 0.5, 0, -Math.sin(angle) * 0.5);
      this.place(hull, this.cylinder, this.dark, [0.13, 0.03, 0.13], [Math.sin(angle) * 0.33, 0.02, Math.cos(angle) * 0.33]);
    }
    this.place(hull, this.cylinder, this.dark, [0.5, 0.12, 0.5], [0, 0.3, 0]);
    this.place(hull, this.cylinder, paint, [0.46, 0.16, 0.46], [0, 0.42, 0]);
    this.place(hull, this.dome, this.white, [0.17, 0.13, 0.17], [0, 0.5, 0]);
    this.place(hull, this.cylinder, this.dark, [0.13, 0.08, 0.13], [0, 0.21, 0]);
    for (const x of [-0.27, 0.27]) this.box(hull, this.steel, [0.08, 0.08, 0.14], [x, 0.4, 0]);
    this.place(hull, this.cylinder, paint, [0.03, 0.22, 0.03], [0.1, 0.6, -0.12]);
    this.box(hull, this.teal, [0.08, 0.04, 0.02], [0.1, 0.72, -0.12]);
    const flame = this.place(hull, this.cone, this.flame, [0.12, 0.26, 0.12], [0, 0.04, 0]);
    flame.rotation.x = Math.PI;
    flame.visible = false;
    const payload = this.box(hull, this.gold, [0.26, 0.16, 0.2], [0, 0.6, 0.12]);
    payload.visible = false;
    return { group, payload, hull, flame };
  }

  /** Palm-sized service bot that the Thermal rover releases during repairs. */
  minibot(role: RobotRole) {
    const group = new THREE.Group();
    const paint = this.standard(roverColor[role]);
    this.box(group, this.dark, [0.24, 0.06, 0.28], [0, 0.06, 0]);
    this.box(group, this.white, [0.21, 0.08, 0.23], [0, 0.13, 0]);
    this.box(group, paint, [0.22, 0.025, 0.08], [0, 0.18, -0.04]);
    this.box(group, this.teal, [0.12, 0.03, 0.02], [0, 0.15, 0.12]);
    group.traverse((object) => { object.raycast = () => {}; });
    return group;
  }

  /**
   * Humanoid construction robot in a hard hat. Origin at the feet, facing +z; arms and legs hang from
   * pivot groups at the shoulders and hips so the scene can animate walking, carrying and welding.
   */
  humanoid() {
    const group = new THREE.Group();
    const amber = this.standard("#e7b25d");
    const joint = this.standard("#4a535b");
    const limb = (x: number, y: number, size: BoxSize, shade: THREE.Material) => {
      const pivot = new THREE.Group();
      pivot.position.set(x, y, 0);
      this.box(pivot, shade, size, [0, -size[1] / 2, 0]);
      group.add(pivot);
      return pivot;
    };
    const legL = limb(-0.055, 0.27, [0.065, 0.25, 0.075], joint);
    const legR = limb(0.055, 0.27, [0.065, 0.25, 0.075], joint);
    this.box(legL, this.dark, [0.075, 0.035, 0.11], [0, -0.255, 0.015]);
    this.box(legR, this.dark, [0.075, 0.035, 0.11], [0, -0.255, 0.015]);
    this.box(group, joint, [0.17, 0.05, 0.1], [0, 0.285, 0]);
    this.box(group, this.white, [0.21, 0.19, 0.13], [0, 0.4, 0]);
    this.box(group, amber, [0.215, 0.035, 0.135], [0, 0.42, 0]);
    this.box(group, this.teal, [0.06, 0.03, 0.01], [0, 0.46, 0.066]);
    this.box(group, joint, [0.05, 0.03, 0.05], [0, 0.505, 0]);
    this.box(group, this.white, [0.13, 0.11, 0.12], [0, 0.565, 0]);
    this.box(group, this.teal, [0.105, 0.035, 0.01], [0, 0.575, 0.061]);
    this.place(group, this.dome, amber, [0.078, 0.062, 0.078], [0, 0.62, 0]);
    this.place(group, this.cylinder, amber, [0.19, 0.012, 0.19], [0, 0.622, 0.01]);
    const armL = limb(-0.135, 0.475, [0.05, 0.22, 0.06], this.white);
    const armR = limb(0.135, 0.475, [0.05, 0.22, 0.06], this.white);
    this.box(armL, joint, [0.055, 0.04, 0.065], [0, -0.225, 0]);
    this.box(armR, this.dark, [0.03, 0.03, 0.09], [0, -0.23, 0.03]);
    const held = this.box(group, amber, [0.17, 0.12, 0.13], [0, 0.36, 0.17]);
    held.visible = false;
    group.traverse((object) => { object.raycast = () => {}; });
    return { group, armL, armR, legL, legR, held };
  }

  /** A module being hoisted from a carrier's hands to the top of a structure. */
  module() {
    const mesh = new THREE.Mesh(this.cube, this.standard("#e7b25d"));
    mesh.scale.set(0.17, 0.12, 0.13);
    mesh.raycast = () => {};
    return mesh;
  }

  /** Blueprint outline, scaffold and work light for a construction site of the given footprint. */
  constructionKit(width: number, depth: number, height: number) {
    const blueprintMaterial = this.basic("#7fd8ff", 0.55);
    const blueprint = new THREE.LineSegments(
      this.rememberGeometry(new THREE.EdgesGeometry(new THREE.BoxGeometry(width, height, depth))),
      new THREE.LineBasicMaterial({ color: "#7fd8ff", transparent: true, opacity: 0.55, toneMapped: false }),
    );
    this.rememberMaterial(blueprint.material as THREE.Material);
    blueprint.position.y = height / 2;
    const stakes = new THREE.Group();
    for (const [x, z] of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
      this.place(stakes, this.cube, blueprintMaterial, [0.04, 0.22, 0.04], [x * (width / 2 + 0.08), 0.11, z * (depth / 2 + 0.08)]);
    }
    const footprint = this.place(stakes, this.plane, this.basic("#7fd8ff", 0.06), [width + 0.16, depth + 0.16, 1], [0, 0.02, 0]);
    footprint.rotation.x = -Math.PI / 2;
    const scaffold = new THREE.Group();
    const pole = this.standard("#9aa6ae");
    for (const [x, z] of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
      this.place(scaffold, this.cube, pole, [0.035, 1, 0.035], [x * (width / 2 + 0.06), 0.5, z * (depth / 2 + 0.06)]);
    }
    const deck = new THREE.Group();
    const plank = this.standard("#c9924c");
    this.box(deck, plank, [width + 0.16, 0.025, 0.06], [0, 0, depth / 2 + 0.06]);
    this.box(deck, plank, [width + 0.16, 0.025, 0.06], [0, 0, -depth / 2 - 0.06]);
    this.box(deck, plank, [0.06, 0.025, depth + 0.16], [width / 2 + 0.06, 0, 0]);
    this.box(deck, plank, [0.06, 0.025, depth + 0.16], [-width / 2 - 0.06, 0, 0]);
    scaffold.add(deck);
    const sparkMaterial = this.basic("#ffe79a", 0.95);
    const sparks = Array.from({ length: 5 }, () => {
      const spark = this.point(sparkMaterial, 0.05);
      scaffold.add(spark);
      return spark;
    });
    const doneRing = this.place(new THREE.Group(), this.rememberGeometry(new THREE.RingGeometry(0.9, 1, 32)), this.basic("#8bd6b4", 0.8), [1, 1, 1], [0, 0.04, 0]);
    doneRing.rotation.x = -Math.PI / 2;
    for (const group of [stakes, scaffold]) group.traverse((object) => { object.raycast = () => {}; });
    blueprint.raycast = () => {};
    doneRing.raycast = () => {};
    return { blueprint, stakes, scaffold, deck, sparks, doneRing, doneMaterial: doneRing.material as THREE.MeshBasicMaterial };
  }

  stripe(parent: THREE.Object3D, material: THREE.MeshBasicMaterial, width: number, from: THREE.Vector3, to: THREE.Vector3) {
    const delta = new THREE.Vector3().subVectors(to, from);
    const mesh = new THREE.Mesh(this.cube, material);
    mesh.position.addVectors(from, to).multiplyScalar(0.5);
    mesh.scale.set(width, 0.024, delta.length());
    mesh.rotation.y = Math.atan2(delta.x, delta.z);
    parent.add(mesh);
  }

  point(material: THREE.MeshBasicMaterial, size: number) {
    const mesh = new THREE.Mesh(this.cube, material);
    mesh.scale.setScalar(size);
    return mesh;
  }

  dispose() {
    for (const texture of this.textures) texture.dispose();
    for (const material of this.materials) material.dispose();
    for (const geometry of this.geometries) geometry.dispose();
  }
}
