// Phase Y6: line drawing. The edges of a mesh (CAD face borders, creases, open borders, silhouettes), the depth buffer
// and the classification of an edge as visible or hidden, the merge of colinear runs, the styles, the SVG, the PNG
// and the strings. All pure: the depth buffer is a software z-buffer, so nothing here needs WebGL, a canvas or the
// engine's wasm (the PNG goes through a canvas that is a stand-in).

import { beforeAll, describe, expect, it } from 'vitest';
import { cameraBasis, makeCamera, type CameraState } from '../src/core/camera';
import {
  DEFAULT_LINE_STYLE,
  buildLineDrawing,
  classifySegment,
  dashFor,
  emptyDepth,
  lineDrawingSvg,
  mergeSegments,
  normaliseLines,
  polylines,
  rasterTriangle,
  scaleLineStyle,
  type LineClass,
  type LineDrawing,
  type LineSegment,
  type LineStyle,
} from '../src/core/line-drawing';
import { EDGE_FACE, extractEdges, silhouetteOf, type LineMesh } from '../src/core/line-edges';
import { getMesh } from '../src/core/meshes';
import { defaultRenderSettings, patchSettings } from '../src/core/render';
import { drawLineDrawing, lineDrawingPng, type LineCanvas, type Stroker } from '../src/ui/line-canvas';
import { STRINGS, type StringKey } from '../src/ui/strings';
import { encodePng } from '../src/io/image';
import { loadOcct, readCad } from './occt-node';

// ------------------------------------------------------------------------------------------ meshes

