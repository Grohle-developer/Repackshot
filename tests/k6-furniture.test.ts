// K6: furniture deliverables. The dimensions from the bounds and their units, the dimension layer (SVG), the variant sheet's
// plan, the elevations' cameras and batch names, the panorama's strips and their stitching (no seams), the name template with
// `{variant}`, and the strings in both languages. Pure: no wasm, no browser.

import { describe, expect, it } from 'vitest';
import { activeCamera, cameraBasis, makeCamera } from '../src/core/camera';
import {
  ELEVATION_AXES,
  ELEVATION_KEYS,
  MM_PER_INCH,
  STRIP_PIXELS,
  colourway,
  convertMm,
  dimensionLayerSvg,
  dimensionLines,
  dimensionsOf,
  elevationBatch,
  elevationCamera,
  elevationForward,
  formatLength,
  panoramaCamera,
  panoramaSize,
  pickProject,
  productDimensions,
  silhouetteCamera,
  silhouetteProject,
  stitchStrips,
  stripPlan,
  stripRegionExact,
  uniqueFileNames,
  variantSheetFileName,
  variantSheetPlan,
  type BatchWords,
  type StripPixels,
  type VariantPick,
} from '../src/core/deliverables';
import { instanceFromPreset } from '../src/core/materials';
import { expandTemplate, outputFileName, type NameValues } from '../src/core/name-template';
import { reducePrimitive } from '../src/core/primitive-ops';
import { cropPlane, regionPixels } from '../src/core/region';
import { allParts, productBounds } from '../src/core/scene';
import { createInitialState, type ProjectState } from '../src/core/store';
import { reduceVariants } from '../src/core/variants';
import { STRINGS, tIn, type StringKey } from '../src/ui/strings';

/** A 1200 x 600 x 800 mm box wearing steel, and a cushion on it, for the colourways. */
function sofa(): ProjectState {
  let s = createInitialState();
  s = reducePrimitive(s, { type: 'scene/addPrimitive', kind: 'BOX', params: { width: 1200, depth: 600, height: 800, bevel: 0 }, position: [0, 0, 400], name: 'Frame' });
  s = reducePrimitive(s, { type: 'scene/addPrimitive', kind: 'BOX', params: { width: 1000, depth: 500, height: 100, bevel: 0 }, position: [0, 0, 850], name: 'Cushion' });
  const [frame, cushion] = allParts(s);
  const steel = { ...instanceFromPreset('mSteel', 'INOX', s.scene.partSizeMm)!, name: 'Steel' };
  const oak = { ...instanceFromPreset('mOak', 'OAK_WHITE', s.scene.partSizeMm)!, name: 'Oak' };
  return {
    ...s,
    scene: { ...s.scene, nodes: { ...s.scene.nodes, [frame]: { ...s.scene.nodes[frame], material: 'mSteel' }, [cushion]: { ...s.scene.nodes[cushion], material: 'mSteel' } } },
    materials: { mSteel: steel, mOak: oak },
  };
}

/** The sofa with three variants: steel, oak frame, oak everywhere. */
function withVariants(): ProjectState {
  let s = sofa();
  const [frame, cushion] = allParts(s);
  s = reduceVariants(s, { type: 'variant/add', name: 'Steel' });
  s = { ...s, scene: { ...s.scene, nodes: { ...s.scene.nodes, [frame]: { ...s.scene.nodes[frame], material: 'mOak' } } } };
  s = reduceVariants(s, { type: 'variant/add', name: 'Oak frame' });
  s = { ...s, scene: { ...s.scene, nodes: { ...s.scene.nodes, [cushion]: { ...s.scene.nodes[cushion], material: 'mOak' } } } };
  s = reduceVariants(s, { type: 'variant/add', name: 'All oak' });
  return s;
}

const words: BatchWords = { view: (k) => ({ FRONT: 'Front', SIDE: 'Side', BACK: 'Back', TOP: 'Top' })[k], currentLook: 'Current', untitled: 'Untitled', studio: 'Standard' };

describe('K6 dimensions', () => {
  it('reads width, depth and height from the real bounds', () => {
    const s = sofa();
    const d = productDimensions(s)!;
    expect(d.width).toBeCloseTo(1200, 3);
    expect(d.depth).toBeCloseTo(600, 3);
    expect(d.height).toBeCloseTo(900, 3);
    expect(dimensionsOf(productBounds(s))).toEqual(d);
  });

  it('has no dimensions for an empty scene', () => {
    expect(productDimensions(createInitialState())).toBeNull();
  });

  it('converts to inches and writes both units', () => {
    expect(convertMm(MM_PER_INCH * 10, 'IN')).toBeCloseTo(10, 10);
    expect(convertMm(1200, 'MM')).toBe(1200);
    expect(formatLength(1200, 'MM')).toBe('1200 mm');
    expect(formatLength(1199.6, 'MM')).toBe('1200 mm');
    expect(formatLength(7.46, 'MM')).toBe('7.5 mm');
    expect(formatLength(1200, 'IN')).toBe('47.24 in');
    expect(formatLength(25.4, 'IN')).toBe('1.00 in');
  });
});

