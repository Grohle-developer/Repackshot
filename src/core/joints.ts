// The joints of the product animator (phase WS2, SPEC §3.7): a part or a group that opens about a hinge, slides along
// a rail or unscrews. A joint is a line (a point and a direction) kept in the node's own space, so it travels with the
// part: moved, turned, scaled or carried by a parent, the hinge is still on its edge. HINGE turns the node about the
// line, SLIDE moves it along the line, SCREW turns it about the line while it travels along it.
//
// The interface places the line on the part's box as it stands in the scene: an axis of the world (X right, Y depth,
// Z up) and one of nine places across the two other axes (the edges, the middles of the faces, the centre). The clip
// keeps how it was placed (`anchor`) next to the line itself, so the control shows it again; a line typed by hand has
// no anchor. Pure: the evaluation (core/animation.ts), the viewport's hint (core/motion-hint.ts) and the panel use it.

import { add, boxCenter, boxSize, dot, emptyBox, isEmptyBox, mat4Invert, normalize, rotateAbout, scale, sub, transformDirection, transformPoint, unionBox, type Mat4, type Vec3 } from './math';
import { boundsOf, partsUnder, partWorldBounds, productParts, worldMatrix, type NodeId } from './scene';
import type { ProjectState } from './store';

export type JointAxis = 'X' | 'Y' | 'Z';
export const JOINT_AXES: readonly JointAxis[] = ['X', 'Y', 'Z'];
export type JointSide = -1 | 0 | 1;

/** Where the interface put the line on the part's box: along `axis`, at `u` and `v` across the two axes after it. */
export interface JointAnchor {
  axis: JointAxis;
  u: JointSide;
  v: JointSide;
}

export interface ClipJoint {
  /** A point of the line, in the target node's own space. */
  point: Vec3;
  /** The line's direction, in the node's own space (any length but zero). */
  axis: Vec3;
  /** How the interface placed it; absent for a line typed by hand. */
  anchor?: JointAnchor;
  /** SCREW: millimetres travelled along the line over the whole clip (positive: along the direction). */
  travel?: number;
}

export type JointMove = 'HINGE' | 'SLIDE' | 'SCREW';
export const JOINT_MOVES: readonly JointMove[] = ['HINGE', 'SLIDE', 'SCREW'];

export function isJointMove(move: string): move is JointMove {
  return move === 'HINGE' || move === 'SLIDE' || move === 'SCREW';
}

const INDEX: Record<JointAxis, 0 | 1 | 2> = { X: 0, Y: 1, Z: 2 };
const UNIT: Record<JointAxis, Vec3> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };

/** The two world axes across `axis`, in order (X: Y and Z; Y: Z and X; Z: X and Y): what `u` and `v` run along. */
export function crossAxes(axis: JointAxis): [JointAxis, JointAxis] {
  return axis === 'X' ? ['Y', 'Z'] : axis === 'Y' ? ['Z', 'X'] : ['X', 'Y'];
}

const finite3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
const side = (v: unknown): JointSide => (v === -1 || v === 1 ? v : 0);

/** A joint as it can be trusted: finite numbers, a direction that is not zero; null for anything else. */
export function sanitizeJoint(j: unknown): ClipJoint | null {
  if (!j || typeof j !== 'object') return null;
  const r = j as Partial<ClipJoint>;
  if (!finite3(r.point) || !finite3(r.axis) || !(Math.hypot(r.axis[0], r.axis[1], r.axis[2]) > 1e-9)) return null;
  const out: ClipJoint = { point: [r.point[0], r.point[1], r.point[2]], axis: [r.axis[0], r.axis[1], r.axis[2]] };
  const a = r.anchor as Partial<JointAnchor> | undefined;
  if (a && (a.axis === 'X' || a.axis === 'Y' || a.axis === 'Z')) out.anchor = { axis: a.axis, u: side(a.u), v: side(a.v) };
  if (typeof r.travel === 'number' && Number.isFinite(r.travel)) out.travel = r.travel;
  return out;
}

/** The line of a joint in the world, for a node whose world matrix is `world`: a point and a unit direction. */
export function jointLine(world: Mat4, joint: ClipJoint): { point: Vec3; axis: Vec3 } {
  return { point: transformPoint(world, joint.point), axis: normalize(transformDirection(world, joint.axis)) };
}

/** The world line of a node's joint with the scene at rest; null when the node is gone. */
export function jointLineAtRest(state: ProjectState, id: NodeId, joint: ClipJoint): { point: Vec3; axis: Vec3 } | null {
  return state.scene.nodes[id] ? jointLine(worldMatrix(state, id), joint) : null;
}

/**
 * The joint of node `id` placed on its box as it stands in the scene: along the world axis `anchor.axis`, through the
 * box's edge, face or centre that `u` and `v` name. Null for a node with nothing to measure (no parts under it).
 */
export function jointFromAnchor(state: ProjectState, id: NodeId, anchor: JointAnchor, travel?: number): ClipJoint | null {
  const b = boundsOf(state, [id]);
  if (!state.scene.nodes[id] || isEmptyBox(b)) return null;
  const c = boxCenter(b);
  const half = scale(boxSize(b), 0.5);
  const [ua, va] = crossAxes(anchor.axis);
  const p: Vec3 = [c[0], c[1], c[2]];
  p[INDEX[ua]] += anchor.u * half[INDEX[ua]];
  p[INDEX[va]] += anchor.v * half[INDEX[va]];
  const inv = mat4Invert(worldMatrix(state, id));
  const out: ClipJoint = { point: transformPoint(inv, p), axis: transformDirection(inv, UNIT[anchor.axis]), anchor: { ...anchor } };
  if (travel !== undefined) out.travel = travel;
  return out;
}

