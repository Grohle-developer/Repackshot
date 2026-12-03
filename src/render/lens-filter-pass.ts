// The effect filters of the camera on the Fast viewport (phase O3a, decision 5): the scene is drawn into a linear
// half-float target, each filter of the stack makes `(1 − s)·I + s·a·(I ⊗ K_T)` of it with the kernels of
// render/lens-filter-image.ts (the same numbers: Gaussians blurred at a reduced size when they are wide, each with its
// colour, and taps along the lines of a star, a streak or a net), and the result goes to the screen through the
// renderer's tone curve and output colour space. An approximation of what the engine traces (the meter says so).
// O2: a traced lens's distortion and falloff (the engine's tables, `LensProfile`) are drawn in that last step.
// S3b: the front glass (render/glass-overlay.ts) is drawn after the filters, before that step.
// E5b-2b: a background the renderer shows as it is (a colour, an image, a gradient, the studio dome: three.js does not
// tone map an sRGB one on the canvas) is as it is here too: it is drawn first on its own, and lies under the scene with
// an alpha of 0, so the target's alpha is the share of each pixel the scene covers, and only that share is tone mapped
// at the end. Before, any filter darkened the background.

import * as THREE from 'three';
import { contrastPower, FINISH, type FinishFrame, type FinishSettings } from '../core/image-finish';
import type { FilterKernel } from './lens-filter-image';
import { PROFILE_GLSL, ProfileUniformSet, type LensProfile } from './lens-profile';

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

/** Half the size: the four source texels around the output pixel. */
const DOWN = /* glsl */ `
uniform sampler2D src;
uniform vec2 texel;
varying vec2 vUv;
void main() {
  gl_FragColor = 0.25 * (texture2D(src, vUv + texel * vec2(-0.5, -0.5)) + texture2D(src, vUv + texel * vec2(0.5, -0.5))
    + texture2D(src, vUv + texel * vec2(-0.5, 0.5)) + texture2D(src, vUv + texel * vec2(0.5, 0.5)));
}`;

/** One direction of a Gaussian of `sigma` texels (at most 10: wider ones are blurred at a reduced size). */
const BLUR = /* glsl */ `
uniform sampler2D src;
uniform vec2 stepv;
uniform float sigma;
varying vec2 vUv;
void main() {
  vec4 acc = vec4(0.0);
  float sum = 0.0;
  float r = ceil(3.0 * sigma);
  for (int i = -32; i <= 32; i++) {
    float x = float(i);
    if (abs(x) > r) continue;
    float w = exp(-x * x / (2.0 * sigma * sigma));
    acc += texture2D(src, vUv + stepv * x) * w;
    sum += w;
  }
  gl_FragColor = acc / sum;
}`;

/** Adds `scale` (per channel) times a texture (of any size, bilinear) to the target. */
const ADD = /* glsl */ `
uniform sampler2D src;
uniform vec3 scale;
varying vec2 vUv;
void main() {
  gl_FragColor = texture2D(src, vUv) * vec4(scale, 1.0);
}`;

const MAX_LINES = 8;
const MAX_TAPS = 49;

/** The lines of a star, a streak or a net: a pixel gathers what lies at −dir·r from it. */
const LINES = /* glsl */ `
uniform sampler2D src;
uniform vec2 dirs[${MAX_LINES}];
uniform float radii[${MAX_TAPS}];
uniform float weights[${MAX_TAPS}];
uniform int nDirs;
uniform int nTaps;
uniform vec3 scale;
varying vec2 vUv;
void main() {
  vec4 acc = vec4(0.0);
  for (int d = 0; d < ${MAX_LINES}; d++) {
    if (d >= nDirs) break;
    for (int i = 0; i < ${MAX_TAPS}; i++) {
      if (i >= nTaps) break;
      acc += texture2D(src, vUv - dirs[d] * radii[i]) * weights[i];
    }
  }
  gl_FragColor = acc * vec4(scale, 1.0);
}`;

/** `(1 − s)·I + s·scattered` (the scattered light with its colours), the alpha of I. */
const COMBINE = /* glsl */ `
uniform sampler2D image;
uniform sampler2D scattered;
uniform float s;
varying vec2 vUv;
void main() {
  vec4 i = texture2D(image, vUv);
  vec3 k = texture2D(scattered, vUv).rgb;
  gl_FragColor = vec4((1.0 - s) * i.rgb + s * k, i.a);
}`;

