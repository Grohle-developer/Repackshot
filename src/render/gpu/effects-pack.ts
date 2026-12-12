// G12: what the shader reads of the section view and of the rain, dust and snow, laid out in the tail of the surfaces' buffer. The
// numbers are the file's own (the section's plane, the parts' and the floor's samples: src/io/rsb.ts); only the weather's meshes and the
// solids the cut caps are the engine's (effects.ts). Integers are written as words, never as floats, so nothing changes on the way.

/** A growing run of vec4s that holds floats and words at once. */
export class Words {
  f = new Float32Array(1024);
  u = new Uint32Array(this.f.buffer);
  /** Floats written so far (always a whole number of vec4s between the pieces). */
  n = 0;

  private room(k: number): void {
    if (this.n + k <= this.f.length) return;
    const more = new Float32Array(Math.max(this.f.length * 2, this.n + k));
    more.set(this.f.subarray(0, this.n));
    this.f = more;
    this.u = new Uint32Array(more.buffer);
  }

  /** The next vec4's place. */
  get at(): number {
    return this.n / 4;
  }

  floats(...v: number[]): void {
    this.room(v.length);
    this.f.set(v, this.n);
    this.n += v.length;
  }

  word(v: number): void {
    this.room(1);
    this.u[this.n++] = v >>> 0;
  }

  /** Pads with zeros to a whole vec4. */
  pad(): void {
    const k = (4 - (this.n % 4)) % 4;
    this.room(k);
    this.n += k;
  }

  result(): Float32Array<ArrayBuffer> {
    return this.f.slice(0, this.n);
  }
}

type V3 = [number, number, number];

/** `SectionPlane::new` (geometry/section.rs): the unit normal, or null when the engine refuses the plane. */
export function sectionPlane(s: { normal: readonly number[]; distance: number }): { normal: V3; distance: number } | null {
  const [x, y, z] = [s.normal[0], s.normal[1], s.normal[2]].map(Math.fround);
  const length = Math.fround(Math.sqrt(Math.fround(Math.fround(x * x) + Math.fround(y * y) + Math.fround(z * z))));
  if (!(Number.isFinite(x + y + z) && Number.isFinite(length) && length > 0 && Number.isFinite(s.distance))) return null;
  const k = Math.fround(1 / length);
  const normal: V3 = Math.abs(length - 1) <= 1e-6 ? [x, y, z] : [Math.fround(x * k), Math.fround(y * k), Math.fround(z * k)];
  return { normal, distance: Math.fround(s.distance) };
}

/** An instance's box in the world: its mesh's bounds through its transform (`instance_bounds`), grown by a hair (`grown`). */
export function instanceBox(positions: ArrayLike<number>, t: readonly number[]): [V3, V3] | null {
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a], positions[i + a]);
      hi[a] = Math.max(hi[a], positions[i + a]);
    }
  }
  if (!Number.isFinite(lo[0])) return null;
  const out: [V3, V3] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
  for (let c = 0; c < 8; c++) {
    const p = [c & 1 ? hi[0] : lo[0], c & 2 ? hi[1] : lo[1], c & 4 ? hi[2] : lo[2]];
    for (let a = 0; a < 3; a++) {
      const q = Math.fround(t[a * 4] * p[0] + t[a * 4 + 1] * p[1] + t[a * 4 + 2] * p[2] + t[a * 4 + 3]);
      out[0][a] = Math.min(out[0][a], q);
      out[1][a] = Math.max(out[1][a], q);
    }
  }
  const size = Math.max(out[1][0] - out[0][0], out[1][1] - out[0][1], out[1][2] - out[0][2]);
  const pad = size * 1e-5 + 1e-4;
  return [out[0].map((v) => v - pad) as V3, out[1].map((v) => v + pad) as V3];
}

/** Where the section's numbers are, in vec4s from the tail's start. */
export interface SectionBox {
  box: [V3, V3];
  /** The instance (a record's index) if it is exempt from the cut; -1 for one that is capped. */
  exempt: number;
}

