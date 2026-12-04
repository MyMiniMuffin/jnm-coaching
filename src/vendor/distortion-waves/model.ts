/* Adapted from distortion-waves 0.1.0 (MIT, Jakub Antalik) — vertical color-wave timeline. */

export type RGB = [number, number, number];

export interface Palette {
  colors: RGB[];
  ahead: RGB;
  behind: RGB;
}

export interface WaveStyle {
  anticipation: number;
  travel: number;
  launchGap: number;
  linger: number;
  rimFade: number;
  inhale: number;
  gatherGlow: number;
  gatherDots: number;
  swell: number;
  lead: number;
  tail: number;
  strength: number;
  rimWidth: number;
  rimUnevenness: number;
  rimStrength: number;
  rimSoftness: number;
  cornerRadius: number;
  rimPulse: number;
  hairlineWidth: number;
  hairlineOpacity: number;
  hairlineWhite: number;
  hairlineLinger: number;
  hairlineFade: number;
  orientation: number;
  particleCount: number;
  particleSize: number;
  particleReach: number;
  particleFlight: number;
  particleGap: number;
  particleLife: number;
  particleSpread: number;
  palette: Palette;
}

const DEFAULT_PALETTE: Palette = {
  colors: [[14, 114, 181]],
  ahead: [124, 179, 217],
  behind: [10, 87, 138],
};

export function defaultStyle(): WaveStyle {
  return {
    anticipation: 0.5,
    travel: 2.28,
    launchGap: 0,
    linger: -0.35,
    rimFade: 3.03,
    inhale: 56,
    gatherGlow: 0.33,
    gatherDots: 1,
    swell: 22,
    lead: 130,
    tail: 300,
    strength: 0.92,
    rimWidth: 14,
    rimUnevenness: 1,
    rimStrength: 0.82,
    rimSoftness: 343,
    cornerRadius: 62,
    rimPulse: 0.6,
    hairlineWidth: 1.5,
    hairlineOpacity: 0.9,
    hairlineWhite: 0.95,
    hairlineLinger: 0.47,
    hairlineFade: 3,
    orientation: 0.5,
    particleCount: 64,
    particleSize: 1.8,
    particleReach: 150,
    particleFlight: 30,
    particleGap: 24,
    particleLife: 2.19,
    particleSpread: 1,
    palette: DEFAULT_PALETTE,
  };
}

export function duration(s: WaveStyle): number {
  return s.anticipation + Math.max(s.travel * 0.6, s.linger + s.rimFade, s.linger + s.hairlineLinger + s.hairlineFade, s.particleLife);
}

function bezierEase(x1: number, y1: number, x2: number, y2: number) {
  const b = (s: number, a: number, c: number) => {
    const r = 1 - s;
    return 3 * r * r * s * a + 3 * r * s * s * c + s * s * s;
  };
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 24; i++) {
      const s = (lo + hi) / 2;
      if (b(s, x1, x2) < x) lo = s;
      else hi = s;
    }
    return b((lo + hi) / 2, y1, y2);
  };
}

const EASING = bezierEase(0.22, 1, 0.36, 1);
const RIM_EASING = bezierEase(0.42, 0, 0.58, 1);

export const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

export interface Rect { x: number; y: number; w: number; h: number; }
export interface Point { x: number; y: number; }

export interface Front {
  ox: number;
  oy: number;
  tilt: number;
  spine: number;
  radius: number;
  moved: number;
  squash: number;
  time: number;
  swell: number;
  glow: number;
  clearRadius: number;
  hairClearRadius: number;
  rim: number;
  sparkle: number;
  flying: number;
  launched: boolean;
  hasCleared: boolean;
}

export function newFront(): Front {
  return {
    ox: 0, oy: 0, tilt: 0, spine: 0, radius: 0, moved: 0, squash: 1,
    time: 0, swell: 0, glow: 0, clearRadius: 0, hairClearRadius: 0,
    rim: 0, sparkle: 0, flying: 0, launched: false, hasCleared: false,
  };
}

const COVER_ZONE = 60;
const ARC_SQUASH = 1.4;
const GATHERED_GLOW = 0.5;
const OVERSHOOT = 100;
const MAX_TILT = 0.45;
const SETTLE_START = 0.2;
const SETTLE_END = 0.55;

