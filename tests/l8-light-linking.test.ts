// Phase L8: the fine control of a light: diffuse and specular weights, light and shadow linking by part, solo and flicker.
// The engine (rt-core, tested there) and the GPU shader (tools/gpu-check.mjs) light; the page decides what each light says:
// this checks what travels in the RSB (the `LLNK` section), the masks, the flicker's determinism, the solo, the strings and the undo.

import { describe, expect, it } from 'vitest';
import { evaluate } from '../src/core/animation';
import { flickerFactor, hasLightControl, litUnderSolo, lightWeights, toggleSolo, togglePart, FLICKER_DEFAULTS } from '../src/core/light-links';
import { createStore, type ProjectState } from '../src/core/store';
import { allParts } from '../src/core/scene';
import { lightToRsb, LINK_FLOOR, projectScene, writeRsb } from '../src/io/rsb';
import { STRINGS } from '../src/ui/strings';
import { apply, exampleState } from './helpers';
import { sections } from './rsb-reader';
import { thumbView } from './set-heroes';

const view = () => thumbView({}, 64, 64, 8);
const firstLight = (s: ProjectState) => s.studio.lights[0];
const set = (s: ProjectState, patch: object): ProjectState => apply(s, { type: 'studio/setLight', id: firstLight(s).id, patch } as never);

/** The decoded `LLNK` of a file: per light, the weights, the two modes and the two lists. */
function llnk(bytes: Uint8Array) {
  const sec = sections(bytes).find((x) => x.tag === 'LLNK');
  if (!sec) return null;
  const v = sec.payload;
  let at = 4;
  const u = () => {
    const x = v.getUint32(at, true);
    at += 4;
    return x;
  };
  const f = () => {
    const x = v.getFloat32(at, true);
    at += 4;
    return x;
  };
  const out = [];
  for (let i = 0, n = v.getUint32(0, true); i < n; i++) {
    const [diffuse, specular, litMode, shadowMode, litN, shadowN] = [f(), f(), u(), u(), u(), u()];
    const lit = Array.from({ length: litN }, u);
    const shadow = Array.from({ length: shadowN }, u);
    out.push({ diffuse, specular, litMode, shadowMode, lit, shadow });
  }
  expect(at).toBe(v.byteLength);
  return out;
}

describe('the weights and links in the RSB', () => {
  it('a scene whose lights have none writes no section, the bytes of before', () => {
    const s = exampleState();
    const bytes = writeRsb(projectScene(s, view()).scene);
    expect(llnk(bytes)).toBeNull();
    // Weights of 1 are no weights.
    const same = set(s, { diffuse: 1, specular: 1 });
    expect(writeRsb(projectScene(same, view()).scene)).toEqual(bytes);
    expect(hasLightControl(firstLight(same))).toBe(false);
  });

  it('the weights travel as written, clamped to 0..1, for the light that has them', () => {
    const s = set(exampleState(), { diffuse: 0.25, specular: 0 });
    const rows = llnk(writeRsb(projectScene(s, view()).scene))!;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ diffuse: 0.25, specular: 0, litMode: 0, shadowMode: 0, lit: [], shadow: [] });
    expect(lightWeights({ diffuse: 7, specular: -2 })).toEqual({ diffuse: 1, specular: 0 });
  });

  it('a link names the instances by position: the parts under a group, in the order of the scene, and the floor', () => {
    let s = exampleState();
    const parts = allParts(s);
    expect(parts.length).toBeGreaterThan(1);
    const [a, b] = parts;
    s = set(s, { link: { mode: 'include', parts: [b], floor: true }, shadowLink: { mode: 'exclude', parts: [a] } });
    const built = projectScene(s, view());
    const row = llnk(writeRsb(built.scene))![0];
    const ids = built.ids.instances.map((i) => i.node);
    expect(row.litMode).toBe(1);
    expect(row.shadowMode).toBe(2);
    expect(row.lit).toEqual([...ids.flatMap((n, i) => (n === b ? [i] : [])), LINK_FLOOR]);
    expect(row.shadow).toEqual(ids.flatMap((n, i) => (n === a ? [i] : [])));
    expect(row.lit.length).toBeGreaterThan(1);
  });

  it('the light the engine does not get has no link in the file, and the lights after it keep theirs', () => {
    let s = exampleState();
    s = apply(s, { type: 'studio/addLight', kind: 'SPOT' });
    const last = s.studio.lights[s.studio.lights.length - 1];
    s = apply(s, { type: 'studio/setLight', id: last.id, patch: { diffuse: 0.5 } } as never);
    const rows = llnk(writeRsb(projectScene(s, view()).scene))!;
    expect(rows).toHaveLength(s.studio.lights.filter((l) => l.enabled && l.power > 0).length);
    expect(rows[rows.length - 1].diffuse).toBe(0.5);
    expect(rows.slice(0, -1).every((r) => r.diffuse === 1 && r.litMode === 0)).toBe(true);
  });

  it('lightToRsb carries the link of a light alone', () => {
    const s = set(exampleState(), { specular: 0.5 });
    const r = lightToRsb(s, firstLight(s), { parts: allParts(s) });
    expect(r.link).toMatchObject({ diffuse: 1, specular: 0.5 });
    expect(lightToRsb(exampleState(), firstLight(exampleState())).link).toBeUndefined();
  });
});

