// Per-object screen quads (phase Y16): the numbers of a known camera and a known quad, the quad's homography, and, with the
// engine built, their agreement with the part-id pass of the same render (the part's pixels are inside its quad).

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { applyHomography, convexHull, faceQuad, flatness, homographyOf, matrix3d, minAreaRectangle, partsOfScene, projectorOf, quadsOf, type Vec2, type Vec3 } from '../src/cli/quads';
import { projectSceneOf } from '../src/cli/project-job';
import { instanceFromPreset } from '../src/core/materials';
import { OPTICS_NEUTRAL } from '../src/core/optics';
import { registerMesh } from '../src/core/meshes';
import { parsePasses } from '../src/core/passes-file';
import type { ModelPayload, SceneNode } from '../src/core/scene';
import { createInitialState, reduce, type ProjectState } from '../src/core/store';
import type { RsbCamera } from '../src/io/rsb';
import { serializeProject } from '../src/io/project';
import { writeRsb } from '../src/io/rsb';
import { cadBox } from './cad-fixtures';

const tmp: string[] = [];
afterAll(() => tmp.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A camera 1 m in front of the origin looking along +Y, a 50 mm lens on a 36 mm sensor (nothing else). */
const camera = (extra: Partial<RsbCamera> = {}): RsbCamera => ({ position: [0, -1000, 0], target: [0, 0, 0], up: [0, 0, 1], focalMm: 50, sensorMm: 36, fstop: 0, focusDist: 1000, ortho: false, orthoWidth: 1000, ...extra });

describe('the camera of the render', () => {
  it('puts a known point at the known pixel (50 mm lens, 36 mm sensor, 1000 x 500)', () => {
    const cam = projectorOf(camera(), 1000, 500);
    expect(cam.kind).toBe('perspective');
    const centre = cam.project([0, 0, 0])!;
    expect([centre.x, centre.y, centre.depth]).toEqual([500, 250, 1000]);
    // 100 mm right and 50 mm up at 1000 mm: 5 mm and 2.5 mm on the sensor, 18 mm high at this aspect.
    const p = cam.project([100, 0, 50])!;
    expect(p.x).toBeCloseTo((0.5 + 5 / 36) * 1000, 9);
    expect(p.y).toBeCloseTo((0.5 - 2.5 / 18) * 500, 9);
    // Behind the camera there is nothing.
    expect(cam.project([0, -2000, 0])).toBeNull();
  });

  it('follows the lens shift (a shifted frame moves the picture the other way) and the sensor on the longer side', () => {
    const shifted = projectorOf(camera({ lens: { shiftXMm: 2, shiftYMm: -3 } as RsbCamera['lens'] }), 1000, 500).project([0, 0, 0])!;
    expect(shifted.x).toBeCloseTo((0.5 - 2 / 36) * 1000, 9);
    expect(shifted.y).toBeCloseTo((0.5 - 3 / 18) * 500, 9);
    // A portrait image: the 36 mm is its height.
    const tall = projectorOf(camera(), 500, 1000).project([100, 0, 50])!;
    expect(tall.x).toBeCloseTo((0.5 + 5 / 18) * 500, 9);
    expect(tall.y).toBeCloseTo((0.5 - 2.5 / 36) * 1000, 9);
  });

  it('is orthographic when the camera is: the width of the view across the image', () => {
    const p = projectorOf(camera({ ortho: true, orthoWidth: 1000 }), 1000, 500).project([100, 300, 50])!;
    expect(p.x).toBeCloseTo(600, 9);
    expect(p.y).toBeCloseTo((0.5 - (50 * 2) / 1000) * 500, 9);
  });
});

describe('the face of a flat part', () => {
  // A 100 x 2 x 60 mm slab at the origin, its front (towards the camera at -Y) at y = -1.
  const slab = (): Float64Array => {
    const out: number[] = [];
    for (const x of [-50, 50]) for (const y of [-1, 1]) for (const z of [-30, 30]) out.push(x, y, z);
    return Float64Array.from(out);
  };

  it('has the corners a known camera gives it, top-left first', () => {
    const cam = projectorOf(camera(), 1000, 500);
    const face = faceQuad(slab(), cam)!;
    expect(face.sizeMm[0]).toBeCloseTo(100, 6);
    expect(face.sizeMm[1]).toBeCloseTo(60, 6);
    expect(face.thicknessMm).toBeCloseTo(2, 6);
    expect(face.normal.map((v) => Math.round(v * 1e6) / 1e6 + 0)).toEqual([0, -1, 0]);
    // The front face at y = -1 is 999 mm from the lens: x on the sensor = 50 · X / 999.
    const px = (X: number) => (0.5 + (50 * X) / 999 / 36) * 1000;
    const py = (Z: number) => (0.5 - (50 * Z) / 999 / 18) * 500;
    const got = face.corners.map((c) => cam.project(c)!).map((q) => [q.x, q.y]);
    const want = [
      [px(-50), py(30)],
      [px(50), py(30)],
      [px(50), py(-30)],
      [px(-50), py(-30)],
    ];
    got.forEach((g, i) => {
      expect(g[0], `corner ${i} x`).toBeCloseTo(want[i][0], 6);
      expect(g[1], `corner ${i} y`).toBeCloseTo(want[i][1], 6);
    });
  });

  it('keeps its picture upright on a part turned a quarter: the up is the axis along +Z', () => {
    // The same slab turned 90 degrees about the view axis: now 60 across and 100 up.
    const turned = Float64Array.from(Array.from({ length: slab().length / 3 }, (_, i) => [-slab()[3 * i + 2], slab()[3 * i + 1], slab()[3 * i]]).flat());
    const cam = projectorOf(camera(), 1000, 500);
    const face = faceQuad(turned, cam)!;
    expect(face.sizeMm[0]).toBeCloseTo(60, 6);
    expect(face.sizeMm[1]).toBeCloseTo(100, 6);
    expect(face.corners[0][0]).toBeLessThan(face.corners[1][0]);
    expect(face.corners[0][2]).toBeGreaterThan(face.corners[3][2]);
  });

  it('is told apart from a thick part by its flatness', () => {
    expect(flatness(slab())!.ratio).toBeCloseTo(2 / 100, 6);
    const cube = Float64Array.from([-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].flatMap((z) => [x, y, z]))));
    expect(flatness(cube)!.ratio).toBeCloseTo(1, 6);
  });

  it('has a homography that carries the content box to the quad and every point of the face with it', () => {
    const cam = projectorOf(camera({ position: [300, -900, 200] }), 1000, 500);
    const face = faceQuad(slab(), cam)!;
    const quad = face.corners.map((c) => {
      const q = cam.project(c)!;
      return [q.x, q.y] as Vec2;
    });
    const [w, h] = [200, 120];
    const H = homographyOf(w, h, quad)!;
    [[0, 0], [w, 0], [w, h], [0, h]].forEach(([x, y], i) => {
      const [u, v] = applyHomography(H, x, y);
      expect(u).toBeCloseTo(quad[i][0], 6);
      expect(v).toBeCloseTo(quad[i][1], 6);
    });
    // A point a third across and two fifths down the face, in 3-D, seen by the camera: where the homography says.
    const [tl, tr, , bl] = face.corners;
    const world: Vec3 = [0, 1, 2].map((k) => tl[k] + (1 / 3) * (tr[k] - tl[k]) + (2 / 5) * (bl[k] - tl[k])) as Vec3;
    const seen = cam.project(world)!;
    const [u, v] = applyHomography(H, w / 3, (2 * h) / 5);
    expect(u).toBeCloseTo(seen.x, 6);
    expect(v).toBeCloseTo(seen.y, 6);
  });

  it('writes the CSS matrix3d of the homography in column order', () => {
    const H = homographyOf(100, 50, [[10, 20], [210, 20], [210, 120], [10, 120]])!;
    // A plain translation and scale by 2: no perspective terms.
    expect(matrix3d(H)).toBe('matrix3d(2,0,0,0,0,2,0,0,0,0,1,0,10,20,0,1)');
    const persp = matrix3d([1, 0, 0, 0, 1, 0, 0.001, 0.002, 1]);
    expect(persp).toBe('matrix3d(1,0,0,0.001,0,1,0,0.002,0,0,1,0,0,0,0,1)');
  });

  it('finds the smallest rectangle round an outline, however it is turned', () => {
    const a = (30 * Math.PI) / 180;
    const pts: Vec2[] = [[0, 0], [8, 0], [8, 3], [0, 3]].map(([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)] as Vec2);
    const r = minAreaRectangle(convexHull(pts));
    const sides = [r.along[1] - r.along[0], r.across[1] - r.across[0]].sort((p, q) => p - q);
    expect(sides[0]).toBeCloseTo(3, 9);
    expect(sides[1]).toBeCloseTo(8, 9);
  });
});

