// Painted layers as nodes (phase E7c): how what is painted on a part reaches the engine, the Fast preview and the GPU.
//
// The brush writes masks (core/paint.ts). Nothing draws them directly: each layer is laid over the part's material as nodes,
// as the wear is (core/wear-graph.ts), with the mask as an *image node* read through the part's second UV set. The result
// is an ordinary node material, so it goes where every node material goes: compiled to a program that the engine runs
// point by point, baked by the Fast preview, run by the GPU's programs; and the mask is an image of the registry that
// those read like any texture. The shader is not touched.
//
//   effect    the material's colour, roughness, metal and clear coat move towards the effect's (data/paint-effects.ts) by the
//             mask, and the layer stands proud by the effect's relief.
//   material  the other material's graph is copied in, and every output of the part's material moves towards the other's by
//             the mask (colour, roughness, metal, coat, emission, relief...). The other material's image maps (its Textures
//             section) are not carried: its nodes are.
//
// `paintedState` is the one place a state becomes what is drawn: a part with paint gets a copy of its material (id
// `<material>~p<part>`) with that graph, so two parts that share a material carry different paint, and every consumer
// (the scene writer, the preview) reads the result as it reads any project. A project with no paint is returned as it is.

import { paintEffect } from '../data/paint-effects';
import { OUTPUT_INPUTS } from '../data/material-nodes';
import { cloneNode, GRAPH_VERSION, minimalGraph, newNode, outputNode, type GraphLink, type GraphNode, type InputValue, type MaterialGraph, type ParamValue, type Vec3 } from './material-graph';
import { maskImage, type PaintLayer } from './paint';
import { drawnGraph, wearVariant } from './wear-graph';
import type { MaterialInstance } from './materials';
import type { ProjectState } from './store';

interface Ref {
  node: string;
  output: string;
}
type Sig = number | Ref;
type Col = Vec3 | Ref;
const isRef = (v: unknown): v is Ref => typeof v === 'object' && v !== null && !Array.isArray(v);

class Builder {
  readonly nodes: GraphNode[];
  readonly links: GraphLink[];
  private next: number;
  private row = 0;

  constructor(base: MaterialGraph) {
    this.nodes = base.nodes.map(cloneNode);
    this.links = base.links.map((l) => ({ ...l }));
    this.next = 1 + Math.max(0, ...this.nodes.map((n) => Number(/^n(\d+)$/.exec(n.id)?.[1] ?? 0)));
  }

  add(type: string, params: Record<string, ParamValue> = {}, inputs: Record<string, Sig | Col | undefined> = {}): string {
    const id = `n${this.next++}`;
    const node = newNode(type, id, -260 - 220 * (this.row % 6), 460 + 90 * Math.floor(this.row / 6))!;
    this.row++;
    Object.assign(node.params, params);
    this.nodes.push(node);
    for (const [key, v] of Object.entries(inputs)) {
      if (v === undefined) continue;
      if (isRef(v)) this.links.push({ from: v.node, output: v.output, to: id, input: key });
      else node.inputs[key] = v as InputValue;
    }
    return id;
  }

  math(op: string, a: Sig, b?: Sig, c?: Sig, clamp = false): Ref {
    return { node: this.add('MATH', { op, clamp }, { a, b, c }), output: 'value' };
  }

  /** a + (b - a) * t */
  lerp(a: Sig, b: Sig, t: Sig): Sig {
    if (!isRef(a) && !isRef(b)) return this.math('MULTIPLY_ADD', t, b - a, a);
    return this.math('MULTIPLY_ADD', this.math('SUBTRACT', b, a), t, a);
  }

  mix(fac: Sig, a: Col, b: Col, blend = 'MIX'): Ref {
    return { node: this.add('MIX', { blend, clamp: false }, { fac, a, b }), output: 'color' };
  }

  source(out: GraphNode, key: string, fallback: Sig | Col): Sig | Col {
    const link = this.links.find((l) => l.to === out.id && l.input === key);
    if (link) return { node: link.from, output: link.output };
    const v = out.inputs[key];
    return v === undefined ? fallback : (v as Sig | Col);
  }

  drive(out: GraphNode, key: string, v: Sig | Col): void {
    for (let i = this.links.length - 1; i >= 0; i--) if (this.links[i].to === out.id && this.links[i].input === key) this.links.splice(i, 1);
    if (isRef(v)) this.links.push({ from: v.node, output: v.output, to: out.id, input: key });
    else out.inputs[key] = v as InputValue;
  }

