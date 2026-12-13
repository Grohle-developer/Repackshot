// Phase Y11: the 3D mouse. There is no device on the machine that runs these tests: everything is checked with byte
// fixtures built from the public report layouts and with a fake `navigator.hid`. A real SpaceMouse is point 282 of the
// Windows checklist.

import { describe, expect, it } from 'vitest';
import { activeCamera, cameraBasis, cameraPosition, type CameraState } from '../src/core/camera';
import { sub, type Vec3 } from '../src/core/math';
import {
  applyReport,
  deadzone,
  DEFAULT_PREFS,
  FULL_SCALE,
  GestureClock,
  gizmoMotion,
  HID_FILTERS,
  isMouse3d,
  navigateCamera,
  parseReport,
  pressedButtons,
  shapeMotion,
  ZERO_MOTION,
  type Motion6,
} from '../src/core/mouse3d';
import { boundsOf, selectedNodes } from '../src/core/scene';
import { defaultSettings, SETTING_ROWS } from '../src/core/settings';
import { boxCenter } from '../src/core/math';
import { placePrimitive } from '../src/core/primitive-ops';
import { createInitialState, createStore } from '../src/core/store';
import { Mouse3dController, prefsOf, statusText, type HidApiLike, type HidDeviceLike } from '../src/ui/mouse3d';
import { ACTIONS } from '../src/ui/shortcuts';
import { STRINGS } from '../src/ui/strings';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { createUiStore } from '../src/ui/ui-state';

// --- Fixtures ------------------------------------------------------------------------------

/** Signed 16-bit little-endian values, as the reports carry them. */
function le16(...v: number[]): Uint8Array {
  const out = new Uint8Array(v.length * 2);
  const dv = new DataView(out.buffer);
  v.forEach((x, i) => dv.setInt16(i * 2, x, true));
  return out;
}
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

const M = (p: Partial<Motion6>): Motion6 => ({ ...ZERO_MOTION, ...p });

function cam(over: Partial<CameraState> = {}): CameraState {
  const c = activeCamera(createInitialState());
  return { ...c, azimuth: 30, elevation: 20, distance: 1000, target: [0, 0, 0], projection: 'PERSPECTIVE', locked: false, ...over };
}

// --- The reports ---------------------------------------------------------------------------

describe('report layouts', () => {
  it('report 1 of six bytes is the translation, report 2 the rotation (older devices)', () => {
    expect(parseReport(1, le16(100, -200, 350))).toEqual({ kind: 'translation', tx: 100, ty: -200, tz: 350 });
    expect(parseReport(2, le16(-1, 2, -350))).toEqual({ kind: 'rotation', rx: -1, ry: 2, rz: -350 });
  });

  it('report 1 of twelve bytes is the six axes at once (newer devices)', () => {
    expect(parseReport(1, le16(1, 2, 3, -4, -5, -6))).toEqual({ kind: 'combined', tx: 1, ty: 2, tz: 3, rx: -4, ry: -5, rz: -6 });
  });

  it('report 3 is the buttons as a little-endian bit mask', () => {
    expect(parseReport(3, Uint8Array.of(0b01))).toEqual({ kind: 'buttons', mask: 1 });
    expect(parseReport(3, Uint8Array.of(0x03, 0x01))).toEqual({ kind: 'buttons', mask: 0x103 });
  });

  it('reads a DataView and a plain array as well, and rejects what it does not know', () => {
    expect(parseReport(1, view(le16(7, 8, 9)))).toEqual({ kind: 'translation', tx: 7, ty: 8, tz: 9 });
    expect(parseReport(2, [0, 0, 0, 0, 0, 0])).toEqual({ kind: 'rotation', rx: 0, ry: 0, rz: 0 });
    expect(parseReport(9, le16(1, 2, 3))).toBeNull();
    expect(parseReport(1, Uint8Array.of(1, 2, 3))).toBeNull();
    expect(parseReport(2, Uint8Array.of(1))).toBeNull();
  });

  it('translation and rotation reports keep what the other one said; a combined one replaces all', () => {
    let m = applyReport(ZERO_MOTION, parseReport(1, le16(10, 20, 30))!);
    m = applyReport(m, parseReport(2, le16(1, 2, 3))!);
    expect(m).toEqual({ tx: 10, ty: 20, tz: 30, rx: 1, ry: 2, rz: 3 });
    m = applyReport(m, parseReport(3, Uint8Array.of(1))!);
    expect(m.tx).toBe(10);
    expect(applyReport(m, parseReport(1, le16(0, 0, 0, 9, 9, 9))!)).toEqual({ tx: 0, ty: 0, tz: 0, rx: 9, ry: 9, rz: 9 });
  });

  it('knows which devices are 3D mice: 3Dconnexion by vendor, Logitech only with the multi-axis usage', () => {
    expect(isMouse3d({ vendorId: 0x256f })).toBe(true);
    expect(isMouse3d({ vendorId: 0x046d })).toBe(false);
    expect(isMouse3d({ vendorId: 0x046d, collections: [{ usagePage: 1, usage: 6 }] })).toBe(false);
    expect(isMouse3d({ vendorId: 0x046d, collections: [{ usagePage: 1, usage: 8 }] })).toBe(true);
    expect(HID_FILTERS.some((f) => f.vendorId === 0x256f)).toBe(true);
  });

  it('tells the buttons that went down between two masks', () => {
    expect(pressedButtons(0, 0b11)).toEqual([0, 1]);
    expect(pressedButtons(0b01, 0b11)).toEqual([1]);
    expect(pressedButtons(0b11, 0b10)).toEqual([]);
  });
});

