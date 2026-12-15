// Phase W1: the pins of the environment. The page's side of what rt-core's `environment/pins.rs` does: the pins as the project
// keeps them and as the RSB carries them (`ENVP`), the numbers the card is given (the same integrals as the engine's, pinned
// to its values), the directions and the unrolled preview, Place highlight (a mirror ball's reflection lands at the clicked point),
// the store and its undo, the Fast preview's bake, the project file, and the strings in both languages.
//
// Mutations each test was checked to fail on (rule 3), restored after: see docs/ROADMAP.md W1 "Breaks".

import { describe, expect, it } from 'vitest';
import { activeCamera, cameraPosition } from '../src/core/camera';
import {
  directionAngles,
  environmentToWorld,
  highlightDirection,
  highlightPosition,
  isLivePin,
  MAX_ENV_PINS,
  newPin,
  pinDirection,
  pinWire,
  sanitizePins,
  withAdded,
  withChanged,
  withRemoved,
  wirePins,
  worldToEnvironment,
} from '../src/core/env-pins';
import { directionToUv, pinOutline, pinToUv, uvToPin } from '../src/core/env-pins-map';
import { bakePins, buildEnvironment, horizontalLux, rampMap } from '../src/core/env-recipes';
import { environmentMap } from '../src/io/env-export';
import { kelvinTint, pixelDirection, recipeDirection } from '../src/core/env-sky';
import { add, dot, length, normalize, scale, sub, type Vec3 } from '../src/core/math';
import { createInitialState, createStore } from '../src/core/store';
import type { EnvPin, EnvStudio } from '../src/data/environments';
import { ENV_RECIPES } from '../src/data/environments';
import { loadProject, serializeProject } from '../src/io/project';
import { defaultEnvironment, ENVP_PIN_BYTES, projectScene, TAG_ENVP, writeRsb } from '../src/io/rsb';
import { discIntegrals, packPins, PIN_FLOATS, rectIntegrals } from '../src/render/gpu/pins';
import { ENGINE_FEATURE_ENV_PINS, readsEnvPins } from '../src/render/engine';
import * as cmd from '../src/ui/commands';
import { STRINGS, tIn } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { sections as readSections } from './rsb-reader';

const DEG = Math.PI / 180;
const disc = (az: number, el: number, r: number, over: Partial<EnvPin> = {}): EnvPin => ({ shape: 'D', az, el, r, feather: 0.3, stops: 1, k: 6500, ...over });
const rect = (az: number, el: number, w: number, h: number, over: Partial<EnvPin> = {}): EnvPin => ({ shape: 'R', az, el, w, h, feather: 0.3, stops: 1, k: 6500, ...over });

