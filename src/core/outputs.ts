// Output templates (phase R1, SPEC §3.8, UI.md §2.7 *Output for*): a whole output in one choice, for a shop, a social
// network or a person's own. The catalogue is data/output-templates.ts; a person's own templates are the project's
// (`render.templates`).
//
// The window keeps which templates are chosen (`RenderSettings.outputs`), nothing else of it changes: choosing one does
// not touch the window's own size and format, nor the camera. Each chosen template is one job for each camera, studio
// and variant (core/render.ts `expandJobs`), with the template's size, format and limit in the job's settings and a copy
// of the template in the job (`RenderJob.output`), so a job renders what it was made for whatever happens to the
// template. Its framing is worked out when it renders, on a copy of the project (core/output-frame.ts).
//
// `checkOutput` says what an image does not meet: before rendering, from what is known then; after, from the image
// itself. It only knows what the shop's page says (`must`, `advice`) and what the template itself set (`OWN`). Pure.

import { outputTemplate, type OutputRules, type OutputSpec, type OutputTemplateEntry, type TemplateBackground } from '../data/output-templates';
import type { Label } from '../data/types';
import { nextId } from './ids';
import type { RenderSettings } from './render';

/** What the window chose: the templates (empty: the window's own size and format), and how they are taken. */
export interface OutputsChoice {
  keys: readonly string[];
  /** The camera is framed for each output, so that the product fills what the template says; false: the camera as it is. */
  frame: boolean;
  /** WHITE and TRANSPARENT: the contact shadow is kept (it is not pure white). */
  shadow: boolean;
}

export const NO_OUTPUTS: OutputsChoice = Object.freeze({ keys: Object.freeze([]) as readonly string[], frame: true, shadow: false });

/** A person's own template, kept in the project. */
export interface OwnTemplate extends OutputSpec {
  /** `own:o1`. */
  key: string;
  name: string;
  /** The catalogue entry it was made from, whose rules it is still checked against; null: none. */
  base: string | null;
}

/** A template as a job keeps it: what it is called, its output, and whose rules apply. */
export interface OutputTemplate extends OutputSpec {
  key: string;
  label: Label;
  base: string | null;
}

export const OUTPUT_LIMITS = { own: 32, name: 60, minSide: 16, maxSide: 8192, minFill: 0.2, maxFill: 1, minBytes: 10_000, maxBytes: 1_000_000_000 } as const;

const OWN = /^own:o\d+$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown, lo: number, hi: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback);
const cleanName = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, OUTPUT_LIMITS.name) : '');

/** A choice from anything that looks like one; `base` itself when nothing differs (watchers compare by reference). */
export function normaliseOutputs(raw: unknown, base: OutputsChoice = NO_OUTPUTS): OutputsChoice {
  if (!isObj(raw)) return base;
  const keys = Array.isArray(raw.keys) ? [...new Set(raw.keys.filter((k): k is string => typeof k === 'string' && k !== ''))].slice(0, 64) : base.keys;
  const frame = typeof raw.frame === 'boolean' ? raw.frame : base.frame;
  const shadow = typeof raw.shadow === 'boolean' ? raw.shadow : base.shadow;
  const same = frame === base.frame && shadow === base.shadow && keys.length === base.keys.length && keys.every((k, i) => k === base.keys[i]);
  return same ? base : { keys, frame, shadow };
}

