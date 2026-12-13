// The framing of an output template (phase R1, SPEC §3.8): the camera of a job placed so that the product fills the share
// of the image the template says, centred, seen from the same side. The camera keeps its orientation, its lens, its
// straight verticals and its shift; only where it stands changes (an orthographic one: how wide it sees). It is worked
// out when the job renders, on the job's copy of the project: the project's camera is never moved, and a product that
// was changed since the job was made is framed as it is then.
//
// Every vertex of the product counts, not its box: a bottle seen from above its corner fills what it fills. For a view of
// a given direction the nearest place from which every vertex stays inside a frame has a closed form (each vertex says how
// far back the camera must be for each pair of sides); the other pair is centred by bisection. Pure.

import { playheadPose, type Pose } from './animation';
import { cameraBasis, cameraPosition, clipPlanesFor, fieldOfView, isPanoramic, type CameraId, type CameraState } from './camera';
import { aspectForSize } from './render';
import { posedCloth } from './cloth';
import { posedWorldMatrix } from './focus';
import { renderedCamera } from './interior-camera';
import { posedLiquidMesh } from './liquid';
import { add, dot, scale, sub, transformPoint, type Mat4, type Vec3 } from './math';
import { getMesh } from './meshes';
import type { FrameBox01, OutputsChoice, OutputTemplate } from './outputs';
import { roleOf } from './primitive-ops';
import { allParts, ancestors, hiddenToCamera, isSetPiece, type NodeId } from './scene';
import type { ProjectState } from './store';

/** The world positions (x y z…) of the product's vertices the camera sees, at a pose (default: the playhead's). */
export function productPoints(state: ProjectState, pose: Pose | null = playheadPose(state)): Float64Array {
  const cache = new Map<NodeId, Mat4>();
  const meshes: { p: ArrayLike<number>; m: Mat4 }[] = [];
  let n = 0;
  const shown = (id: NodeId): boolean => [id, ...ancestors(state, id)].every((x) => pose?.nodes[x]?.visible ?? state.scene.nodes[x]?.visible !== false);
  // The product is what the rest of the application calls it (core/scene.ts `productParts`), among what is shown: the parts
  // that are not a primitive; with only primitives, those that are not a flat or a backdrop; else whatever there is.
  const seen = allParts(state).filter((id) => !isSetPiece(state.scene.nodes[id]) && shown(id) && !hiddenToCamera(state, id));
  const standing = seen.filter((id) => !['FLOOR', 'BACKDROP'].includes(roleOf(state.scene.nodes[id])));
  const parts = [seen.filter((id) => !state.scene.nodes[id].primitive && !state.scene.nodes[id].roomPart), standing, seen].find((x) => x.length > 0) ?? [];
  for (const id of parts) {
    const node = state.scene.nodes[id];
    if (!node.mesh) continue;
    const cloth = posedCloth(state, id, pose);
    const data = cloth?.data ?? getMesh((node.liquid ? posedLiquidMesh(state, pose, id) : null) ?? node.mesh.id);
    const m = data ? posedWorldMatrix(state, id, pose, cache) : null;
    if (!data || !m) continue;
    meshes.push({ p: data.positions, m });
    n += data.positions.length;
  }
  const out = new Float64Array(n);
  let k = 0;
  for (const { p, m } of meshes) {
    for (let i = 0; i + 2 < p.length; i += 3) {
      const w = transformPoint(m, [p[i], p[i + 1], p[i + 2]]);
      out[k++] = w[0];
      out[k++] = w[1];
      out[k++] = w[2];
    }
  }
  return k === n ? out : out.slice(0, k);
}

/** What the frame of a camera is in its own axes: the tangents of its half angles, and where its centre is (the lens shift). */
function frameOf(cam: CameraState, aspect: number): { forward: Vec3; right: Vec3; up: Vec3; th: number; tv: number; sx: number; sy: number } {
  const c = renderedCamera(cam);
  const fov = fieldOfView(c.focalMm, aspect);
  const f = Math.max(1, c.focalMm);
  const lens = c.projection === 'PERSPECTIVE' ? c.optics : undefined;
  return { ...cameraBasis(c.azimuth, c.elevation), th: Math.tan(fov.h / 2), tv: Math.tan(fov.v / 2), sx: (lens?.shiftXMm ?? 0) / f, sy: (lens?.shiftYMm ?? 0) / f };
}

