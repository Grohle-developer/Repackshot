// Phase E5b-2, what was left: the floor's reflection in Fast mode and the render region.
//
//   region maths      pixel bounds, clamping, the minimum, the aspect, the fractions back
//   tile plan         the tiles of the full plan that touch the region, with their indexes
//   sensor window     the same millimetres per pixel as the frame, the shift to the region's centre
//   output            the region alone (CROP) or the frame with the rest empty (FRAME), for the image, its sums and its passes
//   store and undo    one drag, one undo entry; a project of before opens without a region; an animation job ignores it
//   viewport          the region's pixels in a viewport's image; the handles' arithmetic
//   the floor         which floor reflects (a set's glossy or mirror one), how blurred, how much, the mirror camera's matrix
//   strings           every new string in both languages

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { floorReflection, f0Of, mirrorScale, reflectionBlur, REFLECTION_MAX_ROUGHNESS } from '../src/core/floor-reflection';
import { DEFAULT_REGION, frameInRegion, fractionsOf, MIN_REGION_FRACTION, MIN_REGION_PX, normaliseRegion, placePlane, cropPlane, regionActive, regionAspect, regionInImage, regionPixels, regionTiles, windowSensor, type RenderRegion } from '../src/core/region';
import { defaultRenderSettings, expandJobs, migrateRender, patchSettings, settingsOf } from '../src/core/render';
import { createStore, createInitialState, reduce } from '../src/core/store';
import { cameraToRsb, projectScene, windowSupported, withWindow } from '../src/io/rsb';
import { activeCamera } from '../src/core/camera';
import { obliqueNear, mirrorTextureMatrix, reflectCamera } from '../src/render/floor-mirror';
import { cropPixels, placePixels, regionOutput } from '../src/render/region-image';
import type { RenderedPixels } from '../src/render/pathtracer';
import { tileGrid } from '../src/render/tiles';
import { STRINGS } from '../src/ui/strings';
import { movedRegion, resizedRegion } from '../src/ui/panels/viewport-region';
import { exampleState } from './helpers';

const region = (patch: Partial<RenderRegion> = {}): RenderRegion => ({ ...DEFAULT_REGION, on: true, ...patch });

describe('the region maths', () => {
  it('gives the pixels of the rectangle, rounded to the nearest pixel', () => {
    expect(regionPixels({ x0: 0.25, y0: 0.25, x1: 0.75, y1: 0.75 }, 1920, 1080)).toEqual({ x: 480, y: 270, w: 960, h: 540 });
    expect(regionPixels({ x0: 0.1, y0: 0.2, x1: 0.3, y1: 0.4 }, 101, 99)).toEqual({ x: 10, y: 20, w: 20, h: 20 });
  });

  it('keeps the region inside the frame, whatever it is given', () => {
    const p = regionPixels({ x0: -0.5, y0: 0.5, x1: 3, y1: 9 }, 640, 360);
    expect(p).toEqual({ x: 0, y: 180, w: 640, h: 180 });
    // The corners the other way round are the same rectangle.
    expect(regionPixels({ x0: 0.8, y0: 0.9, x1: 0.2, y1: 0.1 }, 100, 100)).toEqual(regionPixels({ x0: 0.2, y0: 0.1, x1: 0.8, y1: 0.9 }, 100, 100));
  });

  it('never collapses: at least the minimum side, moved inside the frame rather than cut', () => {
    const tiny = regionPixels({ x0: 0.5, y0: 0.5, x1: 0.5, y1: 0.5 }, 1000, 1000);
    expect(tiny.w).toBe(MIN_REGION_PX);
    expect(tiny.h).toBe(MIN_REGION_PX);
    const corner = regionPixels({ x0: 1, y0: 1, x1: 1, y1: 1 }, 1000, 800);
    expect(corner).toEqual({ x: 1000 - MIN_REGION_PX, y: 800 - MIN_REGION_PX, w: MIN_REGION_PX, h: MIN_REGION_PX });
    // A frame smaller than the minimum is the region.
    expect(regionPixels({ x0: 0.2, y0: 0.2, x1: 0.4, y1: 0.4 }, 8, 8)).toEqual({ x: 0, y: 0, w: 8, h: 8 });
  });

  it('says the region’s aspect from its pixels, and gives the fractions of a rectangle back', () => {
    expect(regionAspect({ x0: 0, y0: 0, x1: 0.5, y1: 0.5 }, 1920, 1080)).toBeCloseTo(16 / 9, 5);
    const r = { x: 480, y: 270, w: 960, h: 540 };
    expect(fractionsOf(r, 1920, 1080)).toEqual({ x0: 0.25, y0: 0.25, x1: 0.75, y1: 0.75 });
    expect(regionPixels(fractionsOf(r, 1920, 1080), 1920, 1080)).toEqual(r);
  });

  it('normalises anything: clamps, orders, keeps a minimum side, and falls back to the base', () => {
    expect(normaliseRegion('x')).toBe(DEFAULT_REGION);
    const n = normaliseRegion({ on: true, x0: 0.9, y0: -1, x1: 0.1, y1: 5, output: 'FRAME', viewport: true });
    expect(n).toMatchObject({ on: true, x0: 0.1, y0: 0, x1: 0.9, y1: 1, output: 'FRAME', viewport: true });
    const thin = normaliseRegion({ x0: 0.5, x1: 0.5 });
    expect(thin.x1 - thin.x0).toBeCloseTo(MIN_REGION_FRACTION, 9);
    const edge = normaliseRegion({ x0: 1, x1: 1 });
    expect(edge.x1).toBe(1);
    expect(edge.x1 - edge.x0).toBeCloseTo(MIN_REGION_FRACTION, 9);
    expect(normaliseRegion({ output: 'nope', on: 'yes' }).output).toBe('CROP');
    expect(normaliseRegion({ x0: NaN }).x0).toBe(DEFAULT_REGION.x0);
  });

  it('is a region only when it is on and is not the whole frame', () => {
    expect(regionActive(DEFAULT_REGION as RenderRegion)).toBe(false);
    expect(regionActive(region())).toBe(true);
    expect(regionActive(region({ x0: 0, y0: 0, x1: 1, y1: 1 }))).toBe(false);
    expect(regionActive(undefined)).toBe(false);
  });
});

