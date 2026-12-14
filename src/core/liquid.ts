// Liquids (phase S7, SPEC §3.1 "Liquids"): a part turned into liquid, the scene the simulator is given (LIQ1), the
// recorded run (a PHYSICS clip's liquid track: the cache) and the surface each frame shows. Pure functions over
// ProjectState and the store's `liquid/` actions.
//
// **Convert to liquid** (`liquid/convert`, one undo step): the part is hidden and a *Liquid* part is born at the top
// of the tree, with the part's shape in world space (its own mesh, so moving the source afterwards changes nothing),
// role LIQUID, the preset's look as its material and the preset's motion (data/liquids.ts). Until a run records it,
// it shows that shape; the simulator fills it with particles by ray parity when a run starts (rt_phys::liquid::fill).
//
// **The run.** Start (ui/physics.ts) hands the physics worker the LIQ1 of every visible liquid: its mesh and spacing,
// its preset's motion, and every other visible part that does not move in the run, as its containers (the floor is
// always there). The worker steps the liquids with the bodies and, at every frame of the project's fps, sends each
// liquid's frame record (rt_phys::liquid `frame_bytes`: its particles in 16 bits) and the surface rebuilt from it by
// marching cubes (`mesh_from_frame`). The records grow the liquid's PHYSICS clip (`MotionClip.liquid`, this track):
// the cache, saved with the project and keyed by the LIQ1's FNV-1a.
//
// **The surface of a frame.** The pose says which frame of which clip a liquid shows (core/animation.ts
// `Pose.liquids`); `posedLiquidMesh` gives the mesh of that frame: the one the worker sent while the run went on, or
// rebuilt from the record by the page's own rt.wasm (`setLiquidSurfacer`, the same function) when it is not in hand
// (a project opened, a frame scrubbed to long after). The Fast preview and the render draw that mesh as the part's.
//
// **Sources** (phase S7b, `liquid/source`): a part may also be what the liquid comes out of. The part stays as it is
// (it is the tap) and a liquid part is born with an `emitter`: the flow (L/min), the pressure at the mouth (kPa, which
// gives the speed it leaves at by Torricelli's v = √(2P/ρ)), the direction, the cone and the seconds it runs. The
// mouth is the tip of the source part along that direction, read when the run starts, so a tap moved afterwards pours
// from where it is. The run's LIQ1 carries the sources as emitters (version 2; a scene without one is version 1, byte
// for byte what it was), and a source's frames grow: its track says each record's length. Until a run records it, the
// liquid part shows the water at the mouth: a short plug as wide as the jet.

import {
  CONTAINER_PRIORITY,
  DEFAULT_LIQUID,
  DEFAULT_LIQUID_SURFACE,
  LIQUID_PRIORITY,
  LIQUID_SPACING_LIMITS,
  LIQUID_SURFACES,
  LIQUID_TARGET_PARTICLES,
  LIQUID_TENSION_LIMITS,
  LIQUID_THICKNESS_LIMITS,
  liquidPreset,
  SOURCE_DEFAULTS,
  SOURCE_DIRECTION_VECTORS,
  SOURCE_DIRECTIONS,
  SOURCE_ENGINE,
  SOURCE_LIMITS,
  SOURCE_TARGET_PARTICLES,
  type LiquidPreset,
  type LiquidSurface,
  type SourceDirection,
} from '../data/liquids';
import type { MotionClip } from './animation';
import { nextId } from './ids';
import { instanceFromPreset, type MaterialId, type MaterialInstance } from './materials';
import { mat4Invert, type Mat4 } from './math';
import { getMesh, hasMesh, registerMesh, unregisterMesh, type MeshData, type MeshId } from './meshes';
import { defaultTextures } from './textures';
import { effectiveVisible, partsUnder, worldMatrix, type NodeId, type SceneNode } from './scene';
import type { ActionBase, ProjectState } from './store';
import type { Pose } from './animation';
import { WEAR_PROP_DEFAULTS } from '../data/wear';

/** The Liquid section of a liquid part. */
export interface LiquidProps {
  /** Its preset (data/liquids.ts), how it moves (and how it looked when it was made). */
  preset: string;
  /** The particle spacing, mm; absent: from the part's volume (`autoSpacing`). */
  spacingMm?: number;
  /** The part it was made from (hidden; the tap itself for a source), or null when that part is gone. */
  source?: NodeId | null;
  /** S7b: the liquid comes out of `source` over time instead of filling its shape. */
  emitter?: LiquidEmitter;
  /** S10: how its surface is built; absent: Standard (S7's). */
  surface?: LiquidSurface;
  /** S10: the multiple of the preset's viscosity, within LIQUID_THICKNESS_LIMITS; absent: 1. */
  thickness?: number;
  /** S10: the multiple of the preset's surface tension, within LIQUID_TENSION_LIMITS; absent: 1. */
  tension?: number;
}

/** S7b: how a source pours. */
export interface LiquidEmitter {
  /** Litres a minute. */
  flowLpm: number;
  /** The pressure at the mouth, kPa: the liquid leaves at √(2P/ρ). */
  pressureKpa: number;
  /** Where it goes (a world axis). */
  direction: SourceDirection;
  /** The cone's full angle, degrees. */
  spreadDeg: number;
  /** How long it runs, seconds. */
  seconds: number;
}

/** A part that is a liquid. */
export function isLiquid(node: SceneNode | undefined): boolean {
  return !!node?.liquid && node.kind === 'PART';
}

/** The visible liquid parts, in tree order. */
export function liquidParts(state: ProjectState): NodeId[] {
  return partsUnder(state, state.scene.roots).filter((p) => isLiquid(state.scene.nodes[p]) && effectiveVisible(state, p) && !!state.scene.nodes[p].mesh);
}

/** The scene has a liquid part. */
export function hasLiquid(state: ProjectState): boolean {
  return Object.values(state.scene.nodes).some(isLiquid);
}

/** S7b: a liquid part that is a source. */
export function isSource(node: SceneNode | undefined): boolean {
  return isLiquid(node) && !!node!.liquid!.emitter;
}

/** The preset of a liquid part (the default one for an unknown key). */
export function presetOf(node: SceneNode | undefined): LiquidPreset {
  return liquidPreset(node?.liquid?.preset ?? DEFAULT_LIQUID) ?? liquidPreset(DEFAULT_LIQUID)!;
}

/** S10: the multiple of the preset's viscosity a liquid part has (1 when it states none), within its limits. */
export function thicknessOf(node: SceneNode | undefined): number {
  return clampTo(node?.liquid?.thickness, LIQUID_THICKNESS_LIMITS, 1);
}