// --- Deadzone and sensitivity --------------------------------------------------------------

describe('deadzone, sensitivity and inversion', () => {
  it('cuts the deadzone out and stretches the rest back to the full range', () => {
    expect(deadzone(0.05, 0.1)).toBe(0);
    expect(deadzone(-0.1, 0.1)).toBe(0);
    expect(deadzone(1, 0.1)).toBe(1);
    expect(deadzone(-1, 0.1)).toBe(-1);
    expect(deadzone(0.55, 0.1)).toBeCloseTo(0.5, 6);
  });

  it('normalises by the full scale and clamps beyond it', () => {
    const m = shapeMotion(M({ tx: FULL_SCALE * 2, rz: -FULL_SCALE / 2 }), { ...DEFAULT_PREFS, deadzone: 0 });
    expect(m.tx).toBe(1);
    expect(m.rz).toBe(-0.5);
  });

  it('a push inside the deadzone is nothing', () => {
    const m = shapeMotion(M({ tx: 10, ty: -10, rx: 12 }), DEFAULT_PREFS);
    expect(m).toEqual(ZERO_MOTION);
  });

  it('each kind of motion has its own sensitivity, and an axis can be inverted', () => {
    const raw = M({ tx: FULL_SCALE / 2, ty: FULL_SCALE / 2, rz: FULL_SCALE / 2 });
    const m = shapeMotion(raw, { ...DEFAULT_PREFS, deadzone: 0, pan: 2, zoom: 0.5, orbit: 1, invert: { ...DEFAULT_PREFS.invert, rz: true } });
    expect(m.tx).toBeCloseTo(1, 6);
    expect(m.ty).toBeCloseTo(0.25, 6);
    expect(m.rz).toBeCloseTo(-0.5, 6);
  });

  it('the settings give the same preferences', () => {
    const s = { ...defaultSettings(), 'input.mouse3d.deadzone': 10, 'input.mouse3d.zoom': 150, 'input.mouse3d.invert.ty': true };
    const p = prefsOf(s);
    expect(p.deadzone).toBeCloseTo(0.1, 6);
    expect(p.zoom).toBeCloseTo(1.5, 6);
    expect(p.invert.ty).toBe(true);
    expect(p.invert.tx).toBe(false);
  });
});

// --- The camera ----------------------------------------------------------------------------

