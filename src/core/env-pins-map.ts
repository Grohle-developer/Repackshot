// W1: the pins on the unrolled environment: where a pin is on the equirectangular preview of the pin editor, and the outline of its
// shape there. The panorama is the engine's (core/env-sky.ts `pixelDirection`: the middle of the image looks along +X, `u` runs
// towards -Y, rows from the top), and a pin's azimuth and elevation are the rig's (`recipeDirection`): `u = 3/4 - az / 360`,
// `v = (90 - el) / 180`.

import type { EnvPin } from '../data/environments';
import { pinDirection } from './env-pins';
import { add, cross, normalize, scale, type Vec3 } from './math';

const DEG = Math.PI / 180;

/** Where a direction is on the unrolled image, `u` and `v` in 0..1 (`v` from the top). */
export function directionToUv(d: Vec3): [number, number] {
  const n = normalize(d);
  const u = 0.5 + Math.atan2(-n[1], n[0]) / (2 * Math.PI);
  const v = Math.acos(Math.max(-1, Math.min(1, n[2]))) / Math.PI;
  return [u - Math.floor(u), v];
}

/** Where a pin's axis is on the unrolled image. */
export function pinToUv(p: Pick<EnvPin, 'az' | 'el'>): [number, number] {
  return directionToUv(pinDirection(p));
}

/** The azimuth and elevation (degrees) of the point `u`, `v` of the unrolled image: the inverse of `pinToUv`. */
export function uvToPin(u: number, v: number): { az: number; el: number } {
  const az = (0.75 - u) * 360;
  const wrapped = ((((az + 180) % 360) + 360) % 360) - 180;
  return { az: wrapped, el: 90 - v * 180 };
}

/** The frame of a pin: its axis and its two tangents (the horizontal one `t` is the width, `b` the height), as the engine has them. */
function frame(p: Pick<EnvPin, 'az' | 'el'>): { n: Vec3; t: Vec3; b: Vec3 } {
  const n = pinDirection(p);
  const a = p.az * DEG;
  const t: Vec3 = [Math.cos(a), Math.sin(a), 0];
  return { n, t, b: cross(n, t) };
}

/**
 * The outline of the pin's shape on the unrolled image: polylines of `[u, v]`, one for each piece (a pin across the seam of
 * the image comes in two). A disc is the circle of its radius, a rectangle the edge of its gnomonic half-sizes.
 */
export function pinOutline(p: EnvPin, points = 48): [number, number][][] {
  const { n, t, b } = frame(p);
  const dirs: Vec3[] = [];
  if (p.shape === 'D') {
    const r = (p.r ?? 10) * DEG;
    for (let i = 0; i < points; i++) {
      const a = (2 * Math.PI * i) / points;
      dirs.push(normalize(add(add(scale(n, Math.cos(r)), scale(t, Math.sin(r) * Math.cos(a))), scale(b, Math.sin(r) * Math.sin(a)))));
    }
  } else {
    const A = Math.tan(Math.min(89, (p.w ?? 20) / 2) * DEG);
    const B = Math.tan(Math.min(89, (p.h ?? 10) / 2) * DEG);
    const per = Math.max(2, Math.round(points / 4));
    const corners: [number, number][] = [
      [-A, -B],
      [A, -B],
      [A, B],
      [-A, B],
    ];
    for (let c = 0; c < 4; c++) {
      const [x0, y0] = corners[c];
      const [x1, y1] = corners[(c + 1) % 4];
      for (let i = 0; i < per; i++) {
        const f = i / per;
        dirs.push(normalize(add(n, add(scale(t, x0 + (x1 - x0) * f), scale(b, y0 + (y1 - y0) * f)))));
      }
    }
  }
  const uvs = dirs.map(directionToUv);
  // Closed, cut wherever it crosses the seam (a jump of more than half the image in `u`).
  const pieces: [number, number][][] = [];
  let piece: [number, number][] = [];
  for (let i = 0; i <= uvs.length; i++) {
    const cur = uvs[i % uvs.length];
    const prev = piece[piece.length - 1];
    if (prev && Math.abs(cur[0] - prev[0]) > 0.5) {
      pieces.push(piece);
      piece = [];
    }
    piece.push(cur);
  }
  if (piece.length > 0) pieces.push(piece);
  // The loop starts anywhere: the piece it ends in continues the one it started in.
  if (pieces.length > 1) pieces[0] = pieces.pop()!.concat(pieces[0].slice(1));
  return pieces;
}