/** The camera with another place to stand (its orientation as it was): its target at the depth of `centre`. */
function standAt(cam: CameraState, position: Vec3, centre: Vec3, radius: number): CameraState {
  const { forward } = cameraBasis(cam.azimuth, cam.elevation);
  const old = cameraPosition(cam);
  const distance = Math.max(dot(sub(centre, position), forward), radius * 0.01, 1e-3);
  // What was in focus stays in focus: the plane is where it was in the world.
  const focus = cam.focusDistance + dot(sub(old, position), forward);
  return { ...cam, target: add(position, scale(forward, distance)), distance, focusDistance: focus > 0 ? focus : distance, ...clipPlanesFor(distance, radius) };
}

/**
 * The camera framed on `points` for an image of `aspect` (width / height): the product's outline touches a centred frame
 * of `fill` of the image, on the pair of sides it reaches first, and is centred on the other. Null when it cannot be: a
 * panorama, or no point.
 */
export function frameProduct(cam: CameraState, points: ArrayLike<number>, aspect: number, fill: number): CameraState | null {
  if (points.length < 3 || isPanoramic(cam.projection) || !(aspect > 0) || !(fill > 0)) return null;
  const v = frameOf(cam, aspect);
  const n = Math.floor(points.length / 3);
  const centre: Vec3 = [points[0], points[1], points[2]];
  const lo: Vec3 = [...centre];
  const hi: Vec3 = [...centre];
  for (let i = 0; i < n * 3; i += 3) {
    for (let c = 0; c < 3; c++) {
      const x = points[i + c];
      if (x < lo[c]) lo[c] = x;
      if (x > hi[c]) hi[c] = x;
    }
  }
  for (let c = 0; c < 3; c++) centre[c] = (lo[c] + hi[c]) / 2;
  const radius = Math.max(Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2, 1e-3);
  // The points in the camera's axes about the centre, sheared so that the frame's centre is the axis.
  const a = new Float64Array(n);
  const b = new Float64Array(n);
  const z = new Float64Array(n);
  let zMin = Infinity;
  for (let i = 0; i < n; i++) {
    const p: Vec3 = [points[i * 3] - centre[0], points[i * 3 + 1] - centre[1], points[i * 3 + 2] - centre[2]];
    z[i] = dot(p, v.forward);
    a[i] = dot(p, v.right) - v.sx * z[i];
    b[i] = dot(p, v.up) - v.sy * z[i];
    if (z[i] < zMin) zMin = z[i];
  }
  if (cam.projection === 'ORTHOGRAPHIC') {
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (let i = 0; i < n; i++) {
      a0 = Math.min(a0, a[i]);
      a1 = Math.max(a1, a[i]);
      b0 = Math.min(b0, b[i]);
      b1 = Math.max(b1, b[i]);
    }
    const width = Math.max(a1 - a0, (b1 - b0) * aspect);
    if (!(width > 0)) return null;
    // It stands where it stood along its axis, or farther back if that was inside the product.
    const back = Math.max(dot(sub(centre, cameraPosition(cam)), v.forward), radius * 2 - zMin);
    const position = add(add(add(centre, scale(v.right, (a0 + a1) / 2)), scale(v.up, (b0 + b1) / 2)), scale(v.forward, -back));
    return { ...standAt(cam, position, centre, radius), orthoWidth: width / fill };
  }
  // For a frame of half tangent `t`, how far the points reach past it on each side, seen from the depth of the centre.
  const reach = (x: Float64Array, t: number): [number, number] => {
    let plus = -Infinity;
    let minus = -Infinity;
    for (let i = 0; i < n; i++) {
      const p = x[i] - t * z[i];
      const m = -x[i] - t * z[i];
      if (p > plus) plus = p;
      if (m > minus) minus = m;
    }
    return [plus, minus];
  };
  const th = v.th * fill;
  const tv = v.tv * fill;
  const [ah, bh] = reach(a, th);
  const [av, bv] = reach(b, tv);
  // The depth of the camera: far enough for both pairs of sides, and in front of every point.
  const pz = Math.min(-(ah + bh) / (2 * th), -(av + bv) / (2 * tv), zMin - radius * 0.01);
  /** Where the camera stands across an axis: its points as far from the frame's centre on one side as on the other. */
  const across = (x: Float64Array, t: number): number => {
    let s0 = 0;
    let s1 = t;
    for (let k = 0; k < 32; k++) {
      const s = (s0 + s1) / 2;
      const [p, m] = reach(x, s);
      if (p + m + 2 * s * pz <= 0) s1 = s;
      else s0 = s;
    }
    const [p, m] = reach(x, s1);
    return (p - m) / 2;
  };
  const px = across(a, th) + v.sx * pz;
  const py = across(b, tv) + v.sy * pz;
  const position = add(add(add(centre, scale(v.right, px)), scale(v.up, py)), scale(v.forward, pz));
  return standAt(cam, position, centre, radius);
}

