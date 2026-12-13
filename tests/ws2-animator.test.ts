// Phase WS2 without the DOM (the browser walk is tools/animator-check.mjs): the product animator. The joints as
// numbers: a hinge keeps its line still and swings the part about it, a slide moves it the millimetres it says, a
// screw does both; the line travels with the part and with what carries it; where a hinge is guessed and which way it
// opens; there and back; the split; the quick moves and the edits of a joint as undo steps; the project's identity
// and its results; the words in both languages. Mutations checked are named where they are.

import { describe, expect, it } from 'vitest';
import { canSplit, clipPhase, clipProgress, evaluate, splitClip, TARGET_MOVES, type MotionClip } from '../src/core/animation';
import { crossAxes, defaultJoint, guessHingeAnchor, guessTravel, isJointMove, jointFromAnchor, jointLine, jointLineAtRest, openingSign, sanitizeJoint } from '../src/core/joints';
import { boxCenter, mat4Compose, mat4Invert, mat4Multiply, sub, transformPoint, type Mat4, type Vec3 } from '../src/core/math';
import { motionHint } from '../src/core/motion-hint';
import { defaultParams } from '../src/core/primitives';
import { isKeptVideo, projectResults, videoSeconds, type ResultMeta } from '../src/core/results';
import { boundsOf, worldMatrix, type NodeId } from '../src/core/scene';
import { createInitialState, createStore, isProjectId, reduce, type ProjectState } from '../src/core/store';
import { JOINT_MOVES, MOVE_GROUPS, MOVE_KINDS } from '../src/data/animation';
import type { PrimitiveKind } from '../src/data/primitives';
import { loadProject, serializeProject } from '../src/io/project';
import { wizardMoves } from '../src/ui/anim-commands';
import { QUICK_MOVES, addQuick, addReturn, flipJointDirection, jointAnchorOf, quickBlocked, quickClips, setJointAnchor, setJointAxis, setJointPlace, setJointTravel } from '../src/ui/animator';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { ensureProjectId } from '../src/ui/render-queue';
import { clipSentence, clipShort } from '../src/ui/sentence';
import { STRINGS } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { exampleState, keyIds } from './helpers';

type NewClip = Omit<MotionClip, 'id'>;

function addPrimitive(state: ProjectState, kind: PrimitiveKind, position: Vec3, name: string, params: Record<string, number>): { state: ProjectState; id: NodeId } {
  const next = reduce(state, { type: 'scene/addPrimitive', kind, params: { ...defaultParams(kind, 200), ...params }, position, name });
  return { state: next, id: next.selection.ids[0] };
}

/** A box 200 × 100 × 60 on the floor and a flat lid 200 × 100 × 10 on top of it (its underside at z 60); a primitive is centred on its position. */
function boxWithLid(): { state: ProjectState; box: NodeId; lid: NodeId } {
  const box = addPrimitive(createInitialState(), 'BOX', [0, 0, 30], 'Box', { width: 200, depth: 100, height: 60 });
  const lid = addPrimitive(box.state, 'BOX', [0, 0, 65], 'Lid', { width: 200, depth: 100, height: 10 });
  expect(boundsOf(lid.state, [lid.id])).toMatchObject({ min: [-100, -50, 60], max: [100, 50, 70] });
  return { state: lid.state, box: box.id, lid: lid.id };
}

const add = (s: ProjectState, clip: NewClip): ProjectState => reduce(s, { type: 'anim/addClip', clip });
const clip = (c: Partial<NewClip> & Pick<NewClip, 'target' | 'move'>): NewClip => ({ shot: null, start: 0, duration: 2, amount: 0, easing: 'LINEAR', ...c });
const near = (a: readonly number[], b: readonly number[], eps = 1e-3) => a.every((v, i) => Math.abs(v - b[i]) <= eps);