describe('the tile plan restricted to the region', () => {
  const tiles = tileGrid(200, 100);

  it('keeps the tiles that touch the rectangle, in order, with the indexes the full plan gave them', () => {
    const r = { x: 40, y: 10, w: 30, h: 30 };
    const only = regionTiles(tiles, r);
    // Tiles are 32 wide: columns 1 and 2 (x 32..95), rows 0 and 1 (y 0..63).
    expect(only.map((t) => [t.x, t.y])).toEqual([[32, 0], [64, 0], [32, 32], [64, 32]]);
    for (const t of only) expect(tiles[t.index]).toBe(t);
  });

  it('is every tile for the whole frame, and a pixel on a tile’s edge brings that tile in', () => {
    expect(regionTiles(tiles, { x: 0, y: 0, w: 200, h: 100 })).toHaveLength(tiles.length);
    expect(regionTiles(tiles, { x: 32, y: 0, w: 1, h: 1 }).map((t) => t.x)).toEqual([32]);
    expect(regionTiles(tiles, { x: 31, y: 0, w: 2, h: 1 }).map((t) => t.x)).toEqual([0, 32]);
  });

  it('covers every pixel of the region and renders a fraction of the plan', () => {
    const r = regionPixels({ x0: 0.1, y0: 0.1, x1: 0.35, y1: 0.5 }, 200, 100);
    const only = regionTiles(tiles, r);
    expect(only.length).toBeLessThan(tiles.length / 2);
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) expect(only.some((t) => x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h)).toBe(true);
  });

  it('puts the region in a viewport image whose frame is inset', () => {
    // A 1000 × 600 image with the frame at (50, 30), 900 × 540: the region's half is the frame's middle.
    const r = regionInImage({ x0: 0.25, y0: 0.25, x1: 0.75, y1: 0.75 }, { x: 50, y: 30, width: 900, height: 540 }, 1000, 600);
    expect(r).toEqual({ x: 275, y: 165, w: 450, h: 270 });
    // Kept inside the image.
    expect(regionInImage({ x0: 0, y0: 0, x1: 1, y1: 1 }, { x: -20, y: -20, width: 2000, height: 1000 }, 100, 60)).toEqual({ x: 0, y: 0, w: 100, h: 60 });
  });
});