/** S10: the multiple of the preset's surface tension a liquid part has (1 when it states none), within its limits. */
export function tensionOf(node: SceneNode | undefined): number {
  return clampTo(node?.liquid?.tension, LIQUID_TENSION_LIMITS, 1);
}

/** S10: how a liquid part's surface is built (Standard unless it says Smooth). */
export function surfaceOf(node: SceneNode | undefined): LiquidSurface {
  const s = node?.liquid?.surface;
  return LIQUID_SURFACES.includes(s as LiquidSurface) ? (s as LiquidSurface) : DEFAULT_LIQUID_SURFACE;
}

/** S10: a file's options (surface, thickness, tension) as the store keeps them: each within its range, the defaults absent. */
export function sanitizeLiquidOptions(raw: { surface?: unknown; thickness?: unknown; tension?: unknown }): Pick<LiquidProps, 'surface' | 'thickness' | 'tension'> {
  const out: Pick<LiquidProps, 'surface' | 'thickness' | 'tension'> = {};
  if (LIQUID_SURFACES.includes(raw.surface as LiquidSurface) && raw.surface !== DEFAULT_LIQUID_SURFACE) out.surface = raw.surface as LiquidSurface;
  const thickness = clampTo(raw.thickness, LIQUID_THICKNESS_LIMITS, 1);
  if (thickness !== 1) out.thickness = thickness;
  const tension = clampTo(raw.tension, LIQUID_TENSION_LIMITS, 1);
  if (tension !== 1) out.tension = tension;
  return out;
}

/** S10: the numbers the simulator is given for a liquid part: its preset's, thickness and tension applied. */
export function liquidNumbers(node: SceneNode | undefined): [density: number, viscosity: number, cohesion: number, surfaceTension: number, adhesion: number] {
  const p = presetOf(node);
  return [p.density, p.viscosity * thicknessOf(node), p.cohesion, p.surfaceTension * tensionOf(node), p.adhesion];
}

// ---------------------------------------------------------------------------
// Volume and spacing
// ---------------------------------------------------------------------------

/** The volume a closed, outward mesh encloses under `m`, mm³ (the divergence theorem over its triangles). */
export function meshVolume(data: MeshData, m?: Mat4): number {
  const p = data.positions;
  const at = (i: number): [number, number, number] => {
    const x = p[3 * i];
    const y = p[3 * i + 1];
    const z = p[3 * i + 2];
    if (!m) return [x, y, z];
    return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
  };
  let sum = 0;
  const idx = data.indices;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = at(idx[t]);
    const b = at(idx[t + 1]);
    const c = at(idx[t + 2]);
    sum += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return sum / 6;
}

/** The spacing a part of `volume` mm³ is filled at without one of its own: about LIQUID_TARGET_PARTICLES particles (◆). */
export function autoSpacing(volume: number): number {
  const v = Math.abs(volume);
  if (!(v > 0)) return LIQUID_SPACING_LIMITS.min;
  const s = Math.cbrt(v / LIQUID_TARGET_PARTICLES);
  return Math.min(LIQUID_SPACING_LIMITS.max, Math.max(LIQUID_SPACING_LIMITS.min, Math.round(s * 100) / 100));
}

/** The volume of a liquid part, mm³ (its mesh in the world). */
export function liquidVolume(state: ProjectState, id: NodeId): number {
  const node = state.scene.nodes[id];
  const data = node?.mesh ? getMesh(node.mesh.id) : undefined;
  return data ? Math.abs(meshVolume(data, worldMatrix(state, id))) : 0;
}

/** The spacing a liquid part is filled at: its own, or from its volume (a source: from its jet, `sourceSpacing`). */
export function liquidSpacing(state: ProjectState, id: NodeId): number {
  const node = state.scene.nodes[id];
  const own = node?.liquid?.spacingMm;
  if (typeof own === 'number' && Number.isFinite(own) && own > 0) return Math.min(LIQUID_SPACING_LIMITS.max, Math.max(LIQUID_SPACING_LIMITS.min, own));
  if (node?.liquid?.emitter) return sourceSpacing(node.liquid.emitter, presetOf(node).density);
  return autoSpacing(liquidVolume(state, id));
}

// ---------------------------------------------------------------------------
// Sources (S7b): what the numbers of a source mean
// ---------------------------------------------------------------------------

const clampTo = (v: unknown, r: { min: number; max: number }, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(r.max, Math.max(r.min, v)) : fallback);

/** A source's fields within their ranges (an unknown direction is Down); what the store and a project file keep. */
export function sanitizeEmitter(raw: Partial<LiquidEmitter> | null | undefined): LiquidEmitter {
  const e = raw ?? {};
  return {
    flowLpm: clampTo(e.flowLpm, SOURCE_LIMITS.flowLpm, SOURCE_DEFAULTS.flowLpm),
    pressureKpa: clampTo(e.pressureKpa, SOURCE_LIMITS.pressureKpa, SOURCE_DEFAULTS.pressureKpa),
    direction: SOURCE_DIRECTIONS.includes(e.direction as SourceDirection) ? (e.direction as SourceDirection) : SOURCE_DEFAULTS.direction,
    spreadDeg: clampTo(e.spreadDeg, SOURCE_LIMITS.spreadDeg, SOURCE_DEFAULTS.spreadDeg),
    seconds: clampTo(e.seconds, SOURCE_LIMITS.seconds, SOURCE_DEFAULTS.seconds),
  };
}

/** The flow in the simulator's units, mm³/s. */
export function flowMm3s(e: Pick<LiquidEmitter, 'flowLpm'>): number {
  return (e.flowLpm * 1e6) / 60;
}

/** The speed a liquid of `density` kg/m³ leaves a mouth at `pressureKpa`, mm/s: Torricelli's √(2P/ρ), at least the simulator's slowest. */
export function exitSpeedMm(pressureKpa: number, density: number): number {
  const v = Math.sqrt((2 * Math.max(0, pressureKpa) * 1000) / Math.max(1, density)) * 1000;
  return Math.max(SOURCE_ENGINE.minExitSpeed, v);
}

/** The radius of the jet at the mouth, mm: its cross-section is the flow over the speed (rt_phys `Emitter::jet_radius`). */
export function jetRadiusMm(e: Pick<LiquidEmitter, 'flowLpm' | 'pressureKpa'>, density: number): number {
  return Math.sqrt(flowMm3s(e) / (Math.PI * exitSpeedMm(e.pressureKpa, density)));
}

