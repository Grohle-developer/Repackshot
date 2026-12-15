// The brush's paint in the Fast preview (phase E7c, the brush fixes): each painted layer of a part is a transparent copy of the
// part's geometry lying on it, lit as the part is, whose alpha is the layer's mask. The mask is a texture on the part's second
// UV set that a stroke writes into tile by tile (a few rows of the texture re-uploaded: `texSubImage2D`), so what the brush
// lays down shows in the frame it is laid, and nothing is rebuilt: no material graph, no bake, no image sent to a worker.
//
// This is an approximation of what the engine draws (core/paint-graph.ts lays the same layers over the material as nodes,
// which Full, the renders, the GPU and the AR export read): the effect's colour, roughness, metal and clear coat over the
// part, without the relief and without the part's own textures under it; a layer of another material shows that material's
// parameters, not its graph. The meter says so (`status.paintApprox`).

import * as THREE from 'three';
import { paintEffect } from '../data/paint-effects';
import { getTile, TILE, tilesPerRow, type PaintLayer } from '../core/paint';
import type { MaterialInstance } from '../core/materials';
import type { NodeId } from '../core/scene';
import type { ProjectState } from '../core/store';
import { applyMaterial } from './materials';

interface Overlay {
  part: NodeId;
  layer: string;
  size: number;
  /** RGBA, rows from the top; only the green channel (what an alpha map reads) is the mask. */
  data: Uint8Array;
  texture: THREE.DataTexture;
  material: THREE.MeshPhysicalMaterial;
  mesh: THREE.Mesh;
  /** The content id of each tile as the texture holds it ('live': written by a stroke not yet committed). */
  tiles: Map<number, string>;
  /** What the material was last set up for. */
  look: string;
}

/** Counters for tests and the bench: how much work the overlays did. */
export interface OverlayStats {
  created: number;
  restyled: number;
  uploads: number;
  rowsUploaded: number;
}

/** Whether the layer draws anything at all (an effect that exists, a material that exists). */
function resolves(state: Pick<ProjectState, 'materials'>, l: PaintLayer): boolean {
  return l.kind === 'effect' ? !!paintEffect(l.effect ?? '') : !!(l.material && state.materials[l.material]);
}

/** What a layer is drawn as: a colour, an alpha scale and the response of the lit surface. */
export interface OverlayLook {
  color: [number, number, number];
  /** The most the layer covers where fully painted, 0..1 (times the layer's opacity). */
  cover: number;
  roughness: number;
  metalness: number;
  clearcoat: number;
}

/** The look of an effect layer in the preview. A darkening effect (wet) is a black film of the alpha that darkens as much. */
export function effectLook(l: PaintLayer): OverlayLook | null {
  const e = paintEffect(l.effect ?? '');
  if (!e) return null;
  const roughness = l.roughness ?? e.roughness;
  if (e.blend === 'MULTIPLY') {
    const mean = (e.color[0] + e.color[1] + e.color[2]) / 3;
    return { color: [0, 0, 0], cover: (1 - mean) * e.colorBy, roughness, metalness: e.metal, clearcoat: e.coat };
  }
  return { color: l.color ?? [e.color[0], e.color[1], e.color[2]], cover: e.colorBy, roughness, metalness: e.metal, clearcoat: e.coat };
}

export class PaintOverlays {
  private readonly overlays = new Map<string, Overlay>();
  readonly stats: OverlayStats = { created: 0, restyled: 0, uploads: 0, rowsUploaded: 0 };
  private last: { paint: ProjectState['paint']; materials: ProjectState['materials']; nodes: ProjectState['scene']['nodes']; sizeMm: number } | null = null;
  private state: ProjectState | null = null;

  constructor(
    /** What the preview does to each material it makes: the section's clipping and sides. */
    private readonly finish: (m: THREE.MeshPhysicalMaterial) => void = () => undefined,
    private readonly dirty: () => void = () => undefined,
  ) {}

  /** The materials the overlays draw with (the section plane is applied to them too). */
  materials(): THREE.MeshPhysicalMaterial[] {
    return [...this.overlays.values()].map((o) => o.material);
  }

  /** The overlay meshes (tests). */
  meshes(): THREE.Mesh[] {
    return [...this.overlays.values()].map((o) => o.mesh);
  }