/** A box with split vertices (4 per face, as a tessellator or an OBJ writes it): 24 vertices, 12 triangles. */
function box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number): LineMesh {
  const positions: number[] = [];
  const indices: number[] = [];
  const face = (corners: number[][]) => {
    const base = positions.length / 3;
    for (const c of corners) positions.push(cx + (c[0] * sx) / 2, cy + (c[1] * sy) / 2, cz + (c[2] * sz) / 2);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  face([[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]); // top
  face([[-1, 1, -1], [1, 1, -1], [1, -1, -1], [-1, -1, -1]]); // bottom
  face([[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]]); // front
  face([[1, 1, -1], [-1, 1, -1], [-1, 1, 1], [1, 1, 1]]); // back
  face([[-1, 1, -1], [-1, -1, -1], [-1, -1, 1], [-1, 1, 1]]); // left
  face([[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]]); // right
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** A closed cylinder on the Z axis: a smooth wall of shared vertices, caps with their own rim vertices and a centre. */
function cylinder(radius: number, height: number, n: number): LineMesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    positions.push(radius * Math.cos(a), radius * Math.sin(a), 0, radius * Math.cos(a), radius * Math.sin(a), height);
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    indices.push(2 * i, 2 * j, 2 * j + 1, 2 * i, 2 * j + 1, 2 * i + 1);
  }
  for (const [z, up] of [[0, false], [height, true]] as const) {
    const centre = positions.length / 3;
    positions.push(0, 0, z);
    const rim = positions.length / 3;
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n;
      positions.push(radius * Math.cos(a), radius * Math.sin(a), z);
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      if (up) indices.push(centre, rim + i, rim + j);
      else indices.push(centre, rim + j, rim + i);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** A UV sphere (poles shared, rings of shared vertices): smooth, so its only drawn edges are silhouettes. */
function sphere(radius: number, rings: number, sectors: number): LineMesh {
  const positions: number[] = [0, 0, radius];
  const indices: number[] = [];
  for (let r = 1; r < rings; r++) {
    const phi = (Math.PI * r) / rings;
    for (let k = 0; k < sectors; k++) {
      const a = (2 * Math.PI * k) / sectors;
      positions.push(radius * Math.sin(phi) * Math.cos(a), radius * Math.sin(phi) * Math.sin(a), radius * Math.cos(phi));
    }
  }
  const south = positions.length / 3;
  positions.push(0, 0, -radius);
  const at = (r: number, k: number) => 1 + (r - 1) * sectors + (k % sectors);
  for (let k = 0; k < sectors; k++) indices.push(0, at(1, k), at(1, k + 1));
  for (let r = 1; r < rings - 1; r++) {
    for (let k = 0; k < sectors; k++) indices.push(at(r, k), at(r + 1, k), at(r + 1, k + 1), at(r, k), at(r + 1, k + 1), at(r, k + 1));
  }
  for (let k = 0; k < sectors; k++) indices.push(south, at(rings - 1, k + 1), at(rings - 1, k));
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** A camera looking at `target` from the given azimuth and elevation. */
function camera(over: Partial<CameraState> = {}): CameraState {
  return { ...makeCamera('c', 'c', 200), azimuth: 35, elevation: 30, distance: 900, focalMm: 85, target: [0, 0, 0], clipStart: 1, clipEnd: 100000, ...over };
}

const NO_FILES: Pick<LineStyle, 'files'> = { files: 'BOTH' };
const style = (over: Partial<LineStyle> = {}): LineStyle => ({ ...DEFAULT_LINE_STYLE, ...NO_FILES, ...over });
const count = (d: LineDrawing, cls: LineClass) => d.segments.filter((s) => s.cls === cls).length;
const SIZE = { w: 640, h: 360 };

// ------------------------------------------------------------------------------------------ edges

describe('the edges of a mesh (Y6)', () => {
  it('a cube gives 12 edges, however its vertices are split', () => {
    const cube = box(0, 0, 0, 100, 100, 100);
    expect(cube.positions.length / 3).toBe(24);
    const e = extractEdges(cube);
    expect(e.count).toBe(12);
    // Each is a 90 degree edge; none is a CAD face border (the mesh has no CAD faces) or an open border.
    for (let i = 0; i < e.count; i++) {
      expect(e.angle[i]).toBeCloseTo(90, 3);
      expect(e.kind[i]).toBe(0);
    }
  });

  it('the seams of split vertices are not creases: a flat sheet split in two has no edge in the middle', () => {
    // Two coplanar quads with their own vertices along the shared line.
    const sheet: LineMesh = {
      positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 2, 0, 0, 2, 1, 0, 1, 1, 0]),
      indices: Uint32Array.from([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
    };
    const e = extractEdges(sheet);
    // Only the outer rim (open borders) remains: the diagonals and the seam are coplanar.
    expect(e.count).toBe(6);
    for (let i = 0; i < e.count; i++) expect(e.kind[i] & 2).toBe(2);
  });

  it('a cylinder has its two rims as creases and no facet creases under the threshold', () => {
    const n = 32;
    const e = extractEdges(cylinder(40, 100, n));
    const creases: number[] = [];
    const facets: number[] = [];
    for (let i = 0; i < e.count; i++) (e.angle[i] >= 30 ? creases : facets).push(i);
    expect(creases).toHaveLength(2 * n);
    expect(facets).toHaveLength(n);
    for (const i of facets) expect(e.angle[i]).toBeCloseTo(360 / n, 2);
    for (const i of creases) expect(e.angle[i]).toBeCloseTo(90, 2);
    // The rims are at the two ends of the axis.
    for (const i of creases) {
      const z = e.a[3 * i + 2];
      expect(z === 0 || Math.abs(z - 100) < 1e-4).toBe(true);
      expect(Math.abs(e.b[3 * i + 2] - z)).toBeLessThan(1e-4);
    }
  });

  it('a cylinder from the side has the two edges of its wall as its silhouettes', () => {
    const n = 32;
    const e = extractEdges(cylinder(40, 100, n));
    // Seen from +X, a long way off (orthographic): the facets whose edge is at +-Y are the silhouettes.
    const wall: number[] = [];
    for (let i = 0; i < e.count; i++) if (e.angle[i] < 30) wall.push(i);
    const seen = wall.filter((i) => silhouetteOf(e, i, [1, 0, 0]));
    expect(seen).toHaveLength(2);
    for (const i of seen) expect(Math.abs(Math.abs(e.a[3 * i + 1]) - 40)).toBeLessThan(1e-3);
  });

  it('an edge of one triangle is an open border', () => {
    const tri: LineMesh = { positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: Uint32Array.from([0, 1, 2]) };
    const e = extractEdges(tri);
    expect(e.count).toBe(3);
    for (let i = 0; i < 3; i++) expect(e.kind[i] & 2).toBe(2);
    expect(silhouetteOf(e, 0, [0, 0, 1])).toBe(false);
  });
});

describe('CAD face borders from a STEP file (Y6)', () => {
  beforeAll(async () => {
    await loadOcct();
  }, 60_000);

  /** The part of a STEP fixture as a mesh in world space with its CAD faces, the way the scene hands it over. */
  async function cad(file: string, keepFaces = true): Promise<LineMesh> {
    const r = await readCad(file);
    const node = Object.values(r.nodes).find((n) => n.kind === 'PART' && n.mesh && n.faceRanges)!;
    const data = getMesh(node.mesh!.id)!;
    const T = data.indices.length / 3;
    let faceIds: Int32Array | undefined;
    if (keepFaces) {
      faceIds = new Int32Array(T);
      node.faceRanges!.forEach((f, k) => faceIds!.fill(k, f.start, f.start + f.count));
    }
    return { positions: data.positions, indices: data.indices, ...(faceIds ? { faceIds } : {}) };
  }

  it('a box has 12 borders between its 6 CAD faces', async () => {
    const e = extractEdges(await cad('box.step'));
    let faces = 0;
    for (let i = 0; i < e.count; i++) if (e.kind[i] & EDGE_FACE) faces++;
    expect(faces).toBe(12);
  });

  it('a cylinder has its two rims as CAD face borders, whatever the crease angle', async () => {
    const mesh = await cad('cylinder.step');
    const e = extractEdges(mesh);
    const faces: number[] = [];
    for (let i = 0; i < e.count; i++) if (e.kind[i] & EDGE_FACE) faces.push(i);
    expect(faces.length).toBeGreaterThan(8);
    // They lie at the two ends of the wall: every one has both end points at the lowest or the highest z.
    const zs = Array.from({ length: mesh.positions.length / 3 }, (_, v) => mesh.positions[3 * v + 2]);
    const lo = Math.min(...zs);
    const hi = Math.max(...zs);
    for (const i of faces) {
      const z = e.a[3 * i + 2];
      expect(Math.abs(z - lo) < 1e-3 || Math.abs(z - hi) < 1e-3).toBe(true);
    }
    // With creases off and a threshold above any rim, the drawing still has them (the face borders), and the same
    // mesh without its CAD faces has none of them as face borders.
    const bare = extractEdges(await cad('cylinder.step', false));
    let none = 0;
    for (let i = 0; i < bare.count; i++) if (bare.kind[i] & EDGE_FACE) none++;
    expect(none).toBe(0);
    const d = buildLineDrawing([mesh], camera({ target: [0, 0, 0], distance: 400 }), SIZE.w, SIZE.h, style({ creases: false, silhouettes: false, borders: false, hidden: 'REMOVED' }));
    expect(d.segments.length).toBeGreaterThan(0);
  });
});

// ------------------------------------------------------------------------------------------ depth and visibility

describe('visible and hidden (Y6)', () => {
  it('classifies a segment against a depth array made by a software z-buffer', () => {
    const depth = emptyDepth(100, 100, false);
    // A wall 10 deep over x 20..80 (every y): two triangles, 1/z interpolated.
    rasterTriangle(depth, 20, 0, 0.1, 80, 0, 0.1, 80, 100, 0.1);
    rasterTriangle(depth, 20, 0, 0.1, 80, 100, 0.1, 20, 100, 0.1);
    expect(depth.data[50 * 100 + 50]).toBeCloseTo(10, 4);
    expect(depth.data[50 * 100 + 10]).toBe(Infinity);
    // Behind the wall (z 30) the middle is hidden and the ends, outside the wall, are visible.
    const behind = classifySegment(depth, { x0: 5, y0: 50, z0: 30, x1: 95, y1: 50, z1: 30 });
    expect(behind.map((s) => s.visible)).toEqual([true, false, true]);
    expect(behind[1].t0).toBeCloseTo((20 - 5) / 90, 1);
    expect(behind[1].t1).toBeCloseTo((80 - 5) / 90, 1);
    // In front of it (z 5), all of it is visible, and on it (z 10) too, within the bias.
    expect(classifySegment(depth, { x0: 5, y0: 50, z0: 5, x1: 95, y1: 50, z1: 5 })).toEqual([{ t0: 0, t1: 1, visible: true }]);
    expect(classifySegment(depth, { x0: 30, y0: 50, z0: 10, x1: 70, y1: 50, z1: 10 }).every((s) => s.visible)).toBe(true);
    // A segment that goes through the wall (z 5 to 20): visible where it is nearer, hidden where it is farther.
    const through = classifySegment(depth, { x0: 25, y0: 50, z0: 5, x1: 75, y1: 50, z1: 20 });
    expect(through[0].visible).toBe(true);
    expect(through[through.length - 1].visible).toBe(false);
  });

  it('a sphere and a cylinder seen from the side have solid silhouettes: nothing of them is hidden', () => {
    for (const [name, mesh, view] of [
      ['sphere', sphere(60, 48, 64), { elevation: 0 }],
      ['sphere from above', sphere(60, 48, 64), { elevation: 35 }],
      ['cylinder', cylinder(40, 120, 96), { elevation: 0 }],
    ] as const) {
      const d = buildLineDrawing([mesh], camera({ ...view, target: [0, 0, name === 'cylinder' ? 60 : 0], distance: 700 }), 900, 600, style({ creases: false, faceBorders: false, borders: false }));
      expect(count(d, 'SILHOUETTE'), name).toBeGreaterThan(0);
      expect(count(d, 'HIDDEN'), name).toBe(0);
    }
  });

  it('keeps the edges of a cube that show and finds the ones behind it', () => {
    const cube = box(0, 0, 0, 100, 100, 100);
    const d = buildLineDrawing([cube], camera(), SIZE.w, SIZE.h, style());
    // Three-quarter view: six edges on the outline, three meeting at the near corner, three at the far one behind.
    expect(count(d, 'SILHOUETTE')).toBe(6);
    expect(count(d, 'VISIBLE')).toBe(3);
    expect(count(d, 'HIDDEN')).toBe(3);
    const removed = buildLineDrawing([cube], camera(), SIZE.w, SIZE.h, style({ hidden: 'REMOVED' }));
    expect(count(removed, 'HIDDEN')).toBe(0);
    expect(removed.segments.length).toBe(9);
  });

  it('a box behind a box gives hidden segments, and hides nothing from the box in front', () => {
    const cam = camera();
    const fwd = cameraBasis(cam.azimuth, cam.elevation).forward;
    const at = (k: number) => [fwd[0] * k, fwd[1] * k, fwd[2] * k];
    const front = box(0, 0, 0, 100, 100, 100);
    const [bx, by, bz] = at(300);
    const behind = box(bx, by, bz, 40, 40, 40);
    const alone = buildLineDrawing([front], cam, SIZE.w, SIZE.h, style({ silhouettes: false }));
    const both = buildLineDrawing([front, behind], cam, SIZE.w, SIZE.h, style({ silhouettes: false }));
    // The small box is entirely in the shadow of the big one: all its 12 edges are hidden, and the front box has the
    // same visible lines as before.
    expect(count(both, 'HIDDEN')).toBe(count(alone, 'HIDDEN') + 12);
    expect(count(both, 'VISIBLE')).toBe(count(alone, 'VISIBLE'));
  });

  it('an orthographic camera draws a box by its true size, whatever the distance', () => {
    const cube = box(0, 0, 0, 100, 100, 100);
    const front = (distance: number) => {
      const cam = camera({ projection: 'ORTHOGRAPHIC', azimuth: 0, elevation: 0, orthoWidth: 300, distance });
      return buildLineDrawing([cube], cam, 400, 400, style({ silhouettes: false }));
    };
    for (const distance of [500, 5000]) {
      const d = front(distance);
      const xs = d.segments.flatMap((s) => [s.x0, s.x1]);
      // 100 mm of 300 mm across 400 px, centred.
      expect(Math.min(...xs)).toBeCloseTo(200 - 66.667, 0);
      expect(Math.max(...xs)).toBeCloseTo(200 + 66.667, 0);
    }
  });

  it('draws nothing of a model that is behind the camera', () => {
    const cube = box(0, 0, 0, 100, 100, 100);
    const cam = camera();
    const b = cameraBasis(cam.azimuth, cam.elevation);
    const far = [-b.forward[0] * 5000, -b.forward[1] * 5000, -b.forward[2] * 5000];
    const away = box(far[0] + 0, far[1], far[2], 100, 100, 100);
    expect(buildLineDrawing([away], cam, SIZE.w, SIZE.h, style()).segments).toHaveLength(0);
    expect(buildLineDrawing([cube], cam, SIZE.w, SIZE.h, style()).segments.length).toBeGreaterThan(0);
  });
});

// ------------------------------------------------------------------------------------------ merge, style

describe('merging and style (Y6)', () => {
  const seg = (x0: number, y0: number, x1: number, y1: number, cls: LineClass = 'VISIBLE'): LineSegment => ({ x0, y0, x1, y1, cls });

  it('merges colinear runs into one segment and keeps a corner', () => {
    const run = mergeSegments([seg(0, 0, 10, 0), seg(10, 0, 25, 0), seg(25, 0, 40, 0)]);
    expect(run).toHaveLength(1);
    expect([run[0].x0, run[0].y0, run[0].x1, run[0].y1].map(Math.abs).sort((a, b) => a - b)).toEqual([0, 0, 0, 40]);
    expect(mergeSegments([seg(0, 0, 10, 0), seg(10, 0, 10, 10)])).toHaveLength(2);
    // Another class does not join.
    expect(mergeSegments([seg(0, 0, 10, 0), seg(10, 0, 20, 0, 'HIDDEN')])).toHaveLength(2);
  });

  it('does not straighten a gentle curve of many facets', () => {
    const arc: LineSegment[] = [];
    let prev: [number, number] = [0, 0];
    for (let i = 1; i <= 64; i++) {
      const a = (i / 64) * (Math.PI / 2);
      const p: [number, number] = [300 * Math.sin(a), 300 * (1 - Math.cos(a))];
      arc.push(seg(prev[0], prev[1], p[0], p[1]));
      prev = p;
    }
    const out = mergeSegments(arc);
    expect(out.length).toBeGreaterThan(8);
    expect(out.length).toBeLessThanOrEqual(64);
  });

  it('chains the connected segments of a class into polylines', () => {
    expect(polylines([seg(0, 0, 1, 0), seg(1, 0, 1, 1), seg(5, 5, 6, 6)])).toEqual([[0, 0, 1, 0, 1, 1], [5, 5, 6, 6]]);
  });

  it('checks the style: widths, angle and flags', () => {
    expect(normaliseLines(undefined)).toBe(DEFAULT_LINE_STYLE);
    expect(normaliseLines({ widthVisible: 999, creaseDeg: 0, hidden: 'NOPE', theme: 'LIGHT_ON_DARK', transparent: 1 })).toMatchObject({ widthVisible: 24, creaseDeg: 1, hidden: 'FAINT', theme: 'LIGHT_ON_DARK', transparent: false });
    expect(normaliseLines({ ...DEFAULT_LINE_STYLE })).toBe(DEFAULT_LINE_STYLE);
    const k = scaleLineStyle(DEFAULT_LINE_STYLE, 0.5);
    expect(k.widthVisible).toBe(1);
    expect(k.creaseDeg).toBe(30);
  });

  it('lives in the render settings, and a mode of its own', () => {
    const s = patchSettings(defaultRenderSettings(), { mode: 'LINES', lines: { ...DEFAULT_LINE_STYLE, creaseDeg: 500 } });
    expect(s.mode).toBe('LINES');
    expect(s.lines.creaseDeg).toBe(90);
    expect(defaultRenderSettings().lines).toBe(DEFAULT_LINE_STYLE);
  });

  it('draws dark on paper, or light on dark, in greys only', () => {
    const d: LineDrawing = { width: 100, height: 50, segments: [seg(0, 0, 50, 50)] };
    const dark = lineDrawingSvg(d, style({ theme: 'DARK_ON_PAPER' }));
    const light = lineDrawingSvg(d, style({ theme: 'LIGHT_ON_DARK' }));
    expect(dark).toContain('fill="#ffffff"');
    expect(dark).toContain('stroke="#111111"');
    expect(light).toContain('fill="#111111"');
    expect(light).toContain('stroke="#f2f2f2"');
    for (const c of dark.match(/#[0-9a-f]{6}/g)! .concat(light.match(/#[0-9a-f]{6}/g)!)) expect(c.slice(1, 3) === c.slice(3, 5) && c.slice(3, 5) === c.slice(5, 7)).toBe(true);
    expect(lineDrawingSvg(d, style({ transparent: true }))).not.toContain('<rect');
  });
});

// ------------------------------------------------------------------------------------------ SVG

/** A small well-formedness check: tags nest and close, attributes are quoted. */
function wellFormed(xml: string): boolean {
  const body = xml.replace(/<\?xml[^>]*\?>/, '');
  const stack: string[] = [];
  const tag = /<(\/?)([a-zA-Z][\w:-]*)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tag.exec(body))) {
    if (/[<>]/.test(body.slice(last, m.index).replace(/&[a-z]+;/g, ''))) return false;
    last = tag.lastIndex;
    if (m[1]) {
      if (stack.pop() !== m[2]) return false;
    } else if (!m[4]) stack.push(m[2]);
  }
  return stack.length === 0 && body.slice(last).trim() === '';
}

describe('the SVG (Y6)', () => {
  const cube = box(0, 0, 0, 100, 100, 100);
  const d = buildLineDrawing([cube], camera(), SIZE.w, SIZE.h, style());

  it('is a valid document in the frame of the camera, with the visible, hidden and silhouette groups', () => {
    const svg = lineDrawingSvg(d, style(), 'Cube & <test>');
    expect(wellFormed(svg)).toBe(true);
    expect(svg).toContain(`viewBox="0 0 ${SIZE.w} ${SIZE.h}"`);
    expect(svg).toContain(`width="${SIZE.w}"`);
    for (const id of ['hidden', 'visible', 'silhouette']) expect(svg).toContain(`<g id="${id}"`);
    expect(svg).toContain('<title>Cube &amp; &lt;test&gt;</title>');
    const paths = [...svg.matchAll(/<path d="([^"]*)"/g)].map((m) => m[1]);
    expect(paths).toHaveLength(3);
    for (const p of paths) expect(/^M-?[\d.]+ -?[\d.]+(L-?[\d.]+ -?[\d.]+|M-?[\d.]+ -?[\d.]+)*$/.test(p)).toBe(true);
  });

  it('is small: a straight edge is one run, not a run of pieces', () => {
    const svg = lineDrawingSvg(d, style());
    // 12 edges: at most one move and one line each.
    expect((svg.match(/M-?[\d.]+ -?[\d.]+/g) ?? []).length).toBeLessThanOrEqual(12);
  });

  it('draws the hidden lines faint, dashed or not at all', () => {
    const faint = lineDrawingSvg(d, style({ hidden: 'FAINT' }));
    const dashed = lineDrawingSvg(d, style({ hidden: 'DASHED', widthHidden: 1 }));
    const removed = lineDrawingSvg(buildLineDrawing([cube], camera(), SIZE.w, SIZE.h, style({ hidden: 'REMOVED' })), style({ hidden: 'REMOVED' }));
    const hiddenGroup = (s: string) => s.match(/<g id="hidden"[^>]*>/)?.[0] ?? '';
    expect(hiddenGroup(faint)).toContain('stroke-opacity="0.3"');
    expect(hiddenGroup(faint)).not.toContain('stroke-dasharray');
    expect(hiddenGroup(dashed)).toContain(`stroke-dasharray="${dashFor(1).join(' ')}"`);
    expect(removed).not.toContain('id="hidden"');
    expect(wellFormed(removed)).toBe(true);
  });

  it('gives the silhouette more width when it is heavy, and the widths in pixels', () => {
    const heavy = lineDrawingSvg(d, style({ widthVisible: 2, heavySilhouette: true }));
    const plain = lineDrawingSvg(d, style({ widthVisible: 2, heavySilhouette: false }));
    expect(heavy.match(/<g id="silhouette"[^>]*stroke-width="([\d.]+)"/)![1]).toBe('3.2');
    expect(plain.match(/<g id="silhouette"[^>]*stroke-width="([\d.]+)"/)![1]).toBe('2');
    expect(heavy.match(/<g id="visible"[^>]*stroke-width="([\d.]+)"/)![1]).toBe('2');
    expect(heavy.match(/<g id="hidden"[^>]*stroke-width="([\d.]+)"/)![1]).toBe('1');
  });
});

// ------------------------------------------------------------------------------------------ canvas and PNG

/** A context that remembers what it was asked to draw. */
function recorder(): { ctx: Stroker; log: { op: string; alpha: number; width: number; dash: number[] }[] } {
  const log: { op: string; alpha: number; width: number; dash: number[] }[] = [];
  let dash: number[] = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    setLineDash(d: number[]) {
      dash = d;
    },
    clearRect() {
      log.push({ op: 'clear', alpha: ctx.globalAlpha, width: 0, dash });
    },
    fillRect() {
      log.push({ op: 'paper', alpha: ctx.globalAlpha, width: 0, dash });
    },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {
      log.push({ op: 'stroke', alpha: ctx.globalAlpha, width: ctx.lineWidth, dash });
    },
  } as unknown as Stroker;
  return { ctx, log };
}

describe('the canvas and the PNG (Y6)', () => {
  const cube = box(0, 0, 0, 100, 100, 100);
  const d = buildLineDrawing([cube], camera(), SIZE.w, SIZE.h, style());

  it('strokes the hidden lines first, faint, then the visible ones, then the silhouette heavier', () => {
    const { ctx, log } = recorder();
    drawLineDrawing(ctx, d, style({ widthVisible: 2, widthHidden: 1 }));
    const strokes = log.filter((l) => l.op === 'stroke');
    expect(strokes.map((s) => s.width)).toEqual([1, 2, 3.2]);
    expect(strokes[0].alpha).toBe(0.3);
    expect(strokes[1].alpha).toBe(1);
    expect(log[1].op).toBe('paper');
  });

  it('dashes the hidden lines, scaled with the picture, and leaves them out when removed', () => {
    const a = recorder();
    drawLineDrawing(a.ctx, d, style({ hidden: 'DASHED', widthHidden: 1 }), 2);
    const hidden = a.log.filter((l) => l.op === 'stroke')[0];
    expect(hidden.dash).toEqual(dashFor(1).map((x) => x * 2));
    expect(hidden.width).toBe(2);
    const b = recorder();
    drawLineDrawing(b.ctx, d, style({ hidden: 'REMOVED' }));
    expect(b.log.filter((l) => l.op === 'stroke')).toHaveLength(2);
  });

  it('has no paper when it is transparent', () => {
    const { ctx, log } = recorder();
    drawLineDrawing(ctx, d, style({ transparent: true }));
    expect(log.some((l) => l.op === 'paper')).toBe(false);
  });

  it('the PNG has the size of the render', async () => {
    const made: { w: number; h: number }[] = [];
    // A stand-in for a canvas: it keeps its size and answers toBlob with a PNG of that size.
    const make = (w: number, h: number): LineCanvas => {
      const c = {
        width: w,
        height: h,
        getContext: () => recorder().ctx,
        toBlob(done: (b: Blob | null) => void) {
          made.push({ w: c.width, h: c.height });
          void encodePng({ width: c.width, height: c.height, data: new Uint8Array(c.width * c.height * 4) }).then((bytes) => done(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' })));
        },
      };
      return c;
    };
    const blob = await lineDrawingPng(d, style(), make);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(Array.from(bytes.slice(1, 4))).toEqual([0x50, 0x4e, 0x47]);
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    expect(view.getUint32(16)).toBe(SIZE.w);
    expect(view.getUint32(20)).toBe(SIZE.h);
    expect(made).toEqual([{ w: SIZE.w, h: SIZE.h }]);
    expect(blob.type).toBe('image/png');
  });
});

// ------------------------------------------------------------------------------------------ strings

describe('the strings of the line drawing (Y6)', () => {
  const keys = (Object.keys(STRINGS.en) as StringKey[]).filter((k) => k.startsWith('rw.lines') || k.startsWith('lines.') || k === 'rw.lines');

  it('every one exists in en and es', () => {
    expect(keys.length).toBeGreaterThan(30);
    for (const k of keys) {
      expect(STRINGS.en[k], k).not.toBe('');
      expect(STRINGS.es[k], k).not.toBe('');
    }
  });

  it('the placeholders are the same in both languages', () => {
    const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    for (const k of keys) expect(holes(STRINGS.es[k]), k).toBe(holes(STRINGS.en[k]));
  });

  it('the options have a name each', () => {
    for (const k of ['rw.linesHidden.FAINT', 'rw.linesHidden.DASHED', 'rw.linesHidden.REMOVED', 'rw.linesTheme.DARK_ON_PAPER', 'rw.linesTheme.LIGHT_ON_DARK', 'rw.linesFiles.BOTH', 'rw.linesFiles.PNG', 'rw.linesFiles.SVG'] as StringKey[]) {
      expect(STRINGS.en[k]).toBeTruthy();
      expect(STRINGS.es[k]).toBeTruthy();
    }
  });
});
