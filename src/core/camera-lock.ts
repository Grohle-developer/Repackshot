// Target lock (phase N5, SPEC §3.7 "Target lock"): a camera locked onto a part, a group or a point turns to keep it
// centred as the animation moves it, over whatever else the camera's clips do (a walk's own gaze included). The camera
// stays where its clips put it; only where it looks changes. Pure functions of the project and of the pose: `evaluate`
// calls them after the parts are posed, and the same time always gives the same camera.

import { orbitFromPosition } from './camera';
import { polar } from './light-math';
import { add, boxCenter, clamp, emptyBox, isEmptyBox, mat4Compose, mat4Multiply, unionBox, type Mat4, type Vec3 } from './math';
import { partWorldBounds, partsUnder, type NodeId } from './scene';
import type { ProjectState } from './store';

/** What a camera is locked onto: a part, a group or the model (its centre), or a point of the world, millimetres. */
export type CameraLock = { kind: 'NODE'; id: NodeId } | { kind: 'POINT'; point: Vec3 };

/** The local transform of a node as an animation poses it (core/animation.ts `NodePose`). */
interface PosedNode {
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
}

/** A saved or typed lock brought to a usable one; anything else is null (no lock). */
export function sanitizeLock(raw: unknown): CameraLock | null {
  if (!raw || typeof raw !== 'object') return null;
  const l = raw as { kind?: unknown; id?: unknown; point?: unknown };
  if (l.kind === 'NODE') return typeof l.id === 'string' && l.id !== '' ? { kind: 'NODE', id: l.id } : null;
  if (l.kind === 'POINT') {
    const p = l.point;
    return Array.isArray(p) && p.length === 3 && p.every((v) => typeof v === 'number' && Number.isFinite(v)) ? { kind: 'POINT', point: [p[0], p[1], p[2]] } : null;
  }
  return null;
}

/**
 * The centre of the box of a locked node as the pose has it: the parts under it, each at its posed world matrix (a part
 * the animation does not pose is where the project has it). Null when the node is gone or has no part.
 */
export function lockCentre(state: ProjectState, nodes: Readonly<Record<NodeId, PosedNode>>, lock: CameraLock | null): Vec3 | null {
  if (!lock) return null;
  if (lock.kind === 'POINT') return [lock.point[0], lock.point[1], lock.point[2]];
  if (!state.scene.nodes[lock.id]) return null;
  const worlds = new Map<NodeId, Mat4>();
  const posedWorld = (id: NodeId): Mat4 => {
    const hit = worlds.get(id);
    if (hit) return hit;
    const node = state.scene.nodes[id];
    const p = nodes[id];
    const local = mat4Compose(p ? p.position : node.transform.position, p ? p.rotation : node.transform.rotation, p ? p.scale : node.transform.scale);
    const m = node.parent && state.scene.nodes[node.parent] ? mat4Multiply(posedWorld(node.parent), local) : local;
    worlds.set(id, m);
    return m;
  };
  let box = emptyBox();
  for (const part of partsUnder(state, [lock.id])) {
    posedWorld(part);
    box = unionBox(box, partWorldBounds(state, part, worlds));
  }
  return isEmptyBox(box) ? null : boxCenter(box);
}

/** The orbit fields of a camera (azimuth, elevation, distance, target) and its focus distance. */
export interface LockedCamera {
  azimuth: number;
  elevation: number;
  distance: number;
  target: Vec3;
  focusDistance: number;
}

/**
 * Turns the camera `cp` where it stands to look at `centre`: its eye stays, its target becomes the centre, and its
 * azimuth, elevation and distance follow. A focus that went with the orbit distance (the usual one) keeps the target in
 * focus; one set by hand stays where it was. A camera at the centre itself stays as it is.
 */
export function aimAt(cp: LockedCamera, centre: Vec3, focusFollows: boolean): void {
  const eye = add(cp.target, polar(cp.azimuth, cp.elevation, cp.distance));
  const o = orbitFromPosition(eye, centre);
  if (!(o.distance > 1e-6)) return;
  cp.target = [centre[0], centre[1], centre[2]];
  cp.azimuth = o.azimuth;
  cp.elevation = clamp(o.elevation, -89.9, 89.9);
  cp.distance = o.distance;
  if (focusFollows) cp.focusDistance = o.distance;
}
