// The 3D mouse (phase Y11): the six-axis puck of SpaceMouse-style devices, as the web platform's WebHID hands it to
// the page. This file is the part that needs no browser: the input reports' layouts, the deadzone and the
// sensitivity, the camera's and the gizmo's motion worked out from a six-axis vector, and the clock that makes one
// undo entry of each continuous motion. Clean room: the layouts below are the ones public documentation of the
// devices and of the open source drivers describe (report 1 translation, report 2 rotation, report 3 buttons,
// 16-bit little-endian axes); nothing comes from a vendor SDK.
//
// Axes as the puck reports them (right-handed): x right, y toward the person, z down; rx about x (the cap tilted
// toward the person is positive), ry about y (roll to the right is positive), rz about z (a clockwise twist seen
// from above is positive). The motion is "object mode": the puck moves the object, so the camera moves the other
// way. Every axis can be inverted in the settings, which is the answer to a device that disagrees.

import { cameraBasis, orbitPatch, type CameraState } from './camera';
import { add, clamp, cross, normalize, scale, sub, type Vec3 } from './math';

/** The vendor ids a 3D mouse has: 3Dconnexion's own and Logitech's, which the older devices carry (usage page 1, usage 8). */
export const VENDOR_3DCONNEXION = 0x256f;
export const VENDOR_LOGITECH = 0x046d;
export const USAGE_PAGE_GENERIC_DESKTOP = 0x01;
export const USAGE_MULTI_AXIS = 0x08;

/** The filters of `navigator.hid.requestDevice`. */
export const HID_FILTERS: readonly { vendorId: number; usagePage?: number; usage?: number }[] = [{ vendorId: VENDOR_3DCONNEXION }, { vendorId: VENDOR_LOGITECH, usagePage: USAGE_PAGE_GENERIC_DESKTOP, usage: USAGE_MULTI_AXIS }];

export interface DeviceInfo {
  vendorId: number;
  collections?: readonly { usagePage?: number; usage?: number }[];
}

/** Whether a granted device is a 3D mouse (a Logitech id alone is a keyboard or a mouse). */
export function isMouse3d(d: DeviceInfo): boolean {
  if (d.vendorId === VENDOR_3DCONNEXION) return true;
  return d.vendorId === VENDOR_LOGITECH && (d.collections ?? []).some((c) => c.usagePage === USAGE_PAGE_GENERIC_DESKTOP && c.usage === USAGE_MULTI_AXIS);
}

/** The raw value of a full push (the devices report about ±350; the cap can go a little further). */
export const FULL_SCALE = 350;

export interface Motion6 {
  tx: number;
  ty: number;
  tz: number;
  rx: number;
  ry: number;
  rz: number;
}
export const MOTION_AXES = ['tx', 'ty', 'tz', 'rx', 'ry', 'rz'] as const;
export type MotionAxis = (typeof MOTION_AXES)[number];
export const ZERO_MOTION: Motion6 = { tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 };

export type Mouse3dReport =
  | { kind: 'translation'; tx: number; ty: number; tz: number }
  | { kind: 'rotation'; rx: number; ry: number; rz: number }
  | ({ kind: 'combined' } & Motion6)
  | { kind: 'buttons'; mask: number };

type Bytes = Uint8Array | DataView | readonly number[];

function bytesOf(data: Bytes): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof DataView) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return Uint8Array.from(data);
}

const i16 = (b: Uint8Array, at: number): number => {
  const v = b[at] | (b[at + 1] << 8);
  return v & 0x8000 ? v - 0x10000 : v;
};

/**
 * One input report (`event.reportId` and `event.data`, which does not carry the id byte) as what it says, or null for
 * a report this file does not know. By id and size: 1 with 6 bytes is the translation, 1 with 12 the six axes in one
 * report (the newer devices), 2 with 6 the rotation, 3 the buttons as a bit mask (little endian).
 */