describe('the pins as the engine is given them', () => {
  it('turns discs into shape 0 and rectangles and strips into shape 1, with the colour of the temperature', () => {
    const d = pinWire(disc(10, 20, 8))!;
    expect(d.shape).toBe(0);
    expect(d.size).toEqual([8, 0]);
    expect(pinWire(rect(0, 0, 40, 10))!.shape).toBe(1);
    expect(pinWire({ ...rect(0, 0, 80, 8), shape: 'S' })!.size).toEqual([80, 8]);
    // 6500 K is the neutral white of the map; a warm pin has more red than blue.
    expect(pinWire(disc(0, 0, 5))!.color.map((v) => Math.round(v * 1e3) / 1e3)).toEqual([1, 1, 1]);
    const warm = pinWire(disc(0, 0, 5, { k: 3000 }))!.color;
    expect(warm[0]).toBeGreaterThan(warm[2]);
    expect(warm).toEqual(kelvinTint(3000));
  });

  it('leaves out the pins that are put out, the rings (the engine does not draw them) and the damaged ones', () => {
    const list: EnvPin[] = [disc(0, 0, 5), disc(10, 10, 5, { off: true }), { shape: 'O', az: 0, el: 0, r: 20, rIn: 10, feather: 0.1, stops: 0, k: 6500 }, disc(Number.NaN, 0, 5), rect(30, 30, 20, 10)];
    expect(wirePins(list)).toHaveLength(2);
    expect(isLivePin(list[1])).toBe(false);
    expect(wirePins(undefined)).toEqual([]);
  });

  it('keeps at most the most pins the engine takes', () => {
    const many = Array.from({ length: MAX_ENV_PINS + 5 }, (_, i) => disc(i, 0, 5));
    expect(wirePins(many)).toHaveLength(MAX_ENV_PINS);
    expect(withAdded(many.slice(0, MAX_ENV_PINS), disc(0, 0, 5))).toBeNull();
    expect(withAdded(many.slice(0, MAX_ENV_PINS - 1), disc(0, 0, 5))).toHaveLength(MAX_ENV_PINS);
  });

  it('clamps what a file or a hand put out of range, and drops what is not a pin', () => {
    const [p] = sanitizePins([{ shape: 'R', az: 400, el: 120, w: 9999, h: -3, feather: 7, stops: 99, k: 10, off: true }])!;
    expect(p).toMatchObject({ shape: 'R', az: 400, el: 89, w: 170, h: 1, feather: 1, stops: 8, k: 2000, off: true });
    expect(sanitizePins([{ shape: 'X', az: 0, el: 0, feather: 0, stops: 0, k: 6500 }, null, 4, { shape: 'D' }])).toBeUndefined();
    expect(sanitizePins('nope')).toBeUndefined();
    expect(sanitizePins([])).toBeUndefined();
  });

  it('edits without touching the list it was given', () => {
    const base = [disc(0, 0, 5), rect(30, 30, 20, 10)];
    const changed = withChanged(base, 1, { stops: 2 });
    expect(changed[1].stops).toBe(2);
    expect(base[1].stops).toBe(1);
    expect(withRemoved(base, 0)).toEqual([base[1]]);
    expect(withChanged(base, 9, { stops: 5 })).toEqual(base);
    // A pin switched back on has no `off` at all.
    expect('off' in withChanged([{ ...base[0], off: true }], 0, { off: false })[0]).toBe(false);
  });
});

describe('the RSB', () => {
  const sceneWith = (pins: ReturnType<typeof wirePins>) => {
    const env = { ...defaultEnvironment(), pins };
    return env;
  };
  it('names the section, its bytes and the engine feature', () => {
    expect(TAG_ENVP).toBe('ENVP');
    expect(ENVP_PIN_BYTES).toBe(40);
    expect(ENGINE_FEATURE_ENV_PINS).toBe(2 ** 27);
    expect(readsEnvPins(2 ** 27)).toBe(true);
    expect(readsEnvPins(2 ** 26 - 1)).toBe(false);
    expect(readsEnvPins(undefined)).toBe(false);
    expect(sceneWith([]).pins).toEqual([]);
  });

  it('writes ENVP after ENVR only when there are pins, 40 bytes each, and nothing otherwise', () => {
    const s0 = createInitialState();
    const plain = projectScene(s0, { width: 64, height: 48, maxSamples: 4, maxSeconds: 0 }).scene;
    expect(plain.environment.pins).toBeUndefined();
    expect(readSections(writeRsb(plain)).some((x) => x.tag === TAG_ENVP)).toBe(false);
    const pinned = { ...s0, environment: { ...s0.environment, pins: [disc(35, 40, 6, { stops: 1.5, k: 4000 }), rect(-90, 20, 80, 8, { feather: 0.5, stops: -0.5 }), disc(0, 0, 3, { off: true })] } };
    const scene = projectScene(pinned, { width: 64, height: 48, maxSamples: 4, maxSeconds: 0 }).scene;
    expect(scene.environment.pins).toHaveLength(2);
    const sections = readSections(writeRsb(scene));
    const tags = sections.map((x) => x.tag);
    const at = tags.indexOf(TAG_ENVP);
    expect(at).toBeGreaterThan(0);
    expect(tags[at - 1]).toBe('ENVR');
    expect(sections[at].payload.byteLength).toBe(4 + 2 * ENVP_PIN_BYTES);
    const view = sections[at].payload;
    expect(view.getUint32(0, true)).toBe(2);
    // The first: shape 0, azimuth 35, elevation 40, radius 6, feather 0.3, stops 1.5, the colour of 4000 K.
    expect(view.getUint32(4, true)).toBe(0);
    expect([view.getFloat32(8, true), view.getFloat32(12, true), view.getFloat32(16, true), view.getFloat32(20, true)]).toEqual([35, 40, 6, 0].map(Math.fround));
    expect(view.getFloat32(28, true)).toBeCloseTo(1.5, 6);
    expect(view.getFloat32(32, true)).toBeCloseTo(kelvinTint(4000)[0], 5);
    // The second is a rectangle.
    expect(view.getUint32(4 + ENVP_PIN_BYTES, true)).toBe(1);
  });
});