function posedWorld(s: ProjectState, pose: ReturnType<typeof evaluate>, id: NodeId): Mat4 {
  const n = s.scene.nodes[id];
  const p = pose.nodes[id];
  const local = p ? mat4Compose(p.position, p.rotation, p.scale) : mat4Compose(n.transform.position, n.transform.rotation, n.transform.scale);
  return n.parent ? mat4Multiply(posedWorld(s, pose, n.parent), local) : local;
}

function ctxOf(state: ProjectState): Ctx {
  return { store: createStore(state), ui: createUiStore(), services: {} as AppServices };
}

describe('the catalogue', () => {
  it('has the three joints, appended (rule 7), offered to a part or a group only', () => {
    // (N3 and N4 appended WALK and HANDHELD after them, N5 RECORD.)
    expect(MOVE_KINDS.slice(-6, -3).map((m) => m.key)).toEqual(['HINGE', 'SLIDE', 'SCREW']);
    expect([...JOINT_MOVES]).toEqual(['HINGE', 'SLIDE', 'SCREW']);
    expect(TARGET_MOVES.NODE.slice(-3)).toEqual(['HINGE', 'SLIDE', 'SCREW']);
    for (const k of ['CAMERA', 'SUBJECT', 'LIGHT', 'SCENE', 'MATERIAL'] as const) for (const m of TARGET_MOVES[k]) expect(isJointMove(m), `${k} ${m}`).toBe(false);
    expect(MOVE_GROUPS.find((g) => g.key === 'PARTS')!.moves.slice(0, 3)).toEqual(['HINGE', 'SLIDE', 'SCREW']);
    const { state, lid } = boxWithLid();
    expect(wizardMoves(state, { kind: 'NODE', id: lid })).toEqual(expect.arrayContaining(['HINGE', 'SLIDE', 'SCREW']));
    for (const m of MOVE_KINDS.slice(-6, -3)) for (const text of [m.label.en, m.label.es, m.description.en, m.description.es, m.amountLabel?.en, m.amountLabel?.es]) expect((text ?? '').length, m.key).toBeGreaterThan(0);
  });
});

describe('a joint on the part', () => {
  it('is placed on the box as it stands: the axis of the world, the edge, face or centre across it', () => {
    const { state, lid } = boxWithLid();
    // Along X, at the back (+Y) and under the lid (−Z): the edge y = 50, z = 60.
    const j = jointFromAnchor(state, lid, { axis: 'X', u: 1, v: -1 })!;
    const line = jointLineAtRest(state, lid, j)!;
    expect(near(line.axis, [1, 0, 0])).toBe(true);
    expect(line.point[1]).toBeCloseTo(50, 3);
    expect(line.point[2]).toBeCloseTo(60, 3);
    expect(j.anchor).toEqual({ axis: 'X', u: 1, v: -1 });
    // Along Z through the centre: a cap's own axis.
    const z = jointLineAtRest(state, lid, jointFromAnchor(state, lid, { axis: 'Z', u: 0, v: 0 })!)!;
    expect(near(z.axis, [0, 0, 1])).toBe(true);
    expect(near([z.point[0], z.point[1]], [0, 0])).toBe(true);
    expect(crossAxes('X')).toEqual(['Y', 'Z']);
    expect(crossAxes('Y')).toEqual(['Z', 'X']);
    expect(crossAxes('Z')).toEqual(['X', 'Y']);
    expect(jointFromAnchor(state, 'nope', { axis: 'X', u: 0, v: 0 })).toBeNull();
  });

  it('travels with the part: moved, turned and scaled, the line is still on the same edge', () => {
    const { state, lid } = boxWithLid();
    const j = jointFromAnchor(state, lid, { axis: 'X', u: 1, v: -1 })!;
    const moved = reduce(state, { type: 'scene/setTransform', id: lid, transform: { position: [30, -20, 100], rotation: [0, 0, 90], scale: [2, 2, 2] } });
    const b = boundsOf(moved, [lid]);
    const line = jointLineAtRest(moved, lid, j)!;
    // Turned a quarter about Z, the lid's long side runs along Y: the hinge with it, still on an edge of the box.
    expect(Math.abs(line.axis[1])).toBeCloseTo(1, 4);
    expect(line.point[2]).toBeCloseTo(b.min[2], 2);
    expect(Math.min(Math.abs(line.point[0] - b.min[0]), Math.abs(line.point[0] - b.max[0]))).toBeLessThan(0.01);
  });

  it('is only what can be trusted', () => {
    expect(sanitizeJoint(null)).toBeNull();
    expect(sanitizeJoint({ point: [0, 0, 0], axis: [0, 0, 0] })).toBeNull();
    expect(sanitizeJoint({ point: [0, Number.NaN, 0], axis: [0, 0, 1] })).toBeNull();
    expect(sanitizeJoint({ point: [1, 2, 3], axis: [0, 0, 2], anchor: { axis: 'Q', u: 5, v: 0 }, travel: 'far' })).toEqual({ point: [1, 2, 3], axis: [0, 0, 2] });
    expect(sanitizeJoint({ point: [1, 2, 3], axis: [0, 1, 0], anchor: { axis: 'Y', u: 7, v: -1 }, travel: 12 })).toEqual({ point: [1, 2, 3], axis: [0, 1, 0], anchor: { axis: 'Y', u: 0, v: -1 }, travel: 12 });
  });
});

