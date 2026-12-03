// Material spheres rendered in the browser (UI.md §6): a sphere with the
// material, 96 x 96, transparent background (so it sits on either theme),
// rendered with its own small renderer one per frame and cached in memory
// and in a `ThumbStore` the platform gives (io/platform.ts: localStorage in
// the web version, the launcher's cache folder on the desktop). A store that
// is missing, full or failing only means the sphere is rendered again.

import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import { DOME_FLOOR, DOME_HORIZON, DOME_ZENITH } from '../data/environment';
import type { MaterialInstance } from '../core/materials';
import { wearActive } from '../core/wear-graph';
import { applyMaterial } from './materials';
import { bakedSphere, flattenGraph, THUMB_BAKE, type BakeResult } from '../core/material-preview';
import type { GraphWorkers } from './graph-client';
import { previewParams } from './graph-preview';

const SIZE = 96;

/** Where rendered spheres are kept between sessions, by key (a data URL each). */
export interface ThumbStore {
  /** The cached sphere, or null; a promise where the store is not in this page (the desktop launcher). */
  get(key: string): string | null | Promise<string | null>;
  /** Keeps a sphere; never throws (a full store simply keeps nothing). */
  set(key: string, url: string): void;
}

function dome(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const enc = (v: number) => Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055));
  for (let y = 0; y < 128; y++) {
    const el = (0.5 - (y + 0.5) / 128) * Math.PI;
    const p = 0.5 + 0.5 * Math.sin(el);
    const g = p < 0.5 ? DOME_FLOOR + (DOME_HORIZON - DOME_FLOOR) * (p / 0.5) : DOME_HORIZON + (DOME_ZENITH - DOME_HORIZON) * ((p - 0.5) / 0.5);
    const v = enc(g);
    ctx.fillStyle = `rgb(${v}, ${v}, ${v})`;
    ctx.fillRect(0, y, 256, 1);
  }
  return c;
}

interface Job {
  key: string;
  mat: MaterialInstance;
  /** E7b: the maps of a worn material's sphere, with its program's absorption and thin walls. */
  worn: { result: BakeResult; absorptionMm: number; thinWalls: boolean } | null;
  resolve(url: string | null): void;
}

/**
 * A map of `THUMB_BAKE`² texels on the sphere of the thumbnails: rows from the bottom (three.js reads `v` up), and a
 * quarter of a turn on, from the cylindrical angle of the engine's projections to that of three.js's sphere.
 */