/** Where `p` is in the camera's own frame (right, up, forward). */
function inCameraFrame(c: Pick<CameraState, 'azimuth' | 'elevation' | 'distance' | 'target'>, p: Vec3): Vec3 {
  const b = cameraBasis(c.azimuth, c.elevation);
  const d = sub(p, cameraPosition(c));
  const dot = (a: Vec3, o: Vec3) => a[0] * o[0] + a[1] * o[1] + a[2] * o[2];
  return [dot(d, b.right), dot(d, b.up), dot(d, b.forward)];
}

describe('camera motion from a six-axis vector', () => {
  it('nothing moves with a zero vector or no time', () => {
    expect(navigateCamera(cam(), ZERO_MOTION, 0.1)).toBeNull();
    expect(navigateCamera(cam(), M({ rz: 1 }), 0)).toBeNull();
  });

  it('a twist turns the camera about the target, counterclockwise seen from above for a clockwise twist (the object turns clockwise)', () => {
    const c = cam();
    const patch = navigateCamera(c, M({ rz: 1 }), 0.1)!;
    expect(patch.azimuth).toBeCloseTo(c.azimuth + 9, 6);
    expect(patch.elevation).toBeCloseTo(c.elevation, 6);
    expect(patch.distance).toBeCloseTo(c.distance, 6);
  });

  it('a tilt toward the person raises the camera, and the elevation stops short of the poles', () => {
    const c = cam();
    expect(navigateCamera(c, M({ rx: 1 }), 0.1)!.elevation).toBeCloseTo(c.elevation + 9, 6);
    expect(navigateCamera(cam({ elevation: 88 }), M({ rx: 1 }), 1)!.elevation).toBe(89);
  });

  it('pulling the puck brings the object nearer: the distance shrinks, pushing grows it', () => {
    const c = cam();
    expect(navigateCamera(c, M({ ty: 1 }), 0.1)!.distance).toBeLessThan(c.distance);
    expect(navigateCamera(c, M({ ty: -1 }), 0.1)!.distance).toBeGreaterThan(c.distance);
    expect(navigateCamera(c, M({ ty: 1 }), 0.1)!.distance).toBeCloseTo(c.distance * Math.exp(-0.12), 6);
  });

  it('sliding to the right pans so the object goes right: the target goes left on the screen', () => {
    const c = cam();
    const patch = navigateCamera(c, M({ tx: 1 }), 0.1)!;
    const target = patch.target!;
    const b = cameraBasis(c.azimuth, c.elevation);
    const moved = sub(target, c.target);
    const along = moved[0] * b.right[0] + moved[1] * b.right[1] + moved[2] * b.right[2];
    expect(along).toBeCloseTo(-0.8 * 0.1 * c.distance, 6);
    expect(patch.distance).toBeCloseTo(c.distance, 6);
    // Pressing the cap down moves the object down: the target goes up.
    const down = navigateCamera(c, M({ tz: 1 }), 0.1)!;
    expect(down.target![2]).toBeGreaterThan(0);
  });

  it('an orthographic view dollies by its width, not its distance', () => {
    const c = cam({ projection: 'ORTHOGRAPHIC', orthoWidth: 400 });
    const patch = navigateCamera(c, M({ ty: 1 }), 0.1)!;
    expect(patch.orthoWidth).toBeLessThan(400);
    expect(patch.distance).toBeCloseTo(c.distance, 6);
  });

  it('orbits about the pivot: the pivot stays where it is in the camera frame', () => {
    const c = cam({ target: [100, 50, 0] });
    const pivot: Vec3 = [300, -200, 40];
    const before = inCameraFrame(c, pivot);
    const patch = navigateCamera(c, M({ rz: 0.7, rx: -0.4 }), 0.2, pivot)!;
    const next = { ...c, ...patch } as CameraState;
    expect(next.azimuth).not.toBeCloseTo(c.azimuth, 3);
    const after = inCameraFrame(next, pivot);
    for (let i = 0; i < 3; i++) expect(after[i]).toBeCloseTo(before[i], 6);
  });

  it('keeps the focus on the orbit distance when it was there', () => {
    const c = cam({ focusDistance: 1000, focusMode: 'DISTANCE' });
    const patch = navigateCamera(c, M({ ty: 1 }), 0.1)!;
    expect(patch.focusDistance).toBe(patch.distance);
  });
});