describe('the window of the sensor', () => {
  it('has the frame’s millimetres per pixel and shifts to the region’s centre (x right, y up)', () => {
    const w = windowSensor({ x: 100, y: 50, w: 400, h: 200 }, 800, 400, 36);
    const mm = 36 / 800;
    expect(w.sensorMm).toBeCloseTo(400 * mm, 9);
    expect(w.shiftXMm).toBeCloseTo((300 - 400) * mm, 9);
    // The region sits above the frame's centre: the sensor shifts up, positive.
    expect(w.shiftYMm).toBeCloseTo(-(150 - 200) * mm, 9);
  });

  it('is no window for the whole frame', () => {
    const w = windowSensor({ x: 0, y: 0, w: 640, h: 360 }, 640, 360, 36);
    expect(w).toEqual({ sensorMm: 36, shiftXMm: 0, shiftYMm: -0 });
  });

  it('is written into the engine’s camera as a sensor and a lens shift, the camera’s own shift kept', () => {
    const state = exampleState();
    const cam = activeCamera(state);
    const rect = { x: 120, y: 40, w: 300, h: 200 };
    const full = cameraToRsb(cam, cam.aspect.w, cam.aspect.h, 640, 360);
    const win = withWindow(cameraToRsb(cam, cam.aspect.w, cam.aspect.h, rect.w, rect.h), { ...rect, frameW: 640, frameH: 360 }, cam.aspect.w, cam.aspect.h);
    expect(win.sensorMm).toBeCloseTo((36 / 640) * 300, 9);
    expect(win.lens).toBeDefined();
    expect(win.lens!.shiftXMm).toBeCloseTo((120 + 150 - 320) * (36 / 640), 9);
    expect(win.lens!.shiftYMm).toBeCloseTo(-(40 + 100 - 180) * (36 / 640), 9);
    // The rest of the camera is the frame’s.
    expect(win.position).toEqual(full.position);
    expect(win.focalMm).toBe(full.focalMm);
    expect(withWindow(full, undefined, 16, 9)).toBe(full);
    const shifted = withWindow({ ...full, lens: { ...win.lens!, shiftXMm: 1, shiftYMm: 2 } }, { ...rect, frameW: 640, frameH: 360 }, 16, 9);
    expect(shifted.lens!.shiftXMm).toBeCloseTo(1 + (120 + 150 - 320) * (36 / 640), 9);
  });

  it('reaches the scene the engine reads, and only for a camera that can be cut down', () => {
    const state = exampleState();
    const rect = { x: 100, y: 60, w: 320, h: 180 };
    const { scene } = projectScene(state, { width: rect.w, height: rect.h, maxSamples: 1, maxSeconds: 0, window: { ...rect, frameW: 1280, frameH: 720 } });
    expect(scene.camera.sensorMm).toBeCloseTo((36 / 1280) * 320, 9);
    expect(scene.camera.lens).toBeDefined();
    expect(scene.render.width).toBe(320);
    expect(windowSupported(state, {})).toBe(true);
    const ortho = reduce(state, { type: 'camera/set', id: state.camera.active, patch: { projection: 'ORTHOGRAPHIC' } });
    expect(windowSupported(ortho, {})).toBe(false);
  });
});