describe('the numbers the card is given', () => {
  it('has the integrals of closed forms: a hard disc and a hard rectangle', () => {
    const R = 12 * DEG;
    const [u, solid] = discIntegrals(R, 0);
    expect(u).toBeCloseTo(Math.PI * Math.sin(R) ** 2, 5);
    expect(solid).toBeCloseTo(2 * Math.PI * (1 - Math.cos(R)), 5);
    // The solid angle of a rectangle of half-sizes A and B (tangents) seen from the centre of the plane at distance 1.
    const [A, B] = [Math.tan(30 * DEG), Math.tan(10 * DEG)];
    const [ur, sr] = rectIntegrals(A, B, 0);
    expect(sr).toBeCloseTo(4 * Math.atan((A * B) / Math.sqrt(1 + A * A + B * B)), 5);
    // The cosine-weighted one, summed over a plane grid that is not the ring quadrature.
    let sum = 0;
    const n = 1200;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const x = -A + ((i + 0.5) / n) * 2 * A;
      const y = -B + ((j + 0.5) / n) * 2 * B;
      sum += (1 + x * x + y * y) ** -2;
    }
    expect(ur).toBeCloseTo((sum * 4 * A * B) / (n * n), 5);
  });

  it('has the engine’s own radiance on the axis and solid angle (pinned to rt-core’s numbers)', () => {
    // environment/pins_tests.rs PINNED_PEAKS: the same three pins through the engine's integrals.
    const cases: [EnvPin, number, number][] = [
      [disc(0, 30, 6, { feather: 0.25, stops: 1.5 }), 336.4675, 0.026465628],
      [rect(40, 50, 110, 16, { feather: 0.6, stops: 1.5 }), 35.335636, 0.27835777],
      [rect(-70, 10, 30, 20, { feather: 0, stops: -1 }), 8.878208, 0.17983446],
    ];
    for (const [pin, peak, solid] of cases) {
      const wire = pinWire(pin)!;
      const pack = packPins([wire], 1, 0, 0.1)!;
      // The pin's radiance is the colour's green (1) times L; and the flux is L times the solid angle.
      expect(pack.table[13] / peak - 1).toBeCloseTo(0, 4);
      expect(pack.flux / (peak * solid) - 1).toBeCloseTo(0, 3);
    }
  });

  it('lays each pin out in 20 floats: axis and tangents turned by the rotation, the cumulative flux, the radiance, the shape', () => {
    const wires = wirePins([disc(0, 0, 10), rect(90, 0, 40, 10, { stops: 2 })]);
    const pack = packPins(wires, 2, 90, 0.2)!;
    expect(pack.table.length).toBe(2 * PIN_FLOATS);
    expect(pack.count).toBe(2);
    // Azimuth 0 faces -Y, turned by 90 degrees about +Z it faces +X.
    [1, 0, 0].forEach((v, i) => expect(pack.table[i]).toBeCloseTo(v, 5));
    expect(pack.table[3]).toBe(0);
    expect(pack.table[PIN_FLOATS + 3]).toBe(1);
    // Cumulative shares end at exactly one, and the second pin (two stops up, wider) has most of the flux.
    expect(pack.table[11]).toBeGreaterThan(0);
    expect(pack.table[11]).toBeLessThan(pack.table[PIN_FLOATS + 11]);
    expect(pack.table[PIN_FLOATS + 11]).toBe(1);
    // The strength multiplies the radiance.
    const half = packPins(wires, 1, 90, 0.2)!;
    expect(pack.table[12] / half.table[12]).toBeCloseTo(2, 6);
  });

  it('gives the pins all the samples when the environment is black, and a clamped share otherwise', () => {
    const wires = wirePins([disc(0, 0, 10)]);
    expect(packPins(wires, 1, 0, 0)!.share).toBe(1);
    const bright = packPins(wires, 1, 0, 1e6)!.share;
    expect(bright).toBeCloseTo(0.05, 9);
    const dim = packPins(wires, 1, 0, 1e-9)!.share;
    expect(dim).toBeCloseTo(0.95, 9);
    expect(packPins([], 1, 0, 1)).toBeNull();
    expect(packPins(wires, 0, 0, 1)).toBeNull();
  });
});