describe('K6 dimension layer', () => {
  const s = sofa();
  const cam = silhouetteCamera(s, activeCamera(s), 4 / 3);
  const lines = dimensionLines(cam, productBounds(s), 1600, 1200);

  it('has the three dimensions, each with its real length, inside the picture', () => {
    expect(lines.map((l) => l.key).sort()).toEqual(['depth', 'height', 'width']);
    const by = Object.fromEntries(lines.map((l) => [l.key, l.mm]));
    expect(by.width).toBeCloseTo(1200, 3);
    expect(by.depth).toBeCloseTo(600, 3);
    expect(by.height).toBeCloseTo(900, 3);
    for (const l of lines) for (const p of [l.from, l.to, l.label]) expect(p[0] >= 0 && p[0] <= 1600 && p[1] >= 0 && p[1] <= 1200, `${l.key} ${p}`).toBe(true);
  });

  /** Opening and closing tags that match, one root, attributes in quotes: what an XML reader needs. */
  function wellFormed(xml: string): boolean {
    const body = xml.replace(/^<\?xml[^>]*\?>\s*/, '');
    const stack: string[] = [];
    const re = /<(\/?)([a-zA-Z][\w:-]*)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>/g;
    let at = 0;
    let roots = 0;
    for (let m = re.exec(body); m; m = re.exec(body)) {
      if (stack.length === 0 && body.slice(at, m.index).trim() !== '') return false;
      at = m.index + m[0].length;
      if (m[1]) {
        if (stack.pop() !== m[2]) return false;
      } else if (!m[4]) {
        if (stack.length === 0) roots++;
        stack.push(m[2]);
      }
    }
    return stack.length === 0 && roots === 1 && body.slice(at).trim() === '';
  }

  it('is a valid SVG the size of the picture with the values as labels', () => {
    const svg = dimensionLayerSvg(lines, 'MM', 1600, 1200, 'Sofa & "chair" <1>');
    expect(wellFormed(svg)).toBe(true);
    expect(svg).toContain('width="1600" height="1200" viewBox="0 0 1600 1200"');
    for (const [key, text] of [['width', '1200 mm'], ['depth', '600 mm'], ['height', '900 mm']]) {
      const group = svg.split('<g data-dimension="').find((g) => g.startsWith(`${key}"`))!;
      expect(group, key).toBeDefined();
      expect(group).toContain(`>${text}</text>`);
      // Two arrowheads, the line and its two extension lines.
      expect(group.match(/<polygon/g)).toHaveLength(2);
      expect(group.match(/<line /g)).toHaveLength(3);
    }
    expect(svg).toContain('<title>Sofa &amp; &quot;chair&quot; &lt;1&gt;</title>');
    // A layer: no ground of its own.
    expect(svg).not.toContain('<rect');
  });

  it('writes inches when asked', () => {
    const svg = dimensionLayerSvg(lines, 'IN', 1600, 1200);
    expect(svg).toContain('>47.24 in</text>');
    expect(svg).toContain('>23.62 in</text>');
    expect(svg).toContain('>35.43 in</text>');
  });

  it('leaves out an edge with no length on the picture (the depth, seen from the front) but keeps the others', () => {
    const c = elevationCamera(activeCamera(s), 'FRONT', productBounds(s), 4 / 3);
    const front = dimensionLines(c, productBounds(s), 1600, 1200);
    expect(front.map((l) => l.key).sort()).toEqual(['height', 'width']);
  });

  it('renders the silhouette like an R1 white output: no contact shadow, the camera framed for the picture', () => {
    const base = { ...s, studio: { ...s.studio, shadow: true } };
    const p = silhouetteProject(base, 1600, 1200, 'WHITE');
    expect(p.state.studio.shadow).toBe(false);
    const c = activeCamera(p.state);
    expect(c.aspect.w / c.aspect.h).toBeCloseTo(4 / 3, 6);
    expect(c.distance).toBe(p.camera.distance);
    // The camera the lines are drawn for is the one that renders.
    expect(dimensionLines(p.camera, productBounds(s), 1600, 1200)).toEqual(lines);
  });

  it('draws nothing for an empty scene', () => {
    expect(dimensionLines(makeCamera('c', 'c', 200), productBounds(createInitialState()), 800, 600)).toEqual([]);
  });
});

