/* Adapted from distortion-waves 0.1.0 (MIT, Jakub Antalik) — DOM wave reveal controller. */

import {
  defaultStyle,
  duration,
  makeParticles,
  newFront,
  particleAt,
  rimLumps,
  smooth,
  waveFront,
  type Palette,
  type Particle,
  type Point,
  type Rect,
  type Spot,
  type WaveStyle,
} from "./model";
import { WaveRenderer, type DotBuffer } from "./renderer";

export type SourceLike = Element | { current: Element | null } | Rect | null | undefined;
export type WaveStyleInput = Partial<Omit<WaveStyle, "palette" | "cornerRadius">> & Record<string, unknown>;

export interface WaveOptions {
  revealed?: boolean;
  source?: SourceLike;
  focus?: Point | null;
  waveStyle?: WaveStyleInput;
  palette?: Palette;
  scale?: number | "auto";
  cornerRadius?: number;
  resolution?: number;
  reducedMotion?: "system" | "always" | "never";
  onFinish?: (revealed: boolean) => void;
}

interface Geometry {
  w: number;
  h: number;
  bl: number;
  bt: number;
  anc: number;
  k: number;
  vw: number;
  vh: number;
  W: number;
  H: number;
  radius: number;
  radii: string;
}

interface Run {
  from: number;
  to: 0 | 1;
  t0: number;
  dur: number;
}

const PHONE_AREA = 393 * 852;
const FADE_MS = 300;
const MAX_PIXELS = 9_000_000;
const PRESS_WINDOW = 2000;
const INTERACTIVE = "button, a[href], [role=button], input, select, textarea, summary, label, [data-wave-source]";

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const px = (v: string) => parseFloat(v) || 0;

function sameNumbers(a: WaveStyleInput | undefined, b: WaveStyleInput | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (a[k] !== b[k]) return false;
  return true;
}

function setLayer(el: HTMLElement, opacity: number, active: boolean) {
  el.style.opacity = opacity >= 1 ? "" : String(Math.max(opacity, 0));
  el.style.pointerEvents = active ? "" : "none";
  el.toggleAttribute("inert", !active);
  if (active) el.removeAttribute("aria-hidden");
  else el.setAttribute("aria-hidden", "true");
}

export class WaveController {
  readonly root: HTMLElement;
  private a: HTMLElement;
  private b: HTMLElement | null;
  private opts: WaveOptions = {};
  private first = true;
  private destroyed = false;

  private canvas: HTMLCanvasElement | null = null;
  private renderer: WaveRenderer | null = null;
  private failed = false;
  private positioned = false;
  private primed = false;

  private geom: Geometry | null = null;
  private geomDirty = true;
  private style: WaveStyle = defaultStyle();
  private styleDirty = true;
  private total = duration(this.style);
  private particles: Particle[] = [];
  private particlesKey = "";
  private dots: DotBuffer = { data: new Float32Array(0), count: 0 };
  private front = newFront();
  private probe = newFront();
  private spot: Spot = { x: 0, y: 0, a: 0 };

  private p = 0;
  private run: Run | null = null;
  private raf = 0;
  private fading = false;
  private lastProp: boolean | undefined = undefined;
  private shown = NaN;

  private srcEl: Element | null = null;
  private srcCss: Rect = { x: 0, y: 0, w: 1, h: 1 };
  private focusCss: Point | null = null;
  private src: Rect = { x: 0, y: 0, w: 1, h: 1 };
  private focus: Point | null = null;
  private press: { el: Element | null; x: number; y: number; t: number } | null = null;

  private resizer: ResizeObserver;
  private abort = new AbortController();
  private still: MediaQueryList | null = null;

  constructor(root: HTMLElement, content: HTMLElement, revealed: HTMLElement | null = null) {
    this.root = root;
    this.a = content;
    this.b = revealed;
    if (getComputedStyle(root).position === "static") {
      root.style.position = "relative";
      this.positioned = true;
    }
    this.still = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
    this.resizer = new ResizeObserver(() => { this.geomDirty = true; });
    this.resizer.observe(root);
    root.addEventListener(
      "pointerdown",
      (e) => {
        const t = e.target as Element | null;
        const el = t && typeof t.closest === "function" ? t.closest(INTERACTIVE) : null;
        this.press = { el: el && root.contains(el) ? el : null, x: e.clientX, y: e.clientY, t: performance.now() };
      },
      { signal: this.abort.signal, passive: true, capture: true },
    );
  }

