// The 3D mouse in the interface (phase Y11): connects a SpaceMouse-style device through WebHID (the browser's
// `navigator.hid`), remembers the devices the person granted, reads its reports (core/mouse3d.ts) and turns the
// puck into camera motion, or into a move and a turn of the selected parts while the move tool is active. Every
// continuous motion is one undo entry (a gesture token, as a mouse drag has). The two buttons run actions of the
// shortcut map, so their own keys remain remappable (U8). `hid` is a port: tests pass a fake `navigator.hid`.

import { activeCamera } from '../core/camera';
import { boxCenter, isEmptyBox, type Vec3 } from '../core/math';
import { applyReport, GestureClock, gizmoMotion, HID_FILTERS, isMouse3d, isRest, navigateCamera, parseReport, pressedButtons, shapeMotion, ZERO_MOTION, type Mouse3dPrefs, type Motion6, type MotionAxis, MOTION_AXES } from '../core/mouse3d';
import { boundsOf, selectedNodes } from '../core/scene';
import type { Settings } from '../core/settings';
import { movableTargets } from '../core/transform';
import type { Ctx } from './reactive';
import { L, t } from './strings';

/** The part of a WebHID device this file uses. */
export interface HidDeviceLike {
  vendorId: number;
  productId: number;
  productName: string;
  opened: boolean;
  collections?: readonly { usagePage?: number; usage?: number }[];
  open(): Promise<void>;
  close(): Promise<void>;
  addEventListener(type: 'inputreport', fn: (e: { reportId: number; data: DataView }) => void): void;
  removeEventListener(type: 'inputreport', fn: (e: { reportId: number; data: DataView }) => void): void;
}

/** The part of `navigator.hid` this file uses. */
export interface HidApiLike {
  requestDevice(options: { filters: readonly object[] }): Promise<HidDeviceLike[]>;
  getDevices(): Promise<HidDeviceLike[]>;
  addEventListener(type: 'connect' | 'disconnect', fn: (e: { device: HidDeviceLike }) => void): void;
  removeEventListener(type: 'connect' | 'disconnect', fn: (e: { device: HidDeviceLike }) => void): void;
}

export type Mouse3dStatus =
  | { state: 'unsupported' }
  | { state: 'idle' }
  | { state: 'connecting' }
  | { state: 'connected'; name: string }
  | { state: 'cancelled' }
  | { state: 'failed'; reason: string };

/** The settings as the maths wants them. */
export function prefsOf(s: Settings): Mouse3dPrefs {
  const invert = {} as Record<MotionAxis, boolean>;
  for (const a of MOTION_AXES) invert[a] = s[`input.mouse3d.invert.${a}`];
  return { deadzone: s['input.mouse3d.deadzone'] / 100, orbit: s['input.mouse3d.orbit'] / 100, pan: s['input.mouse3d.pan'] / 100, zoom: s['input.mouse3d.zoom'] / 100, invert };
}

const BUTTON_ACTIONS: Record<Settings['input.mouse3d.button1'], string | null> = { FRAME: 'frame', RESET_VIEW: 'resetView', UNDO: 'undo', REDO: 'redo', NONE: null };

export interface Mouse3dDeps {
  hid?: HidApiLike | null;
  /** Runs an action of the shortcut map by id. */
  run(id: string): void;
  /** Calls `fn` on the next frame; returns what cancels it. */
  schedule?(fn: (now: number) => void): () => void;
}

let gestureSeq = 0;

export class Mouse3dController {
  private status: Mouse3dStatus;
  private readonly listeners = new Set<(s: Mouse3dStatus) => void>();
  private device: HidDeviceLike | null = null;
  private raw: Motion6 = ZERO_MOTION;
  private buttons = 0;
  private readonly clock = new GestureClock();
  private last = 0;
  private cancel: (() => void) | null = null;
  private gestureBase = 0;
  private readonly hid: HidApiLike | null;
  private readonly onReport = (e: { reportId: number; data: DataView }) => this.report(e.reportId, e.data);
  private readonly onPlug = (e: { device: HidDeviceLike }) => {
    if (!this.device && isMouse3d(e.device)) void this.attach(e.device);
  };
  private readonly onUnplug = (e: { device: HidDeviceLike }) => {
    if (e.device === this.device) this.detach();
  };