describe('K6 variant sheet', () => {
  it('plans one tile per variant, in the order given, each in its own look and framed alike', () => {
    const s = withVariants();
    const picks: VariantPick[] = s.variants.list.map((v) => ({ kind: 'VARIANT', id: v.id }));
    expect(picks).toHaveLength(3);
    const tiles = variantSheetPlan(s, picks);
    expect(tiles).toHaveLength(3);
    expect(tiles.map((t) => t.entry.name)).toEqual(['Steel', 'Oak frame', 'All oak']);
    expect(tiles.map((t) => t.index)).toEqual([0, 1, 2]);
    const [frame, cushion] = allParts(s);
    expect(tiles[0].state.scene.nodes[frame].material).toBe('mSteel');
    expect(tiles[1].state.scene.nodes[frame].material).toBe('mOak');
    expect(tiles[1].state.scene.nodes[cushion].material).toBe('mSteel');
    expect(tiles[2].state.scene.nodes[cushion].material).toBe('mOak');
    const c0 = activeCamera(tiles[0].state);
    for (const t of tiles) {
      const c = activeCamera(t.state);
      expect(c.distance).toBeCloseTo(c0.distance, 9);
      expect(c.aspect.w / c.aspect.h).toBe(1);
    }
  });

  it('plans N tiles for N colourways (a material on parts) and skips a variant that is gone', () => {
    const s = sofa();
    const [frame, cushion] = allParts(s);
    const oak = s.materials.mOak;
    const picks: VariantPick[] = [colourway([frame], 'Oak frame', oak), colourway([frame, cushion], 'All oak', oak), { kind: 'VARIANT', id: 'gone' }, colourway([cushion], 'Oak cushion', oak)];
    const tiles = variantSheetPlan(s, picks);
    expect(tiles.map((t) => t.entry.name)).toEqual(['Oak frame', 'All oak', 'Oak cushion']);
    expect(tiles.map((t) => t.index)).toEqual([0, 1, 2]);
    expect(tiles[0].state.scene.nodes[frame].material).toBe('k6-colourway-1');
    expect(tiles[0].state.scene.nodes[cushion].material).toBe('mSteel');
    expect(tiles[1].state.scene.nodes[cushion].material).toBe('k6-colourway-2');
    expect(tiles[0].state.materials['k6-colourway-1']?.id).toBe('k6-colourway-1');
    expect(pickProject(s, picks[2], 2)).toBeNull();
  });

  it('names the file', () => {
    expect(variantSheetFileName('My Sofa')).toBe('My-Sofa-variant-sheet.png');
    expect(variantSheetFileName('')).toBe('repackshot-variant-sheet.png');
  });
});