describe('the frame of a pin', () => {
  it('has directions that go back to their angles', () => {
    for (const [az, el] of [[0, 0], [90, 30], [-135, 60], [179, -45], [20, 88]]) {
      const a = directionAngles(pinDirection({ az, el }));
      expect(a.el).toBeCloseTo(el, 8);
      expect(Math.cos((a.az - az) * DEG)).toBeCloseTo(1, 8);
    }
  });

  it('turns by the environment’s rotation in the engine’s sense, and back', () => {
    // Rotation 90: the image's axis -Y (azimuth 0) is at +X in the world; turned back, it is at -Y again.
    const w = environmentToWorld([0, -1, 0], 90);
    [1, 0, 0].forEach((v, i) => expect(w[i]).toBeCloseTo(v, 9));
    [0, -1, 0].forEach((v, i) => expect(worldToEnvironment([1, 0, 0], 90)[i]).toBeCloseTo(v, 9));
  });

  it('is where the unrolled image says: u = 3/4 - az/360 and v = (90 - el)/180, the engine’s panorama', () => {
    expect(pinToUv({ az: 0, el: 0 })).toEqual([0.75, 0.5]);
    expect(pinToUv({ az: 90, el: 0 })[0]).toBeCloseTo(0.5, 12);
    // The pixel of a 512 x 256 panorama that looks along the pin's axis is the one the pin's uv falls on.
    for (const [az, el] of [[35, 40], [-120, -20], [170, 5]]) {
      const [u, v] = pinToUv({ az, el });
      const x = Math.floor(u * 512);
      const y = Math.floor(v * 256);
      const d = pixelDirection(x, y, 512, 256);
      const axis = recipeDirection(az, el);
      expect((Math.acos(Math.min(1, dot(d, axis))) * 180) / Math.PI).toBeLessThan(1);
    }
    const back = uvToPin(...pinToUv({ az: -77, el: 23 }));
    expect(back.az).toBeCloseTo(-77, 8);
    expect(back.el).toBeCloseTo(23, 8);
    expect(directionToUv([1, 0, 0])).toEqual([0.5, 0.5]);
  });

  it('outlines a disc as the circle of its radius and a rectangle by its gnomonic edge, cut at the seam', () => {
    const p = disc(90, 0, 10);
    const [ring] = pinOutline(p, 64);
    for (const [u, v] of ring) {
      // On the horizon at the centre of the image the circle's radius is the same in u (degrees / 360) and v (degrees / 180).
      expect(Math.hypot((u - 0.5) * 360, (v - 0.5) * 180)).toBeLessThan(11);
    }
    // Azimuth -90 faces the seam of the image (u = 0 and 1): the outline is in two pieces.
    expect(pinOutline(disc(-90 + 180, 0, 10), 64).length).toBeGreaterThanOrEqual(1);
    expect(pinOutline(disc(-90, 0, 20), 64).length).toBe(2);
    const box = pinOutline(rect(90, 0, 40, 20), 40)[0];
    const us = box.map(([u]) => u);
    expect((Math.max(...us) - Math.min(...us)) * 360).toBeCloseTo(40, 0);
  });
});