export function parseReport(reportId: number, data: Bytes): Mouse3dReport | null {
  const b = bytesOf(data);
  if (reportId === 1 && b.length >= 12) return { kind: 'combined', tx: i16(b, 0), ty: i16(b, 2), tz: i16(b, 4), rx: i16(b, 6), ry: i16(b, 8), rz: i16(b, 10) };
  if (reportId === 1 && b.length >= 6) return { kind: 'translation', tx: i16(b, 0), ty: i16(b, 2), tz: i16(b, 4) };
  if (reportId === 2 && b.length >= 6) return { kind: 'rotation', rx: i16(b, 0), ry: i16(b, 2), rz: i16(b, 4) };
  if (reportId === 3 && b.length >= 1) {
    let mask = 0;
    for (let i = 0; i < Math.min(4, b.length); i++) mask += b[i] * 2 ** (8 * i);
    return { kind: 'buttons', mask };
  }
  return null;
}

/** The raw axes after a report: translation and rotation keep what the other report said. Buttons leave them. */
export function applyReport(m: Motion6, r: Mouse3dReport): Motion6 {
  switch (r.kind) {
    case 'translation':
      return { ...m, tx: r.tx, ty: r.ty, tz: r.tz };
    case 'rotation':
      return { ...m, rx: r.rx, ry: r.ry, rz: r.rz };
    case 'combined': {
      const { kind: _kind, ...axes } = r;
      return axes;
    }
    default:
      return m;
  }
}

/** What the person set in Settings ▸ Input. Sensitivities are factors (1 is the factory feel), the deadzone is 0..1. */
export interface Mouse3dPrefs {
  deadzone: number;
  orbit: number;
  pan: number;
  zoom: number;
  invert: Readonly<Record<MotionAxis, boolean>>;
}

export const DEFAULT_PREFS: Mouse3dPrefs = { deadzone: 0.06, orbit: 1, pan: 1, zoom: 1, invert: { tx: false, ty: false, tz: false, rx: false, ry: false, rz: false } };

/** The gain of each axis: slide goes to the pan, push and pull to the zoom, tilt, roll and twist to the orbit. */
export function axisGains(p: Mouse3dPrefs): Motion6 {
  return { tx: p.pan, ty: p.zoom, tz: p.pan, rx: p.orbit, ry: p.orbit, rz: p.orbit };
}

/** A value with the deadzone cut out of it and the rest stretched back to the full range. */
export function deadzone(v: number, dz: number): number {
  const a = Math.abs(v);
  if (a <= dz) return 0;
  return Math.sign(v) * Math.min(1, (a - dz) / (1 - Math.min(dz, 0.99)));
}

/** Raw axes to the motion the application uses: normalised, with the deadzone, inverted where asked, times the gain. */
export function shapeMotion(raw: Motion6, p: Mouse3dPrefs): Motion6 {
  const gain = axisGains(p);
  const out = { ...ZERO_MOTION };
  for (const k of MOTION_AXES) {
    const n = clamp(raw[k] / FULL_SCALE, -1, 1);
    const v = deadzone(n, clamp(p.deadzone, 0, 0.9));
    out[k] = (p.invert[k] ? -v : v) * gain[k];
  }
  return out;
}

export function isRest(m: Motion6): boolean {
  return MOTION_AXES.every((k) => m[k] === 0);
}

/** How fast a full push goes: degrees a second, views (of the distance) a second, e-foldings of the distance a second. */
export const ORBIT_DEG_PER_S = 90;
export const PAN_VIEWS_PER_S = 0.8;
export const DOLLY_PER_S = 1.2;
export const MOVE_VIEWS_PER_S = 0.6;
export const ROTATE_DEG_PER_S = 90;

const toRad = (d: number) => (d * Math.PI) / 180;

/** `v` turned about the unit `axis` by `angle` radians (Rodrigues). */
function rotateAbout(v: Vec3, axis: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const k = cross(axis, v);
  const d = axis[0] * v[0] + axis[1] * v[1] + axis[2] * v[2];
  return [v[0] * c + k[0] * s + axis[0] * d * (1 - c), v[1] * c + k[1] * s + axis[1] * d * (1 - c), v[2] * c + k[2] * s + axis[2] * d * (1 - c)];
}

/**
 * The camera after `dt` seconds of the motion `m` (already shaped), as a patch of the camera, or null when nothing
 * changes. Tilt and roll raise or lower and turn the camera about `pivot` (the selection's centre; the camera's own
 * target when there is none): the whole rig turns about it, so the pivot stays where it is on the screen. Slide pans,
 * push and pull dolly (the width of an orthographic view). The focus goes along as it does for the mouse's orbit.
 */