export function waveFront(progress: number, source: Rect, width: number, height: number, style: WaveStyle, focus?: Point | null, out?: Front): Front {
  const dur = duration(style);
  const t = Math.min(Math.max(progress, 0), 1) * dur;
  const sinceLaunch = t - style.anticipation;
  const gathered = smooth(0, Math.max(style.anticipation, 0.001), t);
  const x = Math.min(Math.max(sinceLaunch / style.travel, 0), 1);
  const moved = EASING(x);

  const midX = source.x + source.w / 2;
  const midY = source.y + source.h / 2;
  const startRadius = Math.min(source.w, source.h) / 2;
  const startSpine = Math.max(0, source.w / 2 - startRadius);

  let lean = 0;
  if (focus) lean = Math.min(Math.max((focus.x - midX) / Math.max(source.w / 2, 1), -1), 1);
  const fullShift = (lean * source.w) / 2 * style.orientation;
  const fullLean = lean * style.orientation * MAX_TILT;
  const opening = smooth(0, 0.45, moved);

  const cs = Math.cos(fullLean);
  const sn = Math.sin(fullLean);
  let reach = 0;
  for (let i = 0; i < 4; i++) {
    const dx = (i & 1 ? width : 0) - midX - fullShift;
    const dy = (i & 2 ? height : 0) - midY;
    reach = Math.max(reach, Math.hypot((cs * dx + sn * dy) * ARC_SQUASH, -sn * dx + cs * dy));
  }
  const crossed = reach + (style.swell + COVER_ZONE) * ARC_SQUASH;
  const settling = 1 - smooth(SETTLE_START, SETTLE_END, x);
  const launchRadius = startRadius + Math.max(style.launchGap, 0);
  const radius = sinceLaunch < 0 ? launchRadius + style.inhale * (1 - gathered) : launchRadius + (crossed + OVERSHOOT - launchRadius) * moved;
  const gatheredGlow = Math.min(GATHERED_GLOW * Math.max(style.gatherGlow, 0), 1);
  const clearStart = startRadius - style.rimSoftness;
  const clearEnd = reach + (style.rimSoftness + style.swell) * ARC_SQUASH;
  const f = out ?? newFront();
  const facing = smooth(0, 0.1, moved);
  f.ox = midX + fullShift * facing;
  f.oy = midY;
  f.tilt = fullLean * facing;
  f.spine = startSpine * (1 - opening);
  f.radius = radius;
  f.moved = moved;
  f.squash = 1 + (ARC_SQUASH - 1) * smooth(0, 0.5, moved);
  f.time = t;
  f.swell = style.swell * smooth(0, 0.3, moved);
  f.glow = sinceLaunch < 0 ? gatheredGlow * gathered : (gatheredGlow + (1 - gatheredGlow) * smooth(0, 0.07, x)) * settling;
  f.clearRadius = clearStart + (clearEnd - clearStart) * RIM_EASING((sinceLaunch - style.linger) / Math.max(style.rimFade, 0.01));
  f.hairClearRadius =
    clearStart + (clearEnd - clearStart) * RIM_EASING((sinceLaunch - style.linger - style.hairlineLinger) / Math.max(style.hairlineFade, 0.01));
  f.rim = style.rimStrength * smooth(0, 0.1, x) * (1 - smooth(0.9, 1, t / dur));
  f.sparkle = smooth(0, Math.max(style.anticipation, 0.001) * 0.35, t);
  f.flying = Math.max(sinceLaunch, 0);
  f.launched = sinceLaunch > 0;
  f.hasCleared = radius > crossed;
  return f;
}

export const LUMPS = 7;
const LUMP_BUFFER = new Float32Array(LUMPS * 3);
const lumpHash = (i: number, a: number, b: number) => {
  const v = Math.sin(i * a + b) * 43758.5453;
  return v - Math.floor(v);
};

export function rimLumps(time: number, width: number, height: number, cornerRadius: number, pulse: number): Float32Array {
  const ex = Math.max(width / 2 - cornerRadius, 0);
  const ey = Math.max(height / 2 - cornerRadius, 0);
  const perimeter = 4 * (ex + ey + 0.5 * Math.PI * cornerRadius);
  const out = LUMP_BUFFER;
  for (let i = 0; i < LUMPS; i++) {
    const a = lumpHash(i, 12.9898, 1.3);
    const b = lumpHash(i, 78.233, 4.1);
    const c = lumpHash(i, 39.425, 2.7);
    out[i * 3] = (perimeter * (i + 0.35 * a)) / LUMPS + time * (-22 + 44 * b) * (1 + 2 * pulse);
    out[i * 3 + 1] = (perimeter / LUMPS) * (0.2 + 0.25 * c);
    const breath = (0.25 + 0.3 * pulse) * Math.sin(time * (1.1 + 1.2 * a) * (1 + pulse) + i * 2.4);
    out[i * 3 + 2] = (0.2 + 2.6 * b) * (1 + breath);
  }
  return out;
}