/** An output from anything that looks like one, every field within its limits; a transparent one is a PNG. */
export function normaliseSpec(raw: unknown, base: OutputSpec): OutputSpec {
  const r = isObj(raw) ? raw : {};
  const side = (v: unknown, fallback: number) => Math.round(num(v, OUTPUT_LIMITS.minSide, OUTPUT_LIMITS.maxSide, fallback));
  const background: TemplateBackground = r.background === 'WHITE' || r.background === 'TRANSPARENT' || r.background === 'SCENE' ? r.background : base.background;
  const format = background === 'TRANSPARENT' ? 'PNG' : r.format === 'PNG' || r.format === 'JPEG' ? r.format : base.format;
  return {
    width: side(r.width, base.width),
    height: side(r.height, base.height),
    background,
    fill: Math.round(num(r.fill, OUTPUT_LIMITS.minFill, OUTPUT_LIMITS.maxFill, base.fill) * 1000) / 1000,
    format,
    jpegQuality: Math.round(num(r.jpegQuality, 1, 100, base.jpegQuality)),
    maxBytes: r.maxBytes === null ? null : r.maxBytes === undefined ? base.maxBytes : Math.round(num(r.maxBytes, OUTPUT_LIMITS.minBytes, OUTPUT_LIMITS.maxBytes, base.maxBytes ?? 1_000_000)),
    dpi: r.dpi === null ? null : r.dpi === undefined ? base.dpi : Math.round(num(r.dpi, 1, 9600, base.dpi ?? 300)),
  };
}

const specOf = (t: OutputSpec): OutputSpec => ({ width: t.width, height: t.height, background: t.background, fill: t.fill, format: t.format, jpegQuality: t.jpegQuality, maxBytes: t.maxBytes, dpi: t.dpi });

/** The spec a template with nothing said takes. */
const DEFAULT_SPEC: OutputSpec = { width: 2000, height: 2000, background: 'WHITE', fill: 0.85, format: 'JPEG', jpegQuality: 92, maxBytes: null, dpi: null };

/** The own templates of a file, every field checked (a damaged one is left out). */
export function sanitizeTemplates(raw: unknown): OwnTemplate[] {
  if (!Array.isArray(raw)) return [];
  const out: OwnTemplate[] = [];
  for (const x of raw) {
    if (out.length >= OUTPUT_LIMITS.own) break;
    if (!isObj(x) || typeof x.key !== 'string' || !OWN.test(x.key) || out.some((o) => o.key === x.key)) continue;
    const name = cleanName(x.name);
    if (!name) continue;
    out.push({ key: x.key, name, base: typeof x.base === 'string' && outputTemplate(x.base) ? x.base : null, ...normaliseSpec(x, DEFAULT_SPEC) });
  }
  return out;
}

/** The template of a job in a file; undefined for none (a job of before R1) or a damaged one. */
export function sanitizeJobOutput(raw: unknown): OutputTemplate | undefined {
  if (!isObj(raw) || typeof raw.key !== 'string' || raw.key === '' || !isObj(raw.label)) return undefined;
  const { en, es } = raw.label as { en?: unknown; es?: unknown };
  if (typeof en !== 'string' || typeof es !== 'string') return undefined;
  return { key: raw.key, label: { en, es }, base: typeof raw.base === 'string' ? raw.base : null, ...normaliseSpec(raw, DEFAULT_SPEC) };
}

const fromEntry = (e: OutputTemplateEntry): OutputTemplate => ({ key: e.key, label: e.label, base: e.key, ...specOf(e) });
const fromOwn = (o: OwnTemplate): OutputTemplate => ({ key: o.key, label: { en: o.name, es: o.name }, base: o.base, ...specOf(o) });

/** The template a key names: the catalogue's or the project's own; null when neither has it (any more). */
export function resolveTemplate(own: readonly OwnTemplate[] | undefined, key: string): OutputTemplate | null {
  const mine = own?.find((o) => o.key === key);
  if (mine) return fromOwn(mine);
  const entry = outputTemplate(key);
  return entry ? fromEntry(entry) : null;
}

/**
 * The outputs a choice stands for, in the order chosen: each template, or null alone (the window's own size and format)
 * when none is chosen, none of them exists any more, or the render is not a still image (an animation, a 360° viewer).
 */
export function outputsOf(own: readonly OwnTemplate[] | undefined, choice: OutputsChoice | undefined, notStill = false): (OutputTemplate | null)[] {
  if (notStill || !choice) return [null];
  const list = choice.keys.map((k) => resolveTemplate(own, k)).filter((t): t is OutputTemplate => t !== null);
  return list.length > 0 ? list : [null];
}