describe('Place highlight', () => {
  const state = (rotationDeg: number, kind: 'STUDIO' | 'SKY' = 'STUDIO') => {
    const s = createInitialState();
    return { ...s, environment: { ...s.environment, rotationDeg, kind } };
  };

  /** The camera's ray mirrored at the point of a ball, and the world direction a pin put by `highlightPosition` is at. */
  function check(rotationDeg: number, kind: 'STUDIO' | 'SKY' = 'STUDIO') {
    const s = state(rotationDeg, kind);
    const cam = activeCamera(s);
    const eye = cameraPosition(cam);
    const centre = cam.target;
    const R = 0.2 * length(sub(eye, centre));
    const toEye = normalize(sub(eye, centre));
    const reflected = (p: Vec3): Vec3 => {
      const n = normalize(sub(p, centre));
      const d = normalize(sub(p, eye));
      return normalize(sub(d, scale(n, 2 * dot(d, n))));
    };
    // A few points of the visible hemisphere.
    const up: Vec3 = [0, 0, 1];
    const right = normalize([toEye[1] * up[2] - toEye[2] * up[1], toEye[2] * up[0] - toEye[0] * up[2], toEye[0] * up[1] - toEye[1] * up[0]]);
    const upper = normalize([right[1] * toEye[2] - right[2] * toEye[1], right[2] * toEye[0] - right[0] * toEye[2], right[0] * toEye[1] - right[1] * toEye[0]]);
    for (const [a, b] of [[0, 0], [0.5, 0.3], [-0.6, 0.2], [0.2, -0.7], [-0.3, -0.4]]) {
      const n = normalize(add(add(scale(toEye, Math.sqrt(1 - a * a - b * b)), scale(right, a)), scale(upper, b)));
      const p = add(centre, scale(n, R));
      const at = highlightPosition(s, p, n)!;
      // The world direction of the pin in the engine: its axis turned by the rotation (the sky is not turned).
      const world = environmentToWorld(pinDirection(at), kind === 'SKY' ? 0 : rotationDeg);
      expect(dot(world, reflected(p))).toBeGreaterThan(1 - 1e-9);
      // And the mirror ball: of all the points of the visible hemisphere, the one whose reflection is nearest the pin is the clicked one.
      let best = 0;
      let bestDot = -2;
      const grid = 120;
      for (let i = 0; i <= grid; i++) {
        for (let j = 0; j <= grid; j++) {
          const x = -0.95 + (1.9 * i) / grid;
          const y = -0.95 + (1.9 * j) / grid;
          if (x * x + y * y > 0.95) continue;
          const nq = normalize(add(add(scale(toEye, Math.sqrt(1 - x * x - y * y)), scale(right, x)), scale(upper, y)));
          const q = add(centre, scale(nq, R));
          const dq = dot(reflected(q), world);
          if (dq > bestDot) {
            bestDot = dq;
            best = Math.hypot(x - a, y - b);
          }
        }
      }
      expect(best).toBeLessThan(0.03);
    }
  }

  it('puts the pin where a mirror ball’s reflection lands at the clicked point, with no rotation', () => check(0));
  it('and with the environment turned, as the engine turns the pins', () => {
    check(35);
    check(-110);
  });
  it('and not turned for the sky', () => check(60, 'SKY'));

  it('is the camera’s ray mirrored about the normal, in the world', () => {
    const s = state(0);
    const eye = cameraPosition(activeCamera(s));
    const p: Vec3 = [10, 20, 30];
    const n = normalize([0, 0, 1]);
    const r = highlightDirection(s, p, n)!;
    const d = normalize(sub(p, eye));
    expect(r[2]).toBeCloseTo(-d[2], 9);
    expect(r[0]).toBeCloseTo(d[0], 9);
    // A degenerate normal gives nothing.
    expect(highlightDirection(s, p, [0, 0, 0])).toBeNull();
  });
});