describe('the output of a region', () => {
  const W = 24;
  const H = 16;
  const rect = { x: 4, y: 3, w: 8, h: 6 };
  /** A render of `w × h`: every pixel's value is its own number, so a misplaced one shows. */
  const render = (w: number, h: number, base = 1): RenderedPixels => {
    const sum = new Float32Array(w * h * 4);
    const data = new Uint8ClampedArray(w * h * 4);
    for (let p = 0; p < w * h; p++) for (let c = 0; c < 4; c++) (sum[p * 4 + c] = base + p + c / 10), (data[p * 4 + c] = 10 + (p % 200));
    const depth = Float32Array.from({ length: w * h }, (_, p) => 100 + p);
    const normal = Float32Array.from({ length: w * h * 3 }, (_, i) => i + 1);
    const partId = Uint32Array.from({ length: w * h }, (_, p) => p + 1);
    return { width: w, height: h, data, sum, samples: 4, seconds: 1, exposureEv: 0, tonemap: 0, passes: { width: w, height: h, depth, normal, partId }, noisy: { data: data.slice(), sum: sum.slice() } };
  };

  it('cuts a full render down to the region (CROP of a frame the engine traced whole)', () => {
    const full = render(W, H);
    const crop = cropPixels(full, rect);
    expect([crop.width, crop.height]).toEqual([8, 6]);
    for (let y = 0; y < rect.h; y++) for (let x = 0; x < rect.w; x++) {
      const from = (rect.y + y) * W + rect.x + x;
      const to = y * rect.w + x;
      expect(crop.sum![to * 4]).toBe(full.sum![from * 4]);
      expect(crop.data[to * 4 + 3]).toBe(full.data[from * 4 + 3]);
      expect(crop.passes!.depth![to]).toBe(full.passes!.depth![from]);
      expect(crop.passes!.partId![to]).toBe(full.passes!.partId![from]);
      expect(crop.passes!.normal![to * 3 + 2]).toBe(full.passes!.normal![from * 3 + 2]);
    }
    expect(crop.passes!.width).toBe(8);
    expect(crop.noisy!.sum!.length).toBe(8 * 6 * 4);
  });

  it('(a) puts the region in a frame of its own size with the rest empty: the same pixel grid as a full render', () => {
    const win = render(rect.w, rect.h);
    const placed = placePixels(win, rect, W, H);
    expect([placed.width, placed.height]).toEqual([W, H]);
    let outside = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const inside = x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;
      const p = y * W + x;
      if (inside) {
        const q = (y - rect.y) * rect.w + (x - rect.x);
        expect(placed.sum![p * 4 + 1]).toBe(win.sum![q * 4 + 1]);
        expect(placed.data[p * 4]).toBe(win.data[q * 4]);
        expect(placed.passes!.depth![p]).toBe(win.passes!.depth![q]);
      } else {
        outside += placed.sum![p * 4] + placed.sum![p * 4 + 3] + placed.data[p * 4 + 3] + placed.passes!.depth![p] + placed.passes!.partId![p] + placed.noisy!.sum![p * 4];
      }
    }
    // Transparent, no coverage, no depth, no part, outside the region.
    expect(outside).toBe(0);
  });

  it('(b) is the render itself when the engine traced the window, and cut from the whole frame when it did not', () => {
    const win = render(rect.w, rect.h);
    expect(regionOutput(win, rect, W, H, 'CROP')).toBe(win);
    const full = render(W, H);
    const fromFull = regionOutput(full, rect, W, H, 'CROP');
    expect([fromFull.width, fromFull.height]).toEqual([rect.w, rect.h]);
    // FRAME from a whole-frame render is the full render with the outside emptied.
    const framed = regionOutput(full, rect, W, H, 'FRAME');
    expect([framed.width, framed.height]).toEqual([W, H]);
    expect(framed.sum![(rect.y * W + rect.x) * 4]).toBe(full.sum![(rect.y * W + rect.x) * 4]);
    expect(framed.sum![0]).toBe(0);
  });

  it('round-trips a plane: place then crop gives the plane back', () => {
    const plane = Float32Array.from({ length: rect.w * rect.h * 3 }, (_, i) => i + 1);
    expect(cropPlane(placePlane(plane, rect, W, H), W, H, rect)).toEqual(plane);
  });

  it('gives the adjustments the frame the region lies in (the vignette is the frame’s, not the region’s)', () => {
    expect(frameInRegion(rect, W, H)).toEqual({ x: -4, y: -3, width: W, height: H });
  });
});