describe('the masks of a link', () => {
  it('toggling a part adds and takes it out, keeping the mode', () => {
    let l = togglePart(undefined, 'p1', true, 'exclude')!;
    expect(l).toEqual({ mode: 'exclude', parts: ['p1'] });
    l = togglePart(l, 'p2', true)!;
    l = togglePart(l, 'p1', false)!;
    expect(l.parts).toEqual(['p2']);
    l = togglePart(l, 'FLOOR', true)!;
    expect(l.floor).toBe(true);
    expect(togglePart(l, 'FLOOR', false)!.floor).toBeUndefined();
  });
});

describe('flicker', () => {
  const f = { amount: 0.5, rate: 6, seed: 3 };
  it('is a pure function of the flicker and the time: the same frame is the same, in order or out', () => {
    const times = [0, 0.1, 0.37, 1.5, 2.25, 10];
    const a = times.map((t) => flickerFactor(f, t));
    const b = [...times].reverse().map((t) => flickerFactor(f, t)).reverse();
    expect(a).toEqual(b);
    expect(flickerFactor({ ...f }, 0.37)).toBe(a[2]);
  });

  it('stays within the amount, never below 0, and differs with the seed', () => {
    const values = Array.from({ length: 400 }, (_, i) => flickerFactor(f, i / 25));
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0.5 - 1e-9);
    expect(Math.max(...values)).toBeLessThanOrEqual(1.5 + 1e-9);
    expect(new Set(values.map((v) => v.toFixed(4))).size).toBeGreaterThan(50);
    const other = Array.from({ length: 400 }, (_, i) => flickerFactor({ ...f, seed: 4 }, i / 25));
    expect(other).not.toEqual(values);
    expect(Math.min(...Array.from({ length: 400 }, (_, i) => flickerFactor({ amount: 1, rate: 30, seed: 9 }, i / 50)))).toBeGreaterThanOrEqual(0);
  });

  it('does nothing without an amount or a rate', () => {
    expect(flickerFactor(undefined, 3)).toBe(1);
    expect(flickerFactor({ ...f, amount: 0 }, 3)).toBe(1);
    expect(flickerFactor({ ...f, rate: 0 }, 3)).toBe(1);
  });

  it('is evaluated at the time of the pose and sent as the light power for that frame', () => {
    const s = set(exampleState(), { flicker: { ...FLICKER_DEFAULTS, amount: 0.6 } });
    const id = firstLight(s).id;
    const power = firstLight(s).power;
    const frames = [0.2, 0.55, 1.3].map((t) => evaluate(s, t).lights[id].power);
    expect(frames).toEqual([0.2, 0.55, 1.3].map((t) => power * flickerFactor(firstLight(s).flicker, t)));
    expect(new Set(frames).size).toBeGreaterThan(1);
    // The same time twice is the same frame, and the RSB of the frame carries that power.
    expect(evaluate(s, 0.55).lights[id].power).toBe(frames[1]);
    const written = projectScene(s, { ...view(), pose: evaluate(s, 0.55) }).scene.lights[0];
    const steady = projectScene(s, view()).scene.lights[0];
    expect(written.power / steady.power).toBeCloseTo(flickerFactor(firstLight(s).flicker, 0.55), 5);
    // A light without flicker is not in the pose.
    expect(evaluate(exampleState(), 0.55).lights[id]).toBeUndefined();
  });
});