describe('in the store', () => {
  const ctx = () => {
    const toasts: string[] = [];
    const ui = createUiStore();
    return { store: createStore(createInitialState()), ui: { ...ui, toast: (m: string) => toasts.push(m) }, services: {} as never, toasts };
  };

  it('adds, edits, moves and removes pins, each one an undo step', () => {
    const c = ctx();
    const before = c.store.get().environment;
    cmd.addEnvPin(c as never, 'D');
    cmd.addEnvPin(c as never, 'S');
    expect(c.store.get().environment.pins).toHaveLength(2);
    expect(c.store.get().environment.pins![1].shape).toBe('S');
    cmd.editEnvPin(c as never, 0, { stops: 2.5 }, 'env.pin.stops');
    expect(c.store.get().environment.pins![0].stops).toBe(2.5);
    cmd.moveEnvPin(c as never, 1, 200, 95);
    // The azimuth wraps and the elevation is kept off the pole.
    expect(c.store.get().environment.pins![1].az).toBeCloseTo(-160, 9);
    expect(c.store.get().environment.pins![1].el).toBe(89);
    cmd.removeEnvPin(c as never, 0);
    expect(c.store.get().environment.pins).toHaveLength(1);
    cmd.removeEnvPin(c as never, 0);
    expect(c.store.get().environment.pins).toBeUndefined();
    for (let i = 0; i < 6; i++) c.store.undo();
    expect(c.store.get().environment).toEqual(before);
    c.store.redo();
    expect(c.store.get().environment.pins).toHaveLength(1);
  });

  it('joins a drag into one undo step, named for the pin', () => {
    const c = ctx();
    cmd.addEnvPin(c as never, 'D');
    const base = c.store.get().environment.pins![0];
    for (let i = 1; i <= 10; i++) cmd.moveEnvPin(c as never, 0, base.az + i, base.el + i, 'drag-1');
    expect(c.store.get().environment.pins![0].az).toBeCloseTo(base.az + 10, 9);
    c.store.undo();
    expect(c.store.get().environment.pins![0]).toEqual(base);
    // Undo again takes the pin itself away: the drag was one step.
    c.store.undo();
    expect(c.store.get().environment.pins).toBeUndefined();
  });

  it('refuses the pin past the most the engine takes, and says so', () => {
    const c = ctx();
    for (let i = 0; i < MAX_ENV_PINS; i++) cmd.addEnvPin(c as never, 'D');
    expect(c.store.get().environment.pins).toHaveLength(MAX_ENV_PINS);
    cmd.addEnvPin(c as never, 'R');
    expect(c.store.get().environment.pins).toHaveLength(MAX_ENV_PINS);
    expect(c.toasts).toEqual([tIn('en', 'env.pins.full', { max: MAX_ENV_PINS })]);
  });

  it('ignores a pin that is not there', () => {
    const c = ctx();
    const before = c.store.get();
    cmd.editEnvPin(c as never, 3, { stops: 1 }, 'env.pin.stops');
    cmd.moveEnvPin(c as never, 3, 1, 1);
    cmd.removeEnvPin(c as never, 3);
    expect(c.store.get()).toBe(before);
  });

  it('arms Place highlight with a click on the button and again to put it away', () => {
    const c = ctx();
    cmd.addEnvPin(c as never, 'D');
    cmd.pickPinHighlight(c as never, 0);
    expect(c.ui.get().pickMode).toEqual({ kind: 'highlight', pin: 0 });
    cmd.pickPinHighlight(c as never, 0);
    expect(c.ui.get().pickMode).toBeNull();
  });

  it('places the pin by a click on a part: where the camera’s ray, mirrored, comes from, in one undo step', () => {
    const c = ctx();
    cmd.addEnvPin(c as never, 'D');
    const s = c.store.get();
    const point: Vec3 = [0, 0, 20];
    const normal: Vec3 = [0, 0, 1];
    cmd.placePinHighlight(c as never, 0, 'n1', point, normal);
    const want = highlightPosition(s, point, normal)!;
    const got = c.store.get().environment.pins![0];
    expect(got.az).toBeCloseTo(want.az, 9);
    expect(got.el).toBeCloseTo(want.el, 9);
    expect(c.toasts.some((m) => m.includes('1'))).toBe(true);
    c.store.undo();
    expect(c.store.get().environment.pins![0].az).not.toBeCloseTo(want.az, 3);
  });

  it('says nothing could be reflected when the normal is degenerate', () => {
    const c = ctx();
    cmd.addEnvPin(c as never, 'D');
    const before = c.store.get();
    cmd.placePinHighlight(c as never, 0, 'n1', [0, 0, 0], [0, 0, 0]);
    expect(c.store.get()).toBe(before);
    expect(c.toasts).toHaveLength(1);
  });

  it('travels with the project file, a project of before W1 has none, and a damaged list is read as the pins that read right', async () => {
    const s = createInitialState();
    expect(s.environment.pins).toBeUndefined();
    const withPins = { ...s, environment: { ...s.environment, pins: [disc(10, 20, 8), rect(-30, 40, 50, 9, { off: true })] } };
    const text = await serializeProject(withPins).text();
    expect(loadProject(text).state.environment.pins).toEqual(withPins.environment.pins);
    expect(loadProject(await serializeProject(s).text()).state.environment.pins).toBeUndefined();
    const doc = JSON.parse(text) as { state: { environment: { pins: unknown[] } } };
    doc.state.environment.pins = [{ shape: 'D', az: 5, el: 5, r: 4, feather: 0.1, stops: 0, k: 6500 }, { shape: 'Q' }, 'x'];
    expect(loadProject(JSON.stringify(doc)).state.environment.pins).toHaveLength(1);
    doc.state.environment.pins = [{ shape: 'Q' }];
    expect(loadProject(JSON.stringify(doc)).state.environment.pins).toBeUndefined();
  });
});