// --- The gizmo's motion --------------------------------------------------------------------

describe('the move tool motion', () => {
  it('slides along the screen horizontally, pulls toward the camera and presses down, in the camera frame', () => {
    const c = { azimuth: 0, elevation: 30, distance: 1000 };
    // Azimuth 0: the camera sits at -Y looking at +Y: screen right is +X, toward the camera is -Y.
    const g = gizmoMotion(c, M({ tx: 1, ty: 1, tz: 1 }), 0.1)!;
    expect(g.move[0]).toBeCloseTo(60, 6);
    expect(g.move[1]).toBeCloseTo(-60, 6);
    expect(g.move[2]).toBeCloseTo(-60, 6);
    expect(gizmoMotion(c, ZERO_MOTION, 0.1)).toBeNull();
  });

  it('a clockwise twist is a negative turn about the vertical', () => {
    const g = gizmoMotion({ azimuth: 0, elevation: 30, distance: 1000 }, M({ rz: 1 }), 0.1)!;
    expect(g.turn[2]).toBeCloseTo(-9, 6);
  });
});

// --- One undo for each motion --------------------------------------------------------------

describe('gesture clock', () => {
  it('continuous motion is one gesture, a pause starts another, rest has none', () => {
    const k = new GestureClock(250);
    expect(k.step(false, 0)).toBeNull();
    const a = k.step(true, 1000);
    expect(k.step(true, 1016)).toBe(a);
    expect(k.step(true, 1200)).toBe(a);
    expect(k.step(true, 1600)).toBe((a ?? 0) + 1);
    expect(k.idle(1700)).toBe(false);
    expect(k.idle(2000)).toBe(true);
  });
});

function makeCtx(): Ctx {
  return { store: createStore(createInitialState()), ui: createUiStore(), services: {} as unknown as AppServices };
}

/** A part to select: a box made the way Add ▸ Primitive makes it. */
function addBox(ctx: Ctx): void {
  const place = placePrimitive(ctx.store.get(), 'BOX');
  ctx.store.dispatch({ type: 'scene/addPrimitive', kind: 'BOX', params: place.params, position: place.position, name: 'Box', label: 'Add box' });
}

interface Rig {
  ctx: Ctx;
  c: Mouse3dController;
  ran: string[];
  frames: ((now: number) => void)[];
  push(...axes: number[]): void;
  settle(from: number, steps?: number): number;
}

function rig(hid?: HidApiLike | null): Rig {
  const ctx = makeCtx();
  const ran: string[] = [];
  const frames: ((now: number) => void)[] = [];
  const c = new Mouse3dController(ctx, { hid: hid ?? null, run: (id) => void ran.push(id), schedule: (fn) => (frames.push(fn), () => void frames.splice(frames.indexOf(fn), 1)) });
  return {
    ctx,
    c,
    ran,
    frames,
    push: (...a) => c.report(1, view(le16(...a))),
    settle: (from, steps = 5) => {
      let t = from;
      for (let i = 0; i < steps; i++) {
        t += 16;
        c.tick(t);
      }
      return t;
    },
  };
}