describe('the region in the project: store, undo, files and jobs', () => {
  it('is off in a new project and in the settings object of a project of before', () => {
    expect(createInitialState().render.region.on).toBe(false);
    expect(defaultRenderSettings().region).toEqual(DEFAULT_REGION);
    const old = JSON.parse(JSON.stringify(createInitialState().render)) as Record<string, unknown>;
    delete old.region;
    expect(migrateRender(old).region).toEqual(DEFAULT_REGION);
    expect(settingsOf({ ...defaultRenderSettings(), region: undefined } as unknown as ReturnType<typeof defaultRenderSettings>).region).toEqual(DEFAULT_REGION);
  });

  it('is changed through the store, clamped, and undone as one step per drag', () => {
    const store = createStore(exampleState());
    const on = store.get().render.region.on;
    expect(on).toBe(false);
    // A drag: many patches with one gesture is one undo entry.
    for (const x1 of [0.5, 0.6, 0.7, 2]) store.dispatch({ type: 'render/set', patch: { region: { ...store.get().render.region, on: true, x0: 0.1, y0: 0.1, x1, y1: 0.8 } }, gesture: 'g-region', label: { en: 'Render region', es: 'Región de render' } });
    const r = store.get().render.region;
    expect(r).toMatchObject({ on: true, x0: 0.1, y0: 0.1, x1: 1, y1: 0.8 });
    store.undo();
    expect(store.get().render.region).toEqual(DEFAULT_REGION);
    store.redo();
    expect(store.get().render.region.x1).toBe(1);
  });

  it('survives the settings merge and a saved file’s migration', () => {
    const r = region({ x0: 0.2, y0: 0.3, x1: 0.6, y1: 0.9, output: 'FRAME', viewport: true });
    const next = patchSettings(defaultRenderSettings(), { region: r });
    expect(next.region).toEqual(r);
    const saved = JSON.parse(JSON.stringify({ ...createInitialState().render, region: r }));
    expect(migrateRender(saved).region).toEqual(r);
    // A broken one is repaired, not trusted.
    expect(migrateRender({ ...saved, region: { on: true, x0: 5, y0: -2, x1: 0, y1: 0.0001, output: 7 } }).region).toMatchObject({ on: true, x0: 0, x1: 1, y0: 0, output: 'CROP' });
  });

  it('rides in an image job, and an animation job renders the whole frame', () => {
    const state = reduce(exampleState(), { type: 'render/set', patch: { region: region() } });
    const [image] = expandJobs(state, settingsOf(state.render), 0);
    expect(image.settings.region.on).toBe(true);
    const anim = settingsOf(reduce(state, { type: 'render/set', patch: { mode: 'ANIMATION' } }).render);
    const [job] = expandJobs(state, anim, 0);
    expect(job.settings.region.on).toBe(false);
    // The rectangle is kept: the person switches back to an image and it is there.
    expect(job.settings.region.x0).toBe(0.25);
    const viewer = settingsOf(reduce(state, { type: 'render/set', patch: { mode: 'VIEWER' } }).render);
    expect(expandJobs(state, viewer, 0)[0].settings.region.on).toBe(false);
  });
});

describe('the handles', () => {
  const start = { x0: 0.2, y0: 0.2, x1: 0.6, y1: 0.6 };

  it('move the region without leaving the frame', () => {
    const m = movedRegion(start, 0.1, -0.05);
    expect([m.x0, m.y0, m.x1, m.y1].map((v) => Math.round(v * 1e9) / 1e9)).toEqual([0.3, 0.15, 0.7, 0.55]);
    const far = movedRegion(start, 5, 5);
    expect(far.x1).toBeCloseTo(1, 9);
    expect(far.y1).toBeCloseTo(1, 9);
    expect(far.x1 - far.x0).toBeCloseTo(0.4, 9);
  });

  it('resize from a corner or a side, never past the other side nor the frame', () => {
    expect(resizedRegion(start, 1, 1, 0.1, 0.1)).toEqual({ x0: 0.2, y0: 0.2, x1: 0.7, y1: 0.7 });
    expect(resizedRegion(start, -1, 0, -0.5, 9)).toEqual({ x0: 0, y0: 0.2, x1: 0.6, y1: 0.6 });
    const squeezed = resizedRegion(start, 1, 0, -5, 0);
    expect(squeezed.x1 - squeezed.x0).toBeCloseTo(MIN_REGION_FRACTION, 9);
    expect(resizedRegion(start, 0, 1, 0, 5).y1).toBe(1);
  });
});