describe('HINGE, SLIDE and SCREW as the pose', () => {
  it('a hinge keeps its line still and swings the part about it by the angle', () => {
    const { state, lid } = boxWithLid();
    const joint = jointFromAnchor(state, lid, { axis: 'X', u: 1, v: -1 })!;
    const s = add(state, clip({ target: { kind: 'NODE', id: lid }, move: 'HINGE', amount: 90, joint }));
    const rest = jointLineAtRest(s, lid, joint)!;
    const c0 = boxCenter(boundsOf(s, [lid]));
    for (const t of [0.5, 1, 2]) {
      const w = posedWorld(s, evaluate(s, t), lid);
      const now = jointLine(w, joint);
      // The line of the hinge does not move (mutation: turning about the node's origin instead moves it).
      expect(near(now.point, rest.point, 1e-2), `t ${t}`).toBe(true);
      expect(near(now.axis, rest.axis, 1e-4), `t ${t}`).toBe(true);
    }
    // At the end the lid stands on its back edge: its centre went from in front of the hinge to above it.
    const end = evaluate(s, 2);
    const w = posedWorld(s, end, lid);
    const c1 = transformPoint(w, transformPoint(invOf(s, lid), c0));
    const r0 = sub(c0, rest.point);
    const r1 = sub(c1, rest.point);
    expect(Math.hypot(r1[1], r1[2])).toBeCloseTo(Math.hypot(r0[1], r0[2]), 2);
    expect(r1[0]).toBeCloseTo(r0[0], 3);
    // +90° about +X takes −Y to −Z: the other sign lifts it.
    expect(r1[2]).toBeCloseTo(r0[1], 2);
    // Half way: 45°.
    const half = transformPoint(posedWorld(s, evaluate(s, 1), lid), transformPoint(invOf(s, lid), c0));
    const rh = sub(half, rest.point);
    const angle = (Math.atan2(rh[2], rh[1]) - Math.atan2(r0[2], r0[1])) * (180 / Math.PI);
    expect(((angle % 360) + 360) % 360).toBeCloseTo(45, 2);
  });

  it('a slide moves the part the millimetres it says along its axis, and nothing else', () => {
    const { state, lid } = boxWithLid();
    const joint = jointFromAnchor(state, lid, { axis: 'Y', u: 0, v: 0 })!;
    const s = add(state, clip({ target: { kind: 'NODE', id: lid }, move: 'SLIDE', amount: -80, joint }));
    const p0 = state.scene.nodes[lid].transform;
    const end = evaluate(s, 2).nodes[lid];
    expect(near(end.position, [p0.position[0], p0.position[1] - 80, p0.position[2]])).toBe(true);
    expect(near(end.rotation, p0.rotation)).toBe(true);
    expect(near(evaluate(s, 1).nodes[lid].position, [p0.position[0], p0.position[1] - 40, p0.position[2]])).toBe(true);
  });

  it('a screw turns about its line while it travels along it', () => {
    const { state, lid } = boxWithLid();
    const joint = { ...jointFromAnchor(state, lid, { axis: 'Z', u: 0, v: 0 })!, travel: 30 };
    const s = add(state, clip({ target: { kind: 'NODE', id: lid }, move: 'SCREW', amount: 720, joint }));
    const p0 = state.scene.nodes[lid].transform;
    const quarter = evaluate(s, 0.25).nodes[lid];
    // An eighth of the clip: 90° and 3.75 mm.
    expect(quarter.position[2]).toBeCloseTo(p0.position[2] + 3.75, 3);
    expect(((quarter.rotation[2] - p0.rotation[2]) % 360 + 360) % 360).toBeCloseTo(90, 3);
    const end = evaluate(s, 2).nodes[lid];
    expect(end.position[2]).toBeCloseTo(p0.position[2] + 30, 3);
    // The axis goes through the lid's centre: it turns in place.
    expect(near([end.position[0], end.position[1]], [p0.position[0], p0.position[1]], 1e-2)).toBe(true);
  });

  it('the hinge follows what carries the part: a cap in a group that slides opens about its edge where the group now is', () => {
    // The example bottle: the Closure group holds the collar and the cap.
    const s0 = exampleState();
    const ids = keyIds(s0);
    expect(s0.scene.nodes[ids.cap].parent).toBe(ids.closure);
    const joint = jointFromAnchor(s0, ids.cap, { axis: 'X', u: 1, v: -1 })!;
    let s = add(s0, clip({ target: { kind: 'NODE', id: ids.closure }, move: 'SLIDE', amount: 500, joint: jointFromAnchor(s0, ids.closure, { axis: 'X', u: 0, v: 0 })! }));
    s = add(s, clip({ target: { kind: 'NODE', id: ids.cap }, move: 'HINGE', amount: 90, joint }));
    const pose = evaluate(s, 2);
    const line = jointLine(posedWorld(s, pose, ids.cap), joint);
    const rest = jointLineAtRest(s, ids.cap, joint)!;
    // The group went 500 mm along X, along the hinge: the hinge is on the same line (Y and Z), the cap 500 mm along.
    expect(line.point[1]).toBeCloseTo(rest.point[1], 2);
    expect(line.point[2]).toBeCloseTo(rest.point[2], 2);
    expect(line.point[0]).toBeCloseTo(rest.point[0] + 500, 2);
    const c = boxCenter(boundsOf(s, [ids.cap]));
    const now = transformPoint(posedWorld(s, pose, ids.cap), transformPoint(invOf(s, ids.cap), c));
    expect(now[0]).toBeCloseTo(c[0] + 500, 2);
    // And it did turn about that line: its centre keeps its distance to it.
    const d = (p: readonly number[], q: readonly number[]) => Math.hypot(p[1] - q[1], p[2] - q[2]);
    expect(d(now, line.point)).toBeCloseTo(d(c, rest.point), 2);
    expect(Math.abs(now[2] - c[2]) + Math.abs(now[1] - c[1])).toBeGreaterThan(1);
  });

  it('a clip without a joint, or on the whole model, moves nothing', () => {
    const { state, lid } = boxWithLid();
    const s = add(add(state, clip({ target: { kind: 'NODE', id: lid }, move: 'HINGE', amount: 90 })), clip({ target: { kind: 'SUBJECT' }, move: 'SLIDE', amount: 50, joint: { point: [0, 0, 0], axis: [1, 0, 0] } }));
    const pose = evaluate(s, 2);
    for (const id of Object.keys(pose.nodes)) expect(near(pose.nodes[id].position, s.scene.nodes[id].transform.position), id).toBe(true);
  });
});

