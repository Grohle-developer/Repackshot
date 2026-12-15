// The brush's cursor in the Fast preview (phase E7c, brush orientation): a ring that lies on the surface under the pointer,
// oriented by the surface's normal, the radius of the brush on the surface in millimetres, with a second ring where its soft
// edge begins. It is made of flat triangles (a thin annulus each, a black halo under a white ring so it reads on any surface
// in both themes: the chrome is achromatic), always drawn over the model, and is never picked. Its width is a few screen
// pixels whatever the size of the ring (the caller passes the length of a pixel at the point).

import * as THREE from 'three';
import type { Vec3 } from '../core/math';

/** Where and how big: scene units (mm), the normal unit. */
export interface CursorSpec {
  point: Vec3;
  normal: Vec3;
  /** The brush's radius on the surface, mm. */
  radius: number;
  /** 0 soft to 1 hard: the inner ring is at this share of the radius. */
  hardness: number;
  /** The length one pixel of the view is worth at the point, mm: the rings' width. */
  pixel: number;
}

const SEGMENTS = 72;

/** A flat annulus in the XY plane, rewritten in place when the brush changes. */
class Ring {
  readonly mesh: THREE.Mesh;
  private readonly position: THREE.BufferAttribute;

  constructor(color: number, opacity: number, order: number) {
    const geometry = new THREE.BufferGeometry();
    this.position = new THREE.BufferAttribute(new Float32Array((SEGMENTS + 1) * 2 * 3), 3);
    geometry.setAttribute('position', this.position);
    const index: number[] = [];
    for (let i = 0; i < SEGMENTS; i++) {
      const a = 2 * i;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    geometry.setIndex(index);
    const material = new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthTest: false, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.renderOrder = order;
    this.mesh.frustumCulled = false;
    this.mesh.raycast = () => undefined;
  }

  /** The annulus from `inner` to `outer` radius (mm) in the local XY plane. */
  set(inner: number, outer: number): void {
    const a = this.position.array as Float32Array;
    for (let i = 0; i <= SEGMENTS; i++) {
      const t = (i / SEGMENTS) * Math.PI * 2;
      const c = Math.cos(t);
      const s = Math.sin(t);
      a.set([c * inner, s * inner, 0, c * outer, s * outer, 0], i * 6);
    }
    this.position.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

export class BrushCursor {
  readonly group = new THREE.Group();
  private readonly halo = new Ring(0x000000, 0.55, 996);
  private readonly outer = new Ring(0xffffff, 1, 997);
  private readonly inner = new Ring(0xffffff, 0.7, 998);

  constructor() {
    this.group.visible = false;
    this.group.matrixAutoUpdate = true;
    this.group.add(this.halo.mesh, this.outer.mesh, this.inner.mesh);
  }

  /** Puts the cursor on the surface (the scene's own axes: Z up, mm; the caller converts to three's). Null hides it. */
  place(spec: CursorSpec | null, toThree: (v: Vec3) => THREE.Vector3): void {
    if (!spec || !(spec.radius > 0)) {
      this.group.visible = false;
      return;
    }
    const p = toThree(spec.point);
    const n = toThree(spec.normal).normalize();
    this.group.position.copy(p);
    // The ring is flat in its own XY plane: its +Z is the surface's normal.
    this.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    // Lifted a hair off the surface so that the ring is not cut by a coarse facet under it (it is drawn over the model anyway).
    this.group.position.addScaledVector(n, spec.radius * 0.002);
    const w = Math.max(spec.pixel * 1.4, spec.radius * 0.004);
    const r = spec.radius;
    this.halo.set(Math.max(0, r - 2 * w), r + 2 * w);
    this.outer.set(Math.max(0, r - w), r + w * 0.2);
    // The soft edge starts at hardness * radius; at a hard brush the two rings are one.
    const core = Math.max(0, Math.min(1, spec.hardness)) * r;
    this.inner.set(Math.max(0, core - w * 0.5), core + w * 0.5);
    this.inner.mesh.visible = spec.hardness < 0.97 && core > w * 3;
    this.group.visible = true;
  }

  dispose(): void {
    this.halo.dispose();
    this.outer.dispose();
    this.inner.dispose();
  }
}