/** The fastest a liquid of this spacing moves in the simulator, mm/s (rt_phys `Emitter::speed_limit`). */
export function speedLimitMm(spacingMm: number): number {
  return SOURCE_ENGINE.maxSpeed * SOURCE_ENGINE.smoothing * spacingMm * SOURCE_ENGINE.maxSubsteps * SOURCE_ENGINE.stepsPerSecond;
}

/**
 * The particle size a source pours at without one of its own (◆): a third of the jet's width, never so small that the
 * jet (with half as much again for its fall) is faster than the simulator moves that size, nor that everything it
 * pours is more than SOURCE_TARGET_PARTICLES.
 */
export function sourceSpacing(e: LiquidEmitter, density: number): number {
  const speed = exitSpeedMm(e.pressureKpa, density);
  const byJet = (2 * jetRadiusMm(e, density)) / 3;
  const bySpeed = (1.5 * speed) / speedLimitMm(1);
  const byCount = Math.cbrt((flowMm3s(e) * e.seconds) / SOURCE_TARGET_PARTICLES);
  const s = Math.max(byJet, bySpeed, byCount);
  return Math.min(LIQUID_SPACING_LIMITS.max, Math.max(LIQUID_SPACING_LIMITS.min, Math.round(s * 100) / 100));
}

/** What a source pours in all, mm³. */
export function sourceVolume(e: LiquidEmitter): number {
  return flowMm3s(e) * e.seconds;
}

/**
 * The mouth of a source: the tip of its part along the direction (the middle of the vertices within 2 % of the
 * part's reach, or half a millimetre, of the farthest one), one particle beyond it so the liquid is born outside the
 * part. The part is `source` while it is in the scene with a mesh, else the liquid part's own shape. Null without a
 * mesh to read.
 */
export function sourceMouth(state: ProjectState, id: NodeId): { origin: [number, number, number]; direction: readonly [number, number, number] } | null {
  const node = state.scene.nodes[id];
  const e = node?.liquid?.emitter;
  if (!node || !e) return null;
  const tap = node.liquid!.source ? state.scene.nodes[node.liquid!.source] : undefined;
  const from = tap?.mesh && getMesh(tap.mesh.id) ? tap : node;
  const data = from.mesh ? getMesh(from.mesh.id) : undefined;
  if (!data || data.positions.length < 3) return null;
  const m = worldMatrix(state, from.id);
  const d = SOURCE_DIRECTION_VECTORS[e.direction];
  const p = data.positions;
  const n = p.length / 3;
  const world = new Float64Array(p.length);
  let far = -Infinity;
  let near = Infinity;
  for (let i = 0; i < n; i++) {
    const x = m[0] * p[3 * i] + m[4] * p[3 * i + 1] + m[8] * p[3 * i + 2] + m[12];
    const y = m[1] * p[3 * i] + m[5] * p[3 * i + 1] + m[9] * p[3 * i + 2] + m[13];
    const z = m[2] * p[3 * i] + m[6] * p[3 * i + 1] + m[10] * p[3 * i + 2] + m[14];
    world[3 * i] = x;
    world[3 * i + 1] = y;
    world[3 * i + 2] = z;
    const along = x * d[0] + y * d[1] + z * d[2];
    far = Math.max(far, along);
    near = Math.min(near, along);
  }
  if (!Number.isFinite(far)) return null;
  const tol = Math.max(0.5, 0.02 * (far - near));
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let count = 0;
  for (let i = 0; i < n; i++) {
    const along = world[3 * i] * d[0] + world[3 * i + 1] * d[1] + world[3 * i + 2] * d[2];
    if (along < far - tol) continue;
    sx += world[3 * i];
    sy += world[3 * i + 1];
    sz += world[3 * i + 2];
    count++;
  }
  const c = [sx / count, sy / count, sz / count];
  // On the tip's plane, then one particle out.
  const lift = far - (c[0] * d[0] + c[1] * d[1] + c[2] * d[2]) + liquidSpacing(state, id);
  return { origin: [c[0] + d[0] * lift, c[1] + d[1] * lift, c[2] + d[2] * lift], direction: d };
}

/** Segments round the plug a source shows at its mouth. */
const PLUG_SEGMENTS = 24;

/**
 * The water at the mouth of a source (world space): a closed cylinder as wide as the jet and as long, from the mouth
 * along the direction. What the liquid part shows until a run records it.
 */
export function sourcePlug(origin: readonly number[], direction: readonly number[], radius: number): MeshData {
  const d = direction;
  const r = Math.max(0.25, radius);
  const len = 2 * r;
  // Two unit vectors across the jet.
  const ax = Math.abs(d[0]) <= Math.abs(d[1]) && Math.abs(d[0]) <= Math.abs(d[2]) ? [1, 0, 0] : Math.abs(d[1]) <= Math.abs(d[2]) ? [0, 1, 0] : [0, 0, 1];
  const u = [d[1] * ax[2] - d[2] * ax[1], d[2] * ax[0] - d[0] * ax[2], d[0] * ax[1] - d[1] * ax[0]];
  const ul = Math.hypot(u[0], u[1], u[2]) || 1;
  for (let k = 0; k < 3; k++) u[k] /= ul;
  const w = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
  const N = PLUG_SEGMENTS;
  // Side: two rings with outward normals; caps: two rings and a centre each, with the axis as normal.
  const nv = 4 * N + 2;
  const positions = new Float32Array(3 * nv);
  const normals = new Float32Array(3 * nv);
  const indices = new Uint32Array(3 * (2 * N + 2 * N));
  const put = (i: number, p: number[], nrm: readonly number[]): void => {
    positions.set(p, 3 * i);
    normals.set(nrm as number[], 3 * i);
  };
  const end = [origin[0] + d[0] * len, origin[1] + d[1] * len, origin[2] + d[2] * len];
  const back = [-d[0], -d[1], -d[2]];
  for (let k = 0; k < N; k++) {
    const a = (2 * Math.PI * k) / N;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const out = [u[0] * c + w[0] * s, u[1] * c + w[1] * s, u[2] * c + w[2] * s];
    const p0 = [origin[0] + out[0] * r, origin[1] + out[1] * r, origin[2] + out[2] * r];
    const p1 = [end[0] + out[0] * r, end[1] + out[1] * r, end[2] + out[2] * r];
    put(k, p0, out);
    put(N + k, p1, out);
    put(2 * N + k, p0, back);
    put(3 * N + k, p1, d);
  }
  put(4 * N, [origin[0], origin[1], origin[2]], back);
  put(4 * N + 1, end, d);
  let t = 0;
  for (let k = 0; k < N; k++) {
    const j = (k + 1) % N;
    // u × w = d: the ring turns counter-clockwise seen from the far end, so these face out.
    indices.set([k, j, N + j, k, N + j, N + k], t);
    indices.set([4 * N, 2 * N + j, 2 * N + k], t + 6);
    indices.set([4 * N + 1, 3 * N + k, 3 * N + j], t + 9);
    t += 12;
  }
  return { positions, normals, indices };
}