/** World to the node's own space, with the scene at rest. */
function invOf(s: ProjectState, id: NodeId): Mat4 {
  return mat4Invert(worldMatrix(s, id));
}

describe('where a joint starts', () => {
  it('a flat lid hinges on the long edge at its back, under it, and opens upwards, away from the box', () => {
    const { state, lid } = boxWithLid();
    expect(guessHingeAnchor(state, lid)).toEqual({ axis: 'X', u: 1, v: -1 });
    const d = defaultJoint(state, lid, 'HINGE')!;
    expect(Math.abs(d.amount)).toBe(90);
    const s = add(state, clip({ target: { kind: 'NODE', id: lid }, move: 'HINGE', amount: d.amount, joint: d.joint }));
    const c = boxCenter(boundsOf(s, [lid]));
    const up = transformPoint(posedWorld(s, evaluate(s, 2), lid), transformPoint(invOf(s, lid), c));
    // Open, its centre is above where it was (mutation: the sign ignored, it swings down into the box).
    expect(up[2]).toBeGreaterThan(c[2] + 20);
    expect(openingSign(state, lid, d.joint)).toBe(Math.sign(d.amount));
  });

  it('a door standing thin hinges on a vertical edge; a slide and a screw leave away from the rest', () => {
    const body = addPrimitive(createInitialState(), 'BOX', [0, 0, 0], 'Cabinet', { width: 300, depth: 200, height: 400 });
    const door = addPrimitive(body.state, 'BOX', [0, -105, 0], 'Door', { width: 300, depth: 10, height: 400 });
    expect(guessHingeAnchor(door.state, door.id).axis).toBe('Z');
    // The door is in front (−Y) of the cabinet: a drawer there leaves towards −Y, by its own depth.
    const g = guessTravel(door.state, door.id);
    expect(g).toMatchObject({ axis: 'Y', sign: -1 });
    const slide = defaultJoint(door.state, door.id, 'SLIDE')!;
    expect(slide.amount).toBe(-10);
    // A cap on top leaves upwards, two turns, a little more than its height.
    const { state, lid } = boxWithLid();
    const screw = defaultJoint(state, lid, 'SCREW')!;
    expect(screw.amount).toBe(720);
    expect(screw.joint.travel).toBe(12);
    expect(screw.joint.anchor).toEqual({ axis: 'Z', u: 0, v: 0 });
    // A part alone goes up.
    const alone = addPrimitive(createInitialState(), 'BOX', [0, 0, 0], 'Only', { width: 50, depth: 50, height: 50 });
    expect(guessTravel(alone.state, alone.id)).toMatchObject({ axis: 'Z', sign: 1 });
  });
});