/** The box of the product's outline in the image of a camera, in shares of it; null for a panorama, no point, or a product behind the camera. */
export function productBox(cam: CameraState, points: ArrayLike<number>, aspect: number): FrameBox01 | null {
  if (points.length < 3 || isPanoramic(cam.projection)) return null;
  const v = frameOf(cam, aspect);
  const eye = cameraPosition(cam);
  const ortho = cam.projection === 'ORTHOGRAPHIC';
  const halfW = cam.orthoWidth / 2;
  const box: FrameBox01 = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (let i = 0; i + 2 < points.length; i += 3) {
    const p = sub([points[i], points[i + 1], points[i + 2]], eye);
    const z = dot(p, v.forward);
    if (!ortho && z <= 0) return null;
    const x = ortho ? dot(p, v.right) / halfW : (dot(p, v.right) / z - v.sx) / v.th;
    const y = ortho ? (dot(p, v.up) / halfW) * aspect : (dot(p, v.up) / z - v.sy) / v.tv;
    box.x0 = Math.min(box.x0, (1 + x) / 2);
    box.x1 = Math.max(box.x1, (1 + x) / 2);
    box.y0 = Math.min(box.y0, (1 - y) / 2);
    box.y1 = Math.max(box.y1, (1 - y) / 2);
  }
  return box;
}

/** The share of the frame a box fills: the larger of its width and its height, each over the image's. */
export function fillOf(box: FrameBox01): number {
  return Math.max(box.x1 - box.x0, box.y1 - box.y0);
}

/** Part of the box is outside the image. */
export function isCropped(box: FrameBox01): boolean {
  const e = 1e-6;
  return box.x0 < -e || box.y0 < -e || box.x1 > 1 + e || box.y1 > 1 + e;
}

/** How a job's image stands: the product's box in it (null: not known), whether the camera could not be framed, and whether it has a contact shadow. */
export interface OutputFraming {
  box: FrameBox01 | null;
  unframed: boolean;
  shadow: boolean;
}

/** The scene draws a contact shadow on its floor. */
export function hasContactShadow(state: Pick<ProjectState, 'studio'>): boolean {
  return state.studio.floor && state.studio.shadow;
}

/**
 * The project of a job with an output template on: a copy whose camera has the image's ratio and is framed on the product
 * (or left where it is). For a white or a transparent background, what stands behind the product does not show: the
 * pieces of a set, the flats and the backdrops are hidden to the camera (they light the product and are reflected as
 * they were), the lights are not seen either, and the contact shadow goes unless it is kept.
 */
export function projectForOutput(state: ProjectState, camera: CameraId, t: OutputTemplate, how: Pick<OutputsChoice, 'frame' | 'shadow'>): { state: ProjectState; framing: OutputFraming } {
  let next = state;
  if (t.background !== 'SCENE') {
    const nodes = { ...state.scene.nodes };
    for (const id of allParts(state)) {
      const node = nodes[id];
      const role = roleOf(node);
      if (isSetPiece(node) || role === 'BACKDROP' || role === 'FLOOR') nodes[id] = { ...node, cameraHidden: true };
    }
    next = { ...state, scene: { ...state.scene, nodes }, studio: { ...state.studio, shadow: state.studio.shadow && how.shadow, lights: state.studio.lights.map((l) => (l.camera ? { ...l, camera: false } : l)) } };
  }
  const own = next.camera.cameras[camera];
  if (!own) return { state: next, framing: { box: null, unframed: true, shadow: hasContactShadow(next) } };
  const aspect = t.width / t.height;
  const points = productPoints(next);
  const sized: CameraState = { ...own, aspect: aspectForSize(t.width, t.height) };
  const framed = how.frame ? frameProduct(sized, points, aspect, t.fill) : sized;
  const cam = framed ?? sized;
  return {
    state: { ...next, camera: { ...next.camera, cameras: { ...next.camera.cameras, [camera]: cam } } },
    framing: { box: productBox(cam, points, aspect), unframed: framed === null, shadow: hasContactShadow(next) },
  };
}