describe('the Fast preview’s bake', () => {
  it('adds a pin where it is and nothing elsewhere, and gives a card that faces it the illuminance its stops say', () => {
    const base = rampMap(512, 256, 0, 0, 0);
    const p = disc(0, 40, 10, { stops: 1, feather: 0.4 });
    const baked = bakePins(base, [p]);
    expect(baked.width).toBe(1024);
    // The illuminance on a card that faces the pin: pi * 2^stops.
    const axis = recipeDirection(0, 40);
    let e = 0;
    for (let y = 0; y < baked.height; y++) {
      const th = (Math.PI * (y + 0.5)) / baked.height;
      const omega = ((2 * Math.PI) / baked.width) * (Math.cos((Math.PI * y) / baked.height) - Math.cos((Math.PI * (y + 1)) / baked.height));
      for (let x = 0; x < baked.width; x++) {
        const d = pixelDirection(x, y, baked.width, baked.height);
        e += baked.rgb[3 * (y * baked.width + x) + 1] * Math.max(0, dot(d, axis)) * omega;
        void th;
      }
    }
    expect(e / (Math.PI * 2)).toBeCloseTo(1, 2);
    // Far from the pin the map is the base.
    const [u, v] = pinToUv({ az: 180, el: -40 });
    expect(baked.rgb[3 * (Math.floor(v * baked.height) * baked.width + Math.floor(u * baked.width))]).toBe(0);
  });

  it('changes nothing for no pins, a pin put out, or a ring', () => {
    const base = rampMap(64, 32, 0.1, 0.3, 0.6);
    expect(bakePins(base, undefined)).toBe(base);
    expect(bakePins(base, [disc(0, 0, 5, { off: true })])).toBe(base);
    expect(bakePins(base, [{ shape: 'O', az: 0, el: 0, r: 10, rIn: 5, feather: 0.1, stops: 0, k: 6500 }])).toBe(base);
  });

  it('is what a recipe has for its own pin: the same pin painted on black is the recipe’s light', () => {
    // The 'ring light' recipe's pins are painted by the same code; a pin of the editor is a recipe pin that stays editable.
    const recipe = ENV_RECIPES.find((r) => r.key === 'STUDIO_SOFTBOX_PAIR_45')!;
    const studio = recipe.build as EnvStudio;
    const pins = studio.pins.filter((q) => q.shape !== 'O');
    expect(pins.length).toBeGreaterThan(0);
    const mine = bakePins(rampMap(1024, 512, 0, 0, 0), pins);
    // The recipe without its fields (an ambient dome) is its pins alone: the same code paints them, pixel for pixel.
    const theirs = buildEnvironment({ ...recipe, build: { ...studio, fields: [], pins } }, 1024);
    expect(horizontalLux(mine) / horizontalLux(theirs)).toBeCloseTo(1, 6);
    const peak = (m: { rgb: Float32Array }) => m.rgb.reduce((a, v) => Math.max(a, v), 0);
    expect(peak(mine) / peak(theirs)).toBeCloseTo(1, 6);
  });
});

