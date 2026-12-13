// Phase L1: the clear field. A light the camera sees reads as a soft disc, never as a panel with edges: the application
// tells the engine with LGHT.flags bit 3 (`LIGHT_FLAG_CLEAR_FIELD`) on every rect or disk it flags `camera`; the engine
// (rt-core light.rs, tested there) and the GPU shader (render/gpu/wgsl.ts, tools/gpu-check.mjs) do the rest.

import { describe, expect, it } from 'vitest';
import { LIGHT_SETUPS } from '../src/data/light-setups';
import { LIGHT_DISK, LIGHT_FLAG_CAMERA, LIGHT_FLAG_CLEAR_FIELD, LIGHT_FLAG_GLOSSY, LIGHT_FLAG_NO_SHADOW, LIGHT_POINT, LIGHT_RECT, LIGHT_SPOT, LIGHT_SUN, lightToRsb, projectScene, writeRsb } from '../src/io/rsb';
import { readRsb } from './rsb-reader';
import { apply, exampleState } from './helpers';
import { setupScene, thumbView } from './set-heroes';

describe('the clear field in the RSB', () => {
  it('has its own bit, beside the three that were', () => {
    expect([LIGHT_FLAG_GLOSSY, LIGHT_FLAG_CAMERA, LIGHT_FLAG_NO_SHADOW, LIGHT_FLAG_CLEAR_FIELD]).toEqual([1, 2, 4, 8]);
  });

  it('a rect or a disk the camera sees carries it; one it does not see does not', () => {
    const s = exampleState();
    for (const shape of ['RECTANGLE', 'DISK'] as const) {
      const added = apply(s, { type: 'studio/addLight', kind: shape });
      const l = added.studio.lights[added.studio.lights.length - 1];
      const seen = lightToRsb(added, { ...l, camera: true });
      expect(seen.kind).toBe(shape === 'DISK' ? LIGHT_DISK : LIGHT_RECT);
      expect(seen.flags & LIGHT_FLAG_CAMERA).toBe(LIGHT_FLAG_CAMERA);
      expect(seen.flags & LIGHT_FLAG_CLEAR_FIELD).toBe(LIGHT_FLAG_CLEAR_FIELD);
      const hidden = lightToRsb(added, { ...l, camera: false });
      expect(hidden.flags & (LIGHT_FLAG_CAMERA | LIGHT_FLAG_CLEAR_FIELD)).toBe(0);
    }
  });

  it('a sun, a point, a spot and a sphere keep their look: no bit', () => {
    let s = exampleState();
    for (const kind of ['SUN', 'POINT', 'SPOT', 'SPHERE'] as const) s = apply(s, { type: 'studio/addLight', kind });
    const own = s.studio.lights.filter((l) => l.own);
    expect(own).toHaveLength(4);
    for (const l of own) {
      const r = lightToRsb(s, { ...l, camera: true });
      expect([LIGHT_SUN, LIGHT_POINT, LIGHT_SPOT]).toContain(r.kind);
      expect(r.flags & LIGHT_FLAG_CAMERA).toBe(LIGHT_FLAG_CAMERA);
      expect(r.flags & LIGHT_FLAG_CLEAR_FIELD).toBe(0);
    }
  });

  it('the bit travels through the written file; the flag does not change what the light emits', () => {
    const s = exampleState();
    const added = apply(s, { type: 'studio/addLight', kind: 'RECTANGLE' });
    const l = added.studio.lights[added.studio.lights.length - 1];
    const lit = { ...l, camera: true };
    const withBit = lightToRsb(added, lit);
    const read = readRsb(writeRsb({ ...projectScene(added, thumbView({}, 64, 64, 8)).scene, lights: [withBit] })).lights[0];
    expect(read.flags).toBe(withBit.flags);
    expect(read.flags & LIGHT_FLAG_CLEAR_FIELD).toBe(LIGHT_FLAG_CLEAR_FIELD);
    // Only the flags differ from the same light the camera does not see: its emission is the same.
    const plain = lightToRsb(added, { ...l, camera: false });
    expect({ ...withBit, flags: 0 }).toEqual({ ...plain, flags: 0 });
  });
});

describe('the setups whose light the camera sees', () => {
  const seen = LIGHT_SETUPS.flatMap((setup) => (setup.lights ?? []).filter((l) => l.camera).map((l) => ({ key: setup.key, light: l })));

  it('are the clear-field setups of the catalogue, and the panels they show are rects or disks of a real size', () => {
    expect([...new Set(seen.map((x) => x.key))].sort()).toEqual(['BACKLIT', 'BRIGHT_FIELD', 'ECLIPSE', 'SILHOUETTE']);
    for (const { light } of seen) {
      expect(light.type ?? 'AREA').toBe('AREA');
      expect(light.shape ?? 'RECTANGLE').not.toBe('SPHERE');
      expect(light.size).toBeGreaterThan(0);
    }
  });

  it('BACKLIT, SILHOUETTE and ECLIPSE write every light they show the camera with the clear field', () => {
    for (const key of ['BACKLIT', 'SILHOUETTE', 'ECLIPSE']) {
      const lights = projectScene(setupScene(key, { width: 64, height: 64 }), thumbView({}, 64, 64, 8)).scene.lights;
      const cameraLights = lights.filter((l) => l.flags & LIGHT_FLAG_CAMERA);
      expect(cameraLights.length, key).toBeGreaterThan(0);
      for (const l of cameraLights) expect(l.flags & LIGHT_FLAG_CLEAR_FIELD, key).toBe(LIGHT_FLAG_CLEAR_FIELD);
      // The others are the lights they were.
      for (const l of lights.filter((x) => !(x.flags & LIGHT_FLAG_CAMERA))) expect(l.flags & LIGHT_FLAG_CLEAR_FIELD, key).toBe(0);
    }
  });

  it('no setup that does not show a light to the camera has the bit anywhere (old projects keep their look)', () => {
    for (const setup of LIGHT_SETUPS) {
      if (seen.some((x) => x.key === setup.key)) continue;
      const lights = projectScene(setupScene(setup.key, { width: 32, height: 32 }), thumbView({}, 32, 32, 1)).scene.lights;
      for (const l of lights) expect(l.flags & LIGHT_FLAG_CLEAR_FIELD, setup.key).toBe(0);
    }
  });
});