/** The plug of source `id` now (world space), or null when it has no mouth. */
export function sourcePlugOf(state: ProjectState, id: NodeId): MeshData | null {
  const node = state.scene.nodes[id];
  const mouth = sourceMouth(state, id);
  if (!node?.liquid?.emitter || !mouth) return null;
  return sourcePlug(mouth.origin, mouth.direction, jetRadiusMm(node.liquid.emitter, presetOf(node).density));
}

// ---------------------------------------------------------------------------
// Priorities (nested dielectrics, ◆)
// ---------------------------------------------------------------------------

/** A material's own nested-dielectric priority (its GLASS `priority` parameter, 0 when absent). */
export function ownPriority(inst: MaterialInstance | undefined): number {
  const p = inst?.params?.priority;
  return typeof p === 'number' && Number.isFinite(p) && p > 0 ? Math.round(p) : 0;
}

/**
 * The priority a material is rendered with: its own when it has one; else, in a scene with a liquid, LIQUID_PRIORITY for
 * a material a liquid wears and CONTAINER_PRIORITY for any other clear solid of the GLASS family (the glass holds the
 * liquid); else 0. A scene where every material renders at 0 is traced as before S7.
 */
export function renderedPriority(state: ProjectState, id: MaterialId | null): number {
  const inst = id ? state.materials[id] : undefined;
  const own = ownPriority(inst);
  if (own > 0 || !inst) return own;
  if (!hasLiquid(state)) return 0;
  const worn = Object.values(state.scene.nodes).some((n) => isLiquid(n) && n.material === id);
  if (worn) return LIQUID_PRIORITY;
  const p = inst.params;
  const clear = inst.family === 'GLASS' && p.walls !== 'THIN' && (typeof p.transmission !== 'number' || p.transmission > 0);
  return clear ? CONTAINER_PRIORITY : 0;
}

// ---------------------------------------------------------------------------
// LIQ1: the scene the simulator is given (rt_phys::liquid `LiquidSpec`)
// ---------------------------------------------------------------------------

/** LIQ1 version this page writes (rt_phys::liquid `VERSION`). */
export const LIQ1_VERSION = 1;
/** S7b: the version of a scene with sources (rt_phys::liquid `VERSION_SOURCES`): the same, then the emitters. */
export const LIQ1_VERSION_SOURCES = 2;
/** S10: the version of a scene that says how each liquid's surface is built (rt_phys::liquid `VERSION_STYLES`). */
export const LIQ1_VERSION_STYLES = 3;
/** Bumped when the record or the simulator changes what a key stands for. */
export const LIQUID_FORMAT_VERSION = 1;

/** What a run of liquids is given: the LIQ1 bytes, its key, and the liquid parts in their order there. */
export interface LiquidRunSpec {
  bytes: Uint8Array;
  key: string;
  nodes: NodeId[];
}

class Writer {
  private buf = new ArrayBuffer(1024);
  private view = new DataView(this.buf);
  len = 0;
  private room(n: number): void {
    if (this.len + n <= this.buf.byteLength) return;
    const grown = new ArrayBuffer(Math.max(this.buf.byteLength * 2, this.len + n));
    new Uint8Array(grown).set(new Uint8Array(this.buf, 0, this.len));
    this.buf = grown;
    this.view = new DataView(grown);
  }
  u32(v: number): void {
    this.room(4);
    this.view.setUint32(this.len, v >>> 0, true);
    this.len += 4;
  }
  f32(v: number): void {
    this.room(4);
    this.view.setFloat32(this.len, Number.isFinite(v) ? v : 0, true);
    this.len += 4;
  }
  ascii(s: string): void {
    for (let i = 0; i < s.length; i++) {
      this.room(1);
      this.view.setUint8(this.len++, s.charCodeAt(i));
    }
  }
  bytes(): Uint8Array {
    return new Uint8Array(this.buf.slice(0, this.len));
  }
}

/** The three rows of the 3 × 4 object-to-world matrix of a Mat4 (column-major). */
function rows(m: Mat4): number[] {
  return [m[0], m[4], m[8], m[12], m[1], m[5], m[9], m[13], m[2], m[6], m[10], m[14]];
}

/** FNV-1a of LIQ1 bytes: the key of a recorded run. */
export function liquidKey(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (const b of bytes) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return `liq${LIQUID_FORMAT_VERSION}:${h.toString(16).padStart(8, '0')}`;
}

/**
 * The LIQ1 of the scene's visible liquids, with every other visible part that `moving` does not hold as a container,
 * and the floor at z = 0 (the studio floor is always there for the simulator, data/physics.ts). Null without a liquid.
 */