describe('solo', () => {
  it('is a view state: toggled on and off, and it ends when the last light leaves it', () => {
    let solo = toggleSolo(null, 'a', true);
    expect(solo).toEqual({ lights: ['a'], environment: false });
    solo = toggleSolo(solo, 'b', true);
    expect(solo!.lights).toEqual(['a', 'b']);
    expect(litUnderSolo(solo, 'a') && litUnderSolo(solo, 'b') && !litUnderSolo(solo, 'c')).toBe(true);
    expect(litUnderSolo(null, 'c')).toBe(true);
    expect(toggleSolo(toggleSolo(solo, 'a', false), 'b', false)).toBeNull();
  });

  it('leaves out the other lights in the scene it is asked for, and the environment unless kept; the project is untouched', () => {
    const s = apply(exampleState(), { type: 'studio/addLight', kind: 'RECTANGLE' });
    const lit = s.studio.lights.filter((l) => l.enabled && l.power > 0);
    expect(lit.length).toBeGreaterThan(1);
    const keep = lit[1].id;
    const whole = projectScene(s, view()).scene;
    const soloed = projectScene(s, { ...view(), solo: { lights: [keep], environment: false } }).scene;
    expect(whole.lights).toHaveLength(lit.length);
    expect(soloed.lights).toHaveLength(1);
    expect(soloed.environment.strength).toBe(0);
    expect(whole.environment.strength).toBeGreaterThan(0);
    const kept = projectScene(s, { ...view(), solo: { lights: [keep], environment: true } }).scene;
    expect(kept.environment.strength).toBe(whole.environment.strength);
    // Never in the project: the light has no solo field, and nothing was dispatched.
    expect(JSON.stringify(s)).not.toContain('solo');
  });
});

describe('undo', () => {
  it('every change of weights, links and flicker is one undo step of the store', () => {
    const store = createStore(exampleState());
    const id = store.get().studio.lights[0].id;
    const patches = [{ diffuse: 0.3 }, { specular: 0.1 }, { link: { mode: 'include', parts: [], floor: true } }, { shadowLink: { mode: 'exclude', parts: ['x'] } }, { flicker: { amount: 0.2, rate: 4, seed: 2 } }];
    const before = store.get().studio.lights[0];
    for (const patch of patches) store.dispatch({ type: 'studio/setLight', id, patch, label: { en: 'Edit light', es: 'Editar foco' } } as never);
    expect(store.get().studio.lights[0]).toMatchObject({ diffuse: 0.3, specular: 0.1 });
    for (let i = 0; i < patches.length; i++) store.undo();
    expect(store.get().studio.lights[0]).toEqual(before);
    store.redo();
    expect(store.get().studio.lights[0].diffuse).toBe(0.3);
  });
});

describe('the strings', () => {
  it('every string of the fine control and the solo exists in English and in Spanish', () => {
    const keys = Object.keys(STRINGS.en).filter((k) => k.startsWith('lightFine.') || k.startsWith('solo.'));
    expect(keys.length).toBeGreaterThanOrEqual(20);
    for (const k of keys) {
      expect(STRINGS.en[k as never], k).toBeTruthy();
      expect(STRINGS.es[k as never], k).toBeTruthy();
      expect(STRINGS.es[k as never], k).not.toBe(STRINGS.en[k as never]);
    }
  });
});