/**
 * The section: the plane (normal and distance), whether it caps, how many studio boxes follow, the union of the boxes of what is capped
 * (its fourth float says there is one), then the studio's boxes (their record in the corner's fourth float).
 */
export function packSection(w: Words, plane: { normal: V3; distance: number }, cap: boolean, boxes: SectionBox[]): number {
  const at = w.at;
  const capped = boxes.filter((b) => b.exempt < 0);
  const studio = boxes.filter((b) => b.exempt >= 0);
  const union: [V3, V3] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
  for (const b of capped) for (let a = 0; a < 3; a++) (union[0][a] = Math.min(union[0][a], b.box[0][a])), (union[1][a] = Math.max(union[1][a], b.box[1][a]));
  w.floats(...plane.normal, plane.distance);
  w.floats(cap ? 1 : 0, studio.length, 0, 0);
  w.floats(...(capped.length > 0 ? union[0] : [0, 0, 0]), capped.length > 0 ? 1 : 0);
  w.floats(...(capped.length > 0 ? union[1] : [0, 0, 0]), 0);
  for (const b of studio) w.floats(...b.box[0], b.exempt, ...b.box[1], 0);
  return at;
}

/** `PartWeather` (rt-core weather.rs): the samples of each triangle's grid. */
export interface WetPart {
  instance: number;
  resolution: ArrayLike<number>;
  values: ArrayLike<number>;
  porosity: number;
  drops?: unknown[];
  motes?: unknown;
}

/** `sample_index` and `samples_of` (weather.rs). */
const samplesOf = (r: number): number => ((r + 1) * (r + 2)) / 2;

/**
 * A part's weather: a head (porosity, triangles, where the table is, where the samples are), the table (a triangle's resolution and where
 * its grid starts in the samples, two words each) and the samples, a word each: wet, dust and snow in its three low bytes.
 * Returns the head's place, or -1 when nothing lies on the part (the engine leaves such a part as it is).
 */
export function packPart(w: Words, p: WetPart): number {
  const n = p.resolution.length;
  let samples = 0;
  for (let t = 0; t < n; t++) samples += samplesOf(p.resolution[t]);
  if (p.values.length < samples * 3) return -1;
  let clear = true;
  for (let i = 0; i < samples * 3 && clear; i++) clear = p.values[i] === 0;
  if (clear) return -1;
  const at = w.at;
  const table = 1;
  const values = table + Math.ceil((n * 2) / 4);
  w.floats(Math.fround(Math.min(1, Math.max(0, p.porosity))), n, table, values);
  let first = 0;
  for (let t = 0; t < n; t++) {
    w.word(p.resolution[t]);
    w.word(first);
    first += samplesOf(p.resolution[t]);
  }
  w.pad();
  for (let i = 0; i < samples; i++) w.word(p.values[i * 3] | (p.values[i * 3 + 1] << 8) | (p.values[i * 3 + 2] << 16));
  w.pad();
  return at;
}

/** `FloorWeather` (weather.rs): its cells, a word each, after two vec4s of numbers. */
export interface WetFloor {
  nx: number;
  ny: number;
  x0: number;
  y0: number;
  cell: number;
  z: number;
  porosity: number;
  values: ArrayLike<number>;
}

/** The floor's weather: (nx, ny, x0, y0), (cell, z, porosity, 0), the cells. Returns its place, or -1 when nothing lies on the floor. */
export function packFloor(w: Words, f: WetFloor): number {
  const cells = f.nx * f.ny;
  if (!(cells > 0) || f.values.length < cells * 3 || !(f.cell > 0)) return -1;
  let clear = true;
  for (let i = 0; i < cells * 3 && clear; i++) clear = f.values[i] === 0;
  if (clear) return -1;
  const at = w.at;
  w.floats(f.nx, f.ny, f.x0, f.y0);
  w.floats(f.cell, f.z, Math.fround(Math.min(1, Math.max(0, f.porosity))), 0);
  for (let i = 0; i < cells; i++) w.word(f.values[i * 3] | (f.values[i * 3 + 1] << 8) | (f.values[i * 3 + 2] << 16));
  w.pad();
  return at;
}