function sphereMap(px: Uint8ClampedArray, size: number, colour: boolean): THREE.DataTexture {
  const data = new Uint8Array(px.length);
  for (let row = 0; row < size; row++) data.set(px.subarray(row * size * 4, (row + 1) * size * 4), (size - 1 - row) * size * 4);
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.offset.set(0.25, 0);
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

export class ThumbnailRenderer {
  private renderer: THREE.WebGLRenderer | null = null;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(24, 1, 0.1, 100);
  private readonly material = new THREE.MeshPhysicalMaterial();
  private readonly memory = new Map<string, string>();
  private readonly pending = new Map<string, Promise<string | null>>();
  private readonly queue: Job[] = [];
  private scheduled = false;
  /** Store reads not answered yet (they count as pending: the sphere may still need rendering). */
  private lookups = 0;

  private workers: Pick<GraphWorkers, 'bake'> | null = null;
  /** Bakes of worn spheres not answered yet (they count as pending). */
  private baking = 0;

  constructor(private readonly store: ThumbStore | null = null) {}

  /** E7b: the workers that bake a worn material's sphere; without them a worn material shows clean. */
  setGraphWorkers(w: Pick<GraphWorkers, 'bake'> | null): void {
    this.workers = w;
  }

  /** E7b: the maps of a worn material's sphere; null when the workers fail. */
  private async worn(sphere: NonNullable<ReturnType<typeof bakedSphere>>, key: string): Promise<Job['worn']> {
    this.baking++;
    try {
      const result = await this.workers!.bake(sphere.program, sphere.plan, THUMB_BAKE, `thumb:${key}`);
      return result && { result, absorptionMm: sphere.program.absorptionMm, thinWalls: sphere.program.thinWalls };
    } catch {
      return null;
    } finally {
      this.baking--;
    }
  }

  private init(): THREE.WebGLRenderer | null {
    if (this.renderer) return this.renderer;
    try {
      RectAreaLightUniformsLib.init();
      const canvas = document.createElement('canvas');
      const r = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
      r.setPixelRatio(1);
      r.setSize(SIZE, SIZE, false);
      r.outputColorSpace = THREE.SRGBColorSpace;
      r.toneMapping = THREE.ACESFilmicToneMapping;
      r.toneMappingExposure = 1.1;
      const tex = new THREE.CanvasTexture(dome());
      tex.mapping = THREE.EquirectangularReflectionMapping;
      tex.colorSpace = THREE.SRGBColorSpace;
      const pmrem = new THREE.PMREMGenerator(r);
      this.scene.environment = pmrem.fromEquirectangular(tex).texture;
      this.scene.environmentIntensity = 0.9;
      pmrem.dispose();
      const key = new THREE.RectAreaLight(0xffffff, 6, 2.2, 2.2);
      key.position.set(-2.2, 2.4, 2.6);
      key.lookAt(0, 0, 0);
      const rim = new THREE.RectAreaLight(0xffffff, 4, 3, 0.6);
      rim.position.set(2.6, 1.2, -2.2);
      rim.lookAt(0, 0, 0);
      this.scene.add(key, rim, new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32), this.material));
      this.camera.position.set(0, 0.35, 4.9);
      this.camera.lookAt(0, 0, 0);
      this.renderer = r;
    } catch {
      this.renderer = null;
    }
    return this.renderer;
  }

  /** Spheres waiting to be rendered. */
  pendingCount(): number {
    return this.queue.length + this.lookups + this.baking;
  }

  /** Data URL of the material sphere; cached by `key`. Null when WebGL is unavailable. */
  get(mat: MaterialInstance, key: string): Promise<string | null> {
    const hit = this.memory.get(key);
    if (hit) return Promise.resolve(hit);
    const p = this.pending.get(key);
    if (p) return p;
    let stored: string | null | Promise<string | null> = null;
    try {
      stored = this.store?.get(key) ?? null;
    } catch {
      stored = null;
    }
    if (typeof stored === 'string') {
      this.memory.set(key, stored);
      return Promise.resolve(stored);
    }
    const render = () => {
      const put = (worn: Job['worn']) => {
        const job = new Promise<string | null>((resolve) => this.queue.push({ key, mat, worn, resolve }));
        this.schedule();
        return job;
      };
      const sphere = this.workers && wearActive(mat) ? bakedSphere(mat) : null;
      if (!sphere) return put(null);
      return this.worn(sphere, key).then((worn) => {
        if (worn) return put(worn);
        // Not a clean sphere under a worn one's key: asked again next time.
        this.pending.delete(key);
        return null;
      });
    };
    let promise: Promise<string | null>;
    if (stored === null) promise = render();
    else {
      this.lookups++;
      promise = stored
        .catch(() => null)
        .then((cached) => {
          this.lookups--;
          if (!cached) return render();
          this.memory.set(key, cached);
          this.pending.delete(key);
          return cached;
        });
    }
    this.pending.set(key, promise);
    return promise;
  }

  /** E7b: the sphere's material as the maps and the means of a worn material; the maps, to be taken off again. */
  private dress(mat: MaterialInstance, worn: NonNullable<Job['worn']>): THREE.Texture[] {
    const { result } = worn;
    const { color, roughness, metal, normal } = result.maps;
    const mapped = new Set<string>();
    if (color) mapped.add('baseColor');
    if (roughness) mapped.add('roughness');
    if (metal) mapped.add('metallic');
    applyMaterial(this.material, { ...mat, ...previewParams(result.values, mapped, worn.absorptionMm, worn.thinWalls) }, 100);
    const m = this.material;
    if (color) m.map = sphereMap(color, result.size, true);
    if (roughness) m.roughnessMap = sphereMap(roughness, result.size, false);
    if (metal) m.metalnessMap = sphereMap(metal, result.size, false);
    if (normal) m.normalMap = sphereMap(normal, result.size, false);
    m.needsUpdate = true;
    return [m.map, m.roughnessMap, m.metalnessMap, m.normalMap].filter((t): t is THREE.Texture => t !== null);
  }

  private undress(maps: readonly THREE.Texture[]): void {
    const m = this.material;
    m.map = m.roughnessMap = m.metalnessMap = m.normalMap = null;
    m.needsUpdate = true;
    for (const t of maps) t.dispose();
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame(() => {
      this.scheduled = false;
      const r = this.init();
      const started = performance.now();
      // A few spheres per frame, without stalling the interface.
      while (this.queue.length > 0 && performance.now() - started < 12) {
        const job = this.queue.shift()!;
        let url: string | null = null;
        if (r) {
          // M3a: a material of nodes as the means of its outputs (the editor draws the graph itself).
          if (!job.worn) applyMaterial(this.material, job.mat.graph ? { ...job.mat, ...flattenGraph(job.mat.graph) } : job.mat, 100);
          const maps = job.worn ? this.dress(job.mat, job.worn) : [];
          if (job.mat.family === 'EMISSIVE') this.material.emissiveIntensity = Math.min(this.material.emissiveIntensity, 2.5);
          r.setClearColor(0x000000, 0);
          r.render(this.scene, this.camera);
          url = r.domElement.toDataURL('image/png');
          if (maps.length > 0) this.undress(maps);
          this.memory.set(job.key, url);
          try {
            this.store?.set(job.key, url);
          } catch {
            // Not kept: rendered again next time.
          }
        }
        this.pending.delete(job.key);
        job.resolve(url);
      }
      if (this.queue.length > 0) this.schedule();
    });
  }
}