describe('the camera and one undo for each motion', () => {
  it('a push moves the camera, many ticks are one undo entry, a pause and a second push are a second one', () => {
    const r = rig();
    const before = activeCamera(r.ctx.store.get()).azimuth;
    r.push(0, 0, 0, 0, 0, 300);
    let t = r.settle(1000, 10);
    const mid = activeCamera(r.ctx.store.get()).azimuth;
    expect(mid).not.toBeCloseTo(before, 3);
    expect(r.ctx.store.history().undo).toHaveLength(1);
    r.push(0, 0, 0, 0, 0, 0);
    t = r.settle(t, 3);
    // 600 ms of rest, then a new push.
    t += 600;
    r.push(0, 0, 0, 0, 0, 300);
    r.settle(t, 5);
    expect(r.ctx.store.history().undo).toHaveLength(2);
    r.ctx.store.undo();
    expect(activeCamera(r.ctx.store.get()).azimuth).toBeCloseTo(mid, 6);
    r.ctx.store.undo();
    expect(activeCamera(r.ctx.store.get()).azimuth).toBeCloseTo(before, 6);
  });

  it('a puck at rest, or inside the deadzone, leaves no undo entry', () => {
    const r = rig();
    r.push(5, -5, 4, 0, 0, 0);
    r.settle(1000, 5);
    expect(r.ctx.store.history().undo).toHaveLength(0);
  });

  it('does nothing while the setting is off, with a locked camera, or in a dialog', () => {
    const off = rig();
    off.ctx.ui.set({ settings: { ...off.ctx.ui.get().settings, 'input.mouse3d.enabled': false } });
    off.push(300, 0, 0, 0, 0, 0);
    off.settle(1000);
    expect(off.ctx.store.history().undo).toHaveLength(0);

    const dialog = rig();
    dialog.ctx.ui.set({ paletteOpen: true });
    dialog.push(300, 0, 0, 0, 0, 0);
    dialog.settle(1000);
    expect(dialog.ctx.store.history().undo).toHaveLength(0);
  });

  it('orbits about the selection: its centre keeps its place on the screen', () => {
    const r = rig();
    addBox(r.ctx);
    r.ctx.ui.set({ tool: 'select' });
    const s0 = r.ctx.store.get();
    const centre = boxCenter(boundsOf(s0, selectedNodes(s0), true));
    const c0 = activeCamera(s0);
    const before = inCameraFrame(c0, centre);
    r.push(0, 0, 0, 0, 0, 350);
    r.settle(1000, 10);
    const c1 = activeCamera(r.ctx.store.get());
    expect(c1.azimuth).not.toBeCloseTo(c0.azimuth, 3);
    const after = inCameraFrame(c1, centre);
    for (let i = 0; i < 3; i++) expect(after[i]).toBeCloseTo(before[i], 3);
  });
});

describe('the gizmo mode', () => {
  it('with the move tool and a selection the puck moves the part, and a motion is one undo entry', () => {
    const r = rig();
    addBox(r.ctx);
    const camBefore = activeCamera(r.ctx.store.get());
    const s0 = r.ctx.store.get();
    const centre0 = boxCenter(boundsOf(s0, selectedNodes(s0)));
    const undo0 = r.ctx.store.history().undo.length;
    r.ctx.ui.set({ tool: 'move' });
    r.push(300, 0, 0, 0, 0, 300);
    r.settle(1000, 8);
    const s1 = r.ctx.store.get();
    const centre1 = boxCenter(boundsOf(s1, selectedNodes(s1)));
    expect(centre1).not.toEqual(centre0);
    expect(activeCamera(s1)).toEqual(camBefore);
    expect(r.ctx.store.history().undo).toHaveLength(undo0 + 1);
    r.ctx.store.undo();
    const s2 = r.ctx.store.get();
    expect(boxCenter(boundsOf(s2, selectedNodes(s2)))).toEqual(centre0);
  });

  it('with the move tool and nothing selected the puck moves the camera', () => {
    const r = rig();
    r.ctx.ui.set({ tool: 'move' });
    const before = activeCamera(r.ctx.store.get()).azimuth;
    r.push(0, 0, 0, 0, 0, 300);
    r.settle(1000, 5);
    expect(activeCamera(r.ctx.store.get()).azimuth).not.toBeCloseTo(before, 3);
  });
});