describe('which floor reflects in Fast', () => {
  it('is a set’s glossy or mirror floor, not the shadow catcher and not a project without one', () => {
    expect(floorReflection(exampleState())).toBeNull();
    const dark = reduce(exampleState(), { type: 'studio/setSetup', key: 'MIRROR_FLOOR' });
    const f = floorReflection(dark);
    expect(f).not.toBeNull();
    expect(dark.scene.nodes[f!.node].setPiece).toBeDefined();
    // A mirror: metal, no roughness, its colour the reflectance.
    expect(f!.roughness).toBeLessThan(0.1);
    expect(Math.max(...f!.f0)).toBeGreaterThan(0.1);
  });

  it('reads the reflectance of the material the engine reads: a dielectric about 4 %, a metal its colour', () => {
    const state = reduce(exampleState(), { type: 'studio/setSetup', key: 'MIRROR_FLOOR' });
    const mirror = Object.values(state.materials).find((m) => m.params.metallic === 1)!;
    expect(f0Of(mirror)[0]).toBeCloseTo(mirror.params.baseColor![0], 6);
    const plastic = { ...mirror, params: { ...mirror.params, metallic: 0, ior: 1.5 } };
    expect(f0Of(plastic)[0]).toBeCloseTo(0.04, 6);
  });

  it('costs nothing when it does not reflect: hidden, rough or dull floors give none', () => {
    const state = reduce(exampleState(), { type: 'studio/setSetup', key: 'MIRROR_FLOOR' });
    const f = floorReflection(state)!;
    // Hidden.
    const hidden = { ...state, scene: { ...state.scene, nodes: { ...state.scene.nodes, [f.node]: { ...state.scene.nodes[f.node], visible: false } } } };
    expect(floorReflection(hidden)).toBeNull();
    // Rougher than the engine's reflection is worth drawing.
    const rough = { ...state, materials: { ...state.materials, [f.material]: { ...state.materials[f.material], params: { ...state.materials[f.material].params, roughness: REFLECTION_MAX_ROUGHNESS + 0.1 } } } };
    expect(floorReflection(rough)).toBeNull();
    // A dull dielectric (an index of 1: no reflectance at all).
    const dull = { ...state, materials: { ...state.materials, [f.material]: { ...state.materials[f.material], params: { ...state.materials[f.material].params, metallic: 0, ior: 1 } } } };
    expect(floorReflection(dull)).toBeNull();
  });

  it('blurs by roughness (none for a mirror, more as it roughens) and spends fewer pixels on a gesture and on a blurred floor', () => {
    expect(reflectionBlur(0)).toBe(0);
    expect(reflectionBlur(0.2)).toBeLessThan(reflectionBlur(0.4));
    expect(reflectionBlur(0.6)).toBeLessThan(0.1);
    expect(mirrorScale(0, false)).toBe(1);
    expect(mirrorScale(0.2, false)).toBeLessThan(1);
    expect(mirrorScale(0.5, false)).toBeLessThan(mirrorScale(0.2, false));
    for (const r of [0, 0.2, 0.5]) expect(mirrorScale(r, true)).toBeLessThan(mirrorScale(r, false));
    expect(mirrorScale(0.5, true)).toBeGreaterThanOrEqual(0.25);
  });
});