describe('there and back, and the split', () => {
  it('a bounce reaches its end at the middle of each repeat and ends where it started', () => {
    const c = { start: 1, duration: 4, repeat: 2, bounce: true } as const;
    expect(clipPhase(c, 1)).toBe(0);
    expect(clipPhase(c, 2)).toBeCloseTo(0.5, 9);
    expect(clipPhase(c, 3)).toBeCloseTo(1, 9);
    expect(clipPhase(c, 4)).toBeCloseTo(0.5, 9);
    expect(clipPhase(c, 7)).toBeCloseTo(1, 9);
    expect(clipPhase(c, 9)).toBe(0);
    expect(clipPhase(c, 99)).toBe(0);
    // Reversed: it starts at its end, goes to the start and comes back.
    expect(clipPhase({ ...c, reverse: true }, 1)).toBe(1);
    expect(clipPhase({ ...c, reverse: true }, 3)).toBeCloseTo(0, 9);
    // Without it, as before.
    expect(clipPhase({ start: 1, duration: 4 }, 3)).toBeCloseTo(0.5, 9);
    expect(clipPhase({ start: 1, duration: 4 }, 9)).toBe(1);
  });

  it('a lid that opens there and back is closed again at the end', () => {
    const { state, lid } = boxWithLid();
    const d = defaultJoint(state, lid, 'HINGE')!;
    const s = add(state, clip({ target: { kind: 'NODE', id: lid }, move: 'HINGE', amount: d.amount, joint: d.joint, bounce: true }));
    const rest = state.scene.nodes[lid].transform;
    const mid = evaluate(s, 1).nodes[lid];
    expect(near(mid.rotation, rest.rotation, 1e-2)).toBe(false);
    const end = evaluate(s, 2).nodes[lid];
    expect(end === undefined || near(end.position, rest.position, 1e-3)).toBe(true);
    expect(clipSentence(s, s.animation.clips[0], 'en')).toMatch(/opens 90° over 2 s, linear, there and back$/);
    expect(clipShort(s.animation.clips[0], 'es')).toMatch(/abre 90° · 2 s · lineal · ida y vuelta$/);
  });

  it('a screw splits its turn and its travel; a bounce is not split', () => {
    const { state, lid } = boxWithLid();
    const joint = { ...jointFromAnchor(state, lid, { axis: 'Z', u: 0, v: 0 })!, travel: 40 };
    const c: MotionClip = { id: 'c1', ...clip({ target: { kind: 'NODE', id: lid }, move: 'SCREW', amount: 720, joint, duration: 4 }) };
    const halves = splitClip(c, 1)!;
    expect(halves[0].amount).toBeCloseTo(180, 6);
    expect(halves[1].amount).toBeCloseTo(540, 6);
    expect(halves[0].joint?.travel).toBeCloseTo(10, 6);
    expect(halves[1].joint?.travel).toBeCloseTo(30, 6);
    expect(clipProgress(c, 1)).toBeCloseTo(0.25, 9);
    expect(canSplit({ ...c, bounce: true }, 1)).toBe(false);
  });
});