/**
 * S3b: the front glass (render/glass-overlay.ts): where the pixel's chief ray crosses the pane, the share of its
 * footprint under the drops' middles takes the image blurred (dimmed by the drops' two faces), the share under their
 * rims (total internal reflection) is dark, and the dust's share dims it.
 */
const GLASS = /* glsl */ `
uniform sampler2D image;
uniform sampler2D blurred;
uniform sampler2D pane;
uniform vec2 scale;
uniform vec2 offset;
uniform vec4 rect;
uniform float dropT;
varying vec2 vUv;
void main() {
  vec2 p = (vUv * 2.0 - 1.0 - offset) * scale;
  vec2 uv = (p - rect.xy) / rect.zw;
  vec3 m = (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) ? texture2D(pane, uv).rgb : vec3(0.0);
  vec4 i = texture2D(image, vUv);
  vec3 b = texture2D(blurred, vUv).rgb * dropT;
  float keep = (1.0 - clamp(m.g, 0.0, 1.0)) * (1.0 - clamp(m.b, 0.0, 1.0));
  gl_FragColor = vec4(mix(i.rgb, b, clamp(m.r - m.b, 0.0, 1.0)) * keep, i.a);
}`;

/** S3b: the front glass the Fast viewport draws over the picture (render/glass-overlay.ts makes its maps). */
export interface GlassDraw {
  /** The maps over the pane: R the drops' share of the footprint, G the dust's dimming, B the drops' rims' share. */
  texture: THREE.Texture;
  /** Pane mm of a pixel's chief ray: (ndc − offset) × scale. */
  scale: [number, number];
  offset: [number, number];
  /** The maps' rectangle: lower left corner, width and height, mm. */
  rect: [number, number, number, number];
  /** How much the scene blurs inside a drop, full-size pixels. */
  sigmaPx: number;
  /** The drops' transmittance at normal incidence. */
  dropT: number;
}

/**
 * E5b-2b: the image adjustments of the camera's picture (core/image-finish.ts, the same numbers): what glows (the part
 * of each pixel over the threshold of the exposed image, with its soft knee), then the glow added.
 */
const BRIGHT = /* glsl */ `
uniform sampler2D src;
uniform float gain;
varying vec2 vUv;
void main() {
  vec3 e = max(texture2D(src, vUv).rgb, 0.0) * gain;
  float m = max(e.r, max(e.g, e.b));
  float t = ${FINISH.glowThreshold.toFixed(4)};
  float k = ${FINISH.glowKnee.toFixed(4)};
  float soft = m > t - k ? (m < t + k ? (m - t + k) * (m - t + k) / (4.0 * k) : m - t) : 0.0;
  gl_FragColor = vec4(e * (soft / max(m, 1e-6)) / gain, 1.0);
}`;

const GLOW = /* glsl */ `
uniform sampler2D image;
uniform sampler2D glow;
varying vec2 vUv;
void main() {
  vec4 i = texture2D(image, vUv);
  gl_FragColor = vec4(i.rgb + texture2D(glow, vUv).rgb, i.a);
}`;

/** Then the sharpening (3 × 3 on compressed values), the colour and the vignette, whose picture is `frame` (in uv). */
const ADJUST = /* glsl */ `
uniform sampler2D src;
uniform vec2 texel;
uniform float gain;
uniform float sharpen;
uniform float saturation;
uniform float power;
uniform float vignette;
uniform vec4 frame;
varying vec2 vUv;
vec3 at(vec2 d) {
  vec3 e = max(texture2D(src, vUv + d * texel).rgb, 0.0) * gain;
  return e / (1.0 + e);
}
void main() {
  vec4 i = texture2D(src, vUv);
  vec3 e = max(i.rgb, 0.0) * gain;
  if (sharpen > 0.0) {
    vec3 c = e / (1.0 + e);
    vec3 blur = (at(vec2(-1.0, -1.0)) + at(vec2(1.0, -1.0)) + at(vec2(-1.0, 1.0)) + at(vec2(1.0, 1.0))
      + 2.0 * (at(vec2(0.0, -1.0)) + at(vec2(0.0, 1.0)) + at(vec2(-1.0, 0.0)) + at(vec2(1.0, 0.0))) + 4.0 * c) / 16.0;
    vec3 v = min(c + (1.0 - c) / 2.0, max(vec3(0.0), c + sharpen * (c - blur)));
    e = v / max(1.0 - v, vec3(1e-4));
  }
  float y = dot(e, vec3(0.2126, 0.7152, 0.0722));
  e = max(vec3(0.0), y + (e - y) * saturation);
  if (power != 1.0) e = ${FINISH.middleGrey.toFixed(4)} * pow(e / ${FINISH.middleGrey.toFixed(4)} + 1e-8, vec3(power));
  vec2 p = (vUv - frame.xy) / frame.zw * 2.0 - 1.0;
  float r2 = dot(p, p) / 2.0;
  float keep = max(0.0, 1.0 - ${FINISH.vignetteGain.toFixed(4)} * vignette * r2 * sqrt(r2));
  gl_FragColor = vec4(min(e * keep / gain, vec3(60000.0)), i.a);
}`;