const FAN = 0.22;
const BOW = 0.3;
const pHash = (i: number, n: number, salt: number) => {
  const v = Math.sin(i * 12.9898 + n * 78.233 + salt * 37.719) * 43758.5453;
  return v - Math.floor(v);
};

export interface Particle {
  index: number;
  column: number;
  pace: number;
  drift: number;
  sway: number;
  swayRate: number;
  twinkleRate: number;
  phase: number;
  life: number;
  size: number;
  brightness: number;
  hop: number;
  hopOffset: number;
}

export function makeParticles(style: WaveStyle): Particle[] {
  const out: Particle[] = [];
  for (let k = 0; k < Math.round(style.particleCount); k++) {
    const i = k + 1;
    const scatter = (step: number) => (i * step) % 1;
    const small = scatter(0.5497004779);
    out.push({
      index: i,
      column: (scatter(0.7548776662) * 2 - 1) * 0.92,
      pace: 0.35 + 0.72 * Math.sqrt(scatter(0.8191725134)),
      drift: 15 + 50 * scatter(0.6710436067),
      sway: 3 + 11 * scatter(0.4142135624),
      swayRate: 2.5 + 3.5 * scatter(0.7320508076),
      twinkleRate: 8 + 12 * scatter(0.2360679775),
      phase: scatter(0.6180339887) * 2 * Math.PI,
      life: style.particleLife * (0.4 + 0.6 * scatter(0.6457513111)),
      size: style.particleSize * (0.55 + 0.45 * small * small),
      brightness: 0.3 + 0.7 * scatter(0.6055512755),
      hop: 0.16 + 0.14 * scatter(0.1231056256),
      hopOffset: scatter(0.472135955),
    });
  }
  return out;
}

export interface Spot { x: number; y: number; a: number; }

export function particleAt(p: Particle, front: Front, source: Rect, style: WaveStyle, out: Spot): Spot {
  const twinkle = 0.5 + 0.5 * Math.sin(front.time * p.twinkleRate + p.phase);
  const glint = p.brightness * (0.7 + 0.3 * twinkle);
  const spread = Math.min(Math.max(style.particleSpread, 0), 1);
  const midX = source.x + source.w / 2;
  const midY = source.y + source.h / 2;
  if (!front.launched) {
    const hops = front.time / p.hop + p.hopOffset;
    const count = Math.floor(hops);
    const along = hops - count;
    const hopping = smooth(0, 0.25, along) * (1 - smooth(0.55, 1, along));
    const ending = 1 - smooth(style.anticipation * 0.75, style.anticipation, front.time);
    const half = source.w / 2;
    const face = source.h / 2;
    const x = (pHash(p.index, count, 1) * 2 - 1) * (half + 24);
    const nearest = style.particleGap + style.particleFlight;
    const away = nearest + Math.max(style.particleReach - nearest, 0) * pHash(p.index, count, 2);
    const corner = Math.min(source.w, source.h) / 2;
    const far = face + away;
    const landing = Math.min(Math.max(x, -half + corner), half - corner);
    const startX = midX + x;
    const startY = midY - far;
    const dx = midX + landing - startX;
    const dy = midY - face - startY;
    const len = Math.max(Math.hypot(dx, dy), 1);
    const travelled = style.particleFlight * along * along;
    out.x = startX + (dx / len) * travelled;
    out.y = startY + (dy / len) * travelled;
    out.a = front.sparkle * hopping * ending * glint * style.gatherDots;
    return out;
  }
  const burning = 1 - smooth(p.life * 0.55, p.life, front.flying);
  const swaying = p.sway * Math.sin(p.swayRate * front.flying + p.phase) * Math.min(front.flying / 0.25, 1);
  const start = Math.min(source.w, source.h) / 2;
  const widening = 1 + FAN * front.moved * p.pace * spread;
  const xx = ((p.column * source.w) / 2) * widening + swaying;
  const h = (start + (front.radius - start) * p.pace * spread) * (1 - BOW * p.column * p.column) + p.drift * front.flying * spread;
  const cs = Math.cos(front.tilt);
  const sn = Math.sin(front.tilt);
  out.x = front.ox + cs * xx + sn * h;
  out.y = front.oy + sn * xx - cs * h;
  out.a = burning * glint;
  return out;
}

export function oklab(c: RGB): [number, number, number] {
  const lin = (v: number) => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  const [r, g, b] = [lin(c[0]), lin(c[1]), lin(c[2])];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