// --- a project with a screen --------------------------------------------------------------------------------------------

let counter = 0;
/** A project of boxes: [name, size (mm), position of the centre]; every part is the unit box scaled, as a CAD reader gives it. */
function boxesProject(parts: [string, Vec3, Vec3][]): ProjectState {
  const box = cadBox();
  const nodes: Record<string, SceneNode> = {};
  const model: SceneNode = { id: 'model', name: 'model', kind: 'MODEL', parent: null, children: [], transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, visible: true, locked: false };
  nodes.model = model;
  parts.forEach(([name, size, at], i) => {
    const id = `p${i}`;
    nodes[id] = {
      id,
      name,
      kind: 'PART',
      parent: 'model',
      children: [],
      transform: { position: at, rotation: [0, 0, 0], scale: size },
      visible: true,
      locked: false,
      mesh: registerMesh(`test:quads:${++counter}`, { ...box.data, positions: Float32Array.from(box.data.positions) }),
      material: 'm1',
      smooth: true,
      faceRanges: box.faces,
    };
    model.children.push(id);
  });
  const payload: ModelPayload = { nodes, roots: ['model'], materials: { m1: instanceFromPreset('m1', 'GOLD', 100)! } };
  const added = reduce(createInitialState(), { type: 'scene/addModel', payload, replace: true });
  // Seen from the front, the way a device's screen faces its viewer.
  return reduce(reduce(added, { type: 'camera/view', view: 'FRONT' }), { type: 'camera/frame' });
}