  constructor(
    private readonly ctx: Ctx,
    private readonly deps: Mouse3dDeps,
  ) {
    this.hid = deps.hid ?? null;
    this.status = this.hid ? { state: 'idle' } : { state: 'unsupported' };
  }

  getStatus(): Mouse3dStatus {
    return this.status;
  }

  subscribe(fn: (s: Mouse3dStatus) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(s: Mouse3dStatus): void {
    this.status = s;
    for (const fn of [...this.listeners]) fn(s);
  }

  /** At start: the devices the person already granted. */
  async reconnect(): Promise<void> {
    const hid = this.hid;
    if (!hid) return;
    hid.addEventListener('connect', this.onPlug);
    hid.addEventListener('disconnect', this.onUnplug);
    try {
      const granted = (await hid.getDevices()).filter(isMouse3d);
      if (granted.length > 0 && !this.device) await this.attach(granted[0]);
    } catch {
      // A browser that refuses getDevices (a policy): the person connects by hand.
    }
  }

  /** Connect 3D mouse: the browser's chooser (it needs the click that called this). */
  async connect(): Promise<void> {
    const hid = this.hid;
    if (!hid) return;
    this.set({ state: 'connecting' });
    try {
      const chosen = await hid.requestDevice({ filters: HID_FILTERS });
      const d = chosen.find(isMouse3d) ?? chosen[0];
      if (!d) this.set({ state: 'cancelled' });
      else await this.attach(d);
    } catch (err) {
      this.set({ state: 'failed', reason: err instanceof Error ? err.message : String(err) });
    }
  }

  async disconnect(): Promise<void> {
    const d = this.device;
    this.detach();
    try {
      await d?.close();
    } catch {
      // Already gone.
    }
  }

  private async attach(d: HidDeviceLike): Promise<void> {
    try {
      if (!d.opened) await d.open();
    } catch (err) {
      this.set({ state: 'failed', reason: err instanceof Error ? err.message : String(err) });
      return;
    }
    this.detach();
    this.device = d;
    d.addEventListener('inputreport', this.onReport);
    this.set({ state: 'connected', name: d.productName || '3Dconnexion' });
  }

  private detach(): void {
    if (this.device) this.device.removeEventListener('inputreport', this.onReport);
    this.device = null;
    this.raw = ZERO_MOTION;
    this.buttons = 0;
    this.stop();
    this.set(this.hid ? { state: 'idle' } : { state: 'unsupported' });
  }

  dispose(): void {
    this.hid?.removeEventListener('connect', this.onPlug);
    this.hid?.removeEventListener('disconnect', this.onUnplug);
    if (this.device) this.device.removeEventListener('inputreport', this.onReport);
    this.device = null;
    this.stop();
  }

  /** One input report from the device. */
  report(reportId: number, data: DataView | Uint8Array): void {
    const s = this.ctx.ui.get().settings;
    if (!s['input.mouse3d.enabled']) return;
    const r = parseReport(reportId, data);
    if (!r) return;
    if (r.kind === 'buttons') {
      const down = pressedButtons(this.buttons, r.mask);
      this.buttons = r.mask;
      for (const b of down) {
        const id = BUTTON_ACTIONS[b === 0 ? s['input.mouse3d.button1'] : b === 1 ? s['input.mouse3d.button2'] : 'NONE'];
        if (id) this.deps.run(id);
      }
      return;
    }
    this.raw = applyReport(this.raw, r);
    this.start();
  }

  private start(): void {
    if (this.cancel) return;
    const schedule = this.deps.schedule ?? ((fn) => {
      const id = requestAnimationFrame(fn);
      return () => cancelAnimationFrame(id);
    });
    const loop = (now: number) => {
      this.cancel = null;
      this.tick(now);
      if (!this.clock.idle(now) || !isRest(this.raw)) this.cancel = schedule(loop);
      else this.last = 0;
    };
    this.cancel = schedule(loop);
  }

  private stop(): void {
    this.cancel?.();
    this.cancel = null;
    this.last = 0;
  }

  /** Whether the puck moves the selected parts now (the move tool, with something to move) rather than the camera. */
  private gizmoMode(): boolean {
    const u = this.ctx.ui.get();
    if (u.tool !== 'move' || u.pickMode || u.presenting) return false;
    const s = this.ctx.store.get();
    return movableTargets(s, selectedNodes(s)).length > 0;
  }

  /** The motion of `dt` seconds up to `now`, put in the store under one gesture while it goes on. */
  tick(now: number): void {
    const dt = this.last === 0 ? 1 / 60 : Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    const ui = this.ctx.ui.get();
    const m = shapeMotion(this.raw, prefsOf(ui.settings));
    const token = this.clock.step(!isRest(m), now);
    if (token === null || ui.paletteOpen || ui.settingsWindow) return;
    if (token !== this.gestureBase) {
      this.gestureBase = token;
      gestureSeq++;
    }
    const gesture = `mouse3d${gestureSeq}`;
    const store = this.ctx.store;
    const state = store.get();
    if (this.gizmoMode()) {
      const ids = movableTargets(state, selectedNodes(state));
      const cam = activeCamera(state);
      const g = gizmoMotion(cam, m, dt);
      if (!g) return;
      const label = L('undo.mouse3dMove');
      if (g.move.some((v) => v !== 0)) store.dispatch({ type: 'scene/move', ids, delta: g.move, space: 'GLOBAL', gesture, label });
      g.turn.forEach((deg, axis) => {
        if (deg !== 0) store.dispatch({ type: 'scene/rotate', ids, axis: axis as 0 | 1 | 2, deg, space: 'GLOBAL', gesture, label });
      });
      return;
    }
    if (ui.lookThrough) return;
    const cam = activeCamera(state);
    if (!cam || cam.locked) return;
    const sel = selectedNodes(state);
    let pivot: Vec3 | null = null;
    if (sel.length > 0) {
      const box = boundsOf(state, sel, true);
      if (!isEmptyBox(box)) pivot = boxCenter(box);
    }
    const patch = navigateCamera(cam, m, dt, pivot);
    if (patch) store.dispatch({ type: 'camera/set', id: cam.id, patch, gesture, label: L('undo.mouse3dCamera') });
  }
}

let current: Mouse3dController | null = null;

/** The browser's WebHID, or null where there is none (Firefox, Safari, the desktop's embedded window). */
export function browserHid(): HidApiLike | null {
  const hid = (typeof navigator === 'undefined' ? undefined : (navigator as unknown as { hid?: HidApiLike }).hid) ?? null;
  return hid;
}

/** Starts the controller (once per application) and reconnects the devices already granted. */
export function installMouse3d(ctx: Ctx, deps: Mouse3dDeps): Mouse3dController {
  current?.dispose();
  const c = new Mouse3dController(ctx, { hid: browserHid(), ...deps });
  current = c;
  void c.reconnect();
  return c;
}

export function mouse3d(): Mouse3dController | null {
  return current;
}

/** The palette's and the Settings button's command. */
export function connectMouse3d(): void {
  void current?.connect();
}

/** The line a status says. */
export function statusText(s: Mouse3dStatus): string {
  switch (s.state) {
    case 'connected':
      return t('mouse3d.state.connected', { name: s.name });
    case 'failed':
      return t('mouse3d.state.failed', { reason: s.reason });
    default:
      return t(`mouse3d.state.${s.state}` as 'mouse3d.state.idle');
  }
}