describe('the quick moves', () => {
  it('a part’s moves need a part; the product’s a product; an explode two parts', () => {
    const empty = createInitialState();
    expect(quickBlocked(empty, 'OPEN')).toBe('animator.needPart');
    expect(quickBlocked(empty, 'TURNTABLE')).toBe('animator.needModel');
    expect(quickBlocked(empty, 'ORBIT')).toBeNull();
    const one = addPrimitive(createInitialState(), 'BOX', [0, 0, 0], 'Only', { width: 50, depth: 50, height: 50 });
    expect(quickBlocked(one.state, 'OPEN')).toBeNull();
    expect(quickBlocked(one.state, 'EXPLODE')).toBe('animator.needParts');
    expect(quickBlocked(boxWithLid().state, 'EXPLODE')).toBeNull();
    expect(quickClips(empty, 'OPEN')).toEqual([]);
  });

  it('Open on the selected lid: one clip at the playhead with its hinge, selected, in one undo step', () => {
    const { state, lid } = boxWithLid();
    const ctx = ctxOf(reduce(state, { type: 'anim/playhead', t: 1.26 }));
    const made = addQuick(ctx, 'OPEN');
    expect(made).toHaveLength(1);
    const c = ctx.store.get().animation.clips[0];
    expect(c).toMatchObject({ move: 'HINGE', target: { kind: 'NODE', id: lid }, start: 1.3, duration: 2, easing: 'EASE' });
    expect(Math.abs(c.amount)).toBe(90);
    expect(jointAnchorOf(c)).toEqual({ axis: 'X', u: 1, v: -1 });
    expect(ctx.ui.get().selectedClip).toBe(c.id);
    expect(ctx.ui.get().workspace).toBe('animation');
    expect(ctx.store.history().undo[0]).toBe('Add move');
    ctx.store.undo();
    expect(ctx.store.get().animation.clips).toHaveLength(0);
  });

  it('a move over two parts is one undo step; the product’s and the camera’s make one clip', () => {
    const { state, box, lid } = boxWithLid();
    const ctx = ctxOf(reduce(state, { type: 'scene/select', ids: [box, lid], mode: 'set', level: 'PART' }));
    const before = ctx.store.history().undo.length;
    expect(addQuick(ctx, 'SLIDE')).toHaveLength(2);
    expect(ctx.store.history().undo.length).toBe(before + 1);
    expect(ctx.store.get().animation.clips.map((c) => c.move)).toEqual(['SLIDE', 'SLIDE']);
    addQuick(ctx, 'TURNTABLE');
    addQuick(ctx, 'ASSEMBLE');
    addQuick(ctx, 'PUSH');
    const clips = ctx.store.get().animation.clips.slice(2);
    expect(clips.map((c) => [c.target.kind, c.move, c.easing, c.reverse === true])).toEqual([
      ['SUBJECT', 'SPIN', 'LINEAR', false],
      ['SUBJECT', 'EXPLODE', 'EASE', true],
      ['CAMERA', 'DOLLY', 'EASE_OUT', false],
    ]);
    expect(clips[1].explode).toBeDefined();
    // Every quick move has its name and its help in both languages.
    for (const q of QUICK_MOVES) for (const lang of ['en', 'es'] as const) for (const key of [`animator.quick.${q.key}`, `animator.quick.${q.key}.tip`]) expect(((STRINGS[lang] as Record<string, string>)[key] ?? '').length, `${lang} ${key}`).toBeGreaterThan(0);
  });
});