const SCREEN: [string, Vec3, Vec3] = ['Screen', [100, 2, 60], [0, 0, 40]];
const BLOCKER: [string, Vec3, Vec3] = ['Blocker', [60, 4, 100], [30, -30, 50]];

describe('the quads of a project', () => {
  it('names the parts, boxes every one and gives the flat one its face, seen by the render\'s own camera', () => {
    const state = boxesProject([SCREEN, ['Body', [100, 60, 40], [0, 80, 20]]]);
    const made = projectSceneOf(state, { width: 960, height: 540 });
    const { cam, parts } = quadsOf(made, state.scene.nodes, 960, 540);
    expect(parts.map((p) => p.name)).toEqual(['Screen', 'Body']);
    const [screen, body] = parts;
    expect(body.planar).toBeNull();
    expect(body.bbox).not.toBeNull();
    expect(screen.partIds.length).toBeGreaterThan(0);
    // Its quad is the projection of its face's corners by the camera the scene writes.
    const q = screen.planar!.quad!;
    expect(q).toHaveLength(4);
    const direct = projectorOf(made.scene.camera, 960, 540);
    expect(direct.kind).toBe(cam.kind);
    // Top-left is left of top-right and above bottom-left; the box of the part holds the quad.
    expect(q[0][0]).toBeLessThan(q[1][0]);
    expect(q[0][1]).toBeLessThan(q[3][1]);
    const box = screen.bbox!;
    for (const [x, y] of q) {
      expect(x).toBeGreaterThanOrEqual(box.x - 1e-6);
      expect(x).toBeLessThanOrEqual(box.x + box.width + 1e-6);
      expect(y).toBeGreaterThanOrEqual(box.y - 1e-6);
      expect(y).toBeLessThanOrEqual(box.y + box.height + 1e-6);
    }
    expect(screen.planar!.sizeMm[0]).toBeCloseTo(100, 3);
    expect(screen.planar!.sizeMm[1]).toBeCloseTo(60, 3);
    expect(screen.planar!.matrix3d).toMatch(/^matrix3d\(/);
    expect(screen.onScreen).toBe(true);
  });

  it('takes a part for a screen when it is named, however thick, and not otherwise', () => {
    const state = boxesProject([['Thick', [60, 40, 40], [0, 0, 20]]]);
    const made = projectSceneOf(state, { width: 640, height: 360 });
    expect(quadsOf(made, state.scene.nodes, 640, 360).parts[0].planar).toBeNull();
    const named = quadsOf(made, state.scene.nodes, 640, 360, { screenParts: ['thick'] }).parts[0].planar!;
    expect(named.named).toBe(true);
    expect(named.quad).toHaveLength(4);
    // A looser flatness threshold takes a flat-enough part by itself; a part list narrows the answer.
    expect(quadsOf(made, state.scene.nodes, 640, 360, { flatRatio: 0.9 }).parts[0].planar).not.toBeNull();
    expect(quadsOf(made, state.scene.nodes, 640, 360, { only: ['nothing'] }).parts).toEqual([]);
  });

  it('leaves the studio\'s own pieces out and groups the instances of a part', () => {
    const state = boxesProject([SCREEN]);
    const made = projectSceneOf(state, { width: 640, height: 360 });
    const groups = partsOfScene(made, state.scene.nodes);
    expect(groups.map((g) => g.name)).toEqual(['Screen']);
  });
});

// --- with the engine: the quad against the part-id pass ---------------------------------------------------------------------------

const rt = [process.env.REPACKSHOT_RT, 'engine/target/release/rt.exe', 'engine/target/release/rt'].find((p) => p && existsSync(p));

/** The part-id plane of a render of `state` at `width` x `height`, 1 sample. */
function partIdPlane(state: ProjectState, width: number, height: number): Uint32Array {
  const dir = mkdtempSync(join(tmpdir(), 'y16-'));
  tmp.push(dir);
  const made = projectSceneOf(state, { width, height, samples: 1, passes: ['partId'] });
  writeFileSync(join(dir, 'q.rsb'), writeRsb(made.scene));
  const r = spawnSync(rt!, [join(dir, 'q.rsb'), '-o', join(dir, 'q.png'), '--samples', '1', '--ai-inputs', join(dir, 'q')], { encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
  const rpp = readFileSync(join(dir, 'q.rpp'));
  return parsePasses(rpp.buffer.slice(rpp.byteOffset, rpp.byteOffset + rpp.byteLength) as ArrayBuffer).passes.partId as Uint32Array;
}

/** Whether a pixel centre is inside a convex quad (corners in order) grown by `slack` pixels. */
function inside(quad: readonly Vec2[], x: number, y: number, slack: number): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = quad[i];
    const [bx, by] = quad[(i + 1) % 4];
    const l = Math.hypot(bx - ax, by - ay);
    const side = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / l;
    const s = side > slack ? 1 : side < -slack ? -1 : 0;
    if (s !== 0) {
      if (sign !== 0 && s !== sign) return false;
      sign = s;
    }
  }
  return true;
}
const area = (q: readonly Vec2[]): number => Math.abs(q.reduce((a, p, i) => a + (p[0] * q[(i + 1) % 4][1] - q[(i + 1) % 4][0] * p[1]), 0)) / 2;

describe.skipIf(!rt)('the quads against the part-id pass of the engine', () => {
  const [W, H] = [480, 270];

  it('cover the part\'s pixels: every pixel of the screen is inside its quad, and the quad is no larger than the screen', () => {
    const state = boxesProject([SCREEN, ['Body', [100, 60, 40], [0, 80, 20]]]);
    const made = projectSceneOf(state, { width: W, height: H });
    const plane = partIdPlane(state, W, H);
    const { parts } = quadsOf(made, state.scene.nodes, W, H, {}, plane);
    const screen = parts.find((p) => p.name === 'Screen')!;
    const quad = screen.planar!.quad!;
    const ids = new Set(screen.partIds);
    let pixels = 0;
    let outside = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!ids.has(plane[y * W + x])) continue;
        pixels++;
        if (!inside(quad, x + 0.5, y + 0.5, 1.5)) outside++;
      }
    }
    expect(pixels, 'the screen is in the image').toBeGreaterThan(500);
    expect(outside, 'pixels of the screen outside its quad').toBe(0);
    // The quad is the face, so it is about the pixels the screen has (its thin sides add a sliver).
    expect(pixels / area(quad)).toBeGreaterThan(0.93);
    expect(pixels / area(quad)).toBeLessThan(1.08);
    // The box agrees too: it is the part's pixels, within a pixel.
    let x0 = W;
    let x1 = 0;
    let y0 = H;
    let y1 = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (ids.has(plane[y * W + x])) [x0, x1, y0, y1] = [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)];
    expect(screen.bbox!.x).toBeLessThanOrEqual(x0 + 1);
    expect(screen.bbox!.x).toBeGreaterThan(x0 - 2.5);
    expect(screen.bbox!.x + screen.bbox!.width).toBeGreaterThanOrEqual(x1);
    expect(screen.bbox!.y).toBeLessThanOrEqual(y0 + 1);
    expect(screen.bbox!.y + screen.bbox!.height).toBeGreaterThanOrEqual(y1);
    expect(screen.visibility!.fraction).toBeGreaterThan(0.95);
  }, 120_000);

  it('follow the lens shift and the frame of a camera: a shifted, 4:3 view still has the screen\'s pixels inside its quad', () => {
    let state = boxesProject([SCREEN]);
    const id = state.camera.active;
    const cam = state.camera.cameras[id];
    state = reduce(state, { type: 'camera/set', id, patch: { optics: { ...(cam.optics ?? OPTICS_NEUTRAL), shiftXMm: 3, shiftYMm: -2 }, aspect: { w: 4, h: 3 } as typeof cam.aspect } });
    const [w, h] = [400, 300];
    const made = projectSceneOf(state, { width: w, height: h });
    expect(made.scene.camera.lens?.shiftXMm).toBe(3);
    const plane = partIdPlane(state, w, h);
    const screen = quadsOf(made, state.scene.nodes, w, h).parts[0];
    const ids = new Set(screen.partIds);
    let pixels = 0;
    let outside = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!ids.has(plane[y * w + x])) continue;
        pixels++;
        if (!inside(screen.planar!.quad!, x + 0.5, y + 0.5, 1.5)) outside++;
      }
    }
    expect(pixels).toBeGreaterThan(300);
    expect(outside).toBe(0);
    expect(pixels / area(screen.planar!.quad!)).toBeGreaterThan(0.93);
    expect(pixels / area(screen.planar!.quad!)).toBeLessThan(1.08);
  }, 120_000);

  it('say how much of a part something else hides', () => {
    const state = boxesProject([SCREEN, BLOCKER]);
    const made = projectSceneOf(state, { width: W, height: H });
    const plane = partIdPlane(state, W, H);
    const { parts } = quadsOf(made, state.scene.nodes, W, H, {}, plane);
    const screen = parts.find((p) => p.name === 'Screen')!.visibility!;
    const blocker = parts.find((p) => p.name === 'Blocker')!.visibility!;
    // The blocker, in front, covers the right half and a bit of the screen: about half of it is left.
    expect(screen.fraction!).toBeGreaterThan(0.3);
    expect(screen.fraction!).toBeLessThan(0.7);
    expect(blocker.fraction!).toBeGreaterThan(0.95);
    expect(screen.footprintPixels).toBeGreaterThan(screen.visiblePixels);
  }, 120_000);
});

