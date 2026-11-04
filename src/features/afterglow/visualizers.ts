// AFTERGLOW renderers. Every audio-driven value comes from analysis frames of the
// real system output; nothing here invents motion from random numbers or timers.
// Time only drives the slow ambient drift that exists even in silence.
import type { Rgb } from "../../media/palette";
import type { AudioFrame, VisualizerStyle } from "../../types";

export interface Scene {
  width: number;
  height: number;
  /** Centre and radius of the artwork, which the visuals frame. */
  cx: number;
  cy: number;
  radius: number;
  palette: [Rgb, Rgb, Rgb];
  intensity: number;
  brightness: number;
  reducedFlashing: boolean;
  reducedMotion: boolean;
}

/** Audio values after safety smoothing, shared by every style. */
export interface Signal {
  bass: number;
  kick: number;
  level: number;
  bands: Float32Array;
  /** Global light level, rate-limited so it can't flash. */
  glow: number;
  /** True on the frame a new kick starts. */
  onset: boolean;
  time: number;
}

const BANDS = 32;

export function createSignal(): Signal {
  return { bass: 0, kick: 0, level: 0, bands: new Float32Array(BANDS), glow: 0, onset: false, time: 0 };
}

/**
 * Folds the latest frame into the signal. With reduced flashing, the light level
 * can change by at most 2% of full scale per frame and kicks never touch brightness,
 * which keeps sudden luminance changes well under common flash-safety thresholds.
 */
export function updateSignal(signal: Signal, frame: AudioFrame | null, scene: Scene, dt: number) {
  const f = frame && frame.active ? frame : null;
  const k = scene.intensity;
  signal.time += dt;
  signal.bass = f ? f.bass : signal.bass * 0.9;
  signal.level = f ? f.level : signal.level * 0.9;
  const previousKick = signal.kick;
  signal.kick = f ? f.kick : signal.kick * 0.85;
  signal.onset = signal.kick > 0.95 && previousKick < 0.9;
  for (let i = 0; i < BANDS; i++) signal.bands[i] = f ? (f.bands[i] ?? 0) : signal.bands[i] * 0.9;

  const kickLight = scene.reducedFlashing ? 0 : signal.kick * 0.25;
  const target = Math.min(1, 0.35 + (signal.bass * 0.45 + kickLight) * k);
  const maxStep = scene.reducedFlashing ? 0.02 : 0.08;
  signal.glow += Math.max(-maxStep, Math.min(maxStep, target - signal.glow));
}

const rgba = ([r, g, b]: Rgb, a: number) => `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a))})`;

/** Samples the spectrum smoothly at a position from 0 to 1. */
function bandAt(bands: Float32Array, t: number) {
  const x = Math.max(0, Math.min(1, t)) * (BANDS - 1);
  const i = Math.floor(x);
  const frac = x - i;
  return bands[i] * (1 - frac) + bands[Math.min(BANDS - 1, i + 1)] * frac;
}

export interface Renderer {
  draw(signal: Signal, scene: Scene): void;
  dispose(): void;
}

/** The glow that sits directly behind the artwork in every style. */
function halo(ctx: CanvasRenderingContext2D, s: Signal, scene: Scene, scale = 1) {
  const r = scene.radius * (1.5 + s.bass * 0.35 * scene.intensity) * scale;
  const g = ctx.createRadialGradient(scene.cx, scene.cy, scene.radius * 0.6, scene.cx, scene.cy, r);
  g.addColorStop(0, rgba(scene.palette[0], 0.42 * s.glow * scene.brightness));
  g.addColorStop(0.55, rgba(scene.palette[1], 0.14 * s.glow * scene.brightness));
  g.addColorStop(1, rgba(scene.palette[1], 0));
  ctx.fillStyle = g;
  ctx.fillRect(scene.cx - r, scene.cy - r, r * 2, r * 2);
}

// ---------------------------------------------------------------- ORBIT

