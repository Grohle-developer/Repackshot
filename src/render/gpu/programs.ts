// The material programs of the GPU tracer (phase G7): what rt-core's program/shade.rs `Prepared::new` and
// program/interp.rs `Runner::new` work out once of a program (which of its outputs matter, the plan of its image reads'
// levels of detail), and the program laid out for the shader's interpreter (wgsl.ts `runProgram`).
//
// A program on the card, in vec4s of the surfaces' buffer:
//
//   0      instructions (the plan's included), where its constants start, where its outputs do (both from the block's start), flags
//   1..    two vec4 an instruction: (op, d, a, b) and (c, k, x, y); an operand that is not there is -1
//   then   the constants, four a vec4
//   then   the fifteen outputs, two a vec4: (kind, index) each
//
// What an instruction carries besides the engine's six words (x, y):
//   TEX     c: the wrap; k: the image of the scene (-1: missing); x: where its level of detail comes from (0 none, 1 a slot
//           a MAP set, 2 its UV set's change); y: the slot + 64 × the UV set
//   NOISE*  x, y: the seed's low and high 16 bits (a float holds no more than 24)
//   MAPLOD  (ours, after a MAP whose coordinates an image is read with) d: 1 + the UV set of the MAP's third operand
//           (0: none); a, b, c, k: the MAP's; x: the slot; y: the image

import { CTX_COUNT, decodeProgram, OP, WORDS, type ValueRef } from '../../core/material-program';

/** The registers the shader's interpreter has (wgsl.ts `rf`, `rv`). */
export const GPU_F_REGISTERS = 64;
export const GPU_V_REGISTERS = 48;
/** interp.rs `LOD_SLOTS`. */
const LOD_SLOTS = 32;
/** Our instruction: the level of detail a MAP sets for a slot. */
export const OP_MAPLOD = 200;

const OUT_BASE_COLOR = 0;
const OUT_TRANSMISSION = 6;
const OUT_EMISSION = 9;
const OUT_EMISSION_STRENGTH = 10;
const OUT_OPACITY = 11;
const OUT_NORMAL = 12;
const OUT_BEVEL = 14;
const OUTPUTS = 15;
const NONE = -1;

export const PROGRAM_NORMAL = 1;
export const PROGRAM_BEVEL_VARIES = 2;

type Decoded = ReturnType<typeof decodeProgram>;

/** What a material's program is to the tracer. */
export interface GpuProgram {
  decoded: Decoded;
  /** Its normal output is something else than the shading point's normal. */
  normal: boolean;
  /** program/shade.rs `Bevel`: the weight of the material's radius (1: as it is), or null: computed at each point. */
  bevel: number | null;
  /** Its opacity is not a constant of 1 or more: rays may pass the surface. */
  seeThrough: boolean;
  /** It reads the part's sharp edges (EDGE, CAVITY, ROUND, NEAR). */
  curvature: boolean;
  /** It reads the part's modelled fillets (ROUND). */
  rounded: boolean;
  /** An emitter whose emission is not a constant: found by the rays that hit it, not sampled as a light. */
  emissionVaries: boolean;
  /** Its transmission is not a constant of 0: somewhere the material may be clear, whatever its mean says. */
  transmits: boolean;
  /** G8: its Wood and Fabric instructions, each recipe once: where its 25 numbers are among the constants, and its kind (1 wood, 2 cloth). */
  patterns: { k: number; kind: number }[];
  /** It needs more registers than the shader has. */
  tooBig: boolean;
}

const WOOD_OPS: readonly number[] = [OP.WOOD, OP.WOODR, OP.WOODH, OP.WOODN];
const CLOTH_OPS: readonly number[] = [OP.CLOTH, OP.CLOTHR, OP.CLOTHH, OP.CLOTHN];
const VEC_OUTPUTS: readonly number[] = [OUT_BASE_COLOR, OUT_EMISSION, OUT_NORMAL];
const isVec = (o: ValueRef): boolean => o.kind === 'V' || o.kind === 'VC';

/**
 * A program's bytes read once (scene/rsb.rs, `PROG`): 'SKIP' for another version of the contract (a newer file's: the
 * material keeps its plain values), 'BAD' for what is not a material's program (the engine does not read that scene).
 */