// The built command, end to end.
const cli = 'dist-cli/repackshot-cli.mjs';
describe.skipIf(!existsSync(cli))('repackshot-cli quads', () => {
  it('writes the quads of a project\'s camera as JSON, and names the parts it was told to take for screens', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'y16c-'));
    tmp.push(dir);
    const file = join(dir, 'device.repack.json');
    writeFileSync(file, new Uint8Array(await serializeProject(boxesProject([SCREEN, ['Body', [100, 60, 40], [0, 80, 20]]])).arrayBuffer()));
    const out = join(dir, 'quads.json');
    const r = spawnSync(process.execPath, [cli, 'quads', file, '-o', out, '--size', '960x540', '--screen-parts', 'Body,Nope', '--no-update-check'], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    const json = JSON.parse(readFileSync(out, 'utf8')) as { image: { width: number; height: number }; projection: string; parts: { name: string; bbox: { width: number }; planar: { named: boolean; quad: number[][]; matrix3d: string } | null }[]; notes?: string[] };
    expect(json.image).toEqual({ width: 960, height: 540 });
    expect(json.projection).toBe('perspective');
    expect(json.parts.map((p) => p.name)).toEqual(['Screen', 'Body']);
    expect(json.parts[0].planar!.quad).toHaveLength(4);
    expect(json.parts[1].planar!.named).toBe(true);
    expect(json.notes).toEqual(['--screen-parts: no part named "Nope"']);
    // The same numbers the library gives for the same project.
    const state = boxesProject([SCREEN, ['Body', [100, 60, 40], [0, 80, 20]]]);
    const direct = quadsOf(projectSceneOf(state, { width: 960, height: 540 }), state.scene.nodes, 960, 540).parts[0];
    json.parts[0].planar!.quad.forEach((c, i) => {
      expect(c[0]).toBeCloseTo(direct.planar!.quad![i][0], 6);
      expect(c[1]).toBeCloseTo(direct.planar!.quad![i][1], 6);
    });
    expect(spawnSync(process.execPath, [cli, 'quads', file, '--camera', 'all', '--no-update-check'], { encoding: 'utf8' }).status).toBe(2);
  }, 60_000);
});