describe('saving the environment', () => {
  it('has the pins painted on it, with the strength where the base has it', async () => {
    const s = createInitialState();
    const pin = disc(0, 40, 10, { stops: 1 });
    const plain = await environmentMap({ ...s.environment, strength: 0.5 }, 512);
    const pinned = await environmentMap({ ...s.environment, strength: 0.5, pins: [pin] }, 512);
    expect(pinned.width).toBe(512);
    // The dome carries the strength in its pixels, and so do the pins: the light they add to a card that faces up is half.
    const pinsOnly = bakePins(rampMap(512, 256, 0, 0, 0), [pin], 512);
    const added = horizontalLux(pinned) - horizontalLux(plain);
    expect(added / horizontalLux(pinsOnly)).toBeCloseTo(0.5, 3);
    // No pins, no change; a pin put out is none.
    expect((await environmentMap({ ...s.environment, pins: [{ ...pin, off: true }] }, 512)).rgb).toEqual((await environmentMap(s.environment, 512)).rgb);
  });
});

describe('the strings', () => {
  const KEYS = Object.keys(STRINGS.en).filter((k) => /^(env\.pins?\b|env\.pin\.|viewport\.pickHighlight|undo\.pin)/.test(k));
  it('has every pin string in English and in Spanish, with the same {names}', () => {
    expect(KEYS.length).toBeGreaterThan(30);
    for (const k of KEYS) {
      const [en, es] = [STRINGS.en[k as keyof typeof STRINGS.en], STRINGS.es[k as keyof typeof STRINGS.es]];
      expect(en.length, k).toBeGreaterThan(0);
      expect(es.length, k).toBeGreaterThan(0);
      const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      expect(names(es), k).toEqual(names(en));
    }
  });

  it('fills the undo entries with the pin’s number', () => {
    expect(tIn('en', 'undo.pinMove', { n: 3 })).toBe('Move pin 3');
    expect(tIn('es', 'undo.pinMove', { n: 3 })).toBe('Mover el pin 3');
    expect(tIn('en', 'viewport.pickHighlight', { n: 2 })).toContain('pin 2');
  });
});

describe('newPin', () => {
  it('makes soft pins of each shape in the middle of the ranges', () => {
    expect(newPin('D')).toMatchObject({ shape: 'D', r: 12, k: 6500 });
    expect(newPin('S')).toMatchObject({ shape: 'S', w: 80, h: 8 });
    expect(newPin('R', 20, 50)).toMatchObject({ shape: 'R', az: 20, el: 50, w: 40, h: 25 });
    for (const shape of ['D', 'R', 'S'] as const) expect(pinWire(newPin(shape))).not.toBeNull();
  });
});