/** E5b-2b: the adjustments of a drawing: the settings, the exposure as a factor, and the picture in the target's pixels (from the top). */
export interface FinishDraw {
  settings: FinishSettings;
  gain: number;
  frame: FinishFrame;
}

/** To the screen, through the renderer's tone curve and output colour space (O2: and a traced lens's profile). */
const PRESENT = /* glsl */ `
uniform sampler2D src;
uniform float backdrop;
uniform float gain;
${PROFILE_GLSL}
varying vec2 vUv;
void main() {
  vec3 at = lensProfileSource(vUv);
  gl_FragColor = texture2D(src, at.xy);
  gl_FragColor.rgb *= at.z;
  vec3 asItIs = clamp(gl_FragColor.rgb * gain, 0.0, 1.0);
  #include <tonemapping_fragment>
  if (backdrop > 0.5) gl_FragColor = vec4(mix(asItIs, gl_FragColor.rgb, clamp(gl_FragColor.a, 0.0, 1.0)), 1.0);
  #include <colorspace_fragment>
}`;

/** E5b-2b: the background as light (over the exposure the last step multiplies by), with no coverage. */
const BACKDROP = /* glsl */ `
uniform sampler2D src;
uniform float gain;
varying vec2 vUv;
void main() {
  gl_FragColor = vec4(texture2D(src, vUv).rgb / gain, 0.0);
}`;

/** The layer no object of the preview is on: a camera that sees it alone draws the background alone. */
const NO_OBJECTS = 31;

/** Whether three.js shows a background as it is on the canvas (WebGLBackground: an sRGB texture, or a clear colour). */
export function shownAsItIs(bg: THREE.Scene['background']): boolean {
  if (!bg) return false;
  return bg instanceof THREE.Color || THREE.ColorManagement.getTransfer(bg.colorSpace) === THREE.SRGBTransfer;
}

/** The taps of a line two by two (the first one, the flat part, alone): their weights added, at their weights' mean distance. */
function pairTaps(taps: readonly { r: number; w: number }[]): { r: number; w: number }[] {
  const out = taps.length > 0 ? [taps[0]] : [];
  for (let i = 1; i < taps.length; i += 2) {
    const a = taps[i];
    const b = taps[i + 1];
    if (!b) out.push(a);
    else out.push({ r: (a.r * a.w + b.r * b.w) / (a.w + b.w), w: a.w + b.w });
  }
  return out;
}

function material(fragmentShader: string, uniforms: Record<string, THREE.IUniform>, additive = false, toneMapped = false): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
    toneMapped,
    ...(additive ? { blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, transparent: true } : { blending: THREE.NoBlending }),
  });
}