  /** The nodes of another graph copied in (its output node left out); what it feeds each output input, as references into this one. */
  absorb(other: MaterialGraph): Map<string, Sig | Col> {
    const out = outputNode(other);
    const rename = new Map<string, string>();
    for (const n of other.nodes) {
      if (n === out) continue;
      const id = `n${this.next++}`;
      rename.set(n.id, id);
      this.nodes.push({ ...cloneNode(n), id });
    }
    const fed = new Map<string, Sig | Col>();
    for (const l of other.links) {
      if (out && l.to === out.id) {
        const from = rename.get(l.from);
        if (from) fed.set(l.input, { node: from, output: l.output });
      } else if (rename.has(l.from) && rename.has(l.to)) this.links.push({ from: rename.get(l.from)!, output: l.output, to: rename.get(l.to)!, input: l.input });
    }
    if (out) for (const [k, v] of Object.entries(out.inputs)) if (!fed.has(k)) fed.set(k, v as Sig | Col);
    return fed;
  }
}

/** A layer with what it needs resolved: for a material layer, the graph of the material laid over. */
export interface LayerWithGraph {
  layer: PaintLayer;
  /** `material` layers: the graph of the other material as it draws. */
  other: MaterialGraph | null;
}

const sameValue = (a: Sig | Col | undefined, b: Sig | Col | undefined): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The part's material graph with the layers laid over it, in order. Layers with nothing to show are skipped. */
export function paintedGraph(base: MaterialGraph, layers: readonly LayerWithGraph[]): MaterialGraph {
  const b = new Builder(base);
  const out = outputNode({ version: GRAPH_VERSION, nodes: b.nodes, links: b.links });
  if (!out) return base;
  const defaults = new Map(OUTPUT_INPUTS.map((s) => [s.key, s.default as number | Vec3]));
  const types = new Map(OUTPUT_INPUTS.map((s) => [s.key, s.type]));
  const touched = new Set<string>();
  const cur = new Map<string, Sig | Col>();
  const read = (key: string): Sig | Col => {
    if (!cur.has(key)) cur.set(key, b.source(out, key, defaults.get(key) as Sig | Col));
    return cur.get(key)!;
  };
  for (const { layer, other } of layers) {
    if (!layer.visible || layer.opacity <= 0 || Object.keys(layer.tiles).length === 0) continue;
    // The mask: the layer's image through the second UV set, times its opacity.
    const map = b.add('MAPPING', { projection: 'UV', uvSet: '1' });
    const img = b.add('IMAGE', { image: maskImage(layer), colorSpace: 'LINEAR', wrap: 'CLAMP' }, { vector: { node: map, output: 'vector' } });
    const alpha: Ref = { node: img, output: 'alpha' };
    const mask: Sig = layer.opacity < 1 ? b.math('MULTIPLY', alpha, layer.opacity) : alpha;
    const by = (k: number): Sig => (k === 1 ? mask : b.math('MULTIPLY', mask, k));
    const set = (key: string, v: Sig | Col): void => {
      cur.set(key, v);
      touched.add(key);
    };
    if (layer.kind === 'effect') {
      const e = paintEffect(layer.effect ?? '');
      if (!e) continue;
      const colour: Vec3 = layer.color ?? [e.color[0], e.color[1], e.color[2]];
      set('baseColor', b.mix(by(e.colorBy), read('baseColor') as Col, colour, e.blend));
      set('roughness', b.lerp(read('roughness') as Sig, layer.roughness ?? e.roughness, by(e.roughnessBy)));
      const metal = read('metallic') as Sig;
      if (isRef(metal) || metal > 0) set('metallic', b.lerp(metal, e.metal, mask));
      if (e.coat > 0) {
        set('coat', b.lerp(read('coat') as Sig, e.coat, mask));
        set('coatRoughness', b.lerp(read('coatRoughness') as Sig, 0.02, mask));
      } else {
        // A covering layer hides the clear coat under it, as the wear's dust and dirt do.
        const coat = read('coat') as Sig;
        if (isRef(coat) || coat > 0) set('coat', b.lerp(coat, 0, by(e.colorBy)));
      }
      const tr = read('transmission') as Sig;
      if (e.blend === 'MIX' && (isRef(tr) || tr > 0)) set('transmission', b.lerp(tr, 0, by(e.colorBy)));
      const relief = e.reliefMm * layer.relief;
      if (relief > 0) set('bump', b.math('MULTIPLY_ADD', mask, relief, read('bump') as Sig));
    } else if (other) {
      const fed = b.absorb(other);
      for (const spec of OUTPUT_INPUTS) {
        if (spec.type !== 'float' && spec.type !== 'color') continue;
        const there = fed.has(spec.key) ? fed.get(spec.key)! : (defaults.get(spec.key) as Sig | Col);
        const here = read(spec.key);
        if (sameValue(here, there)) continue;
        if (types.get(spec.key) === 'color') set(spec.key, b.mix(mask, here as Col, there as Col));
        else set(spec.key, b.lerp(here as Sig, there as Sig, mask));
      }
    }
  }
  for (const key of touched) {
    const v = cur.get(key)!;
    if (key === 'roughness' && isRef(v)) b.drive(out, key, b.math('MINIMUM', v, 1, undefined, true));
    else b.drive(out, key, v);
  }
  return { version: GRAPH_VERSION, nodes: b.nodes, links: b.links };
}

