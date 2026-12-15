// The interiors test scene of the CI (phase K7, ROADMAP.md): the procedural example room of K2 (a room with a window, a
// sofa and a lamp: nothing downloaded, so the CI can run offline), in the scene type Interior, seen from a 24 mm camera
// at eye height in the corner of the room opposite the sofa. Built with the application's own code: the actions are the
// ones Add ▸ Example room and the scene type switch dispatch, so a change in any of them changes the RSB and the hash
// pinned in tests/k7-interiors.test.ts. tools/interiors-sheet.mjs renders it with the native `rt`.

import { cameraPosition } from '../src/core/camera';
import { createInitialState, reduce, type ProjectState } from '../src/core/store';
import { projectScene, writeRsb, type SceneView } from '../src/io/rsb';
import { DENOISE_IMAGE } from '../src/core/caustics';

/** The example room, in the Interior scene type, with a camera 1.2 m up looking at the sofa. */
export function interiorsState(): ProjectState {
  let s = createInitialState();
  // E14: the scene the CI pins (its file's hash and its render's) counts the bounces as it did before the glass depth, which a new project has on.
  s = reduce(s, { type: 'render/set', patch: { advanced: { ...s.render.advanced, glassBounces: 0 } }, label: 'Glass bounces' });
  s = reduce(s, { type: 'scene/setType', sceneType: 'INTERIOR', label: 'Scene type' });
  s = reduce(s, { type: 'room/addExample', names: undefined, sofa: 'Sofa', lamp: 'Lamp', label: 'Add example room' });
  const id = s.camera.active;
  s = reduce(s, {
    type: 'camera/set',
    id,
    patch: { azimuth: 36.6, elevation: 8.8, distance: 3931, target: [-600, 1400, 600], focalMm: 24 },
  });
  return s;
}

/** The view the sheet renders: small and fixed (the seed, the samples and the denoise are part of what is pinned). */
export function interiorsView(width = 640, height = 400, spp = 64): SceneView {
  return { width, height, maxSamples: spp, maxSeconds: 0, seed: 1, denoise: DENOISE_IMAGE };
}

/** The RSB of the interiors scene. */
export function interiorsRsb(width = 640, height = 400, spp = 64): Uint8Array {
  return writeRsb(projectScene(interiorsState(), interiorsView(width, height, spp)).scene);
}

/** Where the camera stands in the room's space (mm), for the test that it is inside the room. */
export function interiorsEye(): [number, number, number] {
  const s = interiorsState();
  return cameraPosition(s.camera.cameras[s.camera.active]);
}