/** The settings of a job with a template on: its size, file and resolution. Its background is the job's to make. */
export function withTemplate(s: RenderSettings, t: OutputTemplate | null): RenderSettings {
  if (!t) return (s.outputs ?? NO_OUTPUTS).keys.length > 0 ? { ...s, outputs: { ...s.outputs, keys: [] } } : s;
  return {
    ...s,
    width: t.width,
    height: t.height,
    aspect: t.width / t.height,
    format: t.format,
    bitDepth: 8,
    // C3: pictures for a shop's page: sRGB, with its profile.
    colourSpace: 'SRGB',
    jpegQuality: t.jpegQuality,
    transparent: t.background === 'TRANSPARENT',
    dpi: t.dpi ?? s.dpi,
    outputs: { ...(s.outputs ?? NO_OUTPUTS), keys: [t.key] },
  };
}

// ------------------------------------------------------------------ a person's own templates

/** The spec of the window as it is: what *Save as my template* starts from when no template is chosen. */
export function specOfWindow(s: Pick<RenderSettings, 'width' | 'height' | 'format' | 'jpegQuality' | 'transparent'>): OutputSpec {
  return normaliseSpec({ width: s.width, height: s.height, background: s.transparent ? 'TRANSPARENT' : 'SCENE', format: s.format === 'JPEG' ? 'JPEG' : 'PNG', jpegQuality: s.jpegQuality }, DEFAULT_SPEC);
}

/** The list with a new template made from another one (or from a spec); the same list when it is full or has no name. */
export function addTemplate(list: readonly OwnTemplate[], name: string, from: OutputSpec & { base?: string | null }): { list: readonly OwnTemplate[]; key: string | null } {
  const clean = cleanName(name);
  if (!clean || list.length >= OUTPUT_LIMITS.own) return { list, key: null };
  const key = `own:${nextId('o', list.map((o) => o.key.slice(4)))}`;
  return { list: [...list, { key, name: freeName(list, clean), base: from.base ?? null, ...normaliseSpec(from, DEFAULT_SPEC) }], key };
}