describe('placing a joint from the panel', () => {
  it('another edge keeps the hinge opening away from the box; the axis keeps the corner; flipping turns it round', () => {
    const { state } = boxWithLid();
    const ctx = ctxOf(state);
    const [id] = addQuick(ctx, 'OPEN');
    const get = () => ctx.store.get().animation.clips.find((c) => c.id === id)!;
    const openUp = () => {
      const s = ctx.store.get();
      const lid = (get().target as { id: NodeId }).id;
      const c = boxCenter(boundsOf(s, [lid]));
      return transformPoint(posedWorld(s, evaluate(s, get().start + get().duration), lid), transformPoint(invOf(s, lid), c))[2] - c[2];
    };
    expect(openUp()).toBeGreaterThan(20);
    // The front edge instead of the back one: the sign changes so it still lifts.
    const was = get().amount;
    setJointPlace(ctx, id, -1, -1);
    expect(jointAnchorOf(get())).toEqual({ axis: 'X', u: -1, v: -1 });
    expect(get().amount).toBe(-was);
    expect(openUp()).toBeGreaterThan(20);
    expect(ctx.store.history().undo[0]).toBe('Place the joint');
    setJointAxis(ctx, id, 'Y');
    expect(jointAnchorOf(get())).toEqual({ axis: 'Y', u: -1, v: -1 });
    expect(Math.abs(get().amount)).toBe(90);
    const before = get().amount;
    flipJointDirection(ctx, id);
    expect(get().amount).toBe(-before);
    // A line placed by an anchor on a node that is gone changes nothing.
    setJointAnchor(ctx, 'nope', { axis: 'X', u: 0, v: 0 });
    expect(get().amount).toBe(-before);
  });

  it('a screw keeps its travel when its line is moved, and flips both; the way back is its own bar', () => {
    const { state } = boxWithLid();
    const ctx = ctxOf(state);
    const [id] = addQuick(ctx, 'UNSCREW');
    const get = (x = id) => ctx.store.get().animation.clips.find((c) => c.id === x)!;
    expect(get().joint?.travel).toBe(12);
    setJointTravel(ctx, id, 25);
    setJointAxis(ctx, id, 'X');
    expect(get().joint?.travel).toBe(25);
    expect(jointAnchorOf(get())).toEqual({ axis: 'X', u: 0, v: 0 });
    flipJointDirection(ctx, id);
    expect(get().amount).toBe(-720);
    expect(get().joint?.travel).toBe(-25);
    const back = addReturn(ctx, id)!;
    expect(get(back)).toMatchObject({ move: 'SCREW', amount: 720, start: 3 });
    expect(get(back).joint?.travel).toBe(25);
    expect(ctx.ui.get().selectedClip).toBe(back);
    // Out and back: the part ends where it started.
    const s = ctx.store.get();
    const lid = (get().target as { id: NodeId }).id;
    const end = evaluate(s, 6).nodes[lid];
    expect(near(end.position, s.scene.nodes[lid].transform.position, 1e-2)).toBe(true);
  });

  it('the viewport is told the hinge line and the swing of the selected clip', () => {
    const { state } = boxWithLid();
    const ctx = ctxOf(state);
    const [id] = addQuick(ctx, 'OPEN');
    const hint = motionHint(ctx.store.get(), [id], id, 0)!;
    expect(hint.highlight).toHaveLength(1);
    // The line across the lid (one segment), the arc (18 segments for 90°) and its arrowhead (two).
    expect(hint.lines.length / 2).toBe(1 + 18 + 2);
    const [a, b] = hint.lines;
    expect(Math.abs(a[0] - b[0])).toBeGreaterThan(200);
    expect(a[1]).toBeCloseTo(50, 2);
    expect(a[2]).toBeCloseTo(60, 2);
    expect(hint.dots).toHaveLength(1);
  });
});

