// E5b-2: the floor's reflection in Fast mode. A planar mirror made with what three.js core offers (no add-on): the scene
// is drawn once more from the camera reflected about the floor plane into a render target, and a sheet laid on the floor
// shows that picture where the floor is, blurred by the material's roughness and faded by a Fresnel term (the floor's
// reflectance at normal incidence, growing to 1 at grazing angles), so a black acrylic floor shows the product as a faint
// ghost from above and a clear one from low down, as the engine's does. An approximation of the render's reflection, not
// its twin: one bounce, no glossy lobe stretching, and the background as the viewport shows it.
//
// The maths (`reflectCamera`, `obliqueNear`, `mirrorTextureMatrix`) takes no renderer, so tests run it in Node.

import * as THREE from 'three';
import { reflectionBlur } from '../core/floor-reflection';

/** The floor plane: y = `y` in three.js space (the model is Z-up; render/preview.ts `toThree`). */
export const FLOOR_NORMAL = new THREE.Vector3(0, 1, 0);

/**
 * Puts `out` where the mirror image of `cam` is about the plane y = `planeY`: the reflected position, looking along the
 * reflected view direction, with the reflected up (so the picture is not turned inside out and nothing's winding flips),
 * the projection of `cam`, and the oblique near plane that cuts away everything below the floor (`obliqueNear`).
 */
export function reflectCamera(cam: THREE.Camera, planeY: number, out: THREE.PerspectiveCamera): void {
  cam.updateMatrixWorld();
  const position = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
  const rotation = new THREE.Matrix4().extractRotation(cam.matrixWorld);
  const forward = new THREE.Vector3(0, 0, -1).applyMatrix4(rotation);
  const up = new THREE.Vector3(0, 1, 0).applyMatrix4(rotation);
  const flip = (v: THREE.Vector3): THREE.Vector3 => v.set(v.x, -v.y, v.z);
  out.position.set(position.x, 2 * planeY - position.y, position.z);
  out.up.copy(flip(up));
  out.lookAt(out.position.clone().add(flip(forward)));
  out.updateMatrixWorld(true);
  out.projectionMatrix.copy((cam as THREE.PerspectiveCamera).projectionMatrix);
  out.projectionMatrixInverse.copy(out.projectionMatrix).invert();
  obliqueNear(out, planeY);
}

/**
 * Replaces the near plane of `cam`'s projection by the floor plane (Lengyel's oblique near-plane clipping), so what lies
 * between the mirrored camera and the floor, that is below the floor, is not drawn. `cam` is the mirrored camera.
 */