/** The joint with its direction turned round (the same line): a hinge then opens the other way for the same angle. */
export function flipJoint(joint: ClipJoint): ClipJoint {
  return { ...joint, axis: scale(joint.axis, -1), ...(joint.travel !== undefined ? { travel: joint.travel } : {}) };
}

/** The centre of the rest of the product: every product part that is not under `id`; the node's own centre when it is all there is. */
function restOfProduct(state: ProjectState, id: NodeId): Vec3 {
  const own = new Set(partsUnder(state, [id]));
  const cache = new Map<NodeId, Mat4>();
  let rest = emptyBox();
  for (const p of productParts(state)) if (!own.has(p)) rest = unionBox(rest, partWorldBounds(state, p, cache));
  if (!isEmptyBox(rest)) return boxCenter(rest);
  const b = boundsOf(state, [id]);
  return isEmptyBox(b) ? [0, 0, 0] : boxCenter(b);
}

/**
 * Which way a hinge opens: the sign of the angle that takes the part's centre away from the rest of the product (a lid
 * lifts off its box, a door swings out of its cabinet); with nothing to tell them apart, the one that lifts it.
 */
export function openingSign(state: ProjectState, id: NodeId, joint: ClipJoint): 1 | -1 {
  const line = jointLineAtRest(state, id, joint);
  const b = boundsOf(state, [id]);
  if (!line || isEmptyBox(b)) return 1;
  const c = boxCenter(b);
  const from = restOfProduct(state, id);
  const at = (deg: number) => add(line.point, rotateAbout(sub(c, line.point), line.axis, deg));
  const away = (p: Vec3) => Math.hypot(p[0] - from[0], p[1] - from[1], p[2] - from[2]);
  const plus = at(60);
  const minus = at(-60);
  const d = away(plus) - away(minus);
  const size = Math.max(1e-6, Math.hypot(...boxSize(b)));
  if (Math.abs(d) > size * 0.02) return d > 0 ? 1 : -1;
  return plus[2] >= minus[2] ? 1 : -1;
}

/**
 * Where a hinge most likely is on a part, from its box alone: a part lying flat (a lid, a screen folded down) hinges on
 * the long edge of its back, under it; a part standing thin (a door, a flap) on a vertical edge at its side; anything
 * else on the back edge of its base. A starting point: the nine places are one click away.
 */
export function guessHingeAnchor(state: ProjectState, id: NodeId): JointAnchor {
  const b = boundsOf(state, [id]);
  if (isEmptyBox(b)) return { axis: 'X', u: 1, v: -1 };
  const [dx, dy, dz] = boxSize(b);
  const thin = (a: number, o1: number, o2: number) => a < Math.min(o1, o2) * 0.5;
  // Lying flat: the hinge along the longer horizontal edge, at the back (+Y for an X hinge, −X for a Y hinge), under the part.
  if (thin(dz, dx, dy)) return dx >= dy ? { axis: 'X', u: 1, v: -1 } : { axis: 'Y', u: -1, v: -1 };
  // Standing thin: a vertical hinge on one side, in the middle of the thickness.
  if (thin(dy, dx, dz)) return { axis: 'Z', u: -1, v: 0 };
  if (thin(dx, dy, dz)) return { axis: 'Z', u: 0, v: 1 };
  return { axis: 'X', u: 1, v: -1 };
}

/** The axis and the sense a part most likely slides or unscrews along: away from the rest of the product; up when it is centred. */
export function guessTravel(state: ProjectState, id: NodeId): { axis: JointAxis; sign: 1 | -1; length: number } {
  const b = boundsOf(state, [id]);
  if (isEmptyBox(b)) return { axis: 'Z', sign: 1, length: 0 };
  const size = boxSize(b);
  const off = sub(boxCenter(b), restOfProduct(state, id));
  let axis: JointAxis = 'Z';
  let best = 0;
  for (const a of JOINT_AXES) {
    const v = Math.abs(off[INDEX[a]]);
    if (v > best) {
      best = v;
      axis = a;
    }
  }
  // Centred on the product (the part is all of it, or sits in its middle): it goes up.
  if (best < Math.max(1e-6, Math.max(size[0], size[1], size[2]) * 0.05)) return { axis: 'Z', sign: 1, length: size[2] };
  return { axis, sign: off[INDEX[axis]] >= 0 ? 1 : -1, length: size[INDEX[axis]] };
}

/** A new joint clip's joint and amount for node `id`: where it most likely is, opening or leaving the right way. */
export function defaultJoint(state: ProjectState, id: NodeId, move: JointMove): { joint: ClipJoint; amount: number } | null {
  if (move === 'HINGE') {
    const joint = jointFromAnchor(state, id, guessHingeAnchor(state, id));
    return joint ? { joint, amount: 90 * openingSign(state, id, joint) } : null;
  }
  const g = guessTravel(state, id);
  const joint = jointFromAnchor(state, id, { axis: g.axis, u: 0, v: 0 });
  if (!joint) return null;
  const round = (mm: number) => Math.max(1, Math.round(mm));
  // A slide leaves by its own length; a cap unscrews two turns while it lifts a little more than its height.
  if (move === 'SLIDE') return { joint, amount: g.sign * round(g.length) };
  return { joint: { ...joint, travel: g.sign * round(g.length * 1.2) }, amount: 720 };
}

/** How far the part's centre is from the joint's line, world units: the radius its turn draws. */
export function jointRadius(state: ProjectState, id: NodeId, joint: ClipJoint): number {
  const line = jointLineAtRest(state, id, joint);
  const b = boundsOf(state, [id]);
  if (!line || isEmptyBox(b)) return 0;
  const r = sub(boxCenter(b), line.point);
  const along = dot(r, line.axis);
  return Math.hypot(...sub(r, scale(line.axis, along)));
}