  private key = (part: string, layer: string) => `${part}/${layer}`;

  /** Brings the overlays to what the state says: layers added, changed, hidden or gone, and the tiles of each mask. */
  sync(state: ProjectState, objects: ReadonlyMap<NodeId, THREE.Object3D>, force = false): void {
    this.state = state;
    const l = this.last;
    const same = l && !force && l.paint === state.paint && l.materials === state.materials && l.nodes === state.scene.nodes && l.sizeMm === state.scene.partSizeMm;
    if (same) return;
    this.last = { paint: state.paint, materials: state.materials, nodes: state.scene.nodes, sizeMm: state.scene.partSizeMm };
    const seen = new Set<string>();
    for (const [part, paint] of Object.entries(state.paint ?? {})) {
      const obj = objects.get(part);
      if (!(obj instanceof THREE.Mesh) || state.scene.nodes[part]?.kind !== 'PART') continue;
      paint.layers.forEach((layer, index) => {
        const k = this.key(part, layer.id);
        let o = this.overlays.get(k);
        const draws = resolves(state, layer);
        if (!o) {
          // Nothing is made for a layer with no paint yet (a stroke makes it, `live`).
          if (!draws || Object.keys(layer.tiles).length === 0) return;
          o = this.create(part, layer);
        }
        seen.add(k);
        this.restyle(o, state, layer, draws);
        this.upload(o, layer.tiles);
        if (o.mesh.parent !== obj) obj.add(o.mesh);
        if (o.mesh.geometry !== obj.geometry) o.mesh.geometry = obj.geometry;
        o.mesh.receiveShadow = obj.receiveShadow;
        o.mesh.renderOrder = index + 1;
      });
    }
    for (const [k, o] of this.overlays) {
      if (!seen.has(k)) this.drop(k, o);
    }
    this.dirty();
  }