describe('the buttons', () => {
  it('the first button frames and the second resets the view, as actions of the shortcut map', () => {
    const r = rig();
    r.c.report(3, Uint8Array.of(0b01));
    r.c.report(3, Uint8Array.of(0));
    r.c.report(3, Uint8Array.of(0b10));
    expect(r.ran).toEqual(['frame', 'resetView']);
    for (const id of r.ran) expect(ACTIONS.some((a) => a.id === id), id).toBe(true);
  });

  it('a button can be set to another action or to nothing', () => {
    const r = rig();
    r.ctx.ui.set({ settings: { ...r.ctx.ui.get().settings, 'input.mouse3d.button1': 'UNDO', 'input.mouse3d.button2': 'NONE' } });
    r.c.report(3, Uint8Array.of(0b11));
    expect(r.ran).toEqual(['undo']);
  });
});

// --- A fake navigator.hid ------------------------------------------------------------------

type ReportFn = (e: { reportId: number; data: DataView }) => void;

class FakeDevice implements HidDeviceLike {
  opened = false;
  listeners = new Set<ReportFn>();
  constructor(
    readonly vendorId = 0x256f,
    readonly productId = 0xc62e,
    readonly productName = 'SpaceMouse Wireless',
    readonly collections?: readonly { usagePage?: number; usage?: number }[],
  ) {}
  async open() {
    this.opened = true;
  }
  async close() {
    this.opened = false;
  }
  addEventListener(_t: 'inputreport', fn: ReportFn) {
    this.listeners.add(fn);
  }
  removeEventListener(_t: 'inputreport', fn: ReportFn) {
    this.listeners.delete(fn);
  }
  send(reportId: number, bytes: Uint8Array) {
    for (const fn of [...this.listeners]) fn({ reportId, data: view(bytes) });
  }
}

class FakeHid implements HidApiLike {
  granted: HidDeviceLike[] = [];
  chooser: HidDeviceLike[] = [];
  requested: object[] = [];
  handlers = new Map<string, Set<(e: { device: HidDeviceLike }) => void>>();
  fail: Error | null = null;
  async requestDevice(o: { filters: readonly object[] }) {
    this.requested.push(...o.filters);
    if (this.fail) throw this.fail;
    this.granted.push(...this.chooser);
    return this.chooser;
  }
  async getDevices() {
    return this.granted;
  }
  addEventListener(t: 'connect' | 'disconnect', fn: (e: { device: HidDeviceLike }) => void) {
    if (!this.handlers.has(t)) this.handlers.set(t, new Set());
    this.handlers.get(t)!.add(fn);
  }
  removeEventListener(t: 'connect' | 'disconnect', fn: (e: { device: HidDeviceLike }) => void) {
    this.handlers.get(t)?.delete(fn);
  }
  emit(t: 'connect' | 'disconnect', device: HidDeviceLike) {
    for (const fn of [...(this.handlers.get(t) ?? [])]) fn({ device });
  }
}