export function liquidRunSpec(state: ProjectState, moving: ReadonlySet<NodeId> = new Set()): LiquidRunSpec | null {
  const all = liquidParts(state).filter((id) => !moving.has(id));
  // S7b: the sources go after the filled liquids, as the simulator keeps them; one without a mouth is left out.
  const liquids = all.filter((id) => !isSource(state.scene.nodes[id]));
  const emitters = all
    .filter((id) => isSource(state.scene.nodes[id]))
    .map((id) => {
      const node = state.scene.nodes[id];
      const mouth = sourceMouth(state, id);
      return mouth ? { id, mouth, e: node.liquid!.emitter!, spacing: liquidSpacing(state, id), preset: presetOf(node), nums: liquidNumbers(node), smooth: surfaceOf(node) === 'SMOOTH' } : null;
    })
    .filter((x) => x !== null);
  if (liquids.length === 0 && emitters.length === 0) return null;
  const cache = new Map<NodeId, Mat4>();
  const meshes: MeshId[] = [];
  const meshIndex = new Map<MeshId, number>();
  const use = (id: MeshId): number => {
    let i = meshIndex.get(id);
    if (i === undefined) {
      i = meshes.push(id) - 1;
      meshIndex.set(id, i);
    }
    return i;
  };
  const statics: { mesh: number; m: Mat4 }[] = [];
  for (const p of partsUnder(state, state.scene.roots)) {
    const node = state.scene.nodes[p];
    if (!node?.mesh || isLiquid(node) || moving.has(p) || !effectiveVisible(state, p) || !getMesh(node.mesh.id)) continue;
    statics.push({ mesh: use(node.mesh.id), m: worldMatrix(state, p, cache) });
  }
  const sources = liquids.map((id) => ({ id, mesh: use(state.scene.nodes[id].mesh!.id), m: worldMatrix(state, id, cache), spacing: liquidSpacing(state, id), preset: presetOf(state.scene.nodes[id]), nums: liquidNumbers(state.scene.nodes[id]), smooth: surfaceOf(state.scene.nodes[id]) === 'SMOOTH' }));
  const w = new Writer();
  w.ascii('LIQ1');
  // S10: a smooth surface is said in version 3; a scene without one is what it was (1, or 2 with sources).
  const smooth = [...sources, ...emitters].some((s) => s.smooth);
  w.u32(smooth ? LIQ1_VERSION_STYLES : emitters.length > 0 ? LIQ1_VERSION_SOURCES : LIQ1_VERSION);
  w.u32(meshes.length);
  for (const id of meshes) {
    const data = getMesh(id)!;
    w.u32(data.positions.length / 3);
    w.u32(data.indices.length);
    for (const v of data.positions) w.f32(v);
    for (const i of data.indices) w.u32(i);
  }
  w.u32(statics.length);
  for (const s of statics) {
    w.u32(s.mesh);
    for (const v of rows(s.m)) w.f32(v);
  }
  w.u32(1);
  w.f32(0);
  w.u32(sources.length);
  for (const s of sources) {
    w.u32(s.mesh);
    for (const v of rows(s.m)) w.f32(v);
    w.f32(s.spacing);
    for (const v of s.nums) w.f32(v);
  }
  if (emitters.length > 0 || smooth) {
    w.u32(emitters.length);
    for (const s of emitters) {
      for (const v of s.mouth.origin) w.f32(v);
      for (const v of s.mouth.direction) w.f32(v);
      w.f32(flowMm3s(s.e));
      w.f32(exitSpeedMm(s.e.pressureKpa, s.preset.density));
      w.f32((s.e.spreadDeg * Math.PI) / 180);
      w.f32(0);
      w.f32(s.e.seconds);
      w.f32(s.spacing);
      for (const v of s.nums) w.f32(v);
    }
  }
  if (smooth) {
    w.u32(sources.length + emitters.length);
    for (const s of [...sources, ...emitters]) w.u32(s.smooth ? 1 : 0);
  }
  const bytes = w.bytes();
  return { bytes, key: liquidKey(bytes), nodes: [...liquids, ...emitters.map((s) => s.id)] };
}

// ---------------------------------------------------------------------------
// The record of a run (the cache)
// ---------------------------------------------------------------------------

/** Bytes of a frame record before its particles (rt_phys::liquid `FRAME_HEADER`). */
export const FRAME_HEADER = 36;

/** The length of a frame record of `n` particles (rt_phys::liquid `frame_len`): whole groups of 12 bytes. */
export function frameLength(n: number): number {
  return Math.ceil((FRAME_HEADER + 6 * n) / 12) * 12;
}

/** The recorded liquid of a run: every frame's record (the same length each, but a source's: `lengths`), one after another, base64. */
export interface LiquidTrack {
  fps: number;
  frames: number;
  /** The run's key (`liquidKey` of its LIQ1). */
  key: string;
  /** The liquid part it records. */
  node: NodeId;
  /** Particles (the engine's fill of the part). */
  particles: number;
  /** Their spacing, mm (the fill's). */
  spacing: number;
  /** Bytes per frame record (of the last one, when they differ). */
  record: number;
  /** S7b: the bytes of each frame record when they are not all `record` (a source's liquid grows as it pours). */
  lengths?: number[];
  data: string;
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The particles and spacing a frame record says, or null when it is not one. */
export function readRecordHeader(record: Uint8Array): { particles: number; spacing: number } | null {
  if (record.length < FRAME_HEADER) return null;
  // LQF1: the standard surface; LQF2 (S10): the same record, drawn as the smooth one.
  const magic = String.fromCharCode(record[0], record[1], record[2], record[3]);
  if (magic !== 'LQF1' && magic !== 'LQF2') return null;
  const view = new DataView(record.buffer, record.byteOffset, record.byteLength);
  const particles = view.getUint32(4, true);
  if (record.length !== frameLength(particles)) return null;
  return { particles, spacing: view.getFloat32(8, true) };
}

/** A liquid track that grows a frame at a time (each record is whole groups of base64: appended as is). */
export class LiquidTrackWriter {
  private parts: string[] = [];
  private count = 0;
  private record = 0;
  private particles = 0;
  private spacing = 0;
  /** Each record's length; kept in the track only when they differ. */
  private lengths: number[] = [];

  constructor(
    readonly fps: number,
    readonly key: string,
    readonly node: NodeId,
  ) {}

  get frames(): number {
    return this.count;
  }

  /** Particles of the run (0 before the first frame). */
  get particleCount(): number {
    return this.particles;
  }

  /** Appends a frame; throws on a record that is not one. A source's frames grow: the track then says each one's length. */
  push(record: Uint8Array): void {
    const head = readRecordHeader(record);
    if (!head) throw new Error('liquid record: not a frame record');
    if (this.count === 0) this.spacing = head.spacing;
    // What the track says of itself is its last frame: all a source has poured so far.
    this.record = record.length;
    this.particles = head.particles;
    this.lengths.push(record.length);
    this.parts.push(toBase64(record));
    this.count++;
  }