// --- A state as it is drawn ----------------------------------------------------------------------------------------

/** The id of the copy of material `base` that part `part` draws with. */
export const paintedMaterialId = (base: string, part: string): string => `${base}~p${part}`;

interface Made {
  layers: readonly PaintLayer[];
  others: readonly (MaterialInstance | undefined)[];
  result: MaterialInstance;
}
const made = new WeakMap<MaterialInstance, Map<string, Made>>();

/** The material part `part` draws `base` as with `layers`, made once while neither changes (the store replaces what it edits). */
function paintedMaterial(state: ProjectState, base: MaterialInstance, part: string, layers: readonly PaintLayer[]): MaterialInstance {
  const others = layers.map((l) => (l.kind === 'material' && l.material ? state.materials[l.material] : undefined));
  let per = made.get(base);
  if (!per) made.set(base, (per = new Map()));
  const hit = per.get(part);
  if (hit && hit.layers === layers && hit.others.length === others.length && hit.others.every((o, i) => o === others[i])) return hit.result;
  const root = drawnGraph(base, wearVariant(base, part)) ?? minimalGraph(base);
  const withGraphs: LayerWithGraph[] = layers.map((layer, i) => {
    const o = others[i];
    return { layer, other: o ? (drawnGraph(o, wearVariant(o, part)) ?? o.graph ?? minimalGraph(o)) : null };
  });
  const graph = paintedGraph(root, withGraphs);
  const result: MaterialInstance = { ...base, id: paintedMaterialId(base.id, part), graph, wear: { ...base.wear, amount: 0 } };
  per.set(part, { layers, others, result });
  return result;
}

/** Layers that draw something: visible, with opacity, with paint (an effect that exists, a material that exists). */
export function drawingLayers(state: Pick<ProjectState, 'materials'>, layers: readonly PaintLayer[]): PaintLayer[] {
  return layers.filter((l) => l.visible && l.opacity > 0 && Object.keys(l.tiles).length > 0 && (l.kind === 'effect' ? !!paintEffect(l.effect ?? '') : !!(l.material && state.materials[l.material])));
}

const states = new WeakMap<object, WeakMap<object, WeakMap<object, WeakMap<object, ProjectState>>>>();

/**
 * The state as the engine and the preview draw it: every part with paint has a copy of its material(s) with the paint laid
 * over, and refers to it. The same object for a state without paint; for one with, the same result while its paint,
 * materials, nodes and scene are the same objects.
 */
export function paintedState(state: ProjectState): ProjectState {
  const paint = state.paint;
  if (!paint) return state;
  const parts = Object.keys(paint).filter((id) => state.scene.nodes[id]?.kind === 'PART' && drawingLayers(state, paint[id].layers).length > 0);
  if (parts.length === 0) return state;
  const l1 = states.get(paint) ?? states.set(paint, new WeakMap()).get(paint)!;
  const l2 = l1.get(state.materials) ?? l1.set(state.materials, new WeakMap()).get(state.materials)!;
  const l3 = l2.get(state.scene.nodes) ?? l2.set(state.scene.nodes, new WeakMap()).get(state.scene.nodes)!;
  const hit = l3.get(state.scene);
  if (hit) {
    // The masks the cached copies read are images of a bounded cache: make sure they are still there.
    for (const id of parts) for (const l of drawingLayers(state, paint[id].layers)) maskImage(l);
    return hit;
  }
  const materials = { ...state.materials };
  const nodes = { ...state.scene.nodes };
  for (const id of parts) {
    const node = state.scene.nodes[id];
    const layers = paint[id].layers;
    const draw = layersFor(state, layers);
    const swap = (m: string): string => {
      const base = m ? state.materials[m] : undefined;
      if (!base) return m;
      const derived = paintedMaterial(state, base, id, draw);
      materials[derived.id] = derived;
      return derived.id;
    };
    const next = { ...node };
    if (node.material) next.material = swap(node.material);
    if (node.faceMaterials?.length) next.faceMaterials = node.faceMaterials.map((f) => ({ ...f, material: swap(f.material) ?? f.material }));
    nodes[id] = next;
  }
  const result: ProjectState = { ...state, materials, scene: { ...state.scene, nodes } };
  l3.set(state.scene, result);
  return result;
}

/** The drawing layers of a part, the same array while they are the same objects (the cache of `paintedMaterial` reads it). */
const drawn = new WeakMap<readonly PaintLayer[], { layers: PaintLayer[]; count: number }>();
function layersFor(state: ProjectState, layers: readonly PaintLayer[]): PaintLayer[] {
  const list = drawingLayers(state, layers);
  const hit = drawn.get(layers);
  if (hit && hit.layers.length === list.length && hit.layers.every((l, i) => l === list[i])) return hit.layers;
  drawn.set(layers, { layers: list, count: list.length });
  return list;
}