export function obliqueNear(cam: THREE.PerspectiveCamera, planeY: number): void {
  const plane = new THREE.Plane(FLOOR_NORMAL.clone(), -planeY).applyMatrix4(cam.matrixWorldInverse);
  const clip = new THREE.Vector4(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
  const e = cam.projectionMatrix.elements;
  const q = new THREE.Vector4((Math.sign(clip.x) + e[8]) / e[0], (Math.sign(clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
  clip.multiplyScalar(2 / clip.dot(q));
  e[2] = clip.x;
  e[6] = clip.y;
  e[10] = clip.z + 1;
  e[14] = clip.w;
  cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
}

/** The matrix that takes a world point to the mirrored picture's texture coordinates (before the divide by w). */
export function mirrorTextureMatrix(mirrored: THREE.Camera, out = new THREE.Matrix4()): THREE.Matrix4 {
  out.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
  out.multiply((mirrored as THREE.PerspectiveCamera).projectionMatrix);
  out.multiply(mirrored.matrixWorldInverse);
  return out;
}

/** What the sheet draws. */
export interface MirrorLook {
  /** Reflectance at normal incidence, linear RGB. */
  f0: readonly [number, number, number];
  roughness: number;
}

const VERTEX = /* glsl */ `
  uniform mat4 textureMatrix;
  varying vec4 vMirror;
  varying vec3 vWorld;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    vMirror = textureMatrix * world;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const FRAGMENT = /* glsl */ `
  uniform sampler2D map;
  uniform vec3 f0;
  uniform float blur;
  uniform float aspect;
  varying vec4 vMirror;
  varying vec3 vWorld;
  const int TAPS = 16;
  void main() {
    vec2 uv = vMirror.xy / vMirror.w;
    // The picture, blurred by the floor's roughness: a spiral of taps (a disc), wider the rougher.
    vec4 sum = vec4(0.0);
    float total = 0.0;
    for (int i = 0; i < TAPS; i++) {
      float k = (float(i) + 0.5) / float(TAPS);
      float a = float(i) * 2.399963;
      vec2 o = vec2(cos(a) * sqrt(k), sin(a) * sqrt(k)) * blur;
      o.x /= aspect;
      sum += texture2D(map, uv + o);
      total += 1.0;
    }
    sum /= total;
    // The Fresnel term: the reflectance at normal incidence, growing to 1 at a grazing view.
    vec3 view = normalize(cameraPosition - vWorld);
    float c = clamp(view.y, 0.0, 1.0);
    vec3 f = f0 + (vec3(1.0) - f0) * pow(1.0 - c, 5.0);
    float a = max(max(f.r, f.g), f.b) * clamp(sum.a, 0.0, 1.0);
    vec3 rgb = sum.a > 0.0 ? sum.rgb / sum.a * (f / max(max(f.r, f.g), max(f.b, 1e-4))) : vec3(0.0);
    gl_FragColor = vec4(rgb, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** The mirror of the Fast preview: a render target for the reflected picture and the sheet that shows it. */
export class FloorMirror {
  readonly sheet: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private target: THREE.WebGLRenderTarget | null = null;
  private readonly camera = new THREE.PerspectiveCamera();
  private readonly texture = new THREE.Matrix4();

  constructor() {
    const material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { map: { value: null }, textureMatrix: { value: this.texture }, f0: { value: new THREE.Vector3() }, blur: { value: 0 }, aspect: { value: 1 } },
      transparent: true,
      depthWrite: false,
      toneMapped: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.sheet = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
    this.sheet.rotation.x = -Math.PI / 2;
    this.sheet.renderOrder = 10;
    this.sheet.frustumCulled = false;
    this.sheet.visible = false;
    this.sheet.name = 'floor-reflection';
  }

  /** Lays the sheet on the floor: the bounds of the floor part (world, three.js space) at `y`, a hair above it. */
  place(box: THREE.Box3, y: number, lift: number, look: MirrorLook): void {
    const size = box.getSize(new THREE.Vector3());
    const centre = box.getCenter(new THREE.Vector3());
    this.sheet.position.set(centre.x, y + lift, centre.z);
    this.sheet.scale.set(Math.max(1e-3, size.x), Math.max(1e-3, size.z), 1);
    this.sheet.updateMatrixWorld(true);
    const u = this.sheet.material.uniforms;
    (u.f0.value as THREE.Vector3).set(look.f0[0], look.f0[1], look.f0[2]);
    u.blur.value = reflectionBlur(look.roughness);
  }

  /**
   * Draws the scene from the mirrored camera into the target (`scale` times the size of the drawing buffer), without the
   * things in `hide` (the floor's own part, the sheet) and with `background` as the scene has it. The renderer's target is
   * put back; the shadow maps are left drawn (the camera does not change them).
   */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, cam: THREE.Camera, planeY: number, scale: number, hide: readonly THREE.Object3D[]): boolean {
    if (!(cam instanceof THREE.PerspectiveCamera)) return false;
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const w = Math.max(16, Math.round(size.x * scale));
    const h = Math.max(16, Math.round(size.y * scale));
    if (!this.target || this.target.width !== w || this.target.height !== h) {
      this.target?.dispose();
      this.target = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: scale >= 0.75 ? 4 : 0 });
    }
    reflectCamera(cam, planeY, this.camera);
    mirrorTextureMatrix(this.camera, this.texture);
    const shown = hide.map((o) => o.visible);
    hide.forEach((o) => (o.visible = false));
    const was = renderer.getRenderTarget();
    // This pass draws the shadow maps (they do not depend on the camera): the caller's own drawing of the frame reuses them.
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(scene, this.camera);
    renderer.setRenderTarget(was);
    hide.forEach((o, i) => (o.visible = shown[i]));
    const u = this.sheet.material.uniforms;
    u.map.value = this.target.texture;
    u.aspect.value = size.x / Math.max(1, size.y);
    return true;
  }

  dispose(): void {
    this.target?.dispose();
    this.target = null;
    this.sheet.geometry.dispose();
    this.sheet.material.dispose();
  }
}