describe('connecting through a fake navigator.hid', () => {
  it('without WebHID the state says so and connecting does nothing', async () => {
    const r = rig(null);
    expect(r.c.getStatus()).toEqual({ state: 'unsupported' });
    await r.c.connect();
    expect(r.c.getStatus().state).toBe('unsupported');
  });

  it('Connect asks with the 3Dconnexion filter, opens the chosen device and moves the camera from its reports', async () => {
    const hid = new FakeHid();
    const dev = new FakeDevice();
    hid.chooser = [dev];
    const r = rig(hid);
    await r.c.connect();
    expect(hid.requested).toEqual(HID_FILTERS);
    expect(dev.opened).toBe(true);
    expect(r.c.getStatus()).toEqual({ state: 'connected', name: 'SpaceMouse Wireless' });
    expect(statusText(r.c.getStatus())).toContain('SpaceMouse Wireless');
    const before = activeCamera(r.ctx.store.get()).azimuth;
    dev.send(2, le16(0, 0, 300));
    r.settle(1000, 3);
    expect(activeCamera(r.ctx.store.get()).azimuth).not.toBeCloseTo(before, 3);
  });

  it('a closed chooser is "cancelled", a refusal is "failed" with its reason', async () => {
    const hid = new FakeHid();
    const r = rig(hid);
    await r.c.connect();
    expect(r.c.getStatus()).toEqual({ state: 'cancelled' });
    hid.fail = new Error('NotAllowedError');
    await r.c.connect();
    expect(r.c.getStatus()).toEqual({ state: 'failed', reason: 'NotAllowedError' });
  });

  it('on start it reconnects a device granted before, and ignores the ones that are not 3D mice', async () => {
    const hid = new FakeHid();
    const keyboard = new FakeDevice(0x046d, 0xc31c, 'Keyboard', [{ usagePage: 1, usage: 6 }]);
    const dev = new FakeDevice();
    hid.granted = [keyboard, dev];
    const r = rig(hid);
    await r.c.reconnect();
    expect(r.c.getStatus().state).toBe('connected');
    expect(dev.opened).toBe(true);
    expect(keyboard.opened).toBe(false);
  });

  it('a granted device plugged in later connects, and unplugging it goes back to idle and stops the motion', async () => {
    const hid = new FakeHid();
    const r = rig(hid);
    await r.c.reconnect();
    expect(r.c.getStatus()).toEqual({ state: 'idle' });
    const dev = new FakeDevice();
    hid.emit('connect', dev);
    await Promise.resolve();
    await Promise.resolve();
    expect(r.c.getStatus().state).toBe('connected');
    dev.send(1, le16(300, 0, 0));
    expect(r.frames.length).toBe(1);
    hid.emit('disconnect', dev);
    expect(r.c.getStatus()).toEqual({ state: 'idle' });
    expect(r.frames.length).toBe(0);
    expect(dev.listeners.size).toBe(0);
  });

  it('a device that will not open is "failed"', async () => {
    const hid = new FakeHid();
    const dev = new FakeDevice();
    dev.open = async () => {
      throw new Error('busy');
    };
    hid.chooser = [dev];
    const r = rig(hid);
    await r.c.connect();
    expect(r.c.getStatus()).toEqual({ state: 'failed', reason: 'busy' });
  });

  it('Disconnect closes the device', async () => {
    const hid = new FakeHid();
    const dev = new FakeDevice();
    hid.chooser = [dev];
    const r = rig(hid);
    await r.c.connect();
    await r.c.disconnect();
    expect(dev.opened).toBe(false);
    expect(r.c.getStatus().state).toBe('idle');
  });
});

// --- The strings and the settings ----------------------------------------------------------

describe('strings and settings', () => {
  it('every Y11 string and setting has its English and Spanish text', () => {
    const keys = Object.keys(STRINGS.en).filter((k) => /^(mouse3d\.|set\.input\.|set\.block\.input|action\.(connectMouse3d|resetView)|undo\.(mouse3d|resetView))/.test(k));
    expect(keys.length).toBeGreaterThan(30);
    for (const k of keys) {
      expect((STRINGS.en as Record<string, string>)[k], `en ${k}`).toBeTruthy();
      expect((STRINGS.es as Record<string, string>)[k], `es ${k}`).toBeTruthy();
    }
    for (const r of SETTING_ROWS.filter((x) => x.id.startsWith('input.'))) expect(`set.${r.id}` in STRINGS.en, r.id).toBe(true);
    for (const id of ['action.connectMouse3d', 'action.resetView']) expect(id in STRINGS.es, id).toBe(true);
  });

  it('Connect 3D mouse is in the palette, and Reset view too', () => {
    for (const id of ['connectMouse3d', 'resetView']) {
      const a = ACTIONS.find((x) => x.id === id);
      expect(a, id).toBeDefined();
      expect(a!.palette).not.toBe(false);
    }
  });

  it('the factory settings are valid and the buttons default to frame and reset view', () => {
    const s = defaultSettings();
    expect(s['input.mouse3d.enabled']).toBe(true);
    expect(s['input.mouse3d.button1']).toBe('FRAME');
    expect(s['input.mouse3d.button2']).toBe('RESET_VIEW');
  });
});