const kept = new WeakMap<Uint8Array, Decoded | 'SKIP' | 'BAD'>();
function decoded(bytes: Uint8Array): Decoded | 'SKIP' | 'BAD' {
  let d = kept.get(bytes);
  if (d === undefined) {
    try {
      const read = decodeProgram(bytes);
      const { version, outputs, nV } = read.program;
      d = version !== 1 ? 'SKIP' : outputs.length !== OUTPUTS || outputs.some((o, i) => isVec(o) !== VEC_OUTPUTS.includes(i)) || nV < CTX_COUNT ? 'BAD' : read;
    } catch {
      d = 'BAD';
    }
    kept.set(bytes, d);
  }
  return d;
}

/** True when some program of the scene is one the engine does not read: nothing of that scene is the card's. */
export const unreadablePrograms = (programs: readonly { material: number; bytes: Uint8Array }[] | undefined, materials: number): boolean => (programs ?? []).some((p) => p.material >= materials || decoded(p.bytes) === 'BAD');

/** Program::constant: the constant an output is (its first component), or null. */
function constantOf(d: Decoded, i: number): number | null {
  const o = d.program.outputs[i];
  return o.kind === 'FC' || o.kind === 'VC' ? d.program.consts[o.index] : null;
}

/** The program of each material of a scene that has one the engine runs (program/shade.rs `ProgramSetup::new`); `emissive`, `bevelMm`: of each material. */
export function programsOf(programs: readonly { material: number; bytes: Uint8Array }[] | undefined, materials: readonly { emissive: boolean; bevelMm: number }[]): (GpuProgram | null)[] {
  const out: (GpuProgram | null)[] = materials.map(() => null);
  const seen = new Set<number>();
  for (const p of programs ?? []) {
    const m = materials[p.material];
    const d = decoded(p.bytes);
    // At most one a material: the first counts.
    if (!m || d === 'SKIP' || d === 'BAD' || seen.has(p.material)) continue;
    seen.add(p.material);
    const { code, nF, nV } = d.program;
    const uses = (...ops: number[]): boolean => {
      for (let i = 0; i < code.length; i += WORDS) if (ops.includes(code[i])) return true;
      return false;
    };
    const normal = d.program.outputs[OUT_NORMAL];
    const weight = constantOf(d, OUT_BEVEL);
    const opacity = constantOf(d, OUT_OPACITY);
    const transmission = constantOf(d, OUT_TRANSMISSION);
    const rounded = uses(OP.ROUND);
    // interp.rs `Runner::patterns`.
    const patterns: { k: number; kind: number }[] = [];
    for (let i = 0; i < code.length; i += WORDS) {
      const kind = WOOD_OPS.includes(code[i]) ? 1 : CLOTH_OPS.includes(code[i]) ? 2 : 0;
      if (kind > 0 && !patterns.some((p) => p.k === code[i + 5] && p.kind === kind)) patterns.push({ k: code[i + 5], kind });
    }
    out[p.material] = {
      decoded: d,
      normal: !(normal.kind === 'V' && normal.index === 1),
      bevel: m.emissive || !(m.bevelMm > 0) ? 1 : weight === null ? null : Number.isNaN(weight) ? 1 : Math.min(1, Math.max(0, weight)),
      seeThrough: !m.emissive && (opacity === null || Number.isNaN(opacity) || opacity < 1),
      curvature: rounded || uses(OP.EDGE, OP.CAVITY, OP.NEAR),
      rounded,
      emissionVaries: m.emissive && (constantOf(d, OUT_EMISSION) === null || constantOf(d, OUT_EMISSION_STRENGTH) === null),
      transmits: !m.emissive && (transmission === null || transmission > 0),
      patterns,
      tooBig: nF > GPU_F_REGISTERS || nV > GPU_V_REGISTERS,
    };
  }
  return out;
}

/** Where a TEX's level of detail comes from (interp.rs `TexLod`). */
type TexLod = { kind: 0 } | { kind: 1; slot: number } | { kind: 2; slot: number; set: number };