export function navigateCamera(cam: CameraState, m: Motion6, dt: number, pivot?: Vec3 | null): Partial<Omit<CameraState, 'id'>> | null {
  if (isRest(m) || dt <= 0) return null;
  const c = pivot ?? cam.target;
  let az = cam.azimuth;
  let el = cam.elevation;
  let target: Vec3 = [...cam.target];
  // Twist and roll turn the camera about the vertical through the pivot, tilt raises it about the camera's right.
  const dAz = (m.rz + m.ry) * ORBIT_DEG_PER_S * dt;
  if (dAz !== 0) {
    target = add(c, rotateAbout(sub(target, c), [0, 0, 1], toRad(dAz)));
    az += dAz;
  }
  const dEl = clamp(el + m.rx * ORBIT_DEG_PER_S * dt, -89, 89) - el;
  if (dEl !== 0) {
    target = add(c, rotateAbout(sub(target, c), cameraBasis(az, el).right, toRad(-dEl)));
    el += dEl;
  }
  const ortho = cam.projection === 'ORTHOGRAPHIC';
  const size = ortho ? cam.orthoWidth : cam.distance;
  const basis = cameraBasis(az, el);
  // Object mode: the object follows the puck, so the camera goes the other way.
  const reach = PAN_VIEWS_PER_S * dt * size;
  target = sub(target, scale(basis.right, m.tx * reach));
  target = add(target, scale(basis.up, m.tz * reach));
  const factor = Math.exp(-m.ty * DOLLY_PER_S * dt);
  let distance = cam.distance;
  let orthoWidth = cam.orthoWidth;
  if (ortho) orthoWidth = Math.max(1e-3, orthoWidth * factor);
  else distance = clamp(distance * factor, Math.max(cam.clipStart * 2, 1e-3), Math.max(cam.clipEnd / 2, cam.clipStart * 4));
  return orbitPatch(cam, { azimuth: az, elevation: el, distance, target, ...(ortho ? { orthoWidth } : {}) });
}

/** What the puck does to the selected parts in `dt` seconds: a world move in millimetres and a turn in degrees about each world axis. */
export interface GizmoMotion {
  move: Vec3;
  turn: Vec3;
}

/** The same motion as a move and a turn, in the camera's frame: slide goes where the person sees it, tilt turns about the screen's right. */
export function gizmoMotion(cam: Pick<CameraState, 'azimuth' | 'elevation' | 'distance'>, m: Motion6, dt: number): GizmoMotion | null {
  if (isRest(m) || dt <= 0) return null;
  const { right, forward } = cameraBasis(cam.azimuth, cam.elevation);
  const rightH = normalize([right[0], right[1], 0]);
  const towardH = normalize([-forward[0], -forward[1], 0]);
  const reach = MOVE_VIEWS_PER_S * dt * cam.distance;
  const move = add(add(scale(rightH, m.tx * reach), scale(towardH, m.ty * reach)), [0, 0, -m.tz * reach]);
  const spin = ROTATE_DEG_PER_S * dt;
  // Twist clockwise from above is a negative turn about world Z.
  const turn = add(add(scale(rightH, m.rx * spin), scale(towardH, m.ry * spin)), [0, 0, -m.rz * spin]);
  return { move, turn };
}

/** The buttons that went down between two masks, as bit numbers (0 is the first button). */
export function pressedButtons(prev: number, next: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < 32; i++) {
    const bit = 2 ** i;
    if (Math.floor(next / bit) % 2 === 1 && Math.floor(prev / bit) % 2 === 0) out.push(i);
  }
  return out;
}

/**
 * Makes one undo entry of a continuous motion, as a mouse drag is: the first motion starts a gesture, motion within
 * `idleMs` of the last goes on with it, and a motion after a pause starts the next. Returns the token of the gesture
 * the motion belongs to.
 */
export class GestureClock {
  private token = 0;
  private lastActive = -Infinity;
  constructor(readonly idleMs = 250) {}

  step(active: boolean, now: number): number | null {
    if (!active) return null;
    if (now - this.lastActive > this.idleMs) this.token++;
    this.lastActive = now;
    return this.token;
  }

  /** Whether the motion has been quiet long enough to stop the loop that integrates it. */
  idle(now: number): boolean {
    return now - this.lastActive > this.idleMs;
  }
}