  track(): LiquidTrack {
    if (this.parts.length > 1) this.parts = [this.parts.join('')];
    const even = this.lengths.every((l) => l === this.record);
    return {
      fps: this.fps,
      frames: this.count,
      key: this.key,
      node: this.node,
      particles: this.particles,
      spacing: this.spacing,
      record: this.record,
      ...(even ? {} : { lengths: [...this.lengths] }),
      data: this.parts[0] ?? '',
    };
  }
}

/** The frame of a track at `u` in [0, 1] of its length (the nearest recorded frame). */
export function liquidFrameIndex(track: Pick<LiquidTrack, 'frames'>, u: number): number {
  return Math.round(Math.max(0, Math.min(1, u)) * (track.frames - 1));
}

/** The record of frame `k` of a track, or null when the track is damaged. */
export function liquidRecord(track: LiquidTrack, k: number): Uint8Array | null {
  if (!(track.record > 0) || track.record % 12 !== 0 || k < 0 || k >= track.frames) return null;
  let at = k * (track.record / 3) * 4;
  let chars = (track.record / 3) * 4;
  if (track.lengths) {
    // S7b: records of their own lengths, each whole groups of base64.
    const bytes = track.lengths[k];
    if (!(bytes > 0) || bytes % 12 !== 0) return null;
    at = 0;
    for (let i = 0; i < k; i++) at += (track.lengths[i] / 3) * 4;
    chars = (bytes / 3) * 4;
  }
  const text = track.data.slice(at, at + chars);
  if (text.length !== chars) return null;
  let bytes: Uint8Array;
  try {
    bytes = fromBase64(text);
  } catch {
    return null;
  }
  return readRecordHeader(bytes) ? bytes : null;
}

/** A well-formed liquid track (its every frame a record of the same length). */
export function isLiquidTrack(x: unknown): x is LiquidTrack {
  const t = x as Partial<LiquidTrack> | null;
  if (!t || typeof t !== 'object') return false;
  if (typeof t.fps !== 'number' || !(t.fps > 0) || !Number.isInteger(t.frames) || (t.frames ?? 0) < 1) return false;
  if (typeof t.key !== 'string' || typeof t.node !== 'string' || typeof t.data !== 'string') return false;
  if (!Number.isInteger(t.particles) || !Number.isInteger(t.record) || typeof t.spacing !== 'number') return false;
  if (t.record !== frameLength(t.particles!)) return false;
  if (t.lengths !== undefined) {
    // S7b: a source's records, each of its own length; the last is `record`.
    const l = t.lengths as unknown;
    if (!Array.isArray(l) || l.length !== t.frames || l[l.length - 1] !== t.record) return false;
    let total = 0;
    for (const bytes of l) {
      if (!Number.isInteger(bytes) || bytes < FRAME_HEADER || bytes % 12 !== 0) return false;
      total += bytes;
    }
    if (t.data.length !== (total / 3) * 4) return false;
  } else if (t.data.length !== (t.record! / 3) * 4 * t.frames!) return false;
  return liquidRecord(t as LiquidTrack, 0) !== null && liquidRecord(t as LiquidTrack, t.frames! - 1) !== null;
}

/** A PHYSICS clip of a liquid part, starting at `start` seconds, with its track so far. It moves nothing. */
export function liquidClip(id: string, node: NodeId, start: number, track: LiquidTrack): MotionClip {
  return {
    id,
    target: { kind: 'NODE', id: node },
    move: 'PHYSICS',
    shot: null,
    start,
    duration: Math.max(0, track.frames - 1) / track.fps,
    amount: 0,
    easing: 'LINEAR',
    liquid: track,
  };
}

// ---------------------------------------------------------------------------
// The surface of a frame
// ---------------------------------------------------------------------------

/** Builds the surface of a frame record (the page's rt.wasm, `liq_mesh`), or null without one. */
export type LiquidSurfacer = (record: Uint8Array) => MeshData | null;

let surfacer: LiquidSurfacer | null = null;

/** main.ts hands the page's module's surfacer here once it is loaded (null: none). */
export function setLiquidSurfacer(s: LiquidSurfacer | null): void {
  surfacer = s;
}

export function hasLiquidSurfacer(): boolean {
  return surfacer !== null;
}

/** The meshes of recorded frames kept registered, the most recent last. */
const MAX_FRAME_MESHES = 48;
const frameMeshes: MeshId[] = [];

function frameMeshId(track: Pick<LiquidTrack, 'key' | 'node'>, frame: number): MeshId {
  return `liquid:${track.key}:${track.node}:${frame}`;
}

function remember(id: MeshId): void {
  const at = frameMeshes.indexOf(id);
  if (at >= 0) frameMeshes.splice(at, 1);
  frameMeshes.push(id);
  while (frameMeshes.length > MAX_FRAME_MESHES) unregisterMesh(frameMeshes.shift()!);
}

/** The bytes of a surface (rt_phys::liquid `SurfaceMesh::to_bytes`) as mesh data, or null when they are not one. */
export function surfaceMesh(bytes: Uint8Array): MeshData | null {
  if (bytes.length < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nv = view.getUint32(0, true);
  const ni = view.getUint32(4, true);
  if (bytes.length !== 8 + 24 * nv + 4 * ni || ni % 3 !== 0) return null;
  const positions = new Float32Array(3 * nv);
  const normals = new Float32Array(3 * nv);
  const indices = new Uint32Array(ni);
  for (let i = 0; i < 3 * nv; i++) positions[i] = view.getFloat32(8 + 4 * i, true);
  for (let i = 0; i < 3 * nv; i++) normals[i] = view.getFloat32(8 + 12 * nv + 4 * i, true);
  for (let i = 0; i < ni; i++) {
    const v = view.getUint32(8 + 24 * nv + 4 * i, true);
    if (v >= nv) return null;
    indices[i] = v;
  }
  return { positions, normals, indices };
}

/** The worker's surface of frame `frame` of a run (the same the record rebuilds to): registered for the pose. */
export function putLiquidMesh(state: ProjectState, track: Pick<LiquidTrack, 'key' | 'node'>, frame: number, data: MeshData): MeshId {
  const id = frameMeshId(track, frame);
  registerMesh(id, inPart(state, track.node, data));
  remember(id);
  return id;
}

/** World-space surface data in the frame of liquid part `node` (as it is: its matrix is the identity until it moves). */
function inPart(state: ProjectState, node: NodeId, data: MeshData): MeshData {
  const m = worldMatrix(state, node);
  return m.every((v, i) => v === (i % 5 === 0 ? 1 : 0)) ? data : toLocal(data, mat4Invert(m));
}

/** The recorded liquids the pose shows: per liquid part, the track and the frame. */
export function recordedLiquid(state: ProjectState, pose: Pose | null, node: NodeId): { track: LiquidTrack; frame: number } | null {
  const lp = pose?.liquids?.[node];
  const clip = lp ? state.animation.clips.find((c) => c.id === lp.clip) : undefined;
  if (!lp || !clip?.liquid || clip.liquid.node !== node) return null;
  return { track: clip.liquid, frame: Math.max(0, Math.min(clip.liquid.frames - 1, lp.frame)) };
}

/**
 * The mesh a liquid part shows at the pose: the surface of its recorded frame (in hand, or rebuilt from the record by
 * the page's module), or null for its own mesh (no recording at the pose, or no module to rebuild it with).
 */
export function posedLiquidMesh(state: ProjectState, pose: Pose | null, node: NodeId): MeshId | null {
  const rec = recordedLiquid(state, pose, node);
  if (!rec) return plugMesh(state, node);
  const id = frameMeshId(rec.track, rec.frame);
  if (hasMesh(id)) {
    remember(id);
    return id;
  }
  if (!surfacer) return null;
  const record = liquidRecord(rec.track, rec.frame);
  const data = record ? surfacer(record) : null;
  if (!data) return null;
  // The frames are world space and the liquid part's matrix places them (it is the identity until the part is moved:
  // then the recorded liquid moves with it, as a recorded fall does).
  registerMesh(id, inPart(state, node, data));
  remember(id);
  return id;
}

/**
 * S7b: the mesh a source shows without a recording at the pose: the water at its mouth as it is now (the tap where it
 * stands, the jet as wide as its numbers say), or null for a liquid that is no source (its own mesh).
 */
function plugMesh(state: ProjectState, node: NodeId): MeshId | null {
  const n = state.scene.nodes[node];
  const mouth = n?.liquid?.emitter ? sourceMouth(state, node) : null;
  if (!n || !mouth) return null;
  const radius = jetRadiusMm(n.liquid!.emitter!, presetOf(n).density);
  const id = `liquid:plug:${node}:${[...mouth.origin, ...mouth.direction, radius].map((v) => Math.round(v * 1000)).join(',')}`;
  if (!hasMesh(id)) registerMesh(id, inPart(state, node, sourcePlug(mouth.origin, mouth.direction, radius)));
  remember(id);
  return id;
}

/** World-space mesh data in the frame of a part whose world matrix is the inverse of `inv`. */
function toLocal(data: MeshData, inv: Mat4): MeshData {
  const p = data.positions;
  const n = data.normals;
  const positions = new Float32Array(p.length);
  const normals = new Float32Array(n.length);
  for (let i = 0; i < p.length; i += 3) {
    positions[i] = inv[0] * p[i] + inv[4] * p[i + 1] + inv[8] * p[i + 2] + inv[12];
    positions[i + 1] = inv[1] * p[i] + inv[5] * p[i + 1] + inv[9] * p[i + 2] + inv[13];
    positions[i + 2] = inv[2] * p[i] + inv[6] * p[i + 1] + inv[10] * p[i + 2] + inv[14];
    // Normals by the inverse transpose of the inverse (the matrix itself, transposed back).
    const x = inv[0] * n[i] + inv[1] * n[i + 1] + inv[2] * n[i + 2];
    const y = inv[4] * n[i] + inv[5] * n[i + 1] + inv[6] * n[i + 2];
    const z = inv[8] * n[i] + inv[9] * n[i + 1] + inv[10] * n[i + 2];
    const l = Math.hypot(x, y, z) || 1;
    normals[i] = x / l;
    normals[i + 1] = y / l;
    normals[i + 2] = z / l;
  }
  return { positions, normals, indices: data.indices };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export type LiquidAction =
  /** Convert to liquid: the part is hidden and a liquid part of `preset` is born from its shape. One undo step. */
  | ({ type: 'liquid/convert'; source: NodeId; preset: string } & ActionBase)
  /** S7b, Convert to liquid source: the part stays (it is the tap) and a liquid part that pours from it is born. One undo step. */
  | ({ type: 'liquid/source'; source: NodeId; preset: string } & ActionBase)
  /** The Liquid section: a new preset (its motion, and its look on the liquid's material), spacing (`null`: auto) or, for a source, some of its fields. */
  | ({
      type: 'liquid/set';
      ids: NodeId[];
      preset?: string;
      spacingMm?: number | null;
      emitter?: Partial<LiquidEmitter>;
      /** S10: how the surface is built, the multiple of the preset's viscosity (thickness) and of its surface tension (`null`: 1). */
      surface?: LiquidSurface;
      thickness?: number | null;
      tension?: number | null;
    } & ActionBase);

/** The material a liquid of `preset` looks like: the catalogue's recipe it names, or its own look (GLASS family). */
export function liquidMaterial(id: MaterialId, preset: LiquidPreset, lang: 'en' | 'es', partSizeMm: number): MaterialInstance {
  if (preset.material) {
    const inst = instanceFromPreset(id, preset.material, partSizeMm);
    if (inst) return inst;
  }
  const look = preset.look ?? { baseColor: [1, 1, 1, 1], roughness: 0, ior: 1.333, transmission: 1, absorptionMm: 0 };
  return {
    id,
    name: preset.label[lang],
    preset: null,
    origin: null,
    edited: false,
    family: 'GLASS',
    category: 'OTHER',
    params: { walls: 'SOLID', scatterMm: 0, scatterColor: [1, 1, 1, 1], scatterG: 0, abbe: 0, ...structuredClone(look) },
    wear: { ...WEAR_PROP_DEFAULTS, amount: 0 },
    textures: defaultTextures(),
    bevelRadiusMm: 0,
  };
}

const IDENTITY = { position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number] };

/** The part's mesh in world space (positions by its world matrix, normals by the inverse transpose). */
function worldMesh(data: MeshData, m: Mat4): MeshData {
  const inv = mat4Invert(m);
  const p = data.positions;
  const n = data.normals;
  const positions = new Float32Array(p.length);
  const normals = new Float32Array(n.length);
  for (let i = 0; i < p.length; i += 3) {
    positions[i] = m[0] * p[i] + m[4] * p[i + 1] + m[8] * p[i + 2] + m[12];
    positions[i + 1] = m[1] * p[i] + m[5] * p[i + 1] + m[9] * p[i + 2] + m[13];
    positions[i + 2] = m[2] * p[i] + m[6] * p[i + 1] + m[10] * p[i + 2] + m[14];
    const x = inv[0] * n[i] + inv[1] * n[i + 1] + inv[2] * n[i + 2];
    const y = inv[4] * n[i] + inv[5] * n[i + 1] + inv[6] * n[i + 2];
    const z = inv[8] * n[i] + inv[9] * n[i + 1] + inv[10] * n[i + 2];
    const l = Math.hypot(x, y, z) || 1;
    normals[i] = x / l;
    normals[i + 1] = y / l;
    normals[i + 2] = z / l;
  }
  // A mirroring matrix turns the triangles inside out: wind them back.
  const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);
  let indices = data.indices;
  if (det < 0) {
    indices = new Uint32Array(indices);
    for (let t = 0; t + 2 < indices.length; t += 3) [indices[t + 1], indices[t + 2]] = [indices[t + 2], indices[t + 1]];
  }
  return { positions, normals, indices };
}

/** The parts a Convert to liquid may take: visible parts with a mesh that are not liquid already. */
export function convertible(state: ProjectState, ids: readonly NodeId[]): NodeId[] {
  return partsUnder(state, ids.filter((id) => state.scene.nodes[id])).filter((p) => {
    const node = state.scene.nodes[p];
    return !!node?.mesh && !isLiquid(node) && effectiveVisible(state, p) && !!getMesh(node.mesh.id);
  });
}

function convert(state: ProjectState, action: Extract<LiquidAction, { type: 'liquid/convert' | 'liquid/source' }>): ProjectState {
  const source = state.scene.nodes[action.source];
  const preset = liquidPreset(action.preset);
  if (!source?.mesh || isLiquid(source) || !preset) return state;
  const data = getMesh(source.mesh.id);
  if (!data) return state;
  const pours = action.type === 'liquid/source';
  const id = nextId('n', Object.keys(state.scene.nodes));
  const matId = nextId('m', Object.keys(state.materials));
  const material = liquidMaterial(matId, preset, state.meta.lang, state.scene.partSizeMm);
  let ref;
  if (pours) {
    // S7b: the liquid part's own shape is the water at the tap's mouth as it is now (a redo registers it again).
    const e = sanitizeEmitter(null);
    const probe: ProjectState = {
      ...state,
      scene: { ...state.scene, nodes: { ...state.scene.nodes, [id]: { ...source, id, parent: null, children: [], transform: IDENTITY, initial: IDENTITY, liquid: { preset: preset.key, source: action.source, emitter: e } } } },
    };
    const mouth = sourceMouth(probe, id);
    if (!mouth) return state;
    const plug = sourcePlug(mouth.origin, mouth.direction, jetRadiusMm(e, preset.density));
    ref = registerMesh(`liquid:${id}:source:${source.mesh.id}:${mouth.origin.map((v) => Math.round(v * 1000)).join(',')}`, plug);
  } else {
    // The part's shape in world space, its own mesh (the same content for the same part: a redo registers it again).
    ref = registerMesh(`liquid:${id}:${source.mesh.id}`, worldMesh(data, worldMatrix(state, action.source)));
  }
  const names = Object.values(state.scene.nodes).map((n) => n.name);
  const base = `${source.name} (${preset.label[state.meta.lang]})`;
  let name = base;
  for (let k = 2; names.includes(name); k++) name = `${base} ${k}`;
  const node: SceneNode = {
    id,
    name,
    kind: 'PART',
    parent: null,
    children: [],
    transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    initial: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    visible: true,
    locked: false,
    mesh: ref,
    material: matId,
    smooth: true,
    physics: { role: 'LIQUID' },
    liquid: { preset: preset.key, source: action.source, ...(pours ? { emitter: sanitizeEmitter(null) } : {}) },
  };
  // A part turned into liquid is hidden; a tap stays where it is.
  const nodes = { ...state.scene.nodes, [id]: node, ...(pours ? {} : { [action.source]: { ...source, visible: false } }) };
  const level = state.selection.level === 'FACES' ? 'PART' : state.selection.level;
  return {
    ...state,
    materials: { ...state.materials, [matId]: material },
    scene: { ...state.scene, nodes, roots: [...state.scene.roots, id] },
    selection: { level, ids: [id] },
  };
}

function setLiquid(state: ProjectState, action: Extract<LiquidAction, { type: 'liquid/set' }>): ProjectState {
  let nodes: Record<NodeId, SceneNode> | null = null;
  let materials: Record<MaterialId, MaterialInstance> | null = null;
  const preset = action.preset !== undefined ? liquidPreset(action.preset) : undefined;
  for (const id of action.ids) {
    const node = (nodes ?? state.scene.nodes)[id];
    if (!isLiquid(node)) continue;
    const props: LiquidProps = { ...node.liquid! };
    if (preset) props.preset = preset.key;
    if (action.spacingMm === null) delete props.spacingMm;
    else if (typeof action.spacingMm === 'number' && Number.isFinite(action.spacingMm) && action.spacingMm > 0) props.spacingMm = Math.min(LIQUID_SPACING_LIMITS.max, Math.max(LIQUID_SPACING_LIMITS.min, action.spacingMm));
    // S7b: a source's fields (only a source has them).
    if (action.emitter && props.emitter) props.emitter = sanitizeEmitter({ ...props.emitter, ...action.emitter });
    // S10: the surface (Standard is the absence), and the multiples of the preset's viscosity and surface tension (1 is).
    if (action.surface !== undefined && LIQUID_SURFACES.includes(action.surface)) {
      if (action.surface === DEFAULT_LIQUID_SURFACE) delete props.surface;
      else props.surface = action.surface;
    }
    if (action.thickness !== undefined) {
      const v = action.thickness === null ? 1 : clampTo(action.thickness, LIQUID_THICKNESS_LIMITS, 1);
      if (v === 1) delete props.thickness;
      else props.thickness = v;
    }
    if (action.tension !== undefined) {
      const v = action.tension === null ? 1 : clampTo(action.tension, LIQUID_TENSION_LIMITS, 1);
      if (v === 1) delete props.tension;
      else props.tension = v;
    }
    if (JSON.stringify(props) === JSON.stringify(node.liquid)) continue;
    nodes ??= { ...state.scene.nodes };
    nodes[id] = { ...node, liquid: props };
    // A new preset brings its look to the liquid's own material (one that only liquids wear).
    const mat = node.material;
    if (preset && mat && preset.key !== node.liquid!.preset && (materials ?? state.materials)[mat]) {
      const others = Object.values(state.scene.nodes).some((n) => n.id !== id && n.material === mat && !isLiquid(n));
      if (!others) {
        materials ??= { ...state.materials };
        materials[mat] = liquidMaterial(mat, preset, state.meta.lang, state.scene.partSizeMm);
      }
    }
  }
  if (!nodes) return state;
  return { ...state, scene: { ...state.scene, nodes }, ...(materials ? { materials } : {}) };
}

export function reduceLiquid(state: ProjectState, action: LiquidAction): ProjectState {
  switch (action.type) {
    case 'liquid/convert':
    case 'liquid/source':
      return convert(state, action);
    case 'liquid/set':
      return setLiquid(state, action);
    default:
      return state;
  }
}