/** interp.rs `Runner::new`: each TEX's level of detail, and what each MAP measures. */
function lodPlan(d: Decoded): { tex: Map<number, TexLod>; maps: Map<number, { slots: [number, number][]; set: number | null }> } {
  const { code } = d.program;
  const n = code.length / WORDS;
  const tex = new Map<number, TexLod>();
  const maps = new Map<number, { slots: [number, number][]; set: number | null }>();
  const writer = new Map<number, number>();
  const uvRoot = new Map<number, number>([[2, 0], [3, 1]]);
  const mapSet = new Map<number, number | null>();
  const groups: { key: string; slot: number }[] = [];
  const V_DEST = new Set<number>([OP.VCONST, OP.VMOV, OP.F2V, OP.VCOMB, OP.VADD, OP.VSUB, OP.VMUL, OP.VNORM, OP.VSCALE, OP.VLERP, OP.VCLAMP, OP.VINV, OP.BLEND, OP.MAP, OP.TEX, OP.NOISEC, OP.RAMP, OP.NMAP, OP.BUMP, OP.WOOD, OP.WOODN, OP.CLOTH, OP.CLOTHN]);
  for (let at = 0; at < n; at++) {
    const [op, dst, a, , c, k] = code.subarray(at * WORDS, at * WORDS + WORDS);
    if (op === OP.MAP) mapSet.set(at, uvRoot.get(c) ?? null);
    if (op === OP.TEX) {
      const w = writer.get(a);
      let key: string | null = null;
      let mapAt = -1;
      if (w !== undefined && code[w * WORDS] === OP.MAP) {
        key = `${k}|${code[w * WORDS + 5]}|${mapSet.get(w) ?? 9}`;
        mapAt = w;
      } else if ((w === undefined || code[w * WORDS] === OP.VADD) && uvRoot.has(a)) key = `${k}|uv|${uvRoot.get(a)}`;
      if (key !== null) {
        let slot = groups.find((g) => g.key === key)?.slot;
        const fresh = slot === undefined && groups.length < LOD_SLOTS;
        if (fresh) groups.push({ key, slot: (slot = groups.length) });
        if (slot !== undefined) {
          if (mapAt < 0) tex.set(at, { kind: 2, slot, set: uvRoot.get(a)! });
          else {
            tex.set(at, { kind: 1, slot });
            if (fresh) {
              const entry = maps.get(mapAt) ?? { slots: [], set: mapSet.get(mapAt) ?? null };
              entry.slots.push([slot, k]);
              maps.set(mapAt, entry);
            }
          }
        }
      }
    }
    if (V_DEST.has(op)) {
      writer.set(dst, at);
      const from = op === OP.VADD || op === OP.VMOV ? uvRoot.get(a) : undefined;
      if (from === undefined) uvRoot.delete(dst);
      else uvRoot.set(dst, from);
    }
  }
  return { tex, maps };
}

/** noise.rs `seed_of`. */
function seedOf(c: number): number {
  if (!Number.isFinite(c)) return 0;
  const m = Math.trunc(c) % 4294967296;
  return (m < 0 ? m + 4294967296 : m) >>> 0;
}

const KIND_CODE = { FC: 0, F: 1, VC: 2, V: 3 } as const;

/** A program as the shader's interpreter reads it. `imageThere`: whether the scene has that image. */
export function programBlock(p: GpuProgram, imageThere: (index: number) => boolean): number[] {
  const { program, images } = p.decoded;
  const { code, consts, outputs } = program;
  const plan = lodPlan(p.decoded);
  const image = (k: number): number => {
    const im = images[k];
    return im && im.index !== 0xffffffff && imageThere(im.index) ? im.index : NONE;
  };
  const body: number[] = [];
  let count = 0;
  for (let at = 0; at < code.length / WORDS; at++) {
    const [op, d, a, b, c, k] = code.subarray(at * WORDS, at * WORDS + WORDS);
    let words = [op, d, a, b, c, k, 0, 0];
    if (op === OP.TEX) {
      const lod = plan.tex.get(at) ?? { kind: 0 };
      words = [op, d, a, b, images[k]?.wrap ?? 0, image(k), lod.kind, lod.kind === 0 ? 0 : lod.slot + (lod.kind === 2 ? 64 * lod.set : 0)];
    } else if (op === OP.NOISE || op === OP.NOISEC) {
      const seed = seedOf(consts[k + 4]);
      words = [op, d, a, b, c, k, seed & 0xffff, seed >>> 16];
    }
    body.push(...words);
    count++;
    for (const [slot, im] of plan.maps.get(at)?.slots ?? []) {
      const set = plan.maps.get(at)!.set;
      body.push(OP_MAPLOD, set === null ? 0 : set + 1, a, b, c, k, slot, image(im));
      count++;
    }
  }
  const constsAt = 1 + count * 2;
  const outputsAt = constsAt + Math.ceil(consts.length / 4);
  const out = [count, constsAt, outputsAt, (p.normal ? PROGRAM_NORMAL : 0) | (p.bevel === null ? PROGRAM_BEVEL_VARIES : 0), ...body, ...consts];
  while (out.length % 4 !== 0) out.push(0);
  for (const o of outputs) out.push(KIND_CODE[o.kind], o.index);
  while (out.length % 4 !== 0) out.push(0);
  if (out.length !== (outputsAt + Math.ceil(OUTPUTS / 2)) * 4) throw new Error('a program block of another size');
  return out;
}