  update(next: WaveOptions) {
    if (this.destroyed) return;
    const prev = this.opts;
    this.opts = next;
    const first = this.first;
    this.first = false;
    if (first || prev.palette !== next.palette || !sameNumbers(prev.waveStyle, next.waveStyle)) this.styleDirty = true;
    if (first || prev.scale !== next.scale || prev.resolution !== next.resolution || prev.cornerRadius !== next.cornerRadius) this.geomDirty = true;

    const prop = next.revealed;
    const changed = prop !== undefined && prop !== this.lastProp;
    if (prop !== undefined) this.lastProp = prop;

    if (first) {
      this.p = prop ? 1 : 0;
      this.show(this.p);
      return;
    }
    if (changed) this.go(prop ? 1 : 0);
  }

  reset() {
    if (this.destroyed) return;
    this.halt();
    this.p = 0;
    this.renderer?.clear();
    if (this.canvas) this.canvas.style.display = "none";
    this.show(0);
  }

  async prepare(): Promise<void> {
    if (this.destroyed || this.motionless() || !this.ensureRenderer()) return;
    this.measure();
    this.prime();
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.halt();
    this.abort.abort();
    this.resizer.disconnect();
    this.dropRenderer();
    if (this.positioned) this.root.style.position = "";
  }

  private measure() {
    this.geomDirty = false;
    const root = this.root;
    const box = root.getBoundingClientRect();
    const cs = getComputedStyle(root);
    const ow = root.offsetWidth;
    let anc = ow > 0 && box.width > 0 ? box.width / ow : 1;
    if (!(anc > 0) || Math.abs(anc - 1) < 0.01) anc = 1;
    const bl = px(cs.borderLeftWidth);
    const bt = px(cs.borderTopWidth);
    const br = px(cs.borderRightWidth);
    const bb = px(cs.borderBottomWidth);
    const bw = box.width / anc;
    const bh = box.height / anc;
    const w = Math.max(bw - bl - br, 1);
    const h = Math.max(bh - bt - bb, 1);

    const most = Math.min(bw, bh) / 2;
    const corner = (value: string, border: number) => {
      const first = value.split(" ")[0];
      const n = parseFloat(first) || 0;
      return Math.max(Math.min(first.endsWith("%") ? (n / 100) * bw : n, most) - border, 0);
    };
    const tl = corner(cs.borderTopLeftRadius, bl);
    const tr = corner(cs.borderTopRightRadius, br);
    const brr = corner(cs.borderBottomRightRadius, br);
    const blr = corner(cs.borderBottomLeftRadius, bl);
    const given = this.opts.cornerRadius;
    const radius = given != null && given >= 0 ? given : Math.max(tl, tr, brr, blr);
    const radii = given != null && given >= 0 && tl + tr + brr + blr === 0 ? `${given}px` : `${tl}px ${tr}px ${brr}px ${blr}px`;

    const scale = this.opts.scale ?? "auto";
    const k = typeof scale === "number" && scale > 0 ? scale : clamp(Math.sqrt((w * h) / PHONE_AREA), 0.6, 2.2);

    const most2 = this.renderer?.maxTextureSize || 4096;
    const wanted = this.opts.resolution && this.opts.resolution > 0 ? this.opts.resolution : (window.devicePixelRatio || 1) * anc;
    const bs = Math.min(wanted, Math.sqrt(MAX_PIXELS / (w * h)), most2 / w, most2 / h);
    const W = Math.max(1, Math.round(w * bs));
    const H = Math.max(1, Math.round(h * bs));

    const was = this.geom;
    const moved = !was || was.W !== W || was.H !== H || was.w !== w || was.h !== h || was.bl !== bl || was.bt !== bt;
    const restyled = !was || was.k !== k || was.radius !== radius;
    this.geom = { w, h, bl, bt, anc, k, vw: w / k, vh: h / k, W, H, radius, radii };
    const canvas = this.canvas;
    if (canvas) {
      if (canvas.width !== W || canvas.height !== H) {
        canvas.width = W;
        canvas.height = H;
      }
      if (canvas.style.borderRadius !== radii) canvas.style.borderRadius = radii;
    }
    if (moved || restyled || this.styleDirty) {
      this.restyle();
      if (this.run) {
        if (this.srcEl?.isConnected) {
          const r = this.srcEl.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) this.srcCss = this.local(r);
        }
        this.retime();
      }
    }
  }

  private local(r: { left: number; top: number; width: number; height: number }): Rect {
    const g = this.geom!;
    const box = this.root.getBoundingClientRect();
    return { x: (r.left - box.left) / g.anc - g.bl, y: (r.top - box.top) / g.anc - g.bt, w: r.width / g.anc, h: r.height / g.anc };
  }

  private restyle() {
    const g = this.geom;
    if (!g) return;
    this.styleDirty = false;
    const o = this.opts;
    const s = defaultStyle();
    const input = o.waveStyle;
    if (input) {
      const into = s as unknown as Record<string, number>;
      for (const key in input) {
        const v = input[key];
        if (key !== "palette" && key !== "cornerRadius" && key in s && typeof v === "number" && isFinite(v)) into[key] = v;
      }
    }
    if (o.palette) s.palette = o.palette;
    s.cornerRadius = g.radius / g.k;
    const thin = Math.sqrt(g.k);
    s.hairlineWidth /= thin;
    s.particleSize /= thin;
    this.style = s;
    this.total = duration(s);
    const key = `${Math.round(s.particleCount)}|${s.particleSize}|${s.particleLife}`;
    if (key !== this.particlesKey) {
      this.particlesKey = key;
      this.particles = makeParticles(s);
      if (this.dots.data.length < this.particles.length * 3) this.dots = { data: new Float32Array(this.particles.length * 3), count: 0 };
    }
  }

  private aim() {
    const o = this.opts;
    const given = o.source;
    const g = this.geom!;
    const press = this.press && performance.now() - this.press.t < PRESS_WINDOW ? this.press : null;
    let el: Element | null = null;
    let rect: Rect | null = null;
    if (given && typeof (given as Element).getBoundingClientRect === "function") el = given as Element;
    else if (given && "current" in given) el = given.current;
    else if (given) rect = given as Rect;
    if (!el && !rect) {
      if (press?.el?.isConnected) el = press.el;
      else if (!press) {
        const active = document.activeElement;
        if (active && active !== this.root && this.root.contains(active)) el = active;
      }
    }
    if (el) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) rect = this.local(r);
      else el = null;
    }
    const at = press ? this.local({ left: press.x, top: press.y, width: 0, height: 0 }) : null;
    let focus: Point | null = null;
    if (o.focus !== undefined) focus = o.focus;
    else if (at && (!el || el === press!.el)) focus = { x: at.x, y: at.y };
    if (!rect) {
      const len = Math.min(g.w - 48 * g.k, 345 * g.k);
      rect = { x: (g.w - len) / 2, y: g.h - 82 * g.k, w: len, h: 58 * g.k };
    }
    this.srcEl = el;
    this.srcCss = rect;
    this.focusCss = focus;
  }

  private retime() {
    const k = this.geom!.k;
    const c = this.srcCss;
    this.src = { x: c.x / k, y: c.y / k, w: c.w / k, h: c.h / k };
    this.focus = this.focusCss ? { x: this.focusCss.x / k, y: this.focusCss.y / k } : null;
    this.total = duration(this.style);
  }

  private motionless(): boolean {
    const r = this.opts.reducedMotion ?? "system";
    return r === "always" || (r === "system" && !!this.still?.matches);
  }

  private halt() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.run = null;
    this.fading = false;
  }

  private go(to: 0 | 1) {
    if (this.destroyed) return;
    const resting = !this.run && (this.p <= 0 || this.p >= 1);
    if (resting && this.p === to) return;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.motionless() || !this.ensureRenderer()) {
      this.renderer?.clear();
      if (this.canvas) this.canvas.style.display = "none";
      this.fading = true;
      this.run = { from: this.p, to, t0: -1, dur: FADE_MS * Math.abs(to - this.p) };
      this.raf = requestAnimationFrame(this.tick);
      return;
    }
    this.fading = false;
    this.measure();
    if (resting || this.geomDirty) this.aim();
    this.retime();
    this.run = { from: this.p, to, t0: -1, dur: this.total * 1000 };
    this.prime();
    this.canvas!.style.display = "block";
    this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (ts: number) => {
    this.raf = 0;
    const run = this.run;
    if (!run) return;
    if (run.t0 < 0) run.t0 = ts;
    const x = run.dur > 0 ? (ts - run.t0) / run.dur : 1;
    if (x >= 1) {
      this.finish();
      return;
    }
    this.p = run.from + (run.to - run.from) * x;
    if (this.fading || !this.renderer || this.renderer.lost) this.show(this.p);
    else this.draw();
    this.raf = requestAnimationFrame(this.tick);
  };

  private finish() {
    const to = this.run!.to;
    this.run = null;
    this.p = to;
    this.fading = false;
    if (this.renderer && !this.renderer.lost) this.renderer.clear();
    if (this.canvas) this.canvas.style.display = "none";
    this.show(to);
    this.opts.onFinish?.(to === 1);
  }

  private draw() {
    const r = this.renderer!;
    if (this.geomDirty) this.measure();
    else if (this.styleDirty) {
      this.restyle();
      this.retime();
    }
    const g = this.geom!;
    const s = this.style;
    const p = this.p;
    if (p <= 0 || p >= 1) {
      r.clear();
      this.show(p >= 1 ? 1 : 0);
      return;
    }
    const front = waveFront(p, this.src, g.vw, g.vh, s, this.focus, this.front);
    if (this.b) this.show(front.hasCleared ? 1 : front.launched ? smooth(0.08, 0.7, front.moved) : 0);

    r.setSize(g.vw, g.vh);
    const lumps = rimLumps(p * this.total, g.vw, g.vh, s.cornerRadius, s.rimPulse);
    const buf = this.dots;
    let n = 0;
    if (front.time > 0) {
      const parts = this.particles;
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        particleAt(part, front, this.src, s, this.spot);
        if (this.spot.a <= 0.002) continue;
        buf.data[n * 3] = this.spot.x;
        buf.data[n * 3 + 1] = this.spot.y;
        buf.data[n * 3 + 2] = Math.floor(part.size * 10) + Math.min(this.spot.a, 0.999);
        n++;
      }
    }
    buf.count = n;
    r.render(front, s, lumps, buf);
  }

  private show(k: number) {
    if (k === this.shown) return;
    this.shown = k;
    const b = this.b;
    if (!b) {
      setLayer(this.a, 1, true);
    } else {
      const second = k > 0.5;
      setLayer(this.a, k >= 1 ? 0 : 1, !second);
      setLayer(b, k, second);
    }
  }

  private ensureRenderer(): WaveRenderer | null {
    if (this.renderer) return this.renderer.lost ? null : this.renderer;
    if (this.failed || this.destroyed) return null;
    const canvas = document.createElement("canvas");
    canvas.setAttribute("data-dw-skip", "");
    canvas.setAttribute("aria-hidden", "true");
    Object.assign(canvas.style, {
      position: "absolute", left: "0", top: "0", width: "100%", height: "100%",
      pointerEvents: "none", zIndex: "1", display: "none",
    });
    const renderer = new WaveRenderer(canvas);
    if (!renderer.ok) {
      this.failed = true;
      return null;
    }
    const o = { signal: this.abort.signal };
    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); if (this.run) this.finish(); }, o);
    canvas.addEventListener("webglcontextrestored", () => {
      if (this.destroyed || this.canvas !== canvas) return;
      this.renderer = new WaveRenderer(canvas);
      this.primed = false;
    }, o);
    this.root.appendChild(canvas);
    this.canvas = canvas;
    this.renderer = renderer;
    this.primed = false;
    this.geomDirty = true;
    return renderer;
  }

  private dropRenderer() {
    const renderer = this.renderer;
    const canvas = this.canvas;
    this.renderer = null;
    this.canvas = null;
    if (renderer?.ok) {
      renderer.dispose();
      canvas?.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
    }
    canvas?.remove();
  }

  private prime() {
    const r = this.renderer;
    const g = this.geom;
    if (this.primed || !r || r.lost || !g) return;
    this.primed = true;
    const s = this.style;
    const side = Math.min(g.vw, g.vh) / 4;
    const source = { x: (g.vw - side) / 2, y: (g.vh - side) / 2, w: side, h: side };
    const front = waveFront((s.anticipation + s.travel * 0.1) / duration(s), source, g.vw, g.vh, s, null, this.probe);
    const dots = this.dots.data.length >= 3 ? this.dots : null;
    if (dots) {
      dots.data[0] = g.vw / 2;
      dots.data[1] = g.vh / 2;
      dots.data[2] = 10.5;
      dots.count = 1;
    }
    r.setSize(g.vw, g.vh);
    r.prime(front, s, rimLumps(0, g.vw, g.vh, s.cornerRadius, s.rimPulse), dots);
    if (dots) dots.count = 0;
  }
}