describe('the mirror camera', () => {
  const FLOOR = 10;
  const camera = (): THREE.PerspectiveCamera => {
    const c = new THREE.PerspectiveCamera(30, 16 / 9, 1, 1e5);
    c.position.set(300, 200, 500);
    c.lookAt(0, 50, 0);
    c.updateMatrixWorld();
    return c;
  };

  it('is the camera reflected about the floor plane: its position, its view direction and its up', () => {
    const real = camera();
    const mirrored = new THREE.PerspectiveCamera();
    reflectCamera(real, FLOOR, mirrored);
    expect(mirrored.position.x).toBeCloseTo(300, 6);
    expect(mirrored.position.y).toBeCloseTo(2 * FLOOR - 200, 6);
    expect(mirrored.position.z).toBeCloseTo(500, 6);
    const dir = (c: THREE.Camera) => new THREE.Vector3(0, 0, -1).applyQuaternion(c.quaternion);
    const up = (c: THREE.Camera) => new THREE.Vector3(0, 1, 0).applyQuaternion(c.quaternion);
    expect(dir(mirrored).y).toBeCloseTo(-dir(real).y, 6);
    expect(dir(mirrored).x).toBeCloseTo(dir(real).x, 6);
    expect(up(mirrored).y).toBeCloseTo(-up(real).y, 6);
    // A proper rotation: nothing is turned inside out.
    expect(mirrored.matrixWorld.determinant()).toBeGreaterThan(0);
  });

  it('sees a point of the floor where the real camera does, turned about the picture’s middle (the texture matrix)', () => {
    const real = camera();
    const mirrored = new THREE.PerspectiveCamera();
    reflectCamera(real, FLOOR, mirrored);
    const tex = mirrorTextureMatrix(mirrored);
    for (const p of [new THREE.Vector3(0, FLOOR, 0), new THREE.Vector3(80, FLOOR, -40), new THREE.Vector3(-120, FLOOR, 60)]) {
      const t = new THREE.Vector4(p.x, p.y, p.z, 1).applyMatrix4(tex);
      const u = t.x / t.w;
      const v = t.y / t.w;
      const ndc = p.clone().project(real);
      // The mirror image of a floor point is the point itself: same height in the picture, the other way across.
      expect(v).toBeCloseTo(ndc.y * 0.5 + 0.5, 4);
      expect(u).toBeCloseTo(1 - (ndc.x * 0.5 + 0.5), 4);
    }
  });

  it('cuts away what is below the floor: the floor plane is its near plane', () => {
    const real = camera();
    const mirrored = new THREE.PerspectiveCamera();
    reflectCamera(real, FLOOR, mirrored);
    const clip = (p: THREE.Vector3): number => {
      const c = new THREE.Vector4(p.x, p.y, p.z, 1).applyMatrix4(mirrored.matrixWorldInverse).applyMatrix4(mirrored.projectionMatrix);
      return c.z / c.w;
    };
    // On the plane: the near plane (-1). Above it, in front of it (> -1 and < 1); below it, behind the near plane (< -1).
    expect(clip(new THREE.Vector3(10, FLOOR, -30))).toBeCloseTo(-1, 4);
    expect(clip(new THREE.Vector3(10, FLOOR + 40, -30))).toBeGreaterThan(-1);
    expect(clip(new THREE.Vector3(10, FLOOR + 40, -30))).toBeLessThan(1);
    expect(clip(new THREE.Vector3(10, FLOOR - 40, -30))).toBeLessThan(-1);
  });

  it('keeps the camera’s own projection (its field of view, its frame): only the near plane is the floor’s', () => {
    const real = camera();
    const mirrored = new THREE.PerspectiveCamera();
    reflectCamera(real, FLOOR, mirrored);
    const a = real.projectionMatrix.elements;
    const b = mirrored.projectionMatrix.elements;
    expect(b[0]).toBeCloseTo(a[0], 9);
    expect(b[5]).toBeCloseTo(a[5], 9);
    // Applying it twice to the same camera is the same matrix (it is made from the camera's, not on top of itself).
    const again = new THREE.PerspectiveCamera();
    reflectCamera(real, FLOOR, again);
    expect(Array.from(again.projectionMatrix.elements)).toEqual(Array.from(b));
    obliqueNear(mirrored, FLOOR);
    expect(mirrored.projectionMatrixInverse.elements[0]).toBeDefined();
  });
});

describe('the strings', () => {
  const KEYS = [
    'rw.region', 'rw.regionOn', 'rw.regionDraw', 'rw.regionWhole', 'rw.regionSize', 'rw.regionHint', 'rw.regionFile', 'rw.regionCrop', 'rw.regionFrame', 'rw.regionCropNote',
    'rw.regionFrameNote', 'rw.regionViewport', 'rw.regionViewportNote', 'rw.regionNotImages', 'rw.regionNotRendered', 'render.regionNot', 'render.aiNoRegion',
    'viewport.region', 'viewport.regionDrawHint', 'viewport.regionSize', 'viewport.regionRedraw', 'viewport.regionOff', 'viewport.regionMove', 'viewport.regionHandle', 'undo.region',
  ] as const;

  it('has every one in English and Spanish, and the "coming soon" it replaces is gone', () => {
    for (const k of KEYS) {
      expect(STRINGS.en[k].length, k).toBeGreaterThan(0);
      expect(STRINGS.es[k].length, k).toBeGreaterThan(0);
    }
    expect('rw.regionSoon' in STRINGS.en).toBe(false);
  });

  it('keeps the same {placeholders} in both languages', () => {
    for (const k of KEYS) {
      const [en, es] = [STRINGS.en[k], STRINGS.es[k]];
      const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      expect(names(es), k).toEqual(names(en));
    }
  });
});