  private create(part: NodeId, layer: PaintLayer): Overlay {
    const size = layer.size;
    const data = new Uint8Array(size * size * 4);
    const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.colorSpace = THREE.NoColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
    // The preview's second UV set, the one the masks are painted in.
    texture.channel = 1;
    // Row 0 of the data is the top of the mask (v = 1, as an image's): the texture is read upside down.
    texture.flipY = false;
    texture.repeat.set(1, -1);
    texture.offset.set(0, 1);
    // The first upload allocates the texture (zeros) and sends one row; the tiles that follow send their own rows.
    texture.addUpdateRange(0, 4);
    texture.needsUpdate = true;
    const material = new THREE.MeshPhysicalMaterial({ side: THREE.FrontSide, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    material.alphaMap = texture;
    this.finish(material);
    const mesh = new THREE.Mesh(undefined, material);
    mesh.castShadow = false;
    // Never picked, never a part: a click goes through to the part under it.
    mesh.raycast = () => undefined;
    mesh.userData.paintOverlay = true;
    mesh.frustumCulled = false;
    this.stats.created++;
    const o: Overlay = { part, layer: layer.id, size, data, texture, material, mesh, tiles: new Map(), look: '' };
    this.overlays.set(this.key(part, layer.id), o);
    return o;
  }

  private restyle(o: Overlay, state: ProjectState, layer: PaintLayer, draws: boolean): void {
    const other = layer.kind === 'material' && layer.material ? state.materials[layer.material] : undefined;
    const look = `${layer.kind}|${layer.effect}|${layer.opacity}|${layer.visible}|${draws}|${layer.color?.join(',') ?? ''}|${layer.roughness ?? ''}|${state.scene.partSizeMm}`;
    const o2 = o as Overlay & { other?: MaterialInstance | undefined };
    if (look === o.look && o2.other === other) return;
    o.look = look;
    o2.other = other;
    this.stats.restyled++;
    const m = o.material;
    o.mesh.visible = layer.visible && layer.opacity > 0 && draws;
    if (!draws) return;
    if (layer.kind === 'effect') {
      const e = effectLook(layer)!;
      m.color.setRGB(e.color[0], e.color[1], e.color[2], THREE.LinearSRGBColorSpace);
      m.roughness = e.roughness;
      m.metalness = e.metalness;
      m.clearcoat = e.clearcoat;
      m.clearcoatRoughness = 0.03;
      m.opacity = Math.min(1, layer.opacity * e.cover);
    } else if (other) {
      // Another material: its own parameters (its graph and image maps are the render's).
      applyMaterial(m, other, state.scene.partSizeMm);
      m.transmission = 0;
      m.opacity = layer.opacity;
    }
    m.transparent = true;
    m.depthWrite = false;
    m.alphaMap = o.texture;
    m.needsUpdate = true;
  }

  /** Writes the tiles of `want` that the texture does not hold; the rows they span are what is uploaded. */
  private upload(o: Overlay, want: Readonly<Record<string, string>>): void {
    const per = tilesPerRow(o.size);
    const rows = new Set<number>();
    const put = (k: number, id: string | null, bytes: Uint8Array | undefined) => {
      const x0 = (k % per) * TILE;
      const y0 = Math.floor(k / per) * TILE;
      for (let y = 0; y < TILE; y++) {
        let at = ((y0 + y) * o.size + x0) * 4 + 1;
        for (let x = 0; x < TILE; x++, at += 4) o.data[at] = bytes ? bytes[y * TILE + x] : 0;
      }
      if (id === null) o.tiles.delete(k);
      else o.tiles.set(k, id);
      for (let y = 0; y < TILE; y++) rows.add(y0 + y);
    };
    for (const [ks, id] of Object.entries(want)) {
      const k = Number(ks);
      if (o.tiles.get(k) !== id) put(k, id, getTile(id));
    }
    for (const k of [...o.tiles.keys()]) if (!(String(k) in want)) put(k, null, undefined);
    this.flushRows(o, [...rows].sort((a, b) => a - b));
  }

  /** Uploads the given rows (ascending). three sends a range as one row of pixels (a texSubImage2D of height 1): a range is a row. */
  private flushRows(o: Overlay, rows: readonly number[]): void {
    if (rows.length === 0) return;
    for (const y of rows) o.texture.addUpdateRange(y * o.size * 4, o.size * 4);
    o.texture.needsUpdate = true;
    this.stats.uploads++;
    this.stats.rowsUploaded += rows.length;
    this.dirty();
  }

  /**
   * A stroke in progress: its tiles (number and bytes, as `MaskEditor.takeLive` gives them) go straight to the texture, the
   * store knowing nothing of them until the stroke ends. A layer that has no paint yet gets its overlay here.
   */
  live(part: NodeId, layer: string, written: { tiles: Iterable<[number, Uint8Array]>; rows: readonly number[] }, objects: ReadonlyMap<NodeId, THREE.Object3D>): void {
    const state = this.state;
    const obj = objects.get(part);
    const pl = state?.paint?.[part]?.layers.find((x) => x.id === layer);
    if (!state || !pl || !(obj instanceof THREE.Mesh)) return;
    let o = this.overlays.get(this.key(part, layer));
    if (!o) {
      if (!resolves(state, pl)) return;
      o = this.create(part, pl);
      this.restyle(o, state, pl, true);
      obj.add(o.mesh);
      o.mesh.geometry = obj.geometry;
      o.mesh.renderOrder = (state.paint![part].layers.findIndex((x) => x.id === layer) ?? 0) + 1;
    }
    const per = tilesPerRow(o.size);
    // Only the rows the stroke wrote, of each tile that has them.
    const inTile = (y0: number) => written.rows.filter((y) => y >= y0 && y < y0 + TILE);
    for (const [k, bytes] of written.tiles) {
      const x0 = (k % per) * TILE;
      const y0 = Math.floor(k / per) * TILE;
      for (const y of inTile(y0)) {
        let at = (y * o.size + x0) * 4 + 1;
        for (let x = 0; x < TILE; x++, at += 4) o.data[at] = bytes[(y - y0) * TILE + x];
      }
      o.tiles.set(k, 'live');
    }
    this.flushRows(o, written.rows);
    // The commit that follows changes the state: sync again then, and the 'live' tiles are checked against the registry's.
    this.last = null;
  }

  private drop(k: string, o: Overlay): void {
    o.mesh.removeFromParent();
    o.texture.dispose();
    o.material.dispose();
    this.overlays.delete(k);
  }

  dispose(): void {
    for (const [k, o] of [...this.overlays]) this.drop(k, o);
  }
}

export { resolves as layerResolves };