function freeName(list: readonly OwnTemplate[], name: string, except?: string): string {
  const taken = new Set(list.filter((o) => o.key !== except).map((o) => o.name));
  if (!taken.has(name)) return name;
  for (let i = 2; ; i++) {
    const candidate = `${name.slice(0, OUTPUT_LIMITS.name - String(i).length - 1)} ${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** The list with a template changed; the same list when nothing changes. */
export function patchTemplate(list: readonly OwnTemplate[], key: string, patch: Partial<OutputSpec & { name: string }>): readonly OwnTemplate[] {
  const cur = list.find((o) => o.key === key);
  if (!cur) return list;
  const name = patch.name === undefined ? cur.name : freeName(list, cleanName(patch.name) || cur.name, key);
  const next: OwnTemplate = { key, name, base: cur.base, ...normaliseSpec({ ...specOf(cur), ...patch }, cur) };
  return (Object.keys(next) as (keyof OwnTemplate)[]).every((k) => next[k] === cur[k]) ? list : list.map((o) => (o.key === key ? next : o));
}

// ------------------------------------------------------------------ the check

export type OutputIssueCode =
  | 'SIDE_SMALL'
  | 'LONGEST_SMALL'
  | 'LONGEST_BIG'
  | 'PIXELS_MANY'
  | 'FORMAT'
  | 'NOT_SQUARE'
  | 'NOT_WHITE'
  | 'SHADOW'
  | 'TRANSPARENT'
  | 'PRODUCT_SMALL'
  | 'PRODUCT_BIG'
  | 'CROPPED'
  | 'NOT_FRAMED'
  | 'FILE_BIG'
  | 'FILE_SMALL';

/** MUST: the page requires it. ADVICE: it recommends it. OWN: the template itself asked for it. */
export type OutputIssueLevel = 'MUST' | 'ADVICE' | 'OWN';

export interface OutputIssue {
  code: OutputIssueCode;
  level: OutputIssueLevel;
  /** What it is and what it should be, in the code's unit (pixels, bytes, a share of the frame, a share of the pixels). */
  is: number;
  want: number;
}

/** What is known of an image: what is not known yet (or cannot be) is null and is not checked. */
export interface OutputFacts {
  width: number;
  height: number;
  format: string;
  background: TemplateBackground;
  /** The contact shadow is kept. */
  shadow: boolean;
  /** The share of the frame the product fills; null: not known. */
  fill: number | null;
  /** Part of the product is outside the image. */
  cropped: boolean;
  /** The camera could not be framed (a panorama, no product). */
  unframed: boolean;
  /** The share of the pixels around the product that are not pure white; null: not measured. */
  offWhite: number | null;
  bytes: number | null;
}

/** How far from a limit a fill may be and still meet it: half a hundredth, as a page says it in whole per cents. */
export const FILL_TOLERANCE = 0.005;

function checkRules(rules: OutputRules, f: OutputFacts, level: OutputIssueLevel): OutputIssue[] {
  const out: OutputIssue[] = [];
  const add = (code: OutputIssueCode, is: number, want: number) => out.push({ code, level, is, want });
  const short = Math.min(f.width, f.height);
  const long = Math.max(f.width, f.height);
  if (rules.minSide !== undefined && short < rules.minSide) add('SIDE_SMALL', short, rules.minSide);
  if (rules.minLongest !== undefined && long < rules.minLongest) add('LONGEST_SMALL', long, rules.minLongest);
  if (rules.maxLongest !== undefined && long > rules.maxLongest) add('LONGEST_BIG', long, rules.maxLongest);
  if (rules.maxPixels !== undefined && f.width * f.height > rules.maxPixels) add('PIXELS_MANY', f.width * f.height, rules.maxPixels);
  if (rules.formats && !rules.formats.includes(f.format)) add('FORMAT', 0, 0);
  if (rules.square && f.width !== f.height) add('NOT_SQUARE', f.width / f.height, 1);
  if (rules.white && f.background !== 'WHITE') add('NOT_WHITE', 1, 0);
  else if (rules.white && f.offWhite !== null && f.offWhite > 0) add('NOT_WHITE', f.offWhite, 0);
  if ((rules.noShadow || rules.white) && f.shadow && f.background !== 'SCENE') add('SHADOW', 1, 0);
  if (rules.opaque && f.background === 'TRANSPARENT') add('TRANSPARENT', 1, 0);
  if (f.fill !== null) {
    if (rules.minFill !== undefined && f.fill < rules.minFill - FILL_TOLERANCE) add('PRODUCT_SMALL', f.fill, rules.minFill);
    if (rules.maxFill !== undefined && f.fill > rules.maxFill + FILL_TOLERANCE) add('PRODUCT_BIG', f.fill, rules.maxFill);
  }
  if (f.bytes !== null) {
    if (rules.maxBytes !== undefined && f.bytes > rules.maxBytes) add('FILE_BIG', f.bytes, rules.maxBytes);
    if (rules.minBytes !== undefined && f.bytes < rules.minBytes) add('FILE_SMALL', f.bytes, rules.minBytes);
  }
  return out;
}

/**
 * What an image does not meet of a template: first what the shop's page requires, then what the template itself set (its
 * fill, its limit, its white), then the page's advice. Each thing once, at its strictest. Empty: it meets everything that
 * is known.
 */
export function checkOutput(t: OutputTemplate, f: OutputFacts): OutputIssue[] {
  const entry = t.base ? outputTemplate(t.base) : undefined;
  const own: OutputIssue[] = [];
  const add = (code: OutputIssueCode, is: number, want: number) => own.push({ code, level: 'OWN', is, want });
  if (f.unframed) add('NOT_FRAMED', 0, 0);
  if (f.cropped) add('CROPPED', 1, 0);
  if (f.fill !== null && f.fill < t.fill - FILL_TOLERANCE) add('PRODUCT_SMALL', f.fill, t.fill);
  if (t.background === 'WHITE' && !f.shadow && f.offWhite !== null && f.offWhite > 0) add('NOT_WHITE', f.offWhite, 0);
  if (t.maxBytes !== null && f.bytes !== null && f.bytes > t.maxBytes) add('FILE_BIG', f.bytes, t.maxBytes);
  const all = [...checkRules(entry?.must ?? {}, f, 'MUST'), ...own, ...checkRules(entry?.advice ?? {}, f, 'ADVICE')];
  return all.filter((x, i) => all.findIndex((y) => y.code === x.code) === i);
}

// ------------------------------------------------------------------ the picture

/** The sRGB curve, both ways, 0..1. */
const decode = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const encode = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

/**
 * An 8-bit picture with transparency (straight RGBA) over pure white: mixed in light (the coverage is a share of light,
 * not of the numbers of the file), opaque. A pixel with nothing on it is exactly 255, 255, 255, whatever the render's
 * exposure and curve: that is why a white output is rendered without its background. A copy.
 */
export function overWhite(px: Uint8ClampedArray): Uint8ClampedArray {
  const out = new Uint8ClampedArray(px.length);
  const linear = new Float64Array(256);
  for (let i = 0; i < 256; i++) linear[i] = decode(i / 255);
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    out[i + 3] = 255;
    if (a === 0) out[i] = out[i + 1] = out[i + 2] = 255;
    else if (a === 255) {
      out[i] = px[i];
      out[i + 1] = px[i + 1];
      out[i + 2] = px[i + 2];
    } else {
      const k = a / 255;
      for (let c = 0; c < 3; c++) out[i + c] = Math.round(encode(linear[px[i + c]] * k + (1 - k)) * 255);
    }
  }
  return out;
}

/** A box in shares of the image, from its top left corner (it may reach outside it). */
export interface FrameBox01 {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Around the product's box, the share of the longest side a blurred or filtered edge may take. */
const EDGE_ROOM = 0.005;

/**
 * The share of the pixels around the product (outside its box, with a little room for its soft edges) that are not
 * exactly 255, 255, 255; null when the box leaves nothing to look at.
 */
export function offWhiteShare(px: ArrayLike<number>, width: number, height: number, box: FrameBox01 | null): number | null {
  const room = Math.max(2, Math.ceil(Math.max(width, height) * EDGE_ROOM));
  const x0 = box ? Math.floor(box.x0 * width) - room : 0;
  const x1 = box ? Math.ceil(box.x1 * width) + room : 0;
  const y0 = box ? Math.floor(box.y0 * height) - room : 0;
  const y1 = box ? Math.ceil(box.y1 * height) + room : 0;
  let seen = 0;
  let off = 0;
  for (let y = 0; y < height; y++) {
    const row = y >= y0 && y < y1;
    for (let x = 0; x < width; x++) {
      if (row && x >= x0 && x < x1) continue;
      const i = (y * width + x) * 4;
      seen++;
      if (px[i] !== 255 || px[i + 1] !== 255 || px[i + 2] !== 255) off++;
    }
  }
  return seen > 0 ? off / seen : null;
}

/** The lowest JPEG quality a size limit may bring a file to: under it the picture is spoilt and the check says it is too big. */
export const MIN_LIMIT_QUALITY = 50;

/**
 * The file of the highest quality, at most `quality`, that fits in `maxBytes`: `make(q)` encodes at a quality. At the
 * lowest quality allowed it is given back even when it does not fit (the check says so).
 */
export async function fitQuality<T extends { size: number }>(make: (quality: number) => Promise<T>, quality: number, maxBytes: number | null): Promise<{ file: T; quality: number }> {
  let best = { file: await make(quality), quality };
  if (maxBytes === null || best.file.size <= maxBytes || quality <= MIN_LIMIT_QUALITY) return best;
  let lo = MIN_LIMIT_QUALITY;
  let hi = quality - 1;
  best = { file: await make(lo), quality: lo };
  if (best.file.size > maxBytes) return best;
  while (lo < hi) {
    const q = Math.ceil((lo + hi) / 2);
    const file = await make(q);
    if (file.size <= maxBytes) {
      best = { file, quality: q };
      lo = q;
    } else hi = q - 1;
  }
  return best;
}