describe('K6 elevations', () => {
  const s = sofa();
  const box = productBounds(s);

  it('has orthographic, axis-aligned cameras for the front, side, back and top', () => {
    for (const view of ELEVATION_KEYS) {
      const c = elevationCamera(activeCamera(s), view, box, 4 / 3);
      expect(c.projection).toBe('ORTHOGRAPHIC');
      expect(c.azimuth).toBe(ELEVATION_AXES[view].azimuth);
      expect(c.elevation).toBe(ELEVATION_AXES[view].elevation);
      const f = cameraBasis(c.azimuth, c.elevation).forward;
      expect(f).toEqual(elevationForward(view));
      // Axis-aligned: all of the direction on one axis.
      const big = f.map(Math.abs).sort((a, b) => b - a);
      expect(big[0]).toBeGreaterThan(0.9998);
      expect(big[1]).toBeLessThan(0.02);
      // Looking at the middle of the product.
      expect(c.target.map((v, i) => Math.abs(v - (box.min[i] + box.max[i]) / 2)).every((d) => d < 1e-6)).toBe(true);
      expect(c.orthoWidth).toBeGreaterThan(0);
    }
    expect(Math.abs(elevationForward('FRONT')[1])).toBeCloseTo(1, 6);
    expect(Math.abs(elevationForward('SIDE')[0])).toBeCloseTo(1, 6);
    expect(elevationForward('TOP')[2]).toBeLessThan(-0.9998);
    expect(elevationForward('BACK')[1]).toBeCloseTo(-elevationForward('FRONT')[1], 6);
  });

  it('frames the product: the front fits its width, the side its depth', () => {
    const front = elevationCamera(activeCamera(s), 'FRONT', box, 1);
    const side = elevationCamera(activeCamera(s), 'SIDE', box, 1);
    expect(front.orthoWidth).toBeGreaterThanOrEqual(1200);
    expect(side.orthoWidth).toBeGreaterThanOrEqual(900);
  });

  it('makes 3 variants x 2 views = 6 images with the right names', () => {
    const v = withVariants();
    const ids = v.variants.list.map((x) => x.id);
    const items = elevationBatch(v, { variants: ids, views: ['FRONT', 'TOP'], template: '{project}_{variant}_{camera}', width: 1600, height: 1200, ext: 'png', date: new Date(2026, 11, 13) }, { ...words, untitled: 'Sofa' });
    expect(items).toHaveLength(6);
    const project = v.meta.name || 'Sofa';
    expect(items.map((i) => i.file)).toEqual(['Steel', 'Oak frame', 'All oak'].flatMap((n) => ['Front', 'Top'].map((view) => `${project}_${n}_${view}.png`)));
    expect(new Set(items.map((i) => i.file.toLowerCase())).size).toBe(6);
    const [frame] = allParts(v);
    expect(items[0].state.scene.nodes[frame].material).toBe('mSteel');
    expect(items[2].state.scene.nodes[frame].material).toBe('mOak');
    const cam = activeCamera(items[1].state);
    expect(cam.projection).toBe('ORTHOGRAPHIC');
    expect(cam.elevation).toBeCloseTo(89.9, 6);
    expect(cam.aspect.w / cam.aspect.h).toBeCloseTo(4 / 3, 6);
    expect(items.map((i) => i.index)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('renders the scene as it is once per view when no variant is picked, and keeps names apart when the template does not', () => {
    const items = elevationBatch(sofa(), { variants: [], views: [...ELEVATION_KEYS], template: '{project}', width: 800, height: 600, ext: 'png', date: new Date() }, { ...words, untitled: 'Sofa' });
    expect(items).toHaveLength(4);
    const base = items[0].file.replace(/\.png$/, '');
    expect(items.map((i) => i.file)).toEqual([`${base}.png`, `${base}-2.png`, `${base}-3.png`, `${base}-4.png`]);
    expect(items.every((i) => i.variant === 'Current')).toBe(true);
  });

  it('numbers repeated names without touching distinct ones', () => {
    expect(uniqueFileNames(['a.png', 'b.png', 'A.PNG', 'a.png', 'noext'])).toEqual(['a.png', 'b.png', 'A-2.PNG', 'a-3.png', 'noext']);
  });
});

describe('K6 name template with the variant', () => {
  const v: NameValues = { project: 'Sofa', camera: 'Front', studio: 'Studio', variant: 'Oak frame', output: '1600x1200', date: new Date(2026, 11, 13), n: 3 };

  it('expands {variant} next to {camera} and {n}', () => {
    expect(expandTemplate('{project}_{variant}_{camera}_{n}', v)).toBe('Sofa_Oak frame_Front_0003');
    expect(outputFileName('{project}_{variant}_{camera}', v, 'png')).toBe('Sofa_Oak frame_Front.png');
    expect(outputFileName('{variant}', { ...v, variant: 'A/B: "x"' }, 'svg')).toBe('AB x.svg');
  });
});

describe('K6 panorama strips', () => {
  it('sizes a 2:1 panorama', () => {
    expect(panoramaSize(4096)).toEqual({ width: 4096, height: 2048 });
    expect(panoramaSize(4097)).toEqual({ width: 4098, height: 2049 });
    const c = panoramaCamera(activeCamera(sofa()));
    expect(c.projection).toBe('EQUIRECTANGULAR');
    expect(c.aspect.w / c.aspect.h).toBe(2);
  });

  it('cuts 4096 x 2048 into bands that cover it once, each within the pixel limit and exactly a render region', () => {
    const W = 4096;
    const H = 2048;
    const strips = stripPlan(W, H);
    expect(strips.length).toBeGreaterThan(1);
    let next = 0;
    for (const s of strips) {
      expect(s.y).toBe(next);
      expect(s.rows * W).toBeLessThanOrEqual(STRIP_PIXELS);
      expect(stripRegionExact(s, W, H)).toBe(true);
      next += s.rows;
    }
    expect(next).toBe(H);
    expect(stripPlan(512, 256, 1 << 30)).toHaveLength(1);
  });

  it('covers any size, and joins a tail too thin for a region to the strip before it', () => {
    for (const [w, h, max] of [[4096, 2048, 4096 * 1000], [1000, 500, 1000 * 120], [333, 167, 333 * 20], [64, 32, 1], [4096, 2048, 4096 * 16]] as const) {
      const strips = stripPlan(w, h, max);
      expect(strips.reduce((a, s) => a + s.rows, 0)).toBe(h);
      strips.forEach((s, i) => {
        expect(s.rows).toBeGreaterThanOrEqual(Math.min(16, h));
        expect(s.y).toBe(i === 0 ? 0 : strips[i - 1].y + strips[i - 1].rows);
        expect(stripRegionExact(s, w, h)).toBe(true);
      });
    }
    // 100-row bands over 210 rows would leave 10: they join the strip before.
    expect(stripPlan(1000, 210, 1000 * 100).map((s) => s.rows)).toEqual([100, 110]);
  });

  it('stitches rendered strips into the whole image with no seams', () => {
    const W = 4096;
    const H = 2048;
    // A synthetic panorama: a gradient with detail, a function of the pixel alone (as a deterministic render of a pixel is).
    const whole = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        whole[i] = (x * 255) / (W - 1);
        whole[i + 1] = (y * 255) / (H - 1);
        whole[i + 2] = (x * 7 + y * 13) & 255;
        whole[i + 3] = 255;
      }
    }
    const strips = stripPlan(W, H);
    // "Render" each strip as the engine's region does: the pixels of its region, cropped out of the frame.
    const rendered: StripPixels[] = strips.map((s) => {
      const rect = regionPixels(s.region, W, H);
      return { y: rect.y, rows: rect.h, pixels: cropPlane(whole, W, H, rect) };
    });
    // Out of order, as strips may come back.
    const out = stitchStrips([...rendered].reverse(), W, H);
    expect(out.length).toBe(whole.length);
    expect(out.every((v, i) => v === whole[i])).toBe(true);
    // Continuity at every strip edge: the rows either side of the join are the original's neighbours.
    for (const s of strips.slice(1)) {
      for (const x of [0, 1, 1000, W - 1]) {
        for (let c = 0; c < 4; c++) {
          expect(out[((s.y - 1) * W + x) * 4 + c]).toBe(whole[((s.y - 1) * W + x) * 4 + c]);
          expect(out[(s.y * W + x) * 4 + c]).toBe(whole[(s.y * W + x) * 4 + c]);
        }
      }
    }
  });

  it('refuses strips that leave a gap, overlap or the wrong size', () => {
    const W = 64;
    const H = 64;
    const strip = (y: number, rows: number): StripPixels => ({ y, rows, pixels: new Uint8ClampedArray(W * rows * 4) });
    expect(() => stitchStrips([strip(0, 32), strip(32, 32)], W, H)).not.toThrow();
    expect(() => stitchStrips([strip(0, 32), strip(40, 24)], W, H)).toThrow(/meet at row 32/);
    expect(() => stitchStrips([strip(0, 32), strip(24, 40)], W, H)).toThrow(/meet at row 32/);
    expect(() => stitchStrips([strip(0, 32)], W, H)).toThrow(/end at row 32/);
    expect(() => stitchStrips([{ y: 0, rows: 64, pixels: new Uint8ClampedArray(10) }], W, H)).toThrow(/wrong size/);
  });
});

describe('K6 strings', () => {
  it('has every string in both languages, and a word for every choice', () => {
    const keys = Object.keys(STRINGS.en).filter((k) => k.startsWith('deliver.') || k === 'menu.deliverables') as StringKey[];
    expect(keys.length).toBeGreaterThan(40);
    for (const k of keys) {
      expect(tIn('en', k).length, k).toBeGreaterThan(0);
      expect(tIn('es', k).length, k).toBeGreaterThan(0);
    }
    for (const [prefix, values] of [
      ['deliver.mode', ['SILHOUETTE', 'VARIANTS', 'ELEVATIONS', 'PANORAMA']],
      ['deliver.view', ['FRONT', 'SIDE', 'BACK', 'TOP']],
      ['deliver.unit', ['MM', 'IN']],
      ['deliver.ground', ['WHITE', 'ALPHA']],
      ['deliver.files', ['COMPOSITE', 'SEPARATE', 'BOTH']],
      ['deliver.count', ['SILHOUETTE', 'VARIANTS', 'ELEVATIONS', 'PANORAMA']],
    ] as const) {
      for (const v of values) expect(keys, `${prefix}.${v}`).toContain(`${prefix}.${v}`);
    }
    expect(tIn('en', 'deliver.count.PANORAMA', { w: 4096, h: 2048, n: 8 })).toMatch(/^4.?096 × 2.?048 px in 8 strips$/);
    expect(tIn('es', 'deliver.count.PANORAMA', { w: 4096, h: 2048, n: 8 })).toMatch(/^4.?096 × 2.?048 px en 8 franjas$/);
  });
});
