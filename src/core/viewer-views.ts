// The views of a 360° viewer (phase R2): the project a job renders, turned for each of them. It is the animation's own
// machinery, on copies of the project: the product turns with a HINGE clip (core/joints.ts) on each of its nodes about
// one vertical line, the middle of the product, on top of whatever the playhead shows. The open project, its clips and
// its cameras are never touched.
//
//   PRODUCT  a turntable: the product turns; the lights, the environment, the floor, the set and the camera stay, so
//            the reflections slide over the product as it turns. A cutting plane turns with the product.
//   CAMERA   the camera goes round: the lights stay with the product, so a highlight stays where it is on it, and the
//            background goes by behind.
//
// View k of both shows the same side of the product (it turns anticlockwise seen from above). Every other height is the
// same camera raised round the point it looks at. The focus is the first view's for all of them: a point of a part (or a
// small part) the camera follows would take the focus to the back with it.

import { playheadPose, poseActive, type MotionClip } from './animation';
import type { CameraId, CameraState } from './camera';
import { posedBounds, posedWorldMatrix, resolvedFocusDistance } from './focus';
import { add, boxCenter, emptyBox, isEmptyBox, mat4Identity, mat4Invert, rotateAbout, sub, transformDirection, transformPoint, unionBox, type Vec3 } from './math';
import { partsUnder, productParts, type NodeId } from './scene';
import type { ProjectState } from './store';
import { ringElevations, type ViewerOutput } from './viewer-output';

/** One view: its ring (0: the camera's own height), its place in the turn, and what that is in degrees. */
export interface ViewerView {
  ring: number;
  step: number;
  /** How far the product has turned, degrees (the camera has gone the other way round). */
  angleDeg: number;
  elevationDeg: number;
}

/** Every view of a package, ring by ring from the camera's own height up, in the order of the turn. */
export function viewerViews(cam: Pick<CameraState, 'elevation'>, v: ViewerOutput): ViewerView[] {
  return ringElevations(cam.elevation, v).flatMap((elevationDeg, ring) => Array.from({ length: v.views }, (_, step) => ({ ring, step, angleDeg: (360 * step) / v.views, elevationDeg })));
}

/**
 * What turns on the turntable: the nodes as high up as they can be with nothing but the product under them (a pedestal,
 * a backdrop or a set's piece stays where it is, `productParts`); a liquid goes with the product it is in.
 */
export function turningNodes(state: ProjectState): NodeId[] {
  const product = new Set(productParts(state));
  const turns = (p: NodeId) => product.has(p) || !!state.scene.nodes[p]?.liquid;
  const out: NodeId[] = [];
  const visit = (id: NodeId): void => {
    const parts = partsUnder(state, [id]);
    if (parts.length === 0) return;
    if (parts.every(turns)) out.push(id);
    else for (const c of state.scene.nodes[id].children) visit(c);
  };
  for (const r of state.scene.roots) visit(r);
  return out;
}

const UP: Vec3 = [0, 0, 1];

/** The views of camera `camera` of `state`, and the project each of them is rendered from (`state` stays as it is). */
export function viewerStates(state: ProjectState, camera: CameraId, v: ViewerOutput): { views: ViewerView[]; at(view: ViewerView): ProjectState } {
  const cam = state.camera.cameras[camera];
  const pose = playheadPose(state);
  // The middle of the product as the playhead shows it (what is hidden does not count).
  let box = emptyBox();
  for (const id of productParts(state, true)) box = unionBox(box, posedBounds(state, id, pose));
  const centre: Vec3 = isEmptyBox(box) ? [cam.target[0], cam.target[1], cam.target[2]] : boxCenter(box);
  // What an image shows is the pose of the playhead; with the playhead at rest, the recorded simulations alone.
  const kept = poseActive(state) ? state.animation.clips : state.animation.clips.filter((c) => c.move === 'PHYSICS');
  // The vertical line through the middle, in each node's own space: what its joint keeps.
  const joints = turningNodes(state).map((id) => {
    const inv = mat4Invert(posedWorldMatrix(state, id, pose) ?? mat4Identity());
    return { id, joint: { point: transformPoint(inv, centre), axis: transformDirection(inv, UP) } };
  });
  const focusDistance = resolvedFocusDistance(state, cam, pose);
  const { focusMode: _mode, focusPoint: _point, focusObject: _object, ...plain } = cam;
  const about = (p: readonly number[], deg: number): Vec3 => add(centre, rotateAbout(sub(p, centre), UP, deg));
  return {
    views: viewerViews(cam, v),
    at(view) {
      const a = view.angleDeg;
      const orbits = v.turn === 'CAMERA' && a !== 0;
      const seen: CameraState = { ...plain, focusDistance, elevation: view.elevationDeg, ...(orbits ? { azimuth: cam.azimuth - a, target: about(cam.target, -a) } : {}) };
      const next: ProjectState = { ...state, camera: { ...state.camera, cameras: { ...state.camera.cameras, [camera]: seen } } };
      if (v.turn === 'CAMERA' || a === 0) return next;
      // Reversed and starting after the playhead, a clip is at its end now, and the pose of the playhead is the one shown.
      const turns = joints.map(
        (j, i): MotionClip => ({ id: `viewer360-${i}`, target: { kind: 'NODE', id: j.id }, move: 'HINGE', shot: null, start: state.animation.playhead + 1, duration: 0, amount: a, easing: 'LINEAR', reverse: true, joint: j.joint }),
      );
      const s = state.section;
      return {
        ...next,
        animation: { ...state.animation, playing: false, clips: [...kept, ...turns] },
        ...(s ? { section: { ...s, point: about(s.point, a), normal: rotateAbout(s.normal, UP, a) } } : {}),
      };
    },
  };
}