/** The passes, their targets and the quad they draw on. */
export class LensFilterPass {
  private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly down = material(DOWN, { src: { value: null }, texel: { value: new THREE.Vector2() } });
  private readonly blur = material(BLUR, { src: { value: null }, stepv: { value: new THREE.Vector2() }, sigma: { value: 1 } });
  private readonly add = material(ADD, { src: { value: null }, scale: { value: new THREE.Vector3(1, 1, 1) } }, true);
  private readonly lines = material(
    LINES,
    {
      src: { value: null },
      dirs: { value: Array.from({ length: MAX_LINES }, () => new THREE.Vector2()) },
      radii: { value: new Array<number>(MAX_TAPS).fill(0) },
      weights: { value: new Array<number>(MAX_TAPS).fill(0) },
      nDirs: { value: 0 },
      nTaps: { value: 0 },
      scale: { value: new THREE.Vector3(1, 1, 1) },
    },
    true,
  );
  private readonly combine = material(COMBINE, { image: { value: null }, scattered: { value: null }, s: { value: 0 } });
  private readonly glassMat = material(GLASS, {
    image: { value: null },
    blurred: { value: null },
    pane: { value: null },
    scale: { value: new THREE.Vector2(1, 1) },
    offset: { value: new THREE.Vector2(0, 0) },
    rect: { value: new THREE.Vector4(0, 0, 1, 1) },
    dropT: { value: 1 },
  });
  private readonly brightMat = material(BRIGHT, { src: { value: null }, gain: { value: 1 } });
  private readonly glowMat = material(GLOW, { image: { value: null }, glow: { value: null } });
  private readonly adjustMat = material(ADJUST, {
    src: { value: null },
    texel: { value: new THREE.Vector2() },
    gain: { value: 1 },
    sharpen: { value: 0 },
    saturation: { value: 1 },
    power: { value: 1 },
    vignette: { value: 0 },
    frame: { value: new THREE.Vector4(0, 0, 1, 1) },
  });
  /** O2: the map of a traced lens's profile (render/lens-profile.ts), the one the hit tests invert. */
  private readonly profileSet = new ProfileUniformSet();
  private readonly backdropMat = material(BACKDROP, { src: { value: null }, gain: { value: 1 } });
  private backdrop: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null = null;
  private readonly present = material(PRESENT, { src: { value: null }, backdrop: { value: 0 }, gain: { value: 1 }, ...this.profileSet.uniforms }, false, true);
  private sceneTarget: THREE.WebGLRenderTarget | null = null;
  private ping: THREE.WebGLRenderTarget | null = null;
  private pong: THREE.WebGLRenderTarget | null = null;
  private accum: THREE.WebGLRenderTarget | null = null;
  /** Reduced sizes, by level (1/2, 1/4, ...), two each for the separable blur. */
  private levels: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget][] = [];
  private size = new THREE.Vector2();

  constructor() {
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  private target(w: number, h: number, samples = 0, depth = false): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: depth, samples });
  }

  private ensure(w: number, h: number): void {
    if (this.sceneTarget && this.size.x === w && this.size.y === h) return;
    this.dispose();
    this.size.set(w, h);
    this.sceneTarget = this.target(w, h, 4, true);
    this.ping = this.target(w, h);
    this.pong = this.target(w, h);
    this.accum = this.target(w, h);
  }

  private level(k: number): [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] {
    while (this.levels.length <= k) {
      const f = 2 ** (this.levels.length + 1);
      const w = Math.max(1, Math.ceil(this.size.x / f));
      const h = Math.max(1, Math.ceil(this.size.y / f));
      this.levels.push([this.target(w, h), this.target(w, h)]);
    }
    return this.levels[k];
  }

  private draw(r: THREE.WebGLRenderer, m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null, clear = false): void {
    this.quad.material = m;
    r.setRenderTarget(to);
    if (clear) {
      r.setClearColor(0x000000, 0);
      r.clear(true, false, false);
    }
    r.render(this.scene, this.camera);
  }

  /** `src` blurred by a Gaussian of `sigma` full-size pixels, added `share` times its colour `weight` to the accumulation. */
  private gaussian(r: THREE.WebGLRenderer, src: THREE.WebGLRenderTarget, sigma: number, share: number, weight: readonly number[]): void {
    let from = src;
    let k = -1;
    let f = 1;
    // A level where the Gaussian is at most 8 texels wide.
    while (sigma / f > 8) {
      k++;
      f *= 2;
      const [a] = this.level(k);
      this.down.uniforms.src.value = from.texture;
      this.down.uniforms.texel.value.set(1 / from.width, 1 / from.height);
      this.draw(r, this.down, a);
      from = a;
    }
    const s = Math.sqrt(Math.max(0, sigma * sigma - (f > 1 ? (f * f) / 12 : 0))) / f;
    // Horizontally into one scratch target, vertically into the other: ping and pong at full size, the level's two
    // below it (its first one held the reduced picture, which the horizontal pass has read by then).
    const [first, second] = k < 0 ? [this.ping!, this.pong!] : [this.level(k)[1], this.level(k)[0]];
    this.blur.uniforms.sigma.value = Math.max(0.3, s);
    this.blur.uniforms.src.value = from.texture;
    this.blur.uniforms.stepv.value.set(1 / from.width, 0);
    this.draw(r, this.blur, first);
    this.blur.uniforms.src.value = first.texture;
    this.blur.uniforms.stepv.value.set(0, 1 / from.height);
    this.draw(r, this.blur, second);
    this.add.uniforms.src.value = second.texture;
    this.add.uniforms.scale.value.set(share * weight[0], share * weight[1], share * weight[2]);
    this.draw(r, this.add, this.accum);
  }

  /**
   * Draws `scene` from `camera` through the filter `kernels` to the screen (the renderer's current size), and with a
   * traced lens's `profile` (O2). The kernels' pixels are full-size pixels of the drawing buffer. S3b: then the front
   * `glass` over it, in front of the filters as the pane is in front of them. E5b-2b: last, the image adjustments.
   */
  render(r: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, kernels: readonly FilterKernel[], profile: LensProfile | null = null, glass: GlassDraw | null = null, finish: FinishDraw | null = null): void {
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    this.ensure(size.x, size.y);
    const autoClear = r.autoClear;
    const gain = Math.max(1e-6, r.toneMappingExposure);
    const bg = scene.background;
    const intensity = scene.backgroundIntensity;
    const flat = shownAsItIs(bg);
    if (flat) {
      scene.background = this.drawBackdrop(r, scene, camera, gain, size);
      scene.backgroundIntensity = 1;
    }
    r.setRenderTarget(this.sceneTarget);
    r.render(scene, camera);
    scene.background = bg;
    scene.backgroundIntensity = intensity;
    r.autoClear = false;
    let cur = this.sceneTarget!;
    for (const k of kernels) {
      // The accumulation of I ⊗ K.
      r.setRenderTarget(this.accum);
      r.setClearColor(0x000000, 0);
      r.clear(true, false, false);
      for (const g of k.gaussians) this.gaussian(r, cur, g.sigmaPx, g.share, g.weight);
      // The lines gather from the half-size picture into its level's second target, which is then added (bilinear)
      // to the accumulation: a quarter of the pixels, and half the taps along each line.
      if (k.lines) {
        const [half, out] = this.level(0);
        this.down.uniforms.src.value = cur.texture;
        this.down.uniforms.texel.value.set(1 / cur.width, 1 / cur.height);
        this.draw(r, this.down, half);
        r.setRenderTarget(out);
        r.setClearColor(0x000000, 0);
        r.clear(true, false, false);
        const u = this.lines.uniforms;
        const dirs = k.lines.dirs.slice(0, MAX_LINES);
        // Offsets in texture coordinates: the same at any size. The picture's y runs down, the texture's up.
        dirs.forEach(([x, y], i) => (u.dirs.value as THREE.Vector2[])[i].set(x / size.x, -y / size.y));
        const taps = pairTaps(k.lines.taps).slice(0, MAX_TAPS);
        taps.forEach((t, i) => {
          (u.radii.value as number[])[i] = t.r;
          (u.weights.value as number[])[i] = t.w;
        });
        u.nDirs.value = dirs.length;
        u.nTaps.value = taps.length;
        const per = k.lines.share / dirs.length;
        (u.scale.value as THREE.Vector3).set(per * k.lines.weight[0], per * k.lines.weight[1], per * k.lines.weight[2]);
        u.src.value = half.texture;
        this.draw(r, this.lines, out);
        this.add.uniforms.src.value = out.texture;
        this.add.uniforms.scale.value.set(1, 1, 1);
        this.draw(r, this.add, this.accum);
      }
      // The combination goes to the result target that is not `cur` (ping and pong are the blurs' scratch).
      const c = this.combine.uniforms;
      c.image.value = cur.texture;
      c.scattered.value = this.accum!.texture;
      c.s.value = k.s;
      const into = this.result(size);
      this.draw(r, this.combine, into);
      cur = into;
    }
    if (glass) {
      r.setRenderTarget(this.accum);
      r.setClearColor(0x000000, 0);
      r.clear(true, false, false);
      this.gaussian(r, cur, Math.max(0.5, glass.sigmaPx), 1, [1, 1, 1]);
      const g = this.glassMat.uniforms;
      g.image.value = cur.texture;
      g.blurred.value = this.accum!.texture;
      g.pane.value = glass.texture;
      (g.scale.value as THREE.Vector2).set(glass.scale[0], glass.scale[1]);
      (g.offset.value as THREE.Vector2).set(glass.offset[0], glass.offset[1]);
      (g.rect.value as THREE.Vector4).set(...glass.rect);
      g.dropT.value = glass.dropT;
      const into = this.result(size);
      this.draw(r, this.glassMat, into);
      cur = into;
    }
    if (finish) cur = this.adjust(r, cur, finish, size);
    const u = this.present.uniforms;
    u.src.value = cur.texture;
    u.backdrop.value = flat ? 1 : 0;
    u.gain.value = gain;
    this.profileSet.set(profile, size.x, size.y);
    this.draw(r, this.present, null);
    r.autoClear = autoClear;
  }

  /** E5b-2b: the scene's background alone, from the same camera, as the texture that lies under the scene. */
  private drawBackdrop(r: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, gain: number, size: THREE.Vector2): THREE.Texture {
    this.backdrop ??= [this.target(size.x, size.y), this.target(size.x, size.y)];
    const [shown, light] = this.backdrop;
    const layers = camera.layers.mask;
    const shadows = r.shadowMap.autoUpdate;
    camera.layers.set(NO_OBJECTS);
    r.shadowMap.autoUpdate = false;
    r.setRenderTarget(shown);
    r.render(scene, camera);
    camera.layers.mask = layers;
    r.shadowMap.autoUpdate = shadows;
    this.backdropMat.uniforms.src.value = shown.texture;
    this.backdropMat.uniforms.gain.value = gain;
    this.draw(r, this.backdropMat, light);
    return light.texture;
  }

  /** E5b-2b: `cur` with the image adjustments: the glow (two blurs of what is over white, by the picture's height), then the rest. */
  private adjust(r: THREE.WebGLRenderer, cur: THREE.WebGLRenderTarget, { settings: s, gain, frame }: FinishDraw, size: THREE.Vector2): THREE.WebGLRenderTarget {
    if (s.bloom > 0) {
      const bright = this.result(size);
      this.brightMat.uniforms.src.value = cur.texture;
      this.brightMat.uniforms.gain.value = gain;
      this.draw(r, this.brightMat, bright);
      r.setRenderTarget(this.accum);
      r.setClearColor(0x000000, 0);
      r.clear(true, false, false);
      const all = FINISH.glowGain * s.bloom;
      this.gaussian(r, bright, FINISH.glowNarrow * frame.height, all * FINISH.glowNarrowMix, [1, 1, 1]);
      this.gaussian(r, bright, FINISH.glowWide * frame.height, all * (1 - FINISH.glowNarrowMix), [1, 1, 1]);
      this.glowMat.uniforms.image.value = cur.texture;
      this.glowMat.uniforms.glow.value = this.accum!.texture;
      // What glowed has been read: its target takes the sum.
      this.draw(r, this.glowMat, bright);
      cur = bright;
    }
    const u = this.adjustMat.uniforms;
    u.src.value = cur.texture;
    (u.texel.value as THREE.Vector2).set(1 / size.x, 1 / size.y);
    u.gain.value = gain;
    u.sharpen.value = FINISH.sharpenGain * s.sharpen;
    u.saturation.value = 1 + s.saturation;
    u.power.value = contrastPower(s.contrast);
    u.vignette.value = s.vignette;
    // The texture's v runs up, the frame's y down.
    (u.frame.value as THREE.Vector4).set(frame.x / size.x, 1 - (frame.y + frame.height) / size.y, frame.width / size.x, frame.height / size.y);
    const into = this.result(size);
    this.draw(r, this.adjustMat, into);
    return into;
  }

  /** The two full-size targets the filters' results alternate between (neither is a blur's scratch). */
  private resultTargets: THREE.WebGLRenderTarget[] = [];
  private flip = 0;
  private result(size: THREE.Vector2): THREE.WebGLRenderTarget {
    if (this.resultTargets.length < 2 || this.resultTargets[0].width !== size.x || this.resultTargets[0].height !== size.y) {
      for (const t of this.resultTargets) t.dispose();
      this.resultTargets = [this.target(size.x, size.y), this.target(size.x, size.y)];
    }
    this.flip ^= 1;
    return this.resultTargets[this.flip];
  }

  dispose(): void {
    for (const t of [this.sceneTarget, this.ping, this.pong, this.accum, ...this.resultTargets]) t?.dispose();
    for (const [a, b] of this.levels) {
      a.dispose();
      b.dispose();
    }
    this.levels = [];
    this.resultTargets = [];
    for (const t of this.backdrop ?? []) t.dispose();
    this.backdrop = null;
    this.sceneTarget = this.ping = this.pong = this.accum = null;
  }
}