function orbit(ctx: CanvasRenderingContext2D): Renderer {
  const waves: { r: number; alpha: number }[] = [];
  let spin = 0;
  return {
    draw(s, scene) {
      const { cx, cy, radius: R, intensity: k, brightness: b } = scene;
      ctx.clearRect(0, 0, scene.width, scene.height);
      ctx.globalCompositeOperation = "lighter";
      halo(ctx, s, scene);

      // A circular spectrum, mirrored left to right, breathing with the bass.
      spin += 0.0008 + s.level * 0.004 * k * (scene.reducedMotion ? 0.3 : 1);
      const points = 160;
      for (let layer = 0; layer < 2; layer++) {
        ctx.beginPath();
        for (let i = 0; i <= points; i++) {
          const t = i / points;
          const angle = t * Math.PI * 2 + spin * (layer ? -1 : 1);
          const mirrored = t < 0.5 ? t * 2 : (1 - t) * 2;
          const amp = bandAt(s.bands, mirrored * 0.8) * R * (0.12 + 0.38 * k) * (layer ? 0.6 : 1);
          const r = R * (1.1 + layer * 0.08) + s.bass * R * 0.06 * k + amp;
          const x = cx + Math.cos(angle) * r;
          const y = cy + Math.sin(angle) * r;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.lineWidth = layer ? 1.2 : 2 + s.bass * 2 * k;
        ctx.strokeStyle = rgba(scene.palette[layer ? 1 : 0], (0.35 + s.glow * 0.5) * b);
        ctx.stroke();
      }

      // Each kick sends out a ring. Reduced flashing keeps them faint.
      if (s.onset) waves.push({ r: R * 1.12, alpha: scene.reducedFlashing ? 0.25 : 0.55 });
      for (let i = waves.length - 1; i >= 0; i--) {
        const w = waves[i];
        w.r += R * 0.022 * (0.6 + k);
        w.alpha *= 0.955;
        if (w.alpha < 0.01 || w.r > Math.max(scene.width, scene.height)) {
          waves.splice(i, 1);
          continue;
        }
        ctx.beginPath();
        ctx.arc(cx, cy, w.r, 0, Math.PI * 2);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = rgba(scene.palette[2], w.alpha * b);
        ctx.stroke();
      }
      ctx.globalCompositeOperation = "source-over";
    },
    dispose() {},
  };
}

// ---------------------------------------------------------------- PULSE

function pulse(ctx: CanvasRenderingContext2D): Renderer {
  return {
    draw(s, scene) {
      const { width: W, height: H, intensity: k, brightness: b } = scene;
      ctx.clearRect(0, 0, W, H);
      ctx.globalCompositeOperation = "lighter";
      halo(ctx, s, scene, 1.2);

      // A waveform across the screen through the artwork: low frequencies at the
      // centre, highs at the edges, mirrored so it stays balanced.
      const mid = scene.cy;
      const points = 128;
      const strand = (amp: number, colour: Rgb, alpha: number, width: number, phase: number) => {
        ctx.beginPath();
        for (let i = 0; i <= points; i++) {
          const t = i / points;
          const fromCentre = Math.abs(t - 0.5) * 2;
          const energy = bandAt(s.bands, fromCentre);
          const taper = Math.sin(t * Math.PI);
          const wave = Math.sin(t * 22 + s.time * 1.6 + phase) * energy * amp * taper;
          const y = mid + wave + Math.sin(t * 6 + phase) * s.bass * amp * 0.35 * taper;
          if (i === 0) ctx.moveTo(0, y);
          else ctx.lineTo(t * W, y);
        }
        ctx.lineWidth = width;
        ctx.strokeStyle = rgba(colour, alpha * b);
        ctx.stroke();
      };
      const amp = H * (0.06 + 0.16 * k);
      strand(amp, scene.palette[0], 0.55 + s.glow * 0.35, 2 + s.bass * 2.5 * k, 0);
      strand(amp * 0.7, scene.palette[1], 0.35, 1.2, 2.1);
      strand(amp * 0.45, scene.palette[2], 0.25, 1, 4.2);

      // A quiet spectrum along the bottom edge.
      const bars = 48;
      const gap = W / bars;
      for (let i = 0; i < bars; i++) {
        const v = bandAt(s.bands, i / (bars - 1));
        const h = v * H * 0.16 * (0.5 + k);
        const g = ctx.createLinearGradient(0, H, 0, H - h);
        g.addColorStop(0, rgba(scene.palette[0], 0.32 * b));
        g.addColorStop(1, rgba(scene.palette[1], 0));
        ctx.fillStyle = g;
        ctx.fillRect(i * gap + gap * 0.2, H - h, gap * 0.6, h);
      }
      ctx.globalCompositeOperation = "source-over";
    },
    dispose() {},
  };
}

// ---------------------------------------------------------------- PARTICLE

function particle(ctx: CanvasRenderingContext2D, reducedMotion: boolean): Renderer {
  const count = reducedMotion ? 160 : 420;
  // Positions are seeded once; after that, energy from the audio moves them.
  const ps = Array.from({ length: count }, (_, i) => ({
    angle: (i / count) * Math.PI * 2 * 7.3,
    dist: Math.random(),
    speed: 0.4 + Math.random() * 0.8,
    size: 0.6 + Math.random() * 1.6,
    hue: i % 3,
    velocity: 0,
  }));
  return {
    draw(s, scene) {
      const { cx, cy, radius: R, intensity: k, brightness: b } = scene;
      const maxDist = Math.hypot(scene.width, scene.height) / 2;
      ctx.clearRect(0, 0, scene.width, scene.height);
      ctx.globalCompositeOperation = "lighter";
      halo(ctx, s, scene);
      for (const p of ps) {
        const band = bandAt(s.bands, (p.hue / 3) * 0.6 + 0.05);
        if (s.onset) p.velocity += (scene.reducedMotion ? 0.002 : 0.006) * p.speed * k;
        p.velocity *= 0.92;
        p.dist += (0.0004 + s.bass * 0.004 * k) * p.speed + p.velocity;
        p.angle += (0.0006 + s.level * 0.003 * k) * (p.hue === 1 ? -1 : 1);
        if (p.dist > 1) p.dist = 0;
        const r = R * 1.08 + p.dist * (maxDist - R);
        const x = cx + Math.cos(p.angle) * r;
        const y = cy + Math.sin(p.angle) * r;
        const fade = Math.sin(p.dist * Math.PI);
        ctx.fillStyle = rgba(scene.palette[p.hue], (0.15 + band * 0.7) * fade * b);
        ctx.beginPath();
        ctx.arc(x, y, p.size * (1 + band * 1.5 * k), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalCompositeOperation = "source-over";
    },
    dispose() {},
  };
}

// ---------------------------------------------------------------- FLUX (WebGL)

const FLUX_VERTEX = `
attribute vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

// Domain-warped noise in the palette's colours. Lows push the warp, mids shift the
// flow and highs add fine detail.
const FLUX_FRAGMENT = `
precision mediump float;
uniform vec2 uRes;
uniform vec2 uCenter;
uniform float uRadius;
uniform float uTime;
uniform float uLow;
uniform float uMid;
uniform float uHigh;
uniform float uGlow;
uniform float uIntensity;
uniform float uBrightness;
uniform vec3 uA;
uniform vec3 uB;
uniform vec3 uC;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.03 + 11.0; a *= 0.5; }
  return v;
}
void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
  float t = uTime * 0.05;
  vec2 q = vec2(fbm(uv * 1.6 + t), fbm(uv * 1.6 - t + 4.0));
  vec2 r = vec2(fbm(uv * 2.0 + q * (1.4 + uLow * 2.5 * uIntensity) + vec2(1.7, 9.2) + uMid * 0.6),
                fbm(uv * 2.0 + q * (1.4 + uLow * 2.5 * uIntensity) + vec2(8.3, 2.8) - uMid * 0.6));
  float n = fbm(uv * (2.2 + uHigh * 1.5 * uIntensity) + r * 2.0);
  vec3 col = mix(uA, uB, clamp(n * 1.4, 0.0, 1.0));
  col = mix(col, uC, clamp(length(r) * 0.6 * n, 0.0, 1.0));
  // Keep the middle calm behind the artwork, and the edges dark.
  vec2 fromCenter = (gl_FragCoord.xy - uCenter) / uRes.y;
  float d = length(fromCenter);
  float vignette = smoothstep(1.1, 0.25, d);
  float shape = pow(n, 1.6) * (0.55 + uGlow * 0.6);
  gl_FragColor = vec4(col * shape * vignette * uBrightness, 1.0);
}`;

function flux(canvas: HTMLCanvasElement): Renderer | null {
  const gl = canvas.getContext("webgl", { antialias: false, premultipliedAlpha: false, alpha: true });
  if (!gl) return null;
  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    return shader;
  };
  const program = gl.createProgram()!;
  const shaders = [compile(gl.VERTEX_SHADER, FLUX_VERTEX), compile(gl.FRAGMENT_SHADER, FLUX_FRAGMENT)];
  shaders.forEach((shader) => gl.attachShader(program, shader));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(program, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const u = (name: string) => gl.getUniformLocation(program, name);
  const avg = (bands: Float32Array, from: number, to: number) => {
    let sum = 0;
    for (let i = from; i < to; i++) sum += bands[i];
    return sum / (to - from);
  };
  const colour = (rgb: Rgb) => rgb.map((c) => c / 255) as [number, number, number];
  return {
    draw(s, scene) {
      // Drawn at reduced resolution and scaled by CSS: the noise is soft anyway.
      const scale = canvas.width / scene.width;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(u("uRes"), canvas.width, canvas.height);
      gl.uniform2f(u("uCenter"), scene.cx * scale, canvas.height - scene.cy * scale);
      gl.uniform1f(u("uRadius"), scene.radius * scale);
      gl.uniform1f(u("uTime"), s.time * (scene.reducedMotion ? 0.4 : 1) + s.level * 2);
      gl.uniform1f(u("uLow"), avg(s.bands, 0, 8));
      gl.uniform1f(u("uMid"), avg(s.bands, 8, 20));
      gl.uniform1f(u("uHigh"), avg(s.bands, 20, 32));
      gl.uniform1f(u("uGlow"), s.glow);
      gl.uniform1f(u("uIntensity"), scene.intensity);
      gl.uniform1f(u("uBrightness"), scene.brightness);
      gl.uniform3f(u("uA"), ...colour(scene.palette[0]));
      gl.uniform3f(u("uB"), ...colour(scene.palette[1]));
      gl.uniform3f(u("uC"), ...colour(scene.palette[2]));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    // Frees this renderer's resources but keeps the context: a canvas gets only one
    // WebGL context, so losing it would leave Flux blank the next time it's chosen.
    dispose() {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.deleteBuffer(buffer);
      shaders.forEach((shader) => gl.deleteShader(shader));
      gl.deleteProgram(program);
    },
  };
}

/** Creates the renderer for a style. Flux falls back to Orbit without WebGL. */
export function createRenderer(style: VisualizerStyle, canvas2d: HTMLCanvasElement, canvasGl: HTMLCanvasElement, reducedMotion: boolean): { renderer: Renderer; usesGl: boolean } {
  if (style === "flux") {
    const gl = flux(canvasGl);
    if (gl) return { renderer: gl, usesGl: true };
  }
  const ctx = canvas2d.getContext("2d")!;
  const renderer = style === "pulse" ? pulse(ctx) : style === "particle" ? particle(ctx, reducedMotion) : orbit(ctx);
  return { renderer, usesGl: false };
}
