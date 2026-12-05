// Orthographic Moon globe drawn on a 2D canvas from the NASA LRO WAC global mosaic.
// Drag rotates, wheel / pinch zooms toward the cursor, and zooming in on a base hands off to the surface scene.

export interface MoonSite {
  name: string;
  lon: number;
  lat: number;
}

export interface GlobeView {
  zoom: number;
  lonC: number;
  latC: number;
}

export type ImageryState = "loading" | "ready" | "failed";

interface GlobeOptions {
  imageUrl: string;
  sites: readonly MoonSite[];
  view: GlobeView;
  onView: (view: GlobeView) => void;
  onArrive: (siteIndex: number) => void;
  onImagery: (state: ImageryState) => void;
}

interface Gray {
  w: number;
  h: number;
  g: Uint8Array;
}

export const ARRIVAL_ZOOM = 0.86;
const MAX_ZOOM = 1.1;
const ZOOM_BASE = 90;

const wrap = (lon: number) => ((lon + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
const ease = (k: number) => k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;

/** Site position in view space: x right, y up, z toward the viewer (unit sphere). */
export function siteVector(site: MoonSite, view: GlobeView): [number, number, number] {
  const cl = Math.cos(site.lat), x = cl * Math.sin(site.lon), y = Math.sin(site.lat), z = cl * Math.cos(site.lon);
  const b = view.lonC, a = view.latC;
  const x1 = x * Math.cos(b) - z * Math.sin(b), z1 = x * Math.sin(b) + z * Math.cos(b);
  return [x1, y * Math.cos(a) - z1 * Math.sin(a), y * Math.sin(a) + z1 * Math.cos(a)];
}

export function globeRadius(zoom: number, width: number, height: number) {
  return 0.43 * Math.min(width, height) * Math.pow(ZOOM_BASE, zoom);
}

function hash(i: number, j: number, k: number) {
  let n = Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(k, 1274126177);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

/** Procedural crater relief added at close range, where the 2048 px mosaic runs out of detail. */
function craters(wx: number, wy: number, wz: number, scale: number, salt: number): [number, number, number, number] {
  const X = wx * scale, Y = wy * scale, Z = wz * scale, xi = Math.floor(X), yi = Math.floor(Y), zi = Math.floor(Z);
  let gx = 0, gy = 0, gz = 0, albedo = 0;
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
    const i = xi + a, j = yi + b, k = zi + c;
    if (hash(i, j, k + salt * 977) > 0.55) continue;
    const px = i + hash(i + 31, j, k + salt), py = j + hash(i, j + 57, k + salt), pz = k + hash(i, j, k + 91 + salt);
    const radius = 0.18 + 0.3 * hash(i + 7, j + 3, k + salt * 13), dx = X - px, dy = Y - py, dz = Z - pz;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz), t = dist / radius;
    if (t > 1.6 || dist < 1e-6) continue;
    const slope = (t < 1 ? 2 * t : 0) - 0.7 * ((t - 1) / 0.04) * Math.exp(-(((t - 1) / 0.2) ** 2)) * 0.2, s = slope * 0.55 / dist;
    gx += s * dx; gy += s * dy; gz += s * dz;
    if (t < 1) albedo -= 0.05 * (1 - t);
    else if (t < 1.25) albedo += 0.04;
  }
  return [gx, gy, gz, albedo];
}

function sample(T: Gray, u: number, v: number) {
  if (v < 0) v = 0; else if (v > T.h - 1.001) v = T.h - 1.001;
  const i0 = Math.floor(u), j0 = Math.floor(v), fu = u - i0, fv = v - j0, w = T.w;
  const ii = ((i0 % w) + w) % w, i1 = (ii + 1) % w, r0 = j0 * w, r1 = r0 + w, g = T.g;
  return (g[r0 + ii] * (1 - fu) + g[r0 + i1] * fu) * (1 - fv) + (g[r1 + ii] * (1 - fu) + g[r1 + i1] * fu) * fv;
}

export class MoonGlobe {
  private view: GlobeView;
  private texture: Gray | null = null;
  private image: ImageData | null = null;
  private sun: [number, number, number];
  private stars: [number, number, number][];
  private fast = false;
  private dragging = false;
  private animating = false;
  private active = true;
  private queued = 0;
  private motion = 0;
  private glideFrame = 0;
  private idleTimer = 0;
  private syncTimer = 0;
  private justDragged = false;
  private inputs = new AbortController();
  private observer: ResizeObserver;
  private reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  constructor(private canvas: HTMLCanvasElement, private input: HTMLElement, private options: GlobeOptions) {
    this.view = { ...options.view };
    // Sunlight fixed in Moon coordinates: low from the west of the first base, so craters cast shadows.
    const home = options.sites[0], a = home.lat, b = home.lon, l = Math.hypot(-0.86, 0.3, 0.42);
    const x = -0.86 / l, y = 0.3 / l, z = 0.42 / l, y1 = y * Math.cos(a) + z * Math.sin(a), z1 = -y * Math.sin(a) + z * Math.cos(a);
    this.sun = [x * Math.cos(b) + z1 * Math.sin(b), y1, -x * Math.sin(b) + z1 * Math.cos(b)];
    let seed = 7;
    const random = () => (seed = Math.imul(seed, 16807) % 2147483647) / 2147483647;
    this.stars = Array.from({ length: 260 }, () => [random(), random(), 0.3 + random() * 0.7]);
    this.observer = new ResizeObserver(() => this.draw());
    this.observer.observe(canvas);
    this.bindInput();
    this.load();
    this.draw();
  }

  setActive(active: boolean) {
    this.active = active;
    if (!active) this.stop();
    else this.queueDraw();
  }

  getView(): GlobeView {
    return { ...this.view };
  }

  /** Frames a base from just above the hand-off altitude, without triggering arrival. */
  showSite(index: number, zoom = 0.78) {
    const site = this.options.sites[index];
    this.stop();
    this.setView({ zoom, lonC: site.lon, latC: site.lat }, true);
  }

  zoomBy(delta: number) {
    this.flyTo(Math.min(MAX_ZOOM, Math.max(0, Math.round((this.view.zoom + delta) * 100) / 100)));
  }

  flyTo(target: number, siteIndex?: number) {
    this.stop();
    const from = this.view, site = siteIndex === undefined ? null : this.options.sites[siteIndex];
    const dLon = site ? wrap(site.lon - from.lonC) : 0, dLat = site ? site.lat - from.latC : 0, start = performance.now();
    if (this.reducedMotion) {
      this.setView({ zoom: target, lonC: from.lonC + dLon, latC: from.latC + dLat }, true);
      return;
    }
    const step = (now: number) => {
      const k = Math.min(1, (now - start) / 1100), e = ease(k), turn = Math.min(1, e * 1.4);
      this.fast = k < 1;
      this.animating = k < 1;
      this.setView({ zoom: from.zoom + (target - from.zoom) * e, lonC: from.lonC + dLon * turn, latC: from.latC + dLat * turn }, k >= 1);
      if (k < 1 && this.active) this.motion = requestAnimationFrame(step);
    };
    this.motion = requestAnimationFrame(step);
  }

  dispose() {
    this.stop();
    cancelAnimationFrame(this.queued);
    clearTimeout(this.syncTimer);
    this.inputs.abort();
    this.observer.disconnect();
  }

  private stop() {
    cancelAnimationFrame(this.motion);
    cancelAnimationFrame(this.glideFrame);
    clearTimeout(this.idleTimer);
    this.animating = false;
    this.dragging = false;
  }

  private load() {
    this.options.onImagery("loading");
    const image = new Image();
    image.decoding = "async";
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) throw new Error("No 2D context");
        context.drawImage(image, 0, 0);
        const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data, g = new Uint8Array(canvas.width * canvas.height);
        for (let k = 0; k < g.length; k++) g[k] = rgba[k * 4];
        this.texture = { w: canvas.width, h: canvas.height, g };
        this.options.onImagery("ready");
        this.draw();
      } catch {
        this.options.onImagery("failed");
      }
    };
    image.onerror = () => this.options.onImagery("failed");
    image.src = this.options.imageUrl;
  }

  private radius(zoom = this.view.zoom) {
    return globeRadius(zoom, this.canvas.clientWidth || 400, this.canvas.clientHeight || 400);
  }

  private setView(patch: Partial<GlobeView>, settle = false) {
    const next = { ...this.view, ...patch };
    next.zoom = Math.min(MAX_ZOOM, Math.max(0, next.zoom));
    next.latC = Math.min(1.45, Math.max(-1.45, next.latC));
    next.lonC = wrap(next.lonC);
    this.view = next;
    if (this.active && next.zoom >= ARRIVAL_ZOOM) {
      const index = this.facingSite();
      if (index >= 0) {
        this.view.zoom = ARRIVAL_ZOOM;
        this.stop();
        this.fast = false;
        this.draw();
        this.options.onView(this.getView());
        this.options.onArrive(index);
        return;
      }
    }
    this.queueDraw();
    if (settle) {
      clearTimeout(this.syncTimer);
      this.syncTimer = 0;
      this.options.onView(this.getView());
    } else if (!this.syncTimer) {
      this.syncTimer = window.setTimeout(() => { this.syncTimer = 0; this.options.onView(this.getView()); }, 60);
    }
  }

  private facingSite() {
    let best = -1, nearest = 0.97;
    this.options.sites.forEach((site, index) => {
      const z = siteVector(site, this.view)[2];
      if (z > nearest) { nearest = z; best = index; }
    });
    return best;
  }

  private panBy(dx: number, dy: number) {
    const radius = this.radius(), cl = Math.max(0.2, Math.cos(this.view.latC));
    this.setView({ lonC: this.view.lonC - dx / (radius * cl), latC: this.view.latC + dy / radius });
  }

  private zoomAt(clientX: number, clientY: number, delta: number) {
    const box = this.canvas.getBoundingClientRect(), ox = clientX - box.left - box.width / 2, oy = clientY - box.top - box.height / 2;
    const zoom = Math.min(MAX_ZOOM, Math.max(0, this.view.zoom + delta)), k = 1 / this.radius() - 1 / this.radius(zoom);
    const cl = Math.max(0.2, Math.cos(this.view.latC));
    this.fast = true;
    this.setView({ zoom, lonC: this.view.lonC + ox * k / cl, latC: this.view.latC - oy * k });
  }

  private bindInput() {
    const signal = this.inputs.signal, el = this.input, points = new Map<number, [number, number]>();
    let last: [number, number, number] = [0, 0, 0], velocity: [number, number] = [0, 0], moved = 0;
    let pinch: { distance: number; zoom: number } | null = null;
    el.addEventListener("wheel", (event) => {
      if (!this.active) return;
      event.preventDefault();
      this.stop();
      this.zoomAt(event.clientX, event.clientY, -event.deltaY * (event.ctrlKey ? 0.01 : 0.0015));
    }, { passive: false, signal });
    el.addEventListener("dblclick", (event) => {
      if (!this.active || (event.target as Element).closest("button")) return;
      this.zoomAt(event.clientX, event.clientY, 0.2);
    }, { signal });
    el.addEventListener("pointerdown", (event) => {
      if (!this.active || (event.target as Element).closest("button")) return;
      this.stop();
      points.set(event.pointerId, [event.clientX, event.clientY]);
      moved = 0;
      velocity = [0, 0];
      last = [event.clientX, event.clientY, performance.now()];
      if (points.size === 2) {
        const [a, b] = [...points.values()];
        pinch = { distance: Math.hypot(a[0] - b[0], a[1] - b[1]), zoom: this.view.zoom };
      }
    }, { signal });
    el.addEventListener("pointermove", (event) => {
      if (!points.has(event.pointerId)) return;
      points.set(event.pointerId, [event.clientX, event.clientY]);
      if (points.size === 2 && pinch) {
        const [a, b] = [...points.values()], distance = Math.hypot(a[0] - b[0], a[1] - b[1]);
        this.fast = true;
        this.setView({ zoom: pinch.zoom + Math.log(distance / pinch.distance) / Math.log(ZOOM_BASE) });
        moved = 99;
        return;
      }
      const now = performance.now(), dx = event.clientX - last[0], dy = event.clientY - last[1], dt = Math.max(8, now - last[2]);
      moved += Math.abs(dx) + Math.abs(dy);
      if (moved > 4) {
        if (!this.dragging) {
          this.dragging = true;
          el.classList.add("is-dragging");
          try { el.setPointerCapture(event.pointerId); } catch { /* pointer already released */ }
        }
        this.fast = true;
        this.panBy(dx, dy);
        velocity = [dx / dt, dy / dt];
      }
      last = [event.clientX, event.clientY, now];
    }, { signal });
    const end = (event: PointerEvent) => {
      if (!points.has(event.pointerId)) return;
      points.delete(event.pointerId);
      if (points.size < 2) pinch = null;
      if (!this.dragging || points.size) return;
      this.dragging = false;
      el.classList.remove("is-dragging");
      this.justDragged = true;
      setTimeout(() => { this.justDragged = false; }, 50);
      if (this.reducedMotion) { this.fast = false; this.setView({}, true); return; }
      let v = velocity;
      const glide = () => {
        v = [v[0] * 0.92, v[1] * 0.92];
        if (Math.hypot(v[0], v[1]) < 0.02 || !this.active) { this.fast = false; this.setView({}, true); return; }
        this.panBy(v[0] * 16, v[1] * 16);
        this.glideFrame = requestAnimationFrame(glide);
      };
      this.glideFrame = requestAnimationFrame(glide);
    };
    el.addEventListener("pointerup", end, { signal });
    el.addEventListener("pointercancel", end, { signal });
    el.addEventListener("click", (event) => {
      if (this.justDragged) { event.stopPropagation(); event.preventDefault(); }
    }, { capture: true, signal });
  }

  private queueDraw() {
    if (this.queued) return;
    this.queued = requestAnimationFrame(() => {
      this.queued = 0;
      this.draw();
      clearTimeout(this.idleTimer);
      this.idleTimer = window.setTimeout(() => {
        if (this.fast && !this.dragging && !this.animating) { this.fast = false; this.draw(); }
      }, 180);
    });
  }

  private draw() {
    const canvas = this.canvas, width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height || !this.active) return;
    // Rendered below device resolution and scaled up by CSS: per-pixel shading stays interactive.
    const quality = this.fast ? 0.4 : 0.62, cw = Math.max(1, Math.round(width * quality)), ch = Math.max(1, Math.round(height * quality));
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    const context = canvas.getContext("2d");
    if (!context) return;
    if (!this.image || this.image.width !== cw || this.image.height !== ch) this.image = context.createImageData(cw, ch);
    const D = this.image.data, V = this.view, T = this.texture, L = this.sun;
    const R0 = 0.43 * Math.min(cw, ch), R = R0 * Math.pow(ZOOM_BASE, V.zoom), cx = cw / 2, cy = ch / 2, inv = 1 / R;
    const ca = Math.cos(V.latC), sa = Math.sin(V.latC), cb = Math.cos(V.lonC), sb = Math.sin(V.lonC);
    const detail = this.fast ? 0 : Math.min(1, Math.max(0, (R * 1.92e-4 * (ch / height) * 2 - 1.2) / 3));
    for (let j = 0; j < ch; j++) {
      const dy = -(j + 0.5 - cy) * inv, dy2 = dy * dy;
      let o = j * cw * 4;
      for (let i = 0; i < cw; i++, o += 4) {
        const dx = (i + 0.5 - cx) * inv, r2 = dx * dx + dy2;
        if (r2 >= 1) { D[o] = 0; D[o + 1] = 1; D[o + 2] = 4; D[o + 3] = 255; continue; }
        const vz = Math.sqrt(1 - r2), y1 = dy * ca + vz * sa, z1 = -dy * sa + vz * ca, wx = dx * cb + z1 * sb, wz = -dx * sb + z1 * cb;
        let color = T ? sample(T, (Math.atan2(wx, wz) + Math.PI) / (2 * Math.PI) * T.w - 0.5, (Math.PI / 2 - Math.asin(y1)) / Math.PI * T.h - 0.5) : 128;
        const light = wx * L[0] + y1 * L[1] + wz * L[2];
        color *= (Math.min(1, Math.max(0, (light + 0.04) / 0.14)) * (0.32 + 0.8 * Math.sqrt(Math.max(0, light))) + 0.025) * 1.3;
        if (detail > 0) {
          const near = craters(wx, y1, wz, R / 46, 1), fine = craters(wx, y1, wz, R / 15, 2);
          const shade = -((near[0] + fine[0] * 0.6) * L[0] + (near[1] + fine[1] * 0.6) * L[1] + (near[2] + fine[2] * 0.6) * L[2]) * 0.9;
          color *= Math.max(0.15, 1 + detail * 0.7 * (shade + near[3] + fine[3]));
        }
        if (color > 255) color = 255;
        D[o] = color; D[o + 1] = color * 0.99; D[o + 2] = color * 0.97; D[o + 3] = 255;
      }
    }
    if (V.zoom < 0.6) {
      for (const [sx, sy, brightness] of this.stars) {
        const x = Math.floor(sx * cw), y = Math.floor(sy * ch), ddx = (x - cx) / R, ddy = (y - cy) / R;
        if (ddx * ddx + ddy * ddy <= 1.01) continue;
        const o = (y * cw + x) * 4, k = 120 + brightness * 135;
        D[o] = k; D[o + 1] = k; D[o + 2] = k + 10;
      }
    }
    context.putImageData(this.image, 0, 0);
  }
}