describe('the project’s identity and its results', () => {
  it('is given once, without an undo step or a dirty project, and survives undo and the file', async () => {
    const { state } = boxWithLid();
    const ctx = ctxOf(state);
    ctx.store.dispatch({ type: 'meta/saved' });
    const undo = ctx.store.history().undo.length;
    const id = ensureProjectId(ctx);
    expect(isProjectId(id)).toBe(true);
    expect(ensureProjectId(ctx)).toBe(id);
    expect(ctx.store.get().meta.dirty).toBe(false);
    expect(ctx.store.history().undo.length).toBe(undo);
    // An edit and its undo: the identity is still there (it is not part of what is undone).
    addQuick(ctx, 'TURNTABLE');
    ctx.store.undo();
    expect(ctx.store.get().meta.id).toBe(id);
    const loaded = loadProject(await serializeProject(ctx.store.get()).text());
    expect(loaded.state.meta.id).toBe(id);
    // A file with something else there is read without it.
    const text = (await serializeProject(ctx.store.get()).text()).replace(`"id": "${id}"`, '"id": "../../x"').replace(`"id":"${id}"`, '"id":"../../x"');
    expect(text).toContain('../../x');
    expect(loadProject(text).state.meta.id).toBeUndefined();
    expect(isProjectId('ab')).toBe(false);
    expect(isProjectId(7)).toBe(false);
  });

  it('a project’s results are the ones filed under it; a kept video says how long it is', () => {
    const r = (id: string, project?: string, video?: ResultMeta['video']) => ({ id, project, video }) as ResultMeta;
    const list = [r('a', 'p1'), r('b', 'p2'), r('c'), r('d', 'p1', { name: 'v.mp4', codec: 'H264', fps: 24, frames: 96, kept: true })];
    expect(projectResults(list, 'p1').map((x) => x.id)).toEqual(['a', 'd']);
    expect(projectResults(list, undefined)).toEqual([]);
    expect(isKeptVideo(list[3])).toBe(true);
    expect(videoSeconds(list[3])).toBe(4);
    // A video of before WS2 (its first frame alone) is not one that plays.
    expect(isKeptVideo(r('e', 'p1', { name: 'v.mp4', codec: 'H264' }))).toBe(false);
    expect(videoSeconds(r('e', 'p1', { name: 'v.mp4', codec: 'H264' }))).toBe(0);
  });
});
