// The preview engine: three.js rasterisation behind RenderEngine. It
// subscribes to the state (sync) and never mutates it; camera gestures are
// reported through `onViewChange` and main.ts turns them into actions.
//
// The model is Z up in millimetres; three.js is Y up. The conversion lives
// in ONE function, `toThree`, and everything else derives from it.

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import { DOME_FLOOR, DOME_HORIZON, DOME_ZENITH } from '../data/environment';
import { evaluate, playheadPose, poseActive, type Pose } from '../core/animation';
import { posedLiquidMesh } from '../core/liquid';
import { effectFxam, effectRegion, engineParticleCap, fastFog, fxamPayload, heaviestShape, isAirEffect, mixWeights, PREVIEW_PARTICLES, type AmbientEffect } from '../core/effects';
import { activeSmoke, smokeSprites } from '../core/smoke';
import { visibleStrands, type StrandResult } from '../core/strands';
import type { MotionHint } from '../core/motion-hint';
import type { FocusPlaneHint } from '../core/focus-plane';
import { materialPreset } from '../data/materials';
import { dropOutline, evalParticles, evalShapes, hasShapeExport, PARTICLE_FLOATS, previewTint, tintSeed, type RtParticleExports } from './particles';

/** S3: the engine's code of each shape (rt_sim::Shape::to_u32). */
const SHAPE_INDEX: Readonly<Record<AmbientEffect['shape'], number>> = { SPHERE: 0, DISC: 1, CAPSULE: 2, DROP: 3 };
import type { Projection, Rect } from '../core/box-select';
import { activeCamera, aspectRatio, cameraFrameRect, cameraPosition, fieldOfView, isPanoramic, orbitFromPosition, outputFrameRect, type CameraState } from '../core/camera';
import { exteriorOf, verticalsOf } from '../core/interior-camera';
import { autoExposure, effectiveExposure } from '../core/image-passes';
import { panoramaDirection, panoramaFov } from '../core/panorama';
import { perspectiveProjection, shiftNdc, viewElevation, type ProjectionFrame } from './camera-projection';
import { cubeFaceSize, PanoramaPass, type PanoramaBasis } from './panorama-pass';
import { polar, toWorldAzimuth } from '../core/light-math';
import { litUnderSolo, type Solo } from '../core/light-links';
import { fitImageRect, getImage, gradientPixels, GRADIENT_COLUMNS, GRADIENT_ROWS, type ImageData as RegistryImage, type Rect as FrameRect } from '../core/images';
import { iesProfileOf, iesSpot } from '../core/ies';
import { goboImageId, goboValues } from '../core/light-shaping';
import { isSphereLike, lightFrame, rigPivot, skySunDirection, SPOT_DEFAULTS, type LightInstance } from '../core/lighting';
import { boxCenter, boxMaxDim, isEmptyBox, normalize, transformPoint, type Vec3 } from '../core/math';
import type { Triangle } from '../core/light-placement';
import { lensOf } from '../core/lens-coc';
import { getMesh } from '../core/meshes';
import { posedCloth, type PosedCloth } from '../core/cloth';
import type { PassIds } from '../core/pass-ids';
import type { PassKey, RenderPasses } from '../core/passes';
import { SKY_HEIGHT, SKY_WIDTH, skyImage } from '../core/sky';
import { bakePins, rampMap, type EnvMap } from '../core/env-recipes';
import { isLivePin } from '../core/env-pins';
import { areaLightRadiance, pointLightIntensity, SUN_IRRADIANCE_PER_POWER } from '../core/photometry';
import { ancestors, hiddenToCamera, isSetPiece, partsUnder, productBounds, worldMatrix, type NodeId, type SceneNode } from '../core/scene';
import { movableTargets, selectionFrame, type GizmoDelta, type GizmoHandle, type Space } from '../core/transform';
import { glyphsOf, lookThroughCamera, objectFrame, pickGlyph, sameObject, type Glyph, type ViewObject } from '../core/view-objects';
import type { ProjectState } from '../core/store';
import type { DisplayPrefs, EngineStatus, NavigationPrefs, PickHit, RenderEngine, RenderOptions } from './engine';
import { Gizmo, GizmoDrag, modelRay, SCALE_CUBE_AT, type GizmoMode } from './gizmo';
import { knotSpecOf, partKnots, type PartKnots } from '../core/knots';
import { setKnots } from './knots';
import { applyFuzz, applyMaterial, makeMaterial } from './materials';
import { drawPasses, type PassMesh } from './preview-passes';
import { SectionPreview } from './section-preview';
import { FadePreview } from './fade-preview';
import { resolveSection } from '../core/section';
import { TexturePreview } from './texture-preview';
import { filterActive, filtersOf, opticsOf } from '../core/optics';
import { filterKernel, type FilterKernel } from './lens-filter-image';
import { LensFilterPass, type FinishDraw, type GlassDraw } from './lens-filter-pass';
import { frameInImage } from './finish-view';
import { finishOf } from '../core/image-finish';
import { dropTransmittance, footprintRadiusMm, paneGrid, paneMapping, seenRect, type PaneGrid, type PaneLayout } from './glass-overlay';
import { frontGlassOf, glassFromScene } from '../core/optics';
import { WeatherPreview } from './weather-preview';
import { FloorMirror } from './floor-mirror';
import { floorReflection, mirrorScale } from '../core/floor-reflection';
import { recordedGlass, type EnginePane } from '../core/wet';
import { lensProfileTable, PROFILE_GLSL, ProfileUniformSet, shownOfSource, sourceOfShown, type LensProfile, type ProfileView } from './lens-profile';
import type { EngineLensInfo } from '../core/traced-lens';
import { GraphBakes } from './graph-preview';
import type { MaterialGraph } from '../core/material-graph';
import { wearGraph, wearVariant, wornVariants } from '../core/wear-graph';
import { PaintOverlays } from './paint-overlay';
import { BrushCursor, type CursorSpec } from './brush-cursor';
import { BAKE_SIZE, fastFamilyGraph, graphKnotSpec } from '../core/material-preview';
import type { MaterialInstance } from '../core/materials';
import { poseRows, visibleScatters } from '../core/scatter';
import type { GraphWorkers } from './graph-client';

/** Model space (Z up, mm) to three.js space (Y up): (x, y, z) -> (x, z, -y). */
export function toThree(p: readonly number[]): THREE.Vector3 {
  return new THREE.Vector3(p[0], p[2], -p[1]);
}

/** The basis change of `toThree` as a matrix (model root) and its inverse. */
const BASIS = new THREE.Matrix4().makeBasis(toThree([1, 0, 0]), toThree([0, 1, 0]), toThree([0, 0, 1]));
const BASIS_INV = BASIS.clone().invert();

function fromThree(v: THREE.Vector3): Vec3 {
  const m = v.clone().applyMatrix4(BASIS_INV);
  return [m.x, m.y, m.z];
}


/** S8: a polyline through the control points of every strand, as line segments, in model space (the model root turns it Y-up). */
export function strandLineGeometry(r: Pick<StrandResult, 'points' | 'counts'>): THREE.BufferGeometry {
  let segments = 0;
  for (const c of r.counts) segments += Math.max(0, c - 1);
  const positions = new Float32Array(segments * 6);
  let at = 0;
  let first = 0;
  for (const c of r.counts) {
    for (let k = 0; k + 1 < c; k++) {
      const a = (first + k) * 4;
      const b = a + 4;
      positions[at++] = r.points[a];
      positions[at++] = r.points[a + 1];
      positions[at++] = r.points[a + 2];
      positions[at++] = r.points[b];
      positions[at++] = r.points[b + 1];
      positions[at++] = r.points[b + 2];
    }
    first += c;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return g;
}

const LAYER_SELECTED = 1;
const LAYER_HOVER = 2;

/** Linear to sRGB-encoded 0..255 (the canvas's encoding). */
const encodeSrgb8 = (v: number) => Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)));

/** The procedural studio dome as an equirectangular canvas (data/environment.ts). */
function domeCanvas(kind: string, flat: readonly number[]): HTMLCanvasElement {
  const w = 512;
  const h = 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const enc = encodeSrgb8;
  if (kind === 'FLAT') {
    ctx.fillStyle = `rgb(${enc(flat[0])}, ${enc(flat[1])}, ${enc(flat[2])})`;
    ctx.fillRect(0, 0, w, h);
    return c;
  }
  const img = ctx.createImageData(1, h);
  for (let y = 0; y < h; y++) {
    const el = (0.5 - (y + 0.5) / h) * Math.PI;
    const p = 0.5 + 0.5 * Math.sin(el);
    const g = p < 0.5 ? DOME_FLOOR + (DOME_HORIZON - DOME_FLOOR) * (p / 0.5) : DOME_HORIZON + (DOME_ZENITH - DOME_HORIZON) * ((p - 0.5) / 0.5);
    const v = enc(g);
    img.data.set([v, v, v, 255], y * 4);
  }
  const strip = document.createElement('canvas');
  strip.width = 1;
  strip.height = h;
  strip.getContext('2d')!.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(strip, 0, 0, w, h);
  return c;
}

/**
 * A linear equirectangular panorama (RGB floats, rows from the top: the HDRI's preview copy, the sky) as
 * a half-float texture. A DataTexture's first row is the bottom one (v = 0), so the rows are turned over.
 */
function equirectTexture(rgb: Float32Array, w: number, h: number): THREE.DataTexture {
  const data = new Uint16Array(4 * w * h);
  const one = THREE.DataUtils.toHalfFloat(1);
  for (let y = 0; y < h; y++) {
    const src = 3 * (h - 1 - y) * w;
    const dst = 4 * y * w;
    for (let x = 0; x < w; x++) {
      for (let k = 0; k < 3; k++) data[dst + 4 * x + k] = THREE.DataUtils.toHalfFloat(Math.max(0, rgb[src + 3 * x + k]));
      data[dst + 4 * x + 3] = one;
    }
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.LinearSRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** The background image's pixels on a canvas of their own (drawn from many times). */
function imageCanvas(img: RegistryImage): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.rgba8!), img.width, img.height), 0, 0);
  return c;
}

/**
 * The background of BACKPLATE for a `w x h` picture: the background colour, and over it the image placed
 * in `frame` by `fit` (core/images.ts `fitImageRect`, as the engine places it), clipped to the frame.
 */
function plateCanvas(src: HTMLCanvasElement, fit: 'FILL' | 'FIT' | 'STRETCH', color: readonly number[], w: number, h: number, frame: FrameRect): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = `rgb(${encodeSrgb8(color[0])}, ${encodeSrgb8(color[1])}, ${encodeSrgb8(color[2])})`;
  ctx.fillRect(0, 0, w, h);
  const r = fitImageRect(fit, src.width, src.height, frame);
  ctx.save();
  ctx.beginPath();
  ctx.rect(frame.x, frame.y, frame.width, frame.height);
  ctx.clip();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, r.x, r.y, r.width, r.height);
  ctx.restore();
  return c;
}

/** The canvas of a GRADIENT background (L6): the engine's image of its two colours, stretched over the frame, the colour around. */
function gradientCanvas(top: readonly number[], bottom: readonly number[], color: readonly number[], w: number, h: number, frame: FrameRect): HTMLCanvasElement {
  const src = document.createElement('canvas');
  src.width = GRADIENT_COLUMNS;
  src.height = GRADIENT_ROWS;
  src.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(gradientPixels(top, bottom)), GRADIENT_COLUMNS, GRADIENT_ROWS), 0, 0);
  return plateCanvas(src, 'STRETCH', color, w, h, frame);
}

/** A canvas as the scene's flat background (sRGB, drawn as it is, not tone mapped). */
function backgroundTexture(c: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Soft disc for bright-field panels (never a rectangle with edges, SPEC §3.4). */
function softDisc(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.55, 'rgba(255,255,255,0.85)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const OUTLINE_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

// O2: the mask is read through a traced lens's profile (render/lens-profile.ts), so the line goes round the part as
// the screen pass draws it, one pixel wide everywhere.
const OUTLINE_FRAG = /* glsl */ `
uniform sampler2D mask;
uniform vec2 texel;
uniform vec3 ink;
uniform float hoverAlpha;
${PROFILE_GLSL}
varying vec2 vUv;
void main() {
  vec4 c = texture2D(mask, lensProfileSource(vUv).xy);
  float sMax = 0.0;
  float hMax = 0.0;
  for (int i = 0; i < 8; i++) {
    vec2 o = vec2(i == 0 ? 1.0 : i == 1 ? -1.0 : i == 4 ? 1.0 : i == 5 ? -1.0 : i == 6 ? 1.0 : i == 7 ? -1.0 : 0.0,
                  i == 2 ? 1.0 : i == 3 ? -1.0 : i == 4 ? 1.0 : i == 5 ? -1.0 : i == 6 ? -1.0 : i == 7 ? 1.0 : 0.0);
    vec4 n = texture2D(mask, lensProfileSource(vUv + o * texel).xy);
    sMax = max(sMax, n.r);
    hMax = max(hMax, n.g);
  }
  float sel = (1.0 - step(0.5, c.r)) * step(0.5, sMax);
  float hov = (1.0 - step(0.5, c.g)) * step(0.5, hMax) * (1.0 - step(0.5, c.r));
  float a = max(sel, hov * hoverAlpha);
  if (a <= 0.0) discard;
  gl_FragColor = vec4(ink, a);
}
`;

// E11: the copy of the multisampled scene to the canvas, byte for byte (the target already holds what the canvas would).
const COPY_VERT = /* glsl */ `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const COPY_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D image;
varying vec2 vUv;
void main() { gl_FragColor = texture2D(image, vUv); }
`;

// O2: the overlays drawn as the canvas would hold them (premultiplied), onto the canvas through a traced lens's profile.
const WARP_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D image;
${PROFILE_GLSL}
varying vec2 vUv;
void main() { gl_FragColor = texture2D(image, lensProfileSource(vUv).xy); }
`;

/**
 * E11: a render target three.js draws into as it draws to the canvas: the tone curve and the sRGB encoding applied by
 * every material and the clear colour in sRGB (three.js does this for a target flagged as an XR one; to WebGLRenderer
 * the flag means nothing else), stored in plain eight bits that are neither encoded when written nor decoded when
 * sampled, so the copy to the canvas is byte for byte. `samples` 0 is a plain target.
 */
class ScreenTarget extends THREE.WebGLRenderTarget {
  readonly isXRRenderTarget = true;
  constructor(width: number, height: number, samples: number) {
    super(width, height, { samples, colorSpace: THREE.SRGBColorSpace, depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    // Plain eight bits in the texture too (not sRGB8): the multisampled buffer is resolved into it and read back as it is.
    this.texture.internalFormat = 'RGBA8';
  }
}

export interface ViewChange {
  azimuth: number;
  elevation: number;
  distance: number;
  target: Vec3;
  orthoWidth?: number;
}

export type PreviewTool = 'select' | 'orbit' | 'pan' | 'zoom' | 'move' | 'scale';

/** A camera gesture as it happens: start, every move (with the live view), end. */
export type GesturePhase = 'start' | 'move' | 'end';

/**
 * What the move tool shows: the gizmo of these nodes, in these axes; the scale tool shows only its scale handles. With
 * `object` (L4) it is the gizmo of a light or a camera instead (no scale handles: `handles` MOVE).
 */
export interface GizmoSpec {
  ids: readonly NodeId[];
  space: Space;
  /** Default ALL (the move tool). */
  handles?: GizmoMode;
  object?: ViewObject | null;
}

/** Which glyphs of lights and cameras the viewport draws (L4): all of them or only the selected one's, and whose view it shows. */
export interface GlyphSpec {
  all: boolean;
  selected: ViewObject | null;
  lookThrough: ViewObject | null;
}

/** S3b: the engine's layout of a camera's front glass for a view of a size (main.ts gives it, the page's rt.wasm). */
export type GlassEngine = (state: ProjectState, cameraId: string, width: number, height: number) => EnginePane | null;

export class PreviewEngine implements RenderEngine {
  readonly kind = 'preview' as const;
  private renderer!: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly modelRoot = new THREE.Group();
  private readonly lightRoot = new THREE.Group();
  private readonly persp = new THREE.PerspectiveCamera(30, 1, 1, 1e6);
  private readonly ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1e6);
  private controls!: OrbitControls;
  private pmrem!: THREE.PMREMGenerator;
  private state: ProjectState | null = null;
  private readonly objects = new Map<NodeId, THREE.Object3D>();
  /** S3c: the recorded rain, dust and snow on the parts at the playhead's frame. */
  private readonly weather = new WeatherPreview(this.modelRoot);
  /** S1: the scattered copies, one `InstancedMesh` for each scatter of the scene (core/scatter.ts), sharing the source part's geometry and materials. */
  private scattered: THREE.InstancedMesh[] = [];
  /** S1: how many copies the last sync drew, and how long it took to lay them (ms), for the meter and the checks. */
  private scatterStats: { copies: number; ms: number } = { copies: 0, ms: 0 };
  private readonly geometries = new Map<string, THREE.BufferGeometry>();
  /** S9: the geometry each cloth part draws while the pose shows a recorded frame of it (its layout key, the geometry). */
  private readonly clothGeometries = new Map<NodeId, { layout: string; geometry: THREE.BufferGeometry }>();
  private readonly materials = new Map<string, THREE.MeshPhysicalMaterial>();
  /**
   * E7b: a worn material that varies per part has a copy for each variant its parts fall in (`material|variant`), with
   * that variant's bake, as the engine's scene has (io/rsb.ts); variant 0 is the shared material.
   */
  private readonly wornMaterials = new Map<string, { id: string; variant: number; m: THREE.MeshPhysicalMaterial }>();
  private readonly fallbackMaterial = new THREE.MeshPhysicalMaterial({ color: 0xb3b3b3, roughness: 0.5 });
  /** Q1: the section view: the cutting plane every material of the model carries, and the caps of the cut solids. */
  private readonly section = new SectionPreview();
  /** E6: a copy of a wood material per part that shows its knots (they lie where that part's box puts them). */
  private readonly knotMaterials = new Map<string, THREE.MeshPhysicalMaterial>();
  /** M3e: the materials the last sync baked (a fabric of the family goes in and out of it with its parts' size). */
  private bakedMaterials = new Set<string>();
  /** The program key each of them was last compiled with (its textures' and its knots'). */
  private readonly knotPrograms = new Map<string, string>();
  /** M2a: the image maps and labels of the materials (render/texture-preview.ts). */
  private textures: TexturePreview = new TexturePreview(() => (this.needsRender = true));
  /** M3a: the materials made of nodes, baked into maps by the graph workers (render/graph-preview.ts). */
  private readonly graphs = new GraphBakes(
    () => this.textures,
    // M3e: a bake changes its material; the copies with a part's knots on top are made of it again.
    () => {
      this.needsRender = true;
      if (this.state) this.assignMaterials(this.state);
    },
    // The canvas says how many bakes are under way (the browser checks wait for 0).
    (n) => this.renderer?.domElement && (this.renderer.domElement.dataset.graphBakes = String(n)),
  );
  private readonly floor: THREE.Mesh<THREE.PlaneGeometry, THREE.ShadowMaterial>;
  private readonly shadowLight = new THREE.DirectionalLight(0xffffff, 0);
  /** E5b-2: the studio floor's reflection of the product (render/floor-mirror.ts), and the floor it is for (null: the floor does not reflect). */
  private readonly mirror = new FloorMirror();
  private mirrorSpec: { y: number; node: NodeId; piece: 'FLOOR' | 'BACKDROP'; roughness: number } | null = null;
  private envKey = '';
  private envTexture: THREE.Texture | null = null;
  private envMap: THREE.Texture | null = null;
  /** E7c: the brush's paint over the parts. */
  /** E7c: the brush's ring on the surface under the pointer. */
  private readonly brushCursor = new BrushCursor();
  private readonly paintOverlays = new PaintOverlays((m) => void this.section.sided(this.section.clip(m)), () => (this.needsRender = true));
  /** The background image (BACKPLATE) for the viewport, and the canvas of its pixels, by image id. */
  private plateKey = '';
  private plateTexture: THREE.CanvasTexture | null = null;
  private plateSource: { id: string; canvas: HTMLCanvasElement } | null = null;
  private readonly disc = softDisc();
  private faceOverlay: THREE.Mesh | null = null;
  /** The faces a dragged material would reach (a lighter tint over the same depth rules as the selected faces). */
  private dropOverlay: THREE.Mesh | null = null;
  private hover: readonly NodeId[] = [];
  private width = 1;
  private height = 1;
  private dpr = 1;
  private needsRender = true;
  private interacting = false;
  private poseActive = false;
  /** Node poses are applied (the playhead's, or at 0 only those of recorded simulations: `held`). */
  private nodesPosed = false;
  private held: ReadonlySet<NodeId> | null = null;
  /** N1: the parts and materials the playhead fades and tints. */
  private readonly fades = new FadePreview();
  private lastFrameMs = 0;
  private device = 'WebGL';
  private readonly frameListeners = new Set<() => void>();
  private viewListener: ((v: ViewChange) => void) | null = null;
  private gestureListener: ((phase: GesturePhase, v: ViewChange | null) => void) | null = null;
  /** Full mode: the path tracer paints the image under this canvas; only overlays are drawn here. */
  private overlayOnly = false;
  /** Full mode: the canvas is clear and nothing on it needs drawing. */
  private overlayClear = false;
  private readonly depthOnly = new THREE.MeshBasicMaterial({ colorWrite: false });
  private maskTarget: THREE.WebGLRenderTarget | null = null;
  /** The camera's effect filters (O3a), drawn as an approximation in image space. */
  private readonly filterPass = new LensFilterPass();
  /** O2: the engine's numbers of the active camera's traced lens (`setLensInfo`). */
  private lensInfo: { cameraId: string; info: EngineLensInfo } | null = null;
  /** O2: the map of the view's traced lens for the outline and the overlays (render/lens-profile.ts), set each frame. */
  private readonly profileSet = new ProfileUniformSet();
  private readonly maskSelected = new THREE.MeshBasicMaterial({ toneMapped: false });
  private readonly maskHover = new THREE.MeshBasicMaterial({ toneMapped: false, blending: THREE.AdditiveBlending, transparent: true });
  private readonly outlineMaterial = new THREE.ShaderMaterial({
    vertexShader: OUTLINE_VERT,
    fragmentShader: OUTLINE_FRAG,
    uniforms: { mask: { value: null }, texel: { value: new THREE.Vector2() }, ink: { value: new THREE.Vector3(1, 1, 1) }, hoverAlpha: { value: 0.55 }, ...this.profileSet.uniforms },
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  private readonly quadScene = new THREE.Scene();
  private readonly quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  /**
   * E11, Settings ▸ Render engine ▸ Fast mode: the multisampling the scene is drawn with (0 none, 2, 4, 8). When it is
   * the canvas's own (`canvasSamples`) the scene is drawn on the canvas as always; otherwise into `aaTarget`, a target
   * with that many samples (capped by the device) that three.js treats as the screen (tone curve and sRGB written in,
   * like the canvas), copied as it is to the canvas before the overlays.
   */
  private msaaWanted = 4;
  private canvasSamples = 0;
  private aaTarget: ScreenTarget | null = null;
  private readonly copyScene = new THREE.Scene();
  private readonly copyMaterial = new THREE.RawShaderMaterial({
    vertexShader: COPY_VERT,
    fragmentShader: COPY_FRAG,
    uniforms: { image: { value: null } },
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  });
  /** O2: the overlays of a view through a traced lens are drawn here first, then through the profile (`throughProfile`). */
  private warpTarget: ScreenTarget | null = null;
  private readonly warpScene = new THREE.Scene();
  private readonly warpMaterial = new THREE.RawShaderMaterial({
    vertexShader: COPY_VERT,
    fragmentShader: WARP_FRAG,
    uniforms: { image: { value: null }, ...this.profileSet.uniforms },
    depthTest: false,
    depthWrite: false,
    transparent: true,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  });
  private readonly raycaster = new THREE.Raycaster();
  /** K3: the camera the perspective projection was last placed for, and the frame it frames (`applyPerspective`). */
  private projected: { cam: CameraState; frame: ProjectionFrame } | null = null;
  /** K3: the six cube faces of a panorama and the pass through its projection. */
  private readonly panorama = new PanoramaPass();
  /** K3: the automatic exposure's last reading of the engine's image (main.ts: `setExposureMeter`). */
  private exposureMeter: () => number | null = () => null;
  /** K3: the materials of the parts hidden to the camera, one per side: nothing drawn, the shadows cast. */
  private readonly hiddenMaterials = new Map<THREE.Side, THREE.MeshBasicMaterial>();
  /** The gizmo of the move tool, drawn over everything after the outline. */
  private readonly overlayScene = new THREE.Scene();
  private readonly overlayRoot = new THREE.Group();
  private readonly gizmo = new Gizmo();
  private gizmoSpec: GizmoSpec | null = null;
  private gizmoDragging: GizmoDrag | null = null;
  /** The glyphs of lights and cameras (L4), drawn in the overlay with the gizmo, and what is looked through. */
  private glyphSpec: GlyphSpec = { all: false, selected: null, lookThrough: null };
  private glyphs: Glyph[] = [];
  // The glyphs that are not selected are dashed, as a drawing's construction lines: never an edge of the product.
  private readonly glyphLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineDashedMaterial({ transparent: true, opacity: 0.55, depthTest: false, depthWrite: false, toneMapped: false, dashSize: 4, gapSize: 3 }));
  private readonly glyphSelected = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ transparent: true, opacity: 1, depthTest: false, depthWrite: false, toneMapped: false }));
  private readonly glyphDots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ size: 5, sizeAttenuation: false, transparent: true, opacity: 0.85, depthTest: false, depthWrite: false, toneMapped: false }));
  /** N6: the track of the animation selected in the timeline (overlay lines and dots, model space) and its target, outlined. */
  private motionHighlight: readonly NodeId[] = [];
  private readonly motionLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ transparent: true, opacity: 0.9, depthTest: false, depthWrite: false, toneMapped: false }));
  private readonly motionDots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ size: 7, sizeAttenuation: false, transparent: true, opacity: 1, depthTest: false, depthWrite: false, toneMapped: false }));
  /** O4: the plane of sharp focus of a tilted lens: a translucent square, its outline and grid, its points. */
  private readonly focusFill = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthTest: false, depthWrite: false, toneMapped: false }));
  private readonly focusLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ transparent: true, opacity: 0.55, depthTest: false, depthWrite: false, toneMapped: false }));
  private readonly focusDots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ size: 7, sizeAttenuation: false, transparent: true, opacity: 1, depthTest: false, depthWrite: false, toneMapped: false }));
  /** Settings ▸ Preferences: how the mouse moves the camera, and the floor grid. */
  private tool: PreviewTool = 'select';
  private nav: NavigationPrefs = { mouse: 'LEFT', invertZoom: false, orbitSpeed: 1, zoomSpeed: 1 };
  private gridOn = false;
  private grid: THREE.GridHelper | null = null;
  private gridCell = 0;
  /**
   * S4a: the ambient effects. `particleEngine` is rt.wasm on the page's thread (`rt_particles_eval`): undefined while
   * it loads, null when there is none (then only the region boxes are drawn and the meter says so).
   */
  private particleEngine: RtParticleExports | null | undefined = undefined;
  private readonly effectsRoot = new THREE.Group();
  /** Per effect id: the payload last evaluated and its particles (a drag of an unrelated knob evaluates nothing). */
  private readonly particleCache = new Map<string, { key: string; data: Float32Array | null; shapes?: Uint32Array | null }>();
  private selectedEffect: string | null = null;
  private particleStats: { shown: number; total: number; boxesOnly: boolean } | null = null;
  /** S5: which volumes are on (the meter says what Fast does with them). */
  private volumeStats: { haze: boolean; fog: boolean; shafts: boolean } | null = null;
  /** S6: the baked smoke drawn as soft points (the meter says it is an approximation). */
  private smokeStats: { shown: number; frame: number; frames: number } | null = null;
  /** S8: the strands drawn as lines (the meter says it is an approximation), one object for each part that grows them. */
  private strandLines: THREE.LineSegments[] = [];
  private strandStats: { shown: number; segments: number } | null = null;
  private smokeSprite: THREE.Texture | null = null;

  constructor() {
    this.modelRoot.matrixAutoUpdate = false;
    this.modelRoot.matrix.copy(BASIS);
    this.scene.add(this.modelRoot, this.lightRoot);
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.5 }));
    this.floor.receiveShadow = true;
    this.floor.renderOrder = -1;
    this.modelRoot.add(this.floor);
    this.modelRoot.add(this.effectsRoot);
    this.shadowLight.castShadow = true;
    this.shadowLight.shadow.mapSize.set(2048, 2048);
    this.shadowLight.shadow.radius = 8;
    this.shadowLight.shadow.bias = -0.0005;
    this.scene.add(this.shadowLight, this.shadowLight.target);
    this.scene.add(this.mirror.sheet);
    this.maskSelected.color.setRGB(1, 0, 0);
    this.maskHover.color.setRGB(0, 1, 0);
    // Q1: what draws the model for the outline and for depth is cut like the model (both sides while it cuts, so the
    // cap shows in the mask), and so is what a box selection reads.
    for (const m of [this.fallbackMaterial, this.idBlack, this.idColours]) this.section.clip(m);
    for (const m of [this.maskSelected, this.maskHover, this.depthOnly]) this.section.clipTwoSided(m);
    this.quadScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.outlineMaterial));
    this.copyScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.copyMaterial));
    this.warpScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.warpMaterial));
    this.overlayRoot.matrixAutoUpdate = false;
    this.overlayRoot.matrix.copy(BASIS);
    for (const g of [this.glyphLines, this.glyphSelected, this.glyphDots, this.motionLines, this.motionDots, this.focusFill, this.focusLines, this.focusDots]) {
      g.frustumCulled = false;
      g.renderOrder = -1;
      g.visible = false;
    }
    this.focusFill.renderOrder = -2;
    this.overlayRoot.add(this.focusFill, this.focusLines, this.focusDots, this.glyphLines, this.glyphSelected, this.glyphDots, this.motionLines, this.motionDots, this.gizmo.root, this.brushCursor.group);
    this.overlayScene.add(this.overlayRoot);
  }

  mount(canvas: HTMLCanvasElement): void {
    RectAreaLightUniformsLib.init();
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Q1: the materials of the model carry the section's plane (and nothing else does).
    this.renderer.localClippingEnabled = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.textures.dispose();
    // Every texture as sharp at a grazing angle as the device allows.
    this.textures = new TexturePreview(() => (this.needsRender = true), this.renderer.capabilities.getMaxAnisotropy());
    this.device = this.detectDevice();
    // The samples of the canvas itself (antialias: the browser's choice, usually 4).
    const gl = this.renderer.getContext();
    this.canvasSamples = Number(gl.getParameter(gl.SAMPLES)) || 0;
    // "Alt + left button orbits": the left button's action is decided as it goes down, before the controls see it.
    canvas.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button === 0 && this.nav.mouse === 'ALT_LEFT') this.applyButtons(e.altKey);
      },
      { capture: true },
    );
    this.controls = new OrbitControls(this.persp, canvas);
    this.controls.enableDamping = false;
    this.applyNavigation();
    this.controls.addEventListener('start', () => {
      this.interacting = true;
      this.gestureListener?.('start', null);
    });
    this.controls.addEventListener('change', () => {
      this.needsRender = true;
      if (this.interacting && this.gestureListener) this.gestureListener('move', this.currentView());
    });
    this.controls.addEventListener('end', () => {
      this.interacting = false;
      this.emitView();
      this.gestureListener?.('end', null);
    });
  }

  private detectDevice(): string {
    const gl = this.renderer.getContext();
    let name = gl instanceof WebGL2RenderingContext ? 'WebGL 2' : 'WebGL';
    try {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const r = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
      if (r) {
        // "ANGLE (Vendor, Renderer (details), Backend)": keep the renderer's short name.
        let short = r;
        if (/swiftshader/i.test(r)) short = 'SwiftShader';
        else {
          const inner = r.replace(/^ANGLE \(/, '').replace(/\)$/, '');
          short = (inner.split(', ')[1] ?? inner).replace(/\s*\(.*$/, '').replace(/Direct3D.*$/, '').trim();
        }
        name += ` · ${short.slice(0, 40)}`;
      }
    } catch {
      // The renderer name is optional.
    }
    return name;
  }

  /** main.ts turns camera gestures into store actions. */
  onViewChange(fn: (v: ViewChange) => void): void {
    this.viewListener = fn;
  }

  /** The live view while a gesture lasts (the store hears of it only at the end): the path tracer follows it. */
  onGesture(fn: (phase: GesturePhase, v: ViewChange | null) => void): void {
    this.gestureListener = fn;
  }

  /** E11: the multisampling Fast mode draws the scene with (0: none); the device caps it (`msaa()` says at what). */
  setMsaa(samples: number): void {
    const n = Math.max(0, Math.round(samples));
    if (n === this.msaaWanted) return;
    this.msaaWanted = n;
    this.needsRender = true;
  }

  /** E11: what the device can do (its maximum, 0 without multisampling) and the samples Fast mode draws with now. */
  msaa(): { max: number; samples: number } | null {
    if (!this.renderer) return null;
    const max = this.renderer.capabilities.maxSamples;
    return { max, samples: this.msaaPath() ?? this.canvasSamples };
  }

  /** The samples of the target the scene goes into, or null when it goes on the canvas (the canvas's own samples). */
  private msaaPath(): number | null {
    const n = Math.min(this.msaaWanted, this.renderer.capabilities.maxSamples);
    return n === this.canvasSamples ? null : n;
  }

  /**
   * The scene of Fast mode from `cam`, with the multisampling asked for (see `msaaWanted`), or through the effect
   * filters of camera `c` when it has any (O3a, `drawFiltered`).
   */
  private drawScene(cam: THREE.Camera, c: CameraState): void {
    // K3: a panorama is drawn from six cube faces.
    const pano = this.panoramaOf();
    if (pano) {
      this.aaTarget?.dispose();
      this.aaTarget = null;
      this.drawPanorama(pano, this.width, this.height, true);
      return;
    }
    if (this.drawFiltered(cam, c, this.finishDraw(c, true))) return;
    const samples = this.msaaPath();
    if (samples === null) {
      this.aaTarget?.dispose();
      this.aaTarget = null;
      this.renderer.render(this.scene, cam);
      return;
    }
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    if (!this.aaTarget || this.aaTarget.width !== size.x || this.aaTarget.height !== size.y || this.aaTarget.samples !== samples) {
      this.aaTarget?.dispose();
      this.aaTarget = new ScreenTarget(size.x, size.y, samples);
    }
    this.renderer.setRenderTarget(this.aaTarget);
    this.renderer.render(this.scene, cam);
    this.renderer.setRenderTarget(null);
    this.copyMaterial.uniforms.image.value = this.aaTarget.texture;
    this.renderer.render(this.copyScene, this.quadCamera);
  }

  /** Full mode: draw only the overlays (outline, selected faces, gizmo) over a transparent canvas. */
  setOverlayOnly(on: boolean): void {
    if (on === this.overlayOnly) return;
    this.overlayOnly = on;
    this.overlayClear = false;
    this.needsRender = true;
  }

  onFrame(fn: () => void): () => void {
    this.frameListeners.add(fn);
    return () => this.frameListeners.delete(fn);
  }

  setTool(tool: PreviewTool): void {
    this.tool = tool;
    this.applyButtons(false);
  }

  /** Settings ▸ Preferences ▸ Viewport and navigation: mouse scheme, zoom direction, speeds. */
  setNavigation(nav: NavigationPrefs): void {
    this.nav = { ...nav };
    this.applyNavigation();
  }

  private applyNavigation(): void {
    if (!this.controls) return;
    // The factory speeds (0.8 for zoom) times the setting; a negative zoom speed inverts the wheel and the drag.
    this.controls.zoomSpeed = 0.8 * this.nav.zoomSpeed * (this.nav.invertZoom ? -1 : 1);
    this.controls.rotateSpeed = this.nav.orbitSpeed;
    this.applyButtons(false);
  }

  /**
   * The buttons' actions for the tool and the mouse scheme. The Pan and Zoom tools take the left button; the
   * Orbit tool always orbits with it; otherwise the scheme decides which button orbits (the move tool orbits
   * where no handle is under the pointer: the interface takes those). The right button pans, the wheel zooms.
   */
  private applyButtons(alt: boolean): void {
    if (!this.controls) return;
    const NONE = -1 as unknown as THREE.MOUSE;
    const scheme = this.nav.mouse;
    let left: THREE.MOUSE = THREE.MOUSE.ROTATE;
    let middle: THREE.MOUSE = THREE.MOUSE.DOLLY;
    if (this.tool === 'pan') left = THREE.MOUSE.PAN;
    else if (this.tool === 'zoom') left = THREE.MOUSE.DOLLY;
    else if (this.tool !== 'orbit') {
      if (scheme === 'ALT_LEFT') left = alt ? THREE.MOUSE.ROTATE : NONE;
      else if (scheme === 'MIDDLE') {
        left = NONE;
        middle = THREE.MOUSE.ROTATE;
      }
    } else if (scheme === 'MIDDLE') middle = THREE.MOUSE.ROTATE;
    this.controls.mouseButtons = { LEFT: left, MIDDLE: middle, RIGHT: THREE.MOUSE.PAN };
  }

  /** Settings ▸ Preferences: the floor grid (Fast mode only, never in a render) and the gizmo's size. */
  setDisplay(display: DisplayPrefs): void {
    this.gridOn = display.floorGrid;
    this.gizmo.setScale(display.gizmoScale);
    this.sizeGizmo();
    if (this.state) this.syncGrid(this.state);
    this.needsRender = true;
  }

  /** A grid on the floor plane with cells of a round size near a tenth of the part. */
  private syncGrid(state: ProjectState): void {
    const size = state.scene.partSizeMm || 200;
    const cell = 10 ** Math.round(Math.log10(size / 10));
    if (this.grid && cell !== this.gridCell) {
      this.modelRoot.remove(this.grid);
      this.grid.geometry.dispose();
      (this.grid.material as THREE.Material).dispose();
      this.grid = null;
    }
    if (!this.grid && this.gridOn) {
      const n = 40;
      const g = new THREE.GridHelper(cell * n, n, 0x8a8a8a, 0x5c5c5c);
      const m = g.material as THREE.LineBasicMaterial;
      m.transparent = true;
      m.opacity = 0.45;
      m.depthWrite = false;
      // GridHelper lies on its XZ plane; the model is Z-up, so the floor is XY.
      g.rotation.x = Math.PI / 2;
      g.renderOrder = -1;
      this.grid = g;
      this.gridCell = cell;
      this.modelRoot.add(g);
    }
    if (this.grid) this.grid.visible = this.gridOn && state.scene.roots.length > 0;
  }

  /** Ink of the outline (the theme's --ink-0), linear 0..1. */
  setInk(rgb: readonly number[]): void {
    this.outlineMaterial.uniforms.ink.value.set(rgb[0], rgb[1], rgb[2]);
    this.gizmo.setInk(rgb);
    for (const g of [this.glyphLines, this.glyphSelected, this.glyphDots, this.motionLines, this.motionDots, this.focusFill, this.focusLines, this.focusDots]) g.material.color.setRGB(rgb[0], rgb[1], rgb[2], THREE.LinearSRGBColorSpace);
    this.needsRender = true;
  }

  setHover(ids: readonly NodeId[]): void {
    if (ids.length === this.hover.length && ids.every((x, i) => x === this.hover[i])) return;
    this.hover = [...ids];
    this.updateLayers();
  }

  private get camera(): THREE.PerspectiveCamera | THREE.OrthographicCamera {
    const s = this.state;
    return s && this.viewCamera(s)?.projection === 'ORTHOGRAPHIC' ? this.ortho : this.persp;
  }

  /** The camera the viewport looks through: a light's or a saved camera's view (Look through, L4), or the active one. */
  private viewCamera(state: ProjectState): CameraState {
    const lt = this.glyphSpec.lookThrough;
    return (lt ? lookThroughCamera(state, lt) : null) ?? activeCamera(state);
  }

  // ------------------------------------------------------------------ sync

  sync(project: ProjectState, previous: ProjectState | null): void {
    // E7c: the paint on the parts is drawn as overlays lying on them (render/paint-overlay.ts), not laid over their materials as
    // nodes (core/paint-graph.ts, which Full, the renders and the GPU read): a stroke must show in the frame it is made, and a
    // material graph is a bake of seconds.
    const state = project;
    const prev = previous;
    this.state = state;
    const full = prev === null;
    const nodesChanged = full || state.scene.nodes !== prev.scene.nodes || state.scene.roots !== prev.scene.roots;
    const matsChanged = full || state.materials !== prev.materials || state.scene.partSizeMm !== prev.scene.partSizeMm;
    // At 0 a recorded simulation still holds its nodes (S2): the frame of its clip, as a still render shows it.
    const pose = playheadPose(state);
    // N1: what the playhead fades and tints (the materials as the clips leave them, see-through copies for the parts).
    const fadesChanged = this.fades.update(state, pose);
    if (matsChanged) this.syncMaterials(state, prev);
    if (matsChanged || fadesChanged) this.fades.applyMaterials(state, this.materials, pose, (m, inst, posed) => this.resetMaterial(m, inst, posed, state), (id) => [...this.wornMaterials.values()].filter((w) => w.id === id).map((w) => w.m));
    if (nodesChanged) this.syncNodes(state, prev);
    if (nodesChanged || matsChanged || fadesChanged) this.assignMaterials(state);
    // S1: the scattered copies, after the materials they share.
    if (nodesChanged || matsChanged || fadesChanged || this.scattered.length > 0) this.syncScatter(state, prev);
    // S8: the strands, as lines.
    if (nodesChanged || this.strandLines.length > 0) this.syncStrands(state);
    // E5b-2: a glossy or mirror floor of a set reflects the product in Fast too.
    if (full || nodesChanged || matsChanged) this.syncMirror(state);
    const anim = state.animation;
    // A reversed clip holds its end state from the first frame (an explode that assembles starts apart).
    const posed = poseActive(state);
    const poseToggled = posed !== this.poseActive;
    const poseChanged = poseToggled || (posed && (full || anim !== prev.animation));
    if (pose || this.nodesPosed) this.applyNodePose(state, pose);
    this.nodesPosed = pose !== null;
    // S3c: the weather of the frame the playhead shows: the parts that carry it draw a copy of their geometry and their
    // materials that reads it.
    const weatherChanged = this.weather.update(state, pose, this.objects, (id) => {
      const n = state.scene.nodes[id];
      return n ? this.geometryFor(n) : null;
    });
    if (weatherChanged || nodesChanged) this.applyWeatherGeometry(state);
    if (weatherChanged) this.assignMaterials(state);
    // S9: the cloth parts the pose shows a recorded frame of draw that frame's sheet.
    if (pose?.cloth || this.clothGeometries.size > 0) this.applyClothPose(state, pose);
    // S7: a recorded liquid draws the surface of the frame the playhead shows.
    this.applyLiquidGeometry(state, pose);
    this.held = !posed && pose ? new Set(Object.keys(pose.nodes)) : null;
    this.poseActive = posed;
    // E7c: the painted layers, over the geometry the part now draws.
    this.paintOverlays.sync(state, this.objects, nodesChanged || weatherChanged);
    // Q1: the section plane where the playhead has put it, and the caps of what it cuts (made again when the parts or
    // the materials changed, or the section went on or off).
    const wasCutting = this.section.active;
    const wasCapping = this.section.capping;
    const cut = resolveSection(state.section, pose?.sectionOffsetMm ?? 0);
    const planeMoved = this.section.setPlane(cut ? { normal: toThree(cut.normal), distance: cut.distance, cap: cut.cap } : null);
    if (this.section.active !== wasCutting) {
      // Both sides of every material while it cuts (an open mesh shows its inside), the front otherwise.
      for (const m of [this.fallbackMaterial, ...this.allMaterials(), ...this.knotMaterials.values(), ...this.paintOverlays.materials()]) this.section.sided(m);
      // The studio's pieces take the material that carries no plane while it cuts, their own again after.
      this.assignMaterials(state);
    }
    if (full || nodesChanged || matsChanged || this.section.capping !== wasCapping) this.section.syncCaps(state, this.objects);
    // Lights and environment follow the playhead only when a clip moves them.
    // N1: a sun arc moves the rig's sun light.
    const poseLights = poseToggled || (poseChanged && anim.clips.some((c) => c.target.kind === 'LIGHT' || c.move === 'SUN_ARC'));
    const poseEnv = poseToggled || (poseChanged && anim.clips.some((c) => c.target.kind === 'SCENE'));
    if (full || nodesChanged || poseLights || state.studio !== prev.studio || state.scene.partSizeMm !== prev.scene.partSizeMm) this.syncLights(state, pose);
    // The sky follows the sun light; the background image the frame (output size).
    const skyFollows = state.environment.kind === 'SKY' && !full && (state.studio !== prev.studio || poseLights);
    // The frame is the image of the camera on screen (U13): its ratio moves the background image and the gradient.
    const plateFollows = (state.environment.background === 'BACKPLATE' || state.environment.background === 'GRADIENT') && !full && aspectRatio(this.viewCamera(state)) !== aspectRatio(this.viewCamera(prev));
    if (full || state.environment !== prev.environment || poseEnv || skyFollows || plateFollows) this.syncEnvironment(state, pose);
    if (full || state.image !== prev.image) this.syncImage(state);
    if (full || nodesChanged || state.studio !== prev.studio || state.environment !== prev.environment) this.syncFloor(state);
    if (full || nodesChanged || state.scene.partSizeMm !== prev.scene.partSizeMm) this.syncGrid(state);
    if (full || nodesChanged || state.effects !== prev.effects || state.scene.partSizeMm !== prev.scene.partSizeMm || state.materials !== prev.materials || (state.animation.playhead !== prev.animation.playhead && state.effects.some((e) => e.smoke?.cache))) this.syncEffects(state);
    // Looking through a light (L4), the view follows it wherever it is moved from (the inspector, undo).
    const throughLight = this.glyphSpec.lookThrough?.kind === 'LIGHT' && state.studio !== prev?.studio;
    if (full || state.camera !== prev.camera || state.render.width !== prev.render.width || state.render.height !== prev.render.height || poseChanged || nodesChanged || throughLight) {
      if (!this.interacting) this.syncCamera(state, pose);
    }
    if (full || nodesChanged || state.selection !== prev.selection) {
      this.updateLayers();
      this.syncFaceOverlay(state);
    }
    // The parts may have been rebuilt: the tint of a drag in progress would hang from one that is gone.
    if (nodesChanged) this.dropOverlay = PreviewEngine.dropTint(this.dropOverlay);
    // The interface may hand the gizmo new ids before this sync: place it again with the state that has them. A
    // light's or a camera's gizmo follows the light (and the product it is placed around) and the camera.
    const objectsMoved = full || nodesChanged || state.studio !== prev.studio || state.camera !== prev.camera || state.scene.partSizeMm !== prev.scene.partSizeMm || state.render.width !== prev.render.width || state.render.height !== prev.render.height;
    if (this.gizmoSpec && (full || nodesChanged || planeMoved || state.selection !== prev.selection || (this.gizmoSpec.object && objectsMoved))) this.placeGizmo();
    if (objectsMoved || poseChanged || state.selection !== prev.selection) this.syncGlyphs();
    this.needsRender = true;
  }

  /**
   * S1: each scatter of the scene (a part with a Scatter section and a source part) as one `InstancedMesh`: the source's
   * geometry and materials once, a matrix for each copy (core/scatter.ts `poseRows`, the same numbers the engine reads), so a
   * hundred thousand copies cost one draw call. Not pickable: a click goes through to what is under them.
   */
  private syncScatter(state: ProjectState, prev: ProjectState | null): void {
    const t0 = performance.now();
    const scatters = visibleScatters(state);
    const same = prev !== null && this.scattered.length === scatters.length && this.scattered.every((m, i) => m.userData.scatter === scatters[i]);
    if (same) {
      // The copies are the same; the source's materials may have been replaced (a material change, a fade).
      this.scattered.forEach((m, i) => {
        const src = this.objects.get(scatters[i].source);
        if (src instanceof THREE.Mesh) m.material = src.material;
      });
      return;
    }
    for (const m of this.scattered) {
      m.removeFromParent();
      m.dispose();
    }
    this.scattered = [];
    let copies = 0;
    for (const r of scatters) {
      const src = this.objects.get(r.source);
      if (!(src instanceof THREE.Mesh) || !src.geometry) continue;
      const im = new THREE.InstancedMesh(src.geometry, src.material, r.poses.length);
      const m = new THREE.Matrix4();
      r.poses.forEach((p, i) => {
        const a = poseRows(p);
        m.set(a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7], a[8], a[9], a[10], a[11], 0, 0, 0, 1);
        im.setMatrixAt(i, m);
      });
      im.instanceMatrix.needsUpdate = true;
      im.castShadow = true;
      im.receiveShadow = src.receiveShadow;
      im.frustumCulled = false;
      im.userData.scatter = r;
      // A click on a copy is a click on what is behind it.
      im.raycast = () => undefined;
      this.modelRoot.add(im);
      this.scattered.push(im);
      copies += r.poses.length;
    }
    this.scatterStats = { copies, ms: performance.now() - t0 };
  }

  /**
   * S8: the strands of the parts as lines, one polyline through the control points of each: the same numbers the engine reads
   * (core/strands.ts), drawn flat in the fibre's colour. An approximation (no fibre highlights, no shadows, as thin as a pixel),
   * which the meter says (`status.strandsApprox`). Not pickable.
   */
  private syncStrands(state: ProjectState): void {
    const results = visibleStrands(state);
    const same = this.strandLines.length === results.length && this.strandLines.every((l, i) => l.userData.strands === results[i]);
    if (same) return;
    for (const l of this.strandLines) {
      l.removeFromParent();
      l.geometry.dispose();
      (l.material as THREE.Material).dispose();
    }
    this.strandLines = [];
    let strands = 0;
    let segments = 0;
    for (const r of results) {
      const lines = strandLineGeometry(r);
      const color = new THREE.Color(r.fibre.color[0], r.fibre.color[1], r.fibre.color[2]);
      // A dark fibre on a dark ground is invisible as a line: lift it to where a line reads.
      const lum = 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
      if (lum < 0.08) color.multiplyScalar(0.08 / Math.max(lum, 0.005));
      const obj = new THREE.LineSegments(lines, new THREE.LineBasicMaterial({ color }));
      obj.frustumCulled = false;
      obj.userData.strands = r;
      obj.raycast = () => undefined;
      this.modelRoot.add(obj);
      this.strandLines.push(obj);
      strands += r.counts.length;
      segments += r.segments;
    }
    this.strandStats = strands > 0 ? { shown: strands, segments } : null;
    this.needsRender = true;
  }

  /** S1: the copies the Fast view draws and the time it took to lay them out. */
  scatterMeter(): { copies: number; ms: number } {
    return { ...this.scatterStats };
  }

  /** M3a: the workers that bake material graphs (main.ts gives them; without them a graph shows its means). */
  setGraphWorkers(w: GraphWorkers | null): void {
    const had = this.graphs.hasWorkers();
    this.graphs.setWorkers(w);
    // M3d: a family's wood is baked only with workers: given (or taken) after the first sync, its materials again.
    if (had !== this.graphs.hasWorkers() && this.state) {
      this.syncMaterials(this.state, null);
      this.assignMaterials(this.state);
      this.needsRender = true;
    }
  }

  /**
   * The graph the Fast preview bakes a material through, or null for one drawn from its parameters: its own graph in
   * Nodes mode; M3d: for a wood of the family in Simple mode, the graph Simple → Nodes makes of it, so that it shows
   * its rings, pores and knots as the Wood node does (by the same bake). Without graph workers the family's wood keeps
   * its own drawing (its mean colour and its knots, E6), which is better than the means a bake would show. M3e: the
   * knots are not in the bake but on top (`partKnotsOf`), and a fabric of the family is baked too where its threads
   * span 2.5 texels of the bake or more.
   */
  private bakeGraph(inst: MaterialInstance | undefined, state: ProjectState): MaterialGraph | null {
    if (!inst) return null;
    // E7: a worn material is baked through its wear's graph (core/wear-graph.ts): what the bake can hold of it (the
    // noises: patina, scratches, smudges, roughness, dents; not the edges nor the dirt, which need the part's curvature,
    // nor the dust, which needs its tops: the maps are a slice through its front). Without graph workers it keeps its own
    // drawing.
    const worn = this.graphs.hasWorkers() ? wearGraph(inst) : null;
    if (worn) return worn;
    // M3e: a fabric of the family too, when its threads read in the bake (core/material-preview.ts fastFamilyGraph).
    return inst.graph ?? (this.graphs.hasWorkers() ? fastFamilyGraph(state, inst) : null);
  }

  /**
   * Bakes `inst` through `graph` into `m`. M3e: a fabric of the family keeps its fuzz on top (three.js's sheen, as
   * Simple mode draws it): the bake gives a Simple material without one.
   */
  private applyBake(m: THREE.MeshPhysicalMaterial, inst: MaterialInstance, graph: MaterialGraph, state: ProjectState, variant = 0): void {
    const fuzz = !inst.graph && inst.family === 'FABRIC' ? (x: THREE.MeshPhysicalMaterial) => applyFuzz(x, inst.params) : undefined;
    if (variant === 0) this.graphs.apply(m, { ...inst, graph }, state, fuzz);
    // E7b: many variants of one material share the texels of four.
    else this.graphs.apply(m, { ...inst, graph }, state, fuzz, `${inst.id}|${variant}`, wornVariants(state, inst).length > 4 ? BAKE_SIZE / 2 : BAKE_SIZE);
  }

  /** The materials the parts draw with before what is laid on top: the shared ones and the copies of the worn. */
  private allMaterials(): THREE.MeshPhysicalMaterial[] {
    return [...this.materials.values(), ...[...this.wornMaterials.values()].map((w) => w.m)];
  }

  /**
   * E7b: what part `part` draws material `id` with: the shared one, or for a worn material that varies per part the copy
   * of the part's variant, baked when a part first asks for it. Without graph workers no wear is drawn, and none varies.
   */
  private materialOf(state: ProjectState, part: NodeId, id: string, used: Set<string>): THREE.MeshPhysicalMaterial {
    const shared = this.materials.get(id);
    const inst = state.materials[id];
    if (!shared || !inst) return this.fallbackMaterial;
    const variant = this.graphs.hasWorkers() && wearGraph(inst) ? wearVariant(inst, part) : 0;
    if (variant === 0) return shared;
    const key = `${id}|${variant}`;
    used.add(key);
    const hit = this.wornMaterials.get(key);
    if (hit) return hit.m;
    const m = this.section.sided(this.section.clip(makeMaterial(null, state.scene.partSizeMm)));
    this.applyBake(m, inst, wearGraph(inst, variant)!, state, variant);
    // As a clip of the playhead leaves the shared one.
    if (shared.opacity < m.opacity) {
      m.opacity = shared.opacity;
      m.transparent = shared.transparent;
    }
    this.wornMaterials.set(key, { id, variant, m });
    return m;
  }

  /**
   * M3e: the knots part `node` shows on top of material `material` (E6's layer, render/knots.ts), where the engine
   * puts them: a family's wood drawn from its parameters, its own (`knotSpecOf`); one the preview bakes (a family's
   * wood or a Wood node), the knots of the wood its colour comes from (`graphKnotSpec`), which the bake leaves out.
   */
  private partKnotsOf(state: ProjectState, node: NodeId, material: string): PartKnots | null {
    const inst = state.materials[material];
    const graph = this.bakeGraph(inst, state);
    const spec = graph ? graphKnotSpec(graph) : knotSpecOf(inst);
    return spec ? partKnots(state, node, material, spec) : null;
  }

  private syncMaterials(state: ProjectState, prev: ProjectState | null): void {
    const baked = new Set<string>();
    for (const [id, inst] of Object.entries(state.materials)) {
      const m = this.materials.get(id);
      const graph = this.bakeGraph(inst, state);
      if (graph) baked.add(id);
      // A graph's maps are made for the parts that carry it: their meshes count too.
      const graphParts = !!graph && !!prev && prev.scene.nodes !== state.scene.nodes;
      // M3e: a fabric of the family is baked or not by its parts' size: set again when that changes.
      const flipped = this.bakedMaterials.has(id) !== !!graph;
      if (!m) {
        const made = this.section.sided(this.section.clip(makeMaterial(graph ? null : inst, state.scene.partSizeMm)));
        if (graph) this.applyBake(made, inst, graph, state);
        else this.textures.apply(made, inst);
        this.materials.set(id, made);
      } else if (!prev || prev.materials[id] !== inst || prev.scene.partSizeMm !== state.scene.partSizeMm || graphParts || flipped) {
        if (graph) this.applyBake(m, inst, graph, state);
        else {
          applyMaterial(m, inst, state.scene.partSizeMm);
          this.textures.apply(m, inst);
        }
      }
    }
    this.bakedMaterials = baked;
    // E7b: the copies of the worn materials follow theirs; one whose wear is gone goes.
    const copies = new Set<string>();
    for (const [key, w] of this.wornMaterials) {
      const inst = state.materials[w.id];
      const graph = inst && this.graphs.hasWorkers() ? wearGraph(inst, w.variant) : null;
      if (!graph) {
        w.m.dispose();
        this.wornMaterials.delete(key);
        continue;
      }
      copies.add(key);
      if (!prev || prev.materials[w.id] !== inst || prev.scene !== state.scene) this.applyBake(w.m, inst, graph, state, w.variant);
    }
    this.graphs.prune(new Set([...baked, ...copies]));
    for (const [id, m] of this.materials) {
      if (!state.materials[id]) {
        m.dispose();
        this.materials.delete(id);
      }
    }
    this.textures.prune(this.allMaterials());
  }

  /** S7: the geometries of the liquids' recorded frames, by mesh id. */
  private liquidGeometries = new Map<string, THREE.BufferGeometry>();

  private geometryFor(node: SceneNode): THREE.BufferGeometry | null {
    if (!node.mesh) return null;
    const faces = node.faceMaterials?.length ? JSON.stringify(node.faceMaterials) : '';
    const key = `${node.mesh.id}|${node.smooth === false ? 'f' : 's'}|${faces}`;
    const hit = this.geometries.get(key);
    if (hit) return hit;
    const data = getMesh(node.mesh.id);
    if (!data) return null;
    let g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    if (data.uvs) g.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
    // M2a: the second UV set, for the slots that name it.
    if (data.uvs && data.uvs2) g.setAttribute('uv1', new THREE.BufferAttribute(data.uvs2, 2));
    g.setIndex(new THREE.BufferAttribute(data.indices, 1));
    if (node.smooth === false) {
      g = g.toNonIndexed();
      g.computeVertexNormals();
    }
    if (node.faceMaterials?.length) {
      // Material index 0 is the part material; then each face material in order of appearance.
      const ids: (string | null)[] = [node.material ?? null];
      const per = new Array<number>(node.mesh.triangles).fill(0);
      for (const f of node.faceMaterials) {
        let i = ids.indexOf(f.material);
        if (i < 0) i = ids.push(f.material) - 1;
        for (let t = f.start; t < f.start + f.count && t < per.length; t++) per[t] = i;
      }
      let start = 0;
      for (let t = 1; t <= per.length; t++) {
        if (t === per.length || per[t] !== per[start]) {
          g.addGroup(start * 3, (t - start) * 3, per[start]);
          start = t;
        }
      }
      g.userData.materialIds = ids;
    }
    g.computeBoundingSphere();
    this.geometries.set(key, g);
    return g;
  }

  private syncNodes(state: ProjectState, prev: ProjectState | null): void {
    const nodes = state.scene.nodes;
    // Remove what is gone.
    for (const [id, obj] of this.objects) {
      if (!nodes[id]) {
        obj.removeFromParent();
        this.objects.delete(id);
      }
    }
    // Create or update.
    for (const node of Object.values(nodes)) {
      let obj = this.objects.get(node.id);
      const isPart = node.kind === 'PART';
      if (obj && isPart !== obj instanceof THREE.Mesh) {
        obj.removeFromParent();
        obj = undefined;
      }
      if (!obj) {
        obj = isPart ? new THREE.Mesh(undefined, this.fallbackMaterial) : new THREE.Group();
        obj.userData.nodeId = node.id;
        if (obj instanceof THREE.Mesh) obj.castShadow = true;
        this.objects.set(node.id, obj);
      } else if (prev && prev.scene.nodes[node.id] === node) {
        continue;
      }
      this.applyTransform(obj, node.transform.position, node.transform.rotation, node.transform.scale);
      obj.visible = node.visible;
      obj.name = node.name;
      // Q1: the pieces of a set are the studio, which a section does not cut.
      obj.userData.sectionExempt = isSetPiece(node);
      if (obj instanceof THREE.Mesh) {
        const g = this.geometryFor(node);
        if (g && obj.geometry !== g) obj.geometry = g;
      }
    }
    // Parent links.
    for (const node of Object.values(nodes)) {
      const obj = this.objects.get(node.id)!;
      const parent = node.parent ? this.objects.get(node.parent) : this.modelRoot;
      if (parent && obj.parent !== parent) parent.add(obj);
    }
    // Drop geometries no node uses (S3c: a part that draws the weather uses its base geometry through its copy).
    const used = new Set<THREE.BufferGeometry>(this.weather.bases());
    for (const obj of this.objects.values()) if (obj instanceof THREE.Mesh) used.add(obj.geometry);
    for (const [k, g] of this.geometries) {
      if (!used.has(g)) {
        g.dispose();
        this.geometries.delete(k);
      }
    }
  }

  /**
   * S9: each cloth part draws the frame of its recorded shape the pose shows (core/cloth.ts `posedCloth`), its own
   * geometry otherwise. A part keeps one geometry while its layout (vertices, triangles, face materials) stays: a new
   * frame only moves its positions and normals.
   */
  private applyClothPose(state: ProjectState, pose: Pose | null): void {
    for (const [id, obj] of this.objects) {
      if (!(obj instanceof THREE.Mesh)) continue;
      const posed = pose?.cloth?.[id] ? posedCloth(state, id, pose) : null;
      const had = this.clothGeometries.get(id);
      if (!posed) {
        if (had) {
          had.geometry.dispose();
          this.clothGeometries.delete(id);
          const node = state.scene.nodes[id];
          const base = node ? this.geometryFor(node) : null;
          if (base) obj.geometry = this.weather.geometryOf(id, base);
        }
        continue;
      }
      const layout = `${posed.data.positions.length}|${posed.data.indices.length}|${JSON.stringify(posed.node.faceMaterials ?? [])}|${posed.node.smooth === false ? 'f' : 's'}`;
      if (had && had.layout === layout) {
        const position = had.geometry.getAttribute('position') as THREE.BufferAttribute;
        const normal = had.geometry.getAttribute('normal') as THREE.BufferAttribute;
        (position.array as Float32Array).set(posed.data.positions);
        (normal.array as Float32Array).set(posed.data.normals);
        position.needsUpdate = true;
        normal.needsUpdate = true;
        had.geometry.computeBoundingSphere();
        if (obj.geometry !== had.geometry) obj.geometry = had.geometry;
        continue;
      }
      had?.geometry.dispose();
      const geometry = this.clothGeometry(posed);
      this.clothGeometries.set(id, { layout, geometry });
      obj.geometry = geometry;
    }
    for (const id of [...this.clothGeometries.keys()]) {
      if (!this.objects.has(id)) {
        this.clothGeometries.get(id)!.geometry.dispose();
        this.clothGeometries.delete(id);
      }
    }
  }

  /** S9: the geometry of a posed cloth part, as `geometryFor` makes a part's (its face materials as groups). */
  private clothGeometry(posed: PosedCloth): THREE.BufferGeometry {
    const { node, data } = posed;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(data.positions.slice(), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(data.normals.slice(), 3));
    if (data.uvs) g.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
    g.setIndex(new THREE.BufferAttribute(data.indices, 1));
    if (node.faceMaterials?.length) {
      const ids: (string | null)[] = [node.material ?? null];
      const per = new Array<number>(data.indices.length / 3).fill(0);
      for (const f of node.faceMaterials) {
        let i = ids.indexOf(f.material);
        if (i < 0) i = ids.push(f.material) - 1;
        for (let t = f.start; t < f.start + f.count && t < per.length; t++) per[t] = i;
      }
      let start = 0;
      for (let t = 1; t <= per.length; t++) {
        if (t === per.length || per[t] !== per[start]) {
          g.addGroup(start * 3, (t - start) * 3, per[start]);
          start = t;
        }
      }
      g.userData.materialIds = ids;
    }
    g.computeBoundingSphere();
    return g;
  }

  /** S3c: each part draws its weathered copy of its geometry while it carries the weather, its own otherwise. */
  private applyWeatherGeometry(state: ProjectState): void {
    for (const [id, obj] of this.objects) {
      if (!(obj instanceof THREE.Mesh)) continue;
      const node = state.scene.nodes[id];
      const base = node ? this.geometryFor(node) : null;
      if (!base) continue;
      const g = this.weather.geometryOf(id, base);
      if (obj.geometry !== g) obj.geometry = g;
    }
  }

  /**
   * S7: each liquid part draws the surface of the frame the pose shows (core/liquid.ts `posedLiquidMesh`: the worker's
   * mesh of that frame, or the record's rebuilt by the page's module), its own mesh (the shape it was made from)
   * otherwise. The geometries of the last few frames are kept.
   */
  private applyLiquidGeometry(state: ProjectState, pose: Pose | null): void {
    const used = new Set<string>();
    for (const [id, obj] of this.objects) {
      if (!(obj instanceof THREE.Mesh)) continue;
      const node = state.scene.nodes[id];
      if (!node?.liquid) continue;
      const meshId = posedLiquidMesh(state, pose, id);
      let g: THREE.BufferGeometry | null = null;
      if (meshId) {
        used.add(meshId);
        g = this.liquidGeometries.get(meshId) ?? null;
        const data = g ? null : getMesh(meshId);
        if (data) {
          g = new THREE.BufferGeometry();
          g.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
          g.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
          g.setIndex(new THREE.BufferAttribute(data.indices, 1));
          g.computeBoundingSphere();
          this.liquidGeometries.set(meshId, g);
        }
      }
      const geometry = g ?? this.geometryFor(node);
      if (geometry && obj.geometry !== geometry) obj.geometry = geometry;
    }
    for (const [k, g] of this.liquidGeometries) {
      if (this.liquidGeometries.size <= 8) break;
      if (used.has(k)) continue;
      g.dispose();
      this.liquidGeometries.delete(k);
    }
  }

  private applyTransform(obj: THREE.Object3D, p: readonly number[], r: readonly number[], s: readonly number[]): void {
    obj.position.set(p[0], p[1], p[2]);
    obj.rotation.set(THREE.MathUtils.degToRad(r[0]), THREE.MathUtils.degToRad(r[1]), THREE.MathUtils.degToRad(r[2]), 'XYZ');
    obj.scale.set(s[0], s[1], s[2]);
  }

  private assignMaterials(state: ProjectState): void {
    const used = new Set<string>();
    const worn = new Set<string>();
    const studio = new Set<string>();
    const faded = new Set<string>();
    for (const [id, obj] of this.objects) {
      if (!(obj instanceof THREE.Mesh)) continue;
      const node = state.scene.nodes[id];
      const ids = obj.geometry.userData.materialIds as (string | null)[] | undefined;
      const free = this.section.active && isSetPiece(node);
      const opacity = this.fades.opacityOf(id);
      const get = (m: string | null | undefined) => {
        const base = m ? this.materialOf(state, id, m, worn) : this.fallbackMaterial;
        // M3e: E6's knots on top, the bake's left out of its maps, so that they fall where Full puts them.
        const knots = m ? this.partKnotsOf(state, id, m) : null;
        const knotted = knots && knots.knots.length > 0 ? this.knotted(id, m!, base, knots, used) : base;
        // S3c: the rain, dust and snow of the frame over it.
        const own = this.weather.materialOf(id, knotted);
        // Q1: while a section cuts, the studio draws with a material that carries no clipping plane.
        const cut = free ? this.section.unclipped(`${id}|${m ?? ''}`, own, studio) : own;
        // N1: a part that fades draws with a see-through copy.
        return opacity < 1 ? this.fades.faded(`${id}|${m ?? ''}`, cut, opacity, faded) : cut;
      };
      obj.material = ids ? ids.map((m, i) => get(i === 0 ? node.material : m)) : get(node.material);
      // K3: a part hidden to the camera draws nothing and still casts its shadows (three.js makes them from its depth).
      if (node && hiddenToCamera(state, id)) obj.material = Array.isArray(obj.material) ? obj.material.map((m) => this.hiddenMaterial(m)) : this.hiddenMaterial(obj.material);
    }
    this.section.pruneStudio(studio);
    this.fades.prune(faded);
    this.weather.prune();
    for (const [key, w] of this.wornMaterials) {
      if (worn.has(key)) continue;
      w.m.dispose();
      this.wornMaterials.delete(key);
      this.graphs.forget(key);
    }
    for (const [key, m] of this.knotMaterials) {
      if (used.has(key)) continue;
      m.dispose();
      this.knotMaterials.delete(key);
      this.knotPrograms.delete(key);
    }
  }

  /**
   * A material back to what it draws before a clip of the playhead tints or fades it (N1): `posed`, the instance as
   * the clips leave it, from its parameters; M3d: a family's wood that Fast bakes, its bake again (a colour clip does
   * not reach a wood: it has no base colour of its own).
   */
  private resetMaterial(m: THREE.MeshPhysicalMaterial, inst: MaterialInstance, posed: MaterialInstance, state: ProjectState): void {
    // E7b: a copy of a worn material goes back to its own variant's bake.
    const variant = [...this.wornMaterials.values()].find((w) => w.m === m)?.variant ?? 0;
    const graph = variant > 0 ? wearGraph(inst, variant) : this.bakeGraph(inst, state);
    if (graph) {
      this.applyBake(m, inst, graph, state, variant);
      return;
    }
    applyMaterial(m, posed, state.scene.partSizeMm);
    this.textures.apply(m, inst);
  }

  /** K3: what a part hidden to the camera draws with: no colour and no depth, the side of `m` for its shadows. */
  private hiddenMaterial(m: THREE.Material): THREE.MeshBasicMaterial {
    let h = this.hiddenMaterials.get(m.side);
    if (!h) {
      h = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: m.side });
      h.userData.hiddenToCamera = true;
      this.hiddenMaterials.set(m.side, h);
    }
    return h;
  }

  /** K3: true for a part drawn with `hiddenMaterial` (hidden to the camera). */
  private static hiddenToCamera(o: THREE.Object3D): boolean {
    const m = (o as THREE.Mesh).material;
    return !!m && (Array.isArray(m) ? m.length > 0 && m.every((x) => x.userData.hiddenToCamera) : !!(m as THREE.Material).userData.hiddenToCamera);
  }

  /**
   * The copy of `base` that shows the knots of part `id` (E6): they lie where the engine puts them (core/knots.ts:
   * the box of the part's triangles of this material, the part's scale, its surface), different for every part.
   */
  private knotted(id: NodeId, materialId: string, base: THREE.MeshPhysicalMaterial, knots: PartKnots, used: Set<string>): THREE.MeshPhysicalMaterial {
    const key = `${id}|${materialId}`;
    used.add(key);
    // Not its userData: M2a's texture state (live textures, which a copy would serialise) stays with `base`, whose
    // shader patch the copy runs first.
    const userData = base.userData;
    base.userData = {};
    let m = this.knotMaterials.get(key);
    if (m) m.copy(base);
    else {
      m = base.clone();
      this.knotMaterials.set(key, m);
    }
    base.userData = userData;
    // A copy has its own planes (three.js clones them): the shared one again.
    this.section.sided(this.section.clip(m));
    setKnots(m, knots.frame, knots.knots, knots.darkness, base);
    // A new texture configuration under the knots: a new program. M3e: and whatever made `base` compile again (a fade
    // that turns it see-through: three.js's OPAQUE define), which `copy` does not carry.
    const program = `${m.customProgramCacheKey()}|${base.version}`;
    if (this.knotPrograms.get(key) !== program) {
      this.knotPrograms.set(key, program);
      m.needsUpdate = true;
    }
    return m;
  }

  private applyNodePose(state: ProjectState, pose: Pose | null): void {
    for (const [id, obj] of this.objects) {
      const node = state.scene.nodes[id];
      if (!node) continue;
      const p = pose?.nodes[id];
      if (p) {
        this.applyTransform(obj, p.position, p.rotation, p.scale);
        obj.visible = p.visible;
      } else {
        this.applyTransform(obj, node.transform.position, node.transform.rotation, node.transform.scale);
        obj.visible = node.visible;
      }
    }
  }

  /** L8: the lights alone (and the environment or not) in this view; null: every light. A view state, never the project's. */
  private solo: Solo | null = null;

  /** L8: show only the soloed lights (and the environment when the solo keeps it). */
  setSolo(solo: Solo | null): void {
    this.solo = solo;
    if (!this.state) return;
    const pose = this.poseActive ? evaluate(this.state, this.state.animation.playhead) : null;
    this.syncLights(this.state, pose);
    this.syncEnvironment(this.state, pose);
    this.needsRender = true;
  }

  /** L11: the maps of the gobos, by the registry id of their picture, kept while a light uses them. */
  private goboMaps = new Map<string, THREE.DataTexture>();

  /** L11: the map of a spot's gobo (its picture's luminance as a grey texture, turned by the gobo's rotation), when the picture has been read. */
  private goboMap(l: LightInstance): { map: THREE.DataTexture; fov: number; turn: number } | null {
    const g = goboValues(l.gobo);
    const id = g ? goboImageId(g) : null;
    const im = id ? getImage(id) : undefined;
    if (!g || !id || !im?.rgba8) return null;
    let map = this.goboMaps.get(id);
    if (!map) {
      // Rows from the top in the registry, from the bottom in a texture.
      const data = new Uint8Array(im.rgba8.length);
      for (let y = 0; y < im.height; y++) data.set(im.rgba8.subarray(4 * y * im.width, 4 * (y + 1) * im.width), 4 * (im.height - 1 - y) * im.width);
      map = new THREE.DataTexture(data, im.width, im.height, THREE.RGBAFormat, THREE.UnsignedByteType);
      map.colorSpace = THREE.NoColorSpace;
      map.generateMipmaps = true;
      map.minFilter = THREE.LinearMipmapLinearFilter;
      map.magFilter = THREE.LinearFilter;
      map.needsUpdate = true;
      this.goboMaps.set(id, map);
    }
    return { map, fov: (g.fov * Math.PI) / 180, turn: g.rotation };
  }

  private syncLights(state: ProjectState, pose: Pose | null): void {
    for (const child of [...this.lightRoot.children]) {
      child.removeFromParent();
      if (child instanceof THREE.Sprite) child.material.dispose();
    }
    const size = state.scene.partSizeMm || 1;
    const pivot = rigPivot(state);
    const target = toThree(pivot);
    let key: LightInstance | null = null;
    for (const l0 of state.studio.lights) {
      const lp = pose?.lights[l0.id];
      const l = lp ? { ...l0, power: lp.power, color: lp.color, az: lp.az, el: lp.el, enabled: lp.enabled } : l0;
      if (!l.enabled || !litUnderSolo(this.solo, l.id)) continue;
      if (!key && l.role === 'KEY') key = l;
      // Around the rig pivot, aimed at it or at its own aim, turned by its roll (core/lighting.ts lightFrame).
      const f = lightFrame(state, l);
      const pos = toThree(f.position);
      const aim = toThree(f.target);
      const color = new THREE.Color().setRGB(l.color[0], l.color[1], l.color[2], THREE.LinearSRGBColorSpace);
      if (l.type === 'SUN') {
        // The same irradiance the path tracer gets (core/photometry.ts).
        const sun = new THREE.DirectionalLight(color, l.power * SUN_IRRADIANCE_PER_POWER);
        sun.position.copy(pos);
        sun.target.position.copy(aim);
        this.lightRoot.add(sun, sun.target);
      } else if (isSphereLike(l)) {
        // A point, a glowing sphere or a spot (L4): the engine's intensity for that flux (core/photometry.ts), decay 2.
        const intensity = pointLightIntensity(l.power, state.scene.partSizeMm);
        // An IES light (L5) is a spot light here: the axis intensity and a cone made from the profile's half-intensity angle
        // (core/ies.ts `iesSpot`). Approximate: the engine reads the whole file (Full, and Render).
        const profile = l.type === 'IES' && l.ies ? iesProfileOf(l.ies.text) : null;
        const ies = profile ? iesSpot(profile) : null;
        if (l.type === 'SPOT' || ies) {
          const half = ((ies ? Math.min(179, ies.cone) : Math.min(179, Math.max(1, l.spread))) * Math.PI) / 360;
          const blend = ies ? ies.blend : Math.min(1, Math.max(0, l.blend ?? SPOT_DEFAULTS.blend));
          const spot = new THREE.SpotLight(color, intensity, 0, half, blend, 2);
          spot.position.copy(pos);
          spot.target.position.copy(aim);
          // L11: a spot's hot centre is not drawn here; its gobo is a projected map (an approximation: the status line says so).
          const gobo = l.type === 'SPOT' ? this.goboMap(l) : null;
          if (gobo) {
            // A map needs the spot's shadow camera, whose field of view is the pattern's (`focus` scales it: three.js makes it `2 · angle · focus`).
            spot.map = gobo.map;
            spot.castShadow = true;
            spot.shadow.mapSize.set(512, 512);
            spot.shadow.focus = Math.min(1, gobo.fov / 2 / ((half * 180) / Math.PI));
            spot.shadow.camera.far = size * 40;
            // Turned anticlockwise as the light sees it: the shadow camera's up turns the other way (three.js ignores the map's own rotation).
            const fwd = new THREE.Vector3().subVectors(aim, pos).normalize();
            const up0 = toThree(f.up);
            const turn = (gobo.turn * Math.PI) / 180;
            spot.shadow.camera.up.copy(up0).multiplyScalar(Math.cos(turn)).addScaledVector(new THREE.Vector3().crossVectors(fwd, up0), Math.sin(turn));
          }
          this.lightRoot.add(spot, spot.target);
        } else {
          const point = new THREE.PointLight(color, intensity, 0, 2);
          point.position.copy(pos);
          this.lightRoot.add(point);
        }
      } else {
        const w = Math.max(1e-3, l.size) * size;
        const hgt = Math.max(1e-3, l.shape === 'SQUARE' || l.shape === 'DISK' ? l.size : l.sizeY) * size;
        const area = Math.max(1e-6, (w / size) * (hgt / size) * (l.shape === 'DISK' || l.shape === 'ELLIPSE' ? Math.PI / 4 : 1));
        // RectAreaLight takes radiance: the path tracer's for this flux and area (core/photometry.ts).
        const rect = new THREE.RectAreaLight(color, areaLightRadiance(l.power, area), w, hgt);
        rect.position.copy(pos);
        // Its sides level with the floor, or turned by its roll.
        if (l.roll) rect.up.copy(toThree(f.up));
        rect.lookAt(aim);
        this.lightRoot.add(rect);
      }
      if (l.camera) {
        // A panel the camera sees: a soft disc, never a hard-edged rectangle.
        const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.disc, color, transparent: true, depthWrite: false, toneMapped: false }));
        sprite.position.copy(pos);
        // Drawn before the shadow-catching floor, so the floor never cuts it into a hard edge.
        sprite.renderOrder = -2;
        const s = Math.max(isSphereLike(l) ? l.size : Math.max(l.size, l.sizeY), 1e-3) * size;
        sprite.scale.set(s, s, 1);
        this.lightRoot.add(sprite);
      }
    }
    // The shadow caster: a zero-intensity sun from above, leaning toward the key light.
    const keyDir = key ? polar(toWorldAzimuth(key.az), Math.max(55, key.el), 1) : [0, 0, 1];
    const d = toThree(keyDir).normalize();
    // Around the product: the contact shadow is what the shadow catcher shows, and a backdrop would spread the map thin.
    const b = productBounds(state, true);
    const radius = isEmptyBox(b) ? size : boxMaxDim(b) * 0.9;
    this.shadowLight.position.copy(target).addScaledVector(d, radius * 6);
    this.shadowLight.target.position.copy(isEmptyBox(b) ? target : toThree(boxCenter(b)));
    const cam = this.shadowLight.shadow.camera;
    cam.left = -radius * 1.6;
    cam.right = radius * 1.6;
    cam.top = radius * 1.6;
    cam.bottom = -radius * 1.6;
    cam.near = radius * 0.5;
    cam.far = radius * 14;
    cam.updateProjectionMatrix();
    this.shadowLight.shadow.radius = Math.max(4, 10);
    this.shadowLight.shadow.needsUpdate = true;
  }

  private syncEnvironment(state: ProjectState, pose: Pose | null): void {
    const env = state.environment;
    // What lights: the studio dome, a flat colour, the sky, or the HDRI (the dome while none is loaded).
    const hdri = env.kind === 'HDRI' && env.hdri ? getImage(env.hdri.id) : undefined;
    const kind = env.kind === 'FLAT' ? 'FLAT' : env.kind === 'SKY' ? 'SKY' : hdri?.linear ? 'HDRI' : 'STUDIO';
    let sun: Vec3 = [0, 0, 1];
    if (kind === 'SKY') {
      // The sky's sun is the rig's sun light, posed like syncLights poses it (or the environment's own).
      const lights = state.studio.lights.map((l0) => {
        const lp = pose?.lights[l0.id];
        return lp ? { ...l0, power: lp.power, az: lp.az, el: lp.el, enabled: lp.enabled } : l0;
      });
      // N1: a SUN_ARC without a sun light moves the sky's own sun.
      sun = skySunDirection(pose?.skySun ? { ...state, environment: { ...state.environment, skySun: pose.skySun } } : state, lights);
    }
    // W1: the environment's pins are baked into the texture (the engine evaluates them exactly instead).
    const pins = (env.pins ?? []).filter(isLivePin);
    const baseKey =
      kind === 'FLAT'
        ? `FLAT:${env.color.join(',')}`
        : kind === 'SKY'
          ? `SKY:${env.skyModel}:${env.skyTurbidity}:${sun.map((v) => v.toFixed(4)).join(',')}`
          : kind === 'HDRI'
            ? `HDRI:${env.hdri!.id}`
            : 'STUDIO';
    const key = pins.length > 0 ? `${baseKey}|PINS:${JSON.stringify(pins)}` : baseKey;
    if (key !== this.envKey) {
      this.envKey = key;
      this.envTexture?.dispose();
      this.envMap?.dispose();
      let tex: THREE.Texture;
      if (pins.length > 0) {
        // The base as a float panorama, the pins painted over it.
        let base: EnvMap;
        if (kind === 'HDRI') base = { width: hdri!.previewWidth ?? hdri!.width, height: hdri!.previewHeight ?? hdri!.height, rgb: hdri!.linear! };
        else if (kind === 'SKY') {
          const deg = 180 / Math.PI;
          base = {
            width: SKY_WIDTH,
            height: SKY_HEIGHT,
            rgb: skyImage({ model: env.skyModel, sunAzimuthDeg: Math.atan2(sun[1], sun[0]) * deg, sunElevationDeg: Math.asin(Math.max(-1, Math.min(1, sun[2]))) * deg, turbidity: env.skyTurbidity, floor: DOME_FLOOR, horizon: DOME_HORIZON, zenith: DOME_ZENITH, strength: 1 }),
          };
        } else base = rampMap(512, 256, DOME_FLOOR, DOME_HORIZON, DOME_ZENITH, kind === 'FLAT' ? env.color : undefined);
        const baked = bakePins(base, pins);
        tex = equirectTexture(baked.rgb, baked.width, baked.height);
      } else if (kind === 'HDRI') {
        tex = equirectTexture(hdri!.linear!, hdri!.previewWidth ?? hdri!.width, hdri!.previewHeight ?? hdri!.height);
      } else if (kind === 'SKY') {
        // The engine's sky (core/sky.ts), unscaled by strength: environmentIntensity applies it.
        const deg = 180 / Math.PI;
        const rgb = skyImage({
          model: env.skyModel,
          sunAzimuthDeg: Math.atan2(sun[1], sun[0]) * deg,
          sunElevationDeg: Math.asin(Math.max(-1, Math.min(1, sun[2]))) * deg,
          turbidity: env.skyTurbidity,
          floor: DOME_FLOOR,
          horizon: DOME_HORIZON,
          zenith: DOME_ZENITH,
          strength: 1,
        });
        tex = equirectTexture(rgb, SKY_WIDTH, SKY_HEIGHT);
      } else {
        tex = new THREE.CanvasTexture(domeCanvas(kind, env.color));
        tex.mapping = THREE.EquirectangularReflectionMapping;
        tex.colorSpace = THREE.SRGBColorSpace;
      }
      this.envTexture = tex;
      this.envMap = this.pmrem.fromEquirectangular(tex).texture;
    }
    // The sky is placed by its sun, not turned (as in the engine).
    const rot = kind === 'SKY' ? 0 : THREE.MathUtils.degToRad(pose ? pose.envRotationDeg : env.rotationDeg);
    this.scene.environment = this.envMap;
    this.scene.environmentIntensity = this.solo && !this.solo.environment ? 0 : env.strength;
    this.scene.environmentRotation.set(0, rot, 0);
    this.scene.backgroundRotation.set(0, rot, 0);
    // K3: the exterior factor of the camera ray (what the camera sees of the environment, not what it lights).
    this.scene.backgroundIntensity = env.strength * exteriorOf(env.exterior);
    const color = () => new THREE.Color().setRGB(env.color[0], env.color[1], env.color[2], THREE.LinearSRGBColorSpace);
    if (env.background === 'COLOR') {
      this.scene.background = color();
    } else if (env.background === 'TRANSPARENT') {
      this.scene.background = null;
    } else if (env.background === 'BACKPLATE') {
      // The image fitted to the output frame of the viewport, the colour while none is loaded.
      const frame = cameraFrameRect(this.viewCamera(state), this.width, this.height);
      this.scene.background = this.viewportPlate(state, this.width, this.height, frame) ?? color();
    } else if (env.background === 'GRADIENT') {
      const frame = cameraFrameRect(this.viewCamera(state), this.width, this.height);
      this.scene.background = this.viewportGradient(state, this.width, this.height, frame);
    } else {
      this.scene.background = this.envTexture;
    }
  }

  /** The viewport's GRADIENT background (L6), cached like the background image. */
  private viewportGradient(state: ProjectState, w: number, h: number, frame: FrameRect): THREE.Texture {
    const env = state.environment;
    const k = Math.min(Math.max(1, this.dpr), 2048 / Math.max(w, h));
    const cw = Math.max(1, Math.round(w * k));
    const ch = Math.max(1, Math.round(h * k));
    const f = { x: frame.x * k, y: frame.y * k, width: frame.width * k, height: frame.height * k };
    const key = `gradient|${env.gradient.top.join(',')}|${env.gradient.bottom.join(',')}|${env.color.join(',')}|${cw}x${ch}|${f.x},${f.y},${f.width},${f.height}`;
    if (key !== this.plateKey || !this.plateTexture) {
      this.plateKey = key;
      this.plateTexture?.dispose();
      this.plateTexture = backgroundTexture(gradientCanvas(env.gradient.top, env.gradient.bottom, env.color, cw, ch, f));
    }
    return this.plateTexture;
  }

  /** The canvas of the background image's pixels, or null when none is loaded. */
  private plateImage(state: ProjectState): HTMLCanvasElement | null {
    const ref = state.environment.backplate;
    const img = ref ? getImage(ref.id) : undefined;
    if (!ref || !img?.rgba8) return null;
    if (this.plateSource?.id !== ref.id) this.plateSource = { id: ref.id, canvas: imageCanvas(img) };
    return this.plateSource.canvas;
  }

  /** The viewport's background image texture (`w x h` CSS pixels, at most 2048 on the longer side), cached. */
  private viewportPlate(state: ProjectState, w: number, h: number, frame: FrameRect): THREE.Texture | null {
    const src = this.plateImage(state);
    if (!src) return null;
    const env = state.environment;
    const k = Math.min(Math.max(1, this.dpr), 2048 / Math.max(w, h));
    const cw = Math.max(1, Math.round(w * k));
    const ch = Math.max(1, Math.round(h * k));
    const f = { x: frame.x * k, y: frame.y * k, width: frame.width * k, height: frame.height * k };
    const key = `${this.plateSource!.id}|${env.backplateFit}|${env.color.join(',')}|${cw}x${ch}|${f.x},${f.y},${f.width},${f.height}`;
    if (key !== this.plateKey || !this.plateTexture) {
      this.plateKey = key;
      this.plateTexture?.dispose();
      this.plateTexture = backgroundTexture(plateCanvas(src, env.backplateFit, env.color, cw, ch, f));
    }
    return this.plateTexture;
  }

  private syncImage(state: ProjectState): void {
    const img = state.image;
    this.renderer.toneMapping = img.viewTransform === 'AGX' ? THREE.AgXToneMapping : img.viewTransform === 'STANDARD' ? THREE.LinearToneMapping : THREE.ACESFilmicToneMapping;
    // K3: an automatic exposure takes the last reading of the engine's image (main.ts hands the meter in; the Fast
    // mode has no linear image of its own to meter), the compensation alone before there is one.
    this.renderer.toneMappingExposure = Math.pow(2, effectiveExposure(img, autoExposure(img) ? this.exposureMeter() : null));
  }

  /** K3: where the automatic exposure's last reading comes from (main.ts: the path tracer's meter). */
  setExposureMeter(read: () => number | null): void {
    this.exposureMeter = read;
    if (this.state && this.renderer) this.syncImage(this.state);
    this.needsRender = true;
  }

  private syncFloor(state: ProjectState): void {
    const size = state.scene.partSizeMm || 200;
    this.floor.scale.set(size * 60, size * 60, 1);
    this.floor.visible = state.studio.floor && state.scene.roots.length > 0;
    this.floor.material.opacity = state.studio.shadow ? state.environment.groundShadow : 0;
    this.shadowLight.castShadow = state.studio.floor && state.studio.shadow;
  }

  /**
   * E5b-2: the floor that reflects (core/floor-reflection.ts) and where it is: the sheet that shows the mirror is laid on it
   * (render/floor-mirror.ts). Without one, nothing is drawn and nothing is rendered twice.
   */
  private syncMirror(state: ProjectState): void {
    const floor = floorReflection(state);
    const obj = floor ? this.objects.get(floor.node) : undefined;
    this.mirrorSpec = null;
    if (!floor || !obj) return;
    // The model root has no automatic matrix: its basis change reaches the parts only once the world matrices are made.
    this.modelRoot.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) return;
    // A sheet's top is its plane; a sweep's floor is the bottom of its box.
    const y = floor.piece === 'FLOOR' ? box.max.y : box.min.y;
    this.mirror.place(box, y, Math.max(0.05, (state.scene.partSizeMm || 200) * 0.0004), { f0: floor.f0, roughness: floor.roughness });
    this.mirrorSpec = { y, node: floor.node, piece: floor.piece, roughness: floor.roughness };
  }

  /** E5b-2: the scene reflected in the floor, into the mirror's target; false: nothing to show (no reflecting floor, a panorama, a camera without perspective). */
  private drawMirror(cam: THREE.Camera): boolean {
    const spec = this.mirrorSpec;
    if (!spec || this.panoramaOf()) return false;
    const hide: THREE.Object3D[] = [this.floor, this.mirror.sheet];
    if (this.grid) hide.push(this.grid);
    // A sheet lies on the mirror plane (it would cut it); a sweep's floor is seen from below, a back face.
    const own = spec.piece === 'FLOOR' ? this.objects.get(spec.node) : undefined;
    if (own) hide.push(own);
    return this.mirror.render(this.renderer, this.scene, cam, spec.y, mirrorScale(spec.roughness, this.interacting), hide);
  }

  private syncCamera(state: ProjectState, pose: Pose | null): void {
    // Looking through a light or a saved camera (L4): its view, and the navigation moves it (main.ts).
    const through = this.glyphSpec.lookThrough ? lookThroughCamera(state, this.glyphSpec.lookThrough) : null;
    if (through) {
      this.placeCamera(through, this.width, this.height, through.aspect.w, through.aspect.h, true);
      this.controls.enabled = !through.locked;
      return;
    }
    const base = pose?.camera ? (state.camera.cameras[pose.camera.camera] ?? activeCamera(state)) : activeCamera(state);
    if (!base) return;
    const cam: CameraState = pose?.camera ? { ...base, ...pose.camera, id: base.id } : base;
    // The frame is the active camera's even while a shot's camera plays: the output has one size (U13; the Doctor
    // warns when a shot's camera has another ratio).
    const frame = activeCamera(state).aspect;
    this.placeCamera(cam, this.width, this.height, frame.w, frame.h, true);
    this.controls.enabled = !cam.locked && !pose?.camera;
  }

  /** Puts the three cameras where a CameraState says, framing the output inside a view of w x h. */
  private placeCamera(cam: CameraState, w: number, h: number, outW: number, outH: number, inset: boolean): void {
    const pos = toThree(cameraPosition(cam));
    const target = toThree(cam.target);
    const outAspect = outW > 0 && outH > 0 ? outW / outH : 16 / 9;
    const fov = fieldOfView(cam.focalMm, outAspect);
    const frame = inset ? outputFrameRect(w, h, outW, outH) : { x: 0, y: 0, width: w, height: h };
    const k = h / Math.max(1, frame.height);
    for (const c of [this.persp, this.ortho]) {
      c.position.copy(pos);
      c.up.set(0, 1, 0);
      c.lookAt(target);
    }
    this.persp.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(fov.v / 2) * k));
    this.persp.aspect = w / Math.max(1, h);
    this.persp.near = Math.max(cam.clipStart, 0.01);
    this.persp.far = Math.max(cam.clipEnd, this.persp.near * 10);
    this.persp.updateProjectionMatrix();
    // O1: a lens shift moves the frame on the sensor without turning the camera (rt-core `optics`); K3: the straight
    // verticals turn the view level and shift the frame (render/camera-projection.ts). Both in the projection.
    this.projected = { cam, frame: { viewW: w, viewH: h, frameW: frame.width, frameH: frame.height, outAspect } };
    this.applyPerspective();
    const halfH = (cam.orthoWidth / outAspect / 2) * k;
    const halfW = halfH * (w / Math.max(1, h));
    this.ortho.left = -halfW;
    this.ortho.right = halfW;
    this.ortho.top = halfH;
    this.ortho.bottom = -halfH;
    this.ortho.zoom = 1;
    this.ortho.near = -cam.clipEnd;
    this.ortho.far = cam.clipEnd;
    this.ortho.updateProjectionMatrix();
    if (this.controls) {
      this.controls.object = cam.projection === 'ORTHOGRAPHIC' ? this.ortho : this.persp;
      this.controls.target.copy(target);
      this.controls.update();
    }
  }

  /**
   * The perspective camera's projection for the camera it was placed for (`placeCamera`): its frustum, the optics'
   * shift and, with straight verticals, the level view and the shift that keeps the frame, from the orientation the
   * camera has now (a gesture turns it before the store hears of it).
   */
  private applyPerspective(): void {
    const p = this.projected;
    if (!p) return;
    const cam = p.cam;
    let shiftY = cam.optics?.shiftYMm ?? 0;
    const shiftX = cam.optics?.shiftXMm ?? 0;
    let level = 0;
    if (cam.straightVerticals && cam.projection === 'PERSPECTIVE') {
      // The camera's elevation is that of its position above the target: the view looks down by it.
      const v = verticalsOf({ ...cam, elevation: -viewElevation(this.persp) });
      if (v) {
        level = v.correctedDeg;
        shiftY += v.shiftYMm;
      }
    }
    if (shiftX === 0 && shiftY === 0 && level === 0) {
      this.persp.updateProjectionMatrix();
      return;
    }
    perspectiveProjection(this.persp.fov, this.persp.aspect, this.persp.near, this.persp.far, shiftNdc(shiftX, shiftY, p.frame), level, this.persp.projectionMatrix);
    this.persp.projectionMatrixInverse.copy(this.persp.projectionMatrix).invert();
  }

  /** K3: the projection of the camera on screen when it is a panorama (EQUIRECTANGULAR or FISHEYE), else null. */
  private panoramaOf(): CameraState | null {
    const s = this.state;
    if (!s) return null;
    const c = this.viewCamera(s);
    return isPanoramic(c.projection) ? c : null;
  }

  /**
   * K3: the panorama's frame in three.js space, from the perspective camera's orientation now (the navigation's): level
   * with straight verticals on an equirectangular panorama.
   */
  private panoramaBasis(c: CameraState): PanoramaBasis {
    this.persp.updateMatrixWorld();
    const forward = this.persp.getWorldDirection(new THREE.Vector3());
    if (c.straightVerticals && c.projection === 'EQUIRECTANGULAR' && Math.hypot(forward.x, forward.z) > 1e-6) forward.setY(0).normalize();
    const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0));
    if (right.lengthSq() < 1e-12) right.setFromMatrixColumn(this.persp.matrixWorld, 0);
    right.normalize();
    const up = new THREE.Vector3().crossVectors(right, forward).normalize();
    return { forward, right, up };
  }

  /** K3: the fields of view of a panorama over the whole canvas (the output frame inset in it, as the engine has it). */
  private panoramaFields(c: CameraState, w: number, h: number, inset: boolean): { x: number; y: number } {
    const outW = c.aspect?.w ?? 16;
    const outH = c.aspect?.h ?? 9;
    const frame = inset ? outputFrameRect(w, h, outW, outH) : { width: w, height: h };
    return panoramaFov(c, frame.width, frame.height, w, h);
  }

  /** K3: draws the scene through the panorama `c` onto the current target, `w × h` CSS pixels, its frame inset or whole. */
  private drawPanorama(c: CameraState, w: number, h: number, inset: boolean): void {
    const fov = this.panoramaFields(c, w, h, inset);
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const face = cubeFaceSize(size.x, fov.x, Math.min(2048, this.renderer.capabilities.maxCubemapSize));
    const near = Math.max(c.clipStart, 0.01);
    const far = Math.max(c.clipEnd, near * 10);
    // A background drawn in screen space (an image, a gradient) has no direction: the panorama shows its colour.
    const bg = this.scene.background;
    if (bg instanceof THREE.Texture && bg.mapping !== THREE.EquirectangularReflectionMapping && bg.mapping !== THREE.CubeReflectionMapping) {
      const env = this.state!.environment;
      this.scene.background = new THREE.Color().setRGB(env.color[0], env.color[1], env.color[2], THREE.LinearSRGBColorSpace);
    }
    this.persp.updateMatrixWorld();
    this.panorama.render(this.renderer, this.scene, this.persp.position, this.panoramaBasis(c), c.projection === 'FISHEYE' ? 2 : 1, fov, w / Math.max(1, h), face, near, far);
    this.scene.background = bg;
  }

  /** K3: the ray of a panorama through the canvas point `x`, `y` (CSS pixels), into the raycaster; false where it sees nothing. */
  private panoramaRay(c: CameraState, x: number, y: number): boolean {
    const fov = this.panoramaFields(c, this.width, this.height, true);
    const d = panoramaDirection(c.projection as 'EQUIRECTANGULAR' | 'FISHEYE', fov.x, fov.y, this.width / Math.max(1, this.height), x / Math.max(1, this.width), y / Math.max(1, this.height));
    if (!d) return false;
    const b = this.panoramaBasis(c);
    const dir = b.forward.clone().multiplyScalar(d[0]).addScaledVector(b.right, d[1]).addScaledVector(b.up, d[2]).normalize();
    this.raycaster.set(this.persp.position, dir);
    this.raycaster.near = 0;
    this.raycaster.far = Infinity;
    return true;
  }

  /** The view the controls have now. */
  private currentView(): ViewChange | null {
    const s = this.state;
    if (!s) return null;
    const cam = this.viewCamera(s)!;
    const c = this.camera;
    const pos = fromThree(c.position);
    const target = fromThree(this.controls.target);
    const orbit = orbitFromPosition(pos, target);
    const change: ViewChange = { ...orbit, target };
    if (c === this.ortho && this.ortho.zoom !== 1) change.orthoWidth = cam.orthoWidth / this.ortho.zoom;
    return change;
  }

  private emitView(): void {
    const change = this.viewListener ? this.currentView() : null;
    if (change) this.viewListener!(change);
  }

  private updateLayers(): void {
    const s = this.state;
    if (!s) return;
    const selected = new Set(partsUnder(s, s.selection.ids.filter((id) => s.scene.nodes[id])));
    // The target of the animation selected in the timeline is outlined like a part under the pointer (N6).
    const hovered = new Set([...partsUnder(s, this.hover), ...this.motionHighlight]);
    for (const [id, obj] of this.objects) {
      if (!(obj instanceof THREE.Mesh)) continue;
      obj.layers.set(0);
      if (selected.has(id) && s.selection.level !== 'FACES') obj.layers.enable(LAYER_SELECTED);
      if (hovered.has(id)) obj.layers.enable(LAYER_HOVER);
    }
    this.needsRender = true;
  }

  /** A tinted copy of some triangles of a part, a child of the part (so it moves with it); null without geometry. */
  private faceTint(state: ProjectState, part: NodeId, indices: readonly number[], opacity: number): THREE.Mesh | null {
    if (indices.length === 0) return null;
    const node = state.scene.nodes[part];
    const obj = this.objects.get(part);
    const data = node?.mesh ? getMesh(node.mesh.id) : undefined;
    if (!obj || !data) return null;
    const pos = new Float32Array(indices.length * 9);
    indices.forEach((tri, i) => {
      for (let k = 0; k < 3; k++) {
        const v = data.indices[tri * 3 + k];
        pos.set(data.positions.subarray(v * 3, v * 3 + 3), i * 9 + k * 3);
      }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const ink = this.outlineMaterial.uniforms.ink.value as THREE.Vector3;
    const m = this.section.clip(new THREE.MeshBasicMaterial({ color: new THREE.Color(ink.x, ink.y, ink.z), transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, toneMapped: false, side: THREE.DoubleSide }));
    const mesh = new THREE.Mesh(g, m);
    obj.add(mesh);
    return mesh;
  }

  private static dropTint(mesh: THREE.Mesh | null): null {
    mesh?.removeFromParent();
    mesh?.geometry.dispose();
    (mesh?.material as THREE.Material | undefined)?.dispose();
    return null;
  }

  private syncFaceOverlay(state: ProjectState): void {
    this.faceOverlay = PreviewEngine.dropTint(this.faceOverlay);
    const f = state.selection.level === 'FACES' ? state.selection.faces : undefined;
    if (f) this.faceOverlay = this.faceTint(state, f.part, f.indices, 0.45);
  }

  /** The faces a dragged material would reach, tinted until the drag moves on (null clears them). */
  setHoverFaces(spec: { part: NodeId; indices: readonly number[] } | null): void {
    this.dropOverlay = PreviewEngine.dropTint(this.dropOverlay);
    if (spec && this.state) this.dropOverlay = this.faceTint(this.state, spec.part, spec.indices, 0.3);
    this.needsRender = true;
  }

  // ------------------------------------------------------------------ frame

  resize(width: number, height: number, dpr: number): void {
    if (!this.renderer || width <= 0 || height <= 0) return;
    this.width = width;
    this.height = height;
    this.dpr = Math.min(2, dpr);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(width, height, false);
    if (this.state) this.syncCamera(this.state, this.poseActive ? evaluate(this.state, this.state.animation.playhead) : null);
    // The background image follows the output frame inside the viewport.
    if (this.state?.environment.background === 'BACKPLATE' || this.state?.environment.background === 'GRADIENT') this.syncEnvironment(this.state, this.poseActive ? evaluate(this.state, this.state.animation.playhead) : null);
    this.needsRender = true;
  }

  /** Forces a redraw on the next frame. */
  invalidate(): void {
    this.needsRender = true;
  }

  /**
   * No gizmo where the animation, not the edit, places the nodes: while it plays or past 0 (N1), and at 0 on a node a
   * recorded simulation holds, or in or around one (S2).
   */
  private gizmoPosed(): boolean {
    if (this.poseActive) return true;
    const held = this.held;
    const s = this.state;
    const spec = this.gizmoSpec;
    if (!held || !s || !spec || spec.object) return false;
    return movableTargets(s, spec.ids).some((id) => held.has(id) || ancestors(s, id).some((a) => held.has(a)) || [...held].some((h) => ancestors(s, h).includes(id)));
  }

  /** Something to draw over the path tracer: an outline, selected faces, the gizmo. */
  private hasOverlay(): boolean {
    if (this.faceOverlay || this.dropOverlay || (this.gizmo.visible && !this.gizmoPosed()) || this.glyphs.length > 0 || this.motionLines.visible || this.motionDots.visible || this.focusLines.visible) return true;
    for (const o of this.objects.values()) if (o.layers.isEnabled(LAYER_SELECTED) || o.layers.isEnabled(LAYER_HOVER)) return true;
    return false;
  }

  frame(): void {
    if (!this.renderer || !this.state) return;
    // K3: an automatic exposure follows the meter's last reading (the engine's image may have been metered again).
    if (autoExposure(this.state.image)) {
      const want = Math.pow(2, effectiveExposure(this.state.image, this.exposureMeter()));
      if (want !== this.renderer.toneMappingExposure) {
        this.renderer.toneMappingExposure = want;
        this.needsRender = true;
      }
    }
    if (!this.needsRender) return;
    this.needsRender = false;
    const t0 = performance.now();
    // K3: the straight verticals follow the camera's orientation as the navigation turns it.
    if (this.projected?.cam.straightVerticals) this.applyPerspective();
    const cam = this.camera;
    this.renderer.setClearColor(0x000000, 0);
    // Full mode with nothing to draw over the image: one clear, then no GL work at all (camera
    // gestures stay cheap on a software GL).
    if (this.overlayOnly && !this.hasOverlay()) {
      if (!this.overlayClear) {
        this.renderer.clear();
        // An invisible canvas is left out of compositing: a software compositor would otherwise read
        // the WebGL canvas back on every frame the image under it changes. It still gets the pointer.
        this.renderer.domElement.style.opacity = '0';
      }
      this.overlayClear = true;
      this.lastFrameMs = performance.now() - t0;
      for (const fn of this.frameListeners) fn();
      return;
    }
    if (this.overlayClear || !this.overlayOnly) this.renderer.domElement.style.opacity = '';
    this.overlayClear = false;
    if (this.overlayOnly) this.drawOverlayBase(cam);
    else {
      // E5b-2: the sheet that shows the floor's reflection is part of the picture, not of anything drawn aside (outline, depth, capture).
      const mirrored = this.drawMirror(cam);
      this.mirror.sheet.visible = mirrored;
      // The browser checks read whether this frame has the floor's reflection.
      this.renderer.domElement.dataset.floorMirror = mirrored ? '1' : '0';
      // The mirror's pass drew the shadow maps, which do not depend on the camera: the frame does not draw them again.
      const shadows = this.renderer.shadowMap.autoUpdate;
      if (mirrored) this.renderer.shadowMap.autoUpdate = false;
      this.drawScene(cam, activeCamera(this.state));
      this.renderer.shadowMap.autoUpdate = shadows;
      this.mirror.sheet.visible = false;
    }
    this.drawOutline(cam);
    this.drawGizmo(cam);
    this.lastFrameMs = performance.now() - t0;
    for (const fn of this.frameListeners) fn();
  }

  /**
   * The scene from `cam` through the effect filters of camera `c`, when it has any (O3a): an approximation in image
   * space with the engine's kernels (render/lens-filter-pass.ts, into its own multisampled target); an orthographic
   * camera has none, as in the engine. False, and nothing drawn, without filters.
   */
  private drawFiltered(cam: THREE.Camera, c: CameraState, finish: FinishDraw | null = null): boolean {
    const kernels = this.filterKernels(cam, c);
    const profile = this.viewProfile(cam);
    // S3b: and its front glass, an approximation of the engine's (render/glass-overlay.ts).
    const glass = this.glassDraw(cam, c);
    if (kernels.length === 0 && !profile && !glass && !finish) return false;
    this.filterPass.render(this.renderer!, this.scene, cam, kernels, profile, glass, finish);
    return true;
  }

  /**
   * E5b-2b: the image adjustments of the project on a drawing from camera `c`, or null without any: the exposure of the
   * renderer and the picture inside the buffer, the camera's output frame of the viewport (`inset`) or all of it.
   */
  private finishDraw(c: CameraState, inset: boolean): FinishDraw | null {
    const settings = this.state ? finishOf(this.state.image) : null;
    if (!settings) return null;
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const whole = { x: 0, y: 0, width: size.x, height: size.y };
    return { settings, gain: this.renderer.toneMappingExposure, frame: (inset && frameInImage(c, this.width, this.height, size.x, size.y)) || whole };
  }

  // ------------------------------------------------------------------ the front glass (S3b)

  /**
   * The engine's layout of camera `cameraId`'s front glass for a view of `width × height` (main.ts: the page's rt.wasm,
   * `rt_scene_glass`, on io/rsb.ts `glassPaneRsb`); null: there is none.
   */
  private glassEngine: GlassEngine | null = null;
  private glassPane: { cam: CameraState; width: number; height: number; pane: EnginePane | null } | null = null;
  private glassMaps: { key: string; grid: PaneGrid; texture: THREE.DataTexture; drops: Float32Array; motes: Float32Array } | null = null;
  private glassStats: EngineStatus['glass'] | null = null;

  /** S3b: how the preview asks the engine where a camera's pane is and what lies on it by hand. */
  setGlassEngine(fn: GlassEngine | null): void {
    this.glassEngine = fn;
    this.glassPane = null;
    this.needsRender = true;
  }

  /**
   * The front glass of camera `c` as the Fast viewport draws it, or null: the engine's pane for the camera (its
   * distance, and by hand its drops and motes), or a pane fed by the scene with the frame of its recording the playhead
   * shows; the maps over what the view sees of it, blurred by the footprint of a pixel (render/glass-overlay.ts).
   */
  private glassDraw(cam: THREE.Camera, c: CameraState): GlassDraw | null {
    const s = this.state;
    const g = c.optics?.frontGlass;
    if (!s || !g?.on || isPanoramic(c.projection) || !frontGlassOf(c.optics) || !s.camera.cameras[c.id]) {
      this.glassStats = null;
      return null;
    }
    if (!this.glassEngine) {
      this.glassStats = { drops: 0, motes: 0, noEngine: true };
      return null;
    }
    // Asked again when the camera (its optics among it) or the view's size changes.
    const camState = s.camera.cameras[c.id];
    let held = this.glassPane;
    if (!held || held.cam !== camState || held.width !== this.width || held.height !== this.height) {
      held = { cam: camState, width: this.width, height: this.height, pane: this.glassEngine(s, c.id, this.width, this.height) };
      this.glassPane = held;
    }
    const pane = held.pane;
    const key = `${c.id}|${this.width}x${this.height}`;
    if (!pane) {
      this.glassStats = { drops: 0, motes: 0, noEngine: true };
      return null;
    }
    let layout: PaneLayout;
    if (glassFromScene(g)) {
      const frame = recordedGlass(s, playheadPose(s), c.id);
      if (!frame) {
        this.glassStats = { drops: 0, motes: 0 };
        return null;
      }
      layout = { distanceMm: pane.distanceMm, drops: frame.drops, motes: frame.motes, dustOpacity: pane.dustOpacity, ior: pane.ior, contactAngleDeg: frame.capAngleDeg };
    } else layout = { distanceMm: pane.distanceMm, drops: pane.drops, motes: pane.motes, dustOpacity: pane.dustOpacity, ior: pane.ior, contactAngleDeg: pane.contactAngleDeg };
    this.glassStats = { drops: layout.drops.length / 3, motes: layout.motes.length / 3 };
    if (layout.drops.length === 0 && layout.motes.length === 0) return null;
    const ortho = c.projection === 'ORTHOGRAPHIC' || !(cam instanceof THREE.PerspectiveCamera);
    const mapping = paneMapping((cam as THREE.PerspectiveCamera).projectionMatrix.elements, layout.distanceMm, ortho);
    const footprint = footprintRadiusMm(c.focalMm, c.fstop, c.focusDistance, layout.distanceMm, ortho);
    const rect = seenRect(mapping);
    const mapsKey = `${key}|${rect.x0.toFixed(3)},${rect.y0.toFixed(3)},${rect.x1.toFixed(3)},${rect.y1.toFixed(3)}|${footprint.toFixed(4)}`;
    const same = (a: Float32Array, b: Float32Array) => a === b || (a.length === b.length && a.every((v, i) => v === b[i]));
    const kept = this.glassMaps;
    if (!kept || kept.key !== mapsKey || !same(kept.drops, layout.drops) || !same(kept.motes, layout.motes)) {
      const grid = paneGrid(layout, rect, footprint);
      const texels = new Uint16Array(4 * grid.width * grid.height);
      for (let i = 0; i < grid.width * grid.height; i++) {
        texels[4 * i] = THREE.DataUtils.toHalfFloat(grid.data[3 * i]);
        texels[4 * i + 1] = THREE.DataUtils.toHalfFloat(grid.data[3 * i + 1]);
        texels[4 * i + 2] = THREE.DataUtils.toHalfFloat(grid.data[3 * i + 2]);
        texels[4 * i + 3] = THREE.DataUtils.toHalfFloat(1);
      }
      const texture = new THREE.DataTexture(texels, grid.width, grid.height, THREE.RGBAFormat, THREE.HalfFloatType);
      texture.minFilter = THREE.LinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.needsUpdate = true;
      this.glassMaps?.texture.dispose();
      this.glassMaps = { key: mapsKey, grid, texture, drops: layout.drops, motes: layout.motes };
    }
    const { grid, texture } = this.glassMaps!;
    const width = this.renderer!.getDrawingBufferSize(new THREE.Vector2()).x;
    let mean = 0;
    for (let i = 2; i < layout.drops.length; i += 3) mean += layout.drops[i];
    mean = layout.drops.length > 0 ? mean / (layout.drops.length / 3) : 0;
    // The scene inside a drop: blurred over about the drop's own size in the picture with its footprint.
    const sigmaPx = Math.min(64, Math.max(1, (0.5 * (mean + footprint) * width) / (2 * Math.abs(mapping.scale[0]))));
    return {
      texture,
      scale: mapping.scale,
      offset: mapping.offset,
      rect: [grid.x0, grid.y0, grid.width * grid.cell, grid.height * grid.cell],
      sigmaPx,
      dropT: dropTransmittance(layout.ior),
    };
  }

  /** O2: the engine's numbers of a camera's traced lens (main.ts asks the engine when the lens changes); null: none. */
  setLensInfo(cameraId: string, info: EngineLensInfo | null): void {
    const was = this.lensInfo;
    this.lensInfo = info ? { cameraId, info } : null;
    if (was?.info !== info) this.needsRender = true;
  }

  /** True when the Fast viewport draws a traced lens's distortion and falloff (the meter says it is an approximation). */
  drawsLensProfile(): boolean {
    const c = this.state ? this.viewCamera(this.state) : null;
    return !!c && this.lensInfo?.cameraId === c.id && !!c.optics?.traced && c.projection !== 'ORTHOGRAPHIC';
  }

  /**
   * The profile the view is drawn through: the traced lens of the camera it looks through, when the engine has told
   * its numbers (the active camera's: not a light's or another camera's view, Look through). Everything drawn over the
   * picture follows it, and every hit test inverts it (render/lens-profile.ts).
   */
  private viewProfile(cam: THREE.Camera = this.camera): LensProfile | null {
    return this.state ? this.lensProfile(cam, this.viewCamera(this.state)) : null;
  }

  /** The canvas in CSS pixels and its drawing buffer in pixels, for the profile's map. */
  private profileView(): ProfileView {
    const size = this.renderer ? this.renderer.getDrawingBufferSize(new THREE.Vector2()) : new THREE.Vector2(this.width, this.height);
    return { width: this.width, height: this.height, bufW: size.x, bufH: size.y };
  }

  /** The point of the undistorted picture (CSS pixels) that the screen shows at `x`, `y`: where a hit test casts. */
  private sourceAt(x: number, y: number): { x: number; y: number } {
    const [sx, sy] = sourceOfShown(this.viewProfile(), this.profileView(), x, y);
    return { x: sx, y: sy };
  }

  /**
   * O2: `draw` (which draws to the canvas, `autoClear` off) through the view's profile: into a target that holds what
   * the canvas would, cleared to nothing, then onto the canvas through the map. Without a profile, straight.
   */
  private throughProfile(profile: LensProfile | null, draw: () => void): void {
    const r = this.renderer;
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    this.profileSet.set(profile, size.x, size.y);
    if (!profile) {
      draw();
      return;
    }
    const samples = Math.min(this.msaaWanted, r.capabilities.maxSamples);
    if (!this.warpTarget || this.warpTarget.width !== size.x || this.warpTarget.height !== size.y || this.warpTarget.samples !== samples) {
      this.warpTarget?.dispose();
      this.warpTarget = new ScreenTarget(size.x, size.y, samples);
      // Read between its pixels: the map lands anywhere.
      this.warpTarget.texture.minFilter = THREE.LinearFilter;
      this.warpTarget.texture.magFilter = THREE.LinearFilter;
    }
    const autoClear = r.autoClear;
    r.setRenderTarget(this.warpTarget);
    r.setClearColor(0x000000, 0);
    r.clear(true, true, true);
    r.autoClear = false;
    draw();
    r.setRenderTarget(null);
    this.warpMaterial.uniforms.image.value = this.warpTarget.texture;
    r.render(this.warpScene, this.quadCamera);
    r.autoClear = autoClear;
  }

  /** The profile of camera `c`'s traced lens in drawing-buffer pixels of `cam`, when the engine has told it. */
  private lensProfile(cam: THREE.Camera, c: CameraState): LensProfile | null {
    const held = this.lensInfo;
    if (!this.renderer || !held || held.cameraId !== c.id || !c.optics?.traced || !(cam instanceof THREE.PerspectiveCamera) || c.projection === 'ORTHOGRAPHIC') return null;
    const size = this.renderer!.getDrawingBufferSize(new THREE.Vector2());
    // Pixels per unit of tangent over the focal length: pixels per millimetre of the sensor.
    const pxPerMm = (cam.projectionMatrix.elements[0] * size.x) / 2 / Math.max(1, c.focalMm);
    // The optical axis: a point straight ahead of the camera, projected (the lens shift moves it).
    const ahead = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion).add(cam.position).project(cam);
    const { table, hMaxMm } = lensProfileTable(held.info, c.focalMm);
    return { table, hMaxMm, pxPerMm, axis: [(ahead.x + 1) / 2, (ahead.y + 1) / 2] };
  }

  /** The kernels of camera `c`'s filters in drawing-buffer pixels of `cam` (the projection's scale). */
  private filterKernels(cam: THREE.Camera, c: CameraState): FilterKernel[] {
    if (!(cam instanceof THREE.PerspectiveCamera) || c.projection === 'ORTHOGRAPHIC') return [];
    const filters = filtersOf(opticsOf(c)).filter(filterActive);
    if (filters.length === 0) return [];
    const width = this.renderer!.getDrawingBufferSize(new THREE.Vector2()).x;
    // Pixels per unit of tangent: the projection's x scale over half the buffer's width.
    const ppr = (cam.projectionMatrix.elements[0] * width) / 2;
    return filters.map((f) => filterKernel(f, ppr)).filter((k): k is FilterKernel => k !== null);
  }

  /**
   * Full mode: a transparent canvas, and the selected faces drawn over the model's depth (which
   * writes no colour), so they hide behind the part like they do in Fast mode.
   */
  private drawOverlayBase(cam: THREE.Camera): void {
    this.renderer.clear();
    const tints = [this.faceOverlay, this.dropOverlay].filter((m): m is THREE.Mesh => m !== null);
    if (tints.length === 0) return;
    this.throughProfile(this.viewProfile(cam), () => this.drawTints(cam, tints));
  }

  /** The selected faces' tints over the model's depth (Full mode, `drawOverlayBase`). */
  private drawTints(cam: THREE.Camera, tints: THREE.Mesh[]): void {
    const autoClear = this.renderer.autoClear;
    const bg = this.scene.background;
    const floorVisible = this.floor.visible;
    const lightsVisible = this.lightRoot.visible;
    const gridVisible = this.grid?.visible ?? false;
    this.scene.background = null;
    this.floor.visible = false;
    this.lightRoot.visible = false;
    if (this.grid) this.grid.visible = false;
    for (const m of tints) m.visible = false;
    // K3: what the camera does not see hides nothing either.
    const hidden = [...this.objects.values()].filter((o) => o.visible && PreviewEngine.hiddenToCamera(o));
    for (const o of hidden) o.visible = false;
    this.scene.overrideMaterial = this.depthOnly;
    this.renderer.render(this.scene, cam);
    this.scene.overrideMaterial = null;
    for (const o of hidden) o.visible = true;
    this.renderer.autoClear = false;
    for (const m of tints) {
      m.visible = true;
      this.renderer.render(m, cam);
    }
    this.renderer.autoClear = autoClear;
    this.scene.background = bg;
    this.floor.visible = floorVisible;
    this.lightRoot.visible = lightsVisible;
    if (this.grid) this.grid.visible = gridVisible;
  }

  private drawOutline(cam: THREE.Camera): void {
    // K3: what is drawn over a panorama would need its projection: nothing is.
    if (this.panoramaOf()) return;
    const anySelected = [...this.objects.values()].some((o) => o.layers.isEnabled(LAYER_SELECTED) || o.layers.isEnabled(LAYER_HOVER));
    if (!anySelected) return;
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    if (!this.maskTarget || this.maskTarget.width !== size.x || this.maskTarget.height !== size.y) {
      this.maskTarget?.dispose();
      this.maskTarget = new THREE.WebGLRenderTarget(size.x, size.y);
    }
    const bg = this.scene.background;
    const floorVisible = this.floor.visible;
    const lightsVisible = this.lightRoot.visible;
    const gridVisible = this.grid?.visible ?? false;
    this.scene.background = null;
    this.floor.visible = false;
    this.lightRoot.visible = false;
    if (this.grid) this.grid.visible = false;
    this.renderer.setRenderTarget(this.maskTarget);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.clear();
    const layers = cam.layers.mask;
    this.scene.overrideMaterial = this.maskSelected;
    cam.layers.set(LAYER_SELECTED);
    this.renderer.render(this.scene, cam);
    this.renderer.autoClear = false;
    this.scene.overrideMaterial = this.maskHover;
    cam.layers.set(LAYER_HOVER);
    this.renderer.clearDepth();
    this.renderer.render(this.scene, cam);
    cam.layers.mask = layers;
    this.scene.overrideMaterial = null;
    this.scene.background = bg;
    this.floor.visible = floorVisible;
    this.lightRoot.visible = lightsVisible;
    if (this.grid) this.grid.visible = gridVisible;
    this.renderer.setRenderTarget(null);
    this.profileSet.set(this.viewProfile(cam), size.x, size.y);
    const px = Math.max(1, Math.round(this.dpr));
    this.outlineMaterial.uniforms.mask.value = this.maskTarget.texture;
    this.outlineMaterial.uniforms.texel.value.set(px / size.x, px / size.y);
    this.renderer.render(this.quadScene, this.quadCamera);
    this.renderer.autoClear = true;
  }

  // ------------------------------------------------------------------ gizmo

  /** Shows the gizmo of the move tool for some nodes (null hides it). */
  setGizmo(spec: GizmoSpec | null): void {
    const handles = spec?.handles ?? 'ALL';
    const same =
      spec &&
      this.gizmoSpec &&
      spec.space === this.gizmoSpec.space &&
      handles === (this.gizmoSpec.handles ?? 'ALL') &&
      spec.ids.length === this.gizmoSpec.ids.length &&
      spec.ids.every((id, i) => id === this.gizmoSpec!.ids[i]) &&
      sameObject(spec.object, this.gizmoSpec.object);
    if (same || (!spec && !this.gizmoSpec)) return;
    this.gizmoSpec = spec ? { ids: [...spec.ids], space: spec.space, handles, object: spec.object ?? null } : null;
    this.gizmoDragging = null;
    this.gizmo.setActive(null);
    this.gizmo.setMode(handles);
    this.placeGizmo();
  }

  private placeGizmo(): void {
    const s = this.state;
    const spec = this.gizmoSpec;
    if (s && spec?.object) {
      // A light or a camera (L4): at its position, with the aim handle at what it looks at; none on the one looked through.
      const placed = sameObject(spec.object, this.glyphSpec.lookThrough) ? null : objectFrame(s, spec.object, spec.space);
      this.gizmo.place(placed?.frame ?? null, placed?.aim ?? null);
      if (!placed) this.gizmo.setHover(null);
      this.needsRender = true;
      return;
    }
    let ids = s && spec ? movableTargets(s, spec.ids) : [];
    // Q1: a selection that the section has taken away wholly has nothing to move: no gizmo.
    if (ids.length > 0 && this.selectionRemoved(ids)) ids = [];
    const frame = s && spec && ids.length > 0 ? selectionFrame(s, ids, spec.space) : null;
    const first = s && ids[0] ? s.scene.nodes[ids[0]] : undefined;
    // A light also gets the aim handle: a line from it to its target.
    const aim = s && frame && first?.kind === 'LIGHT' && first.target ? { from: transformPoint(worldMatrix(s, first.id), [0, 0, 0]), target: first.target } : null;
    this.gizmo.place(frame, aim);
    if (!frame) this.gizmo.setHover(null);
    this.needsRender = true;
  }

  /** Q1: true when every part under `ids` lies wholly on the removed side of the section (and there is one). */
  private selectionRemoved(ids: readonly NodeId[]): boolean {
    if (!this.section.active) return false;
    let any = false;
    for (const id of ids) {
      const root = this.objects.get(id);
      if (!root) continue;
      let all = true;
      root.traverse((o) => {
        if (o instanceof THREE.Mesh && !o.userData.cap) {
          any = true;
          if (!this.section.removed(o, true)) all = false;
        }
      });
      if (!all) return false;
    }
    return any;
  }

  // ------------------------------------------------------------------ lights and cameras (L4)

  /** Which glyphs of lights and cameras to draw and what the viewport looks through (Look through). */
  setGlyphs(spec: GlyphSpec): void {
    const cur = this.glyphSpec;
    if (spec.all === cur.all && sameObject(spec.selected, cur.selected) && sameObject(spec.lookThrough, cur.lookThrough)) return;
    const lookChanged = !sameObject(spec.lookThrough, cur.lookThrough);
    this.glyphSpec = { all: spec.all, selected: spec.selected, lookThrough: spec.lookThrough };
    this.syncGlyphs();
    if (this.state && lookChanged) {
      const pose = this.poseActive ? evaluate(this.state, this.state.animation.playhead) : null;
      this.syncCamera(this.state, pose);
      // A background image or gradient fills the frame of the camera on screen, which may have another ratio (U13).
      const bg = this.state.environment.background;
      if (bg === 'BACKPLATE' || bg === 'GRADIENT') this.syncEnvironment(this.state, pose);
      if (this.gizmoSpec) this.placeGizmo();
    }
    this.needsRender = true;
  }

  private syncGlyphs(): void {
    const s = this.state;
    // F1: a camera's focus mark sits where its point is at the playhead.
    const focusMark = this.glyphSpec.selected?.kind === 'CAMERA' && this.poseActive;
    this.glyphs = s ? glyphsOf(s, { ...this.glyphSpec, pose: s && focusMark ? evaluate(s, s.animation.playhead) : null }) : [];
    const selected = this.glyphSpec.selected;
    const lines: number[] = [];
    const strong: number[] = [];
    const dots: number[] = [];
    for (const g of this.glyphs) {
      const out = sameObject(g.obj, selected) ? strong : lines;
      for (const p of g.lines) out.push(p[0], p[1], p[2]);
      for (const p of g.dots) dots.push(p[0], p[1], p[2]);
    }
    const put = (obj: THREE.LineSegments | THREE.Points, data: number[]) => {
      obj.geometry.setAttribute('position', new THREE.Float32BufferAttribute(data, 3));
      obj.geometry.computeBoundingSphere();
      obj.visible = data.length > 0;
    };
    put(this.glyphLines, lines);
    put(this.glyphSelected, strong);
    put(this.glyphDots, dots);
    // Dashes of a fortieth and gaps of a sixtieth of the part, so they read the same for a ring and a sofa.
    const size = s?.scene.partSizeMm || 200;
    this.glyphLines.material.dashSize = size / 40;
    this.glyphLines.material.gapSize = size / 60;
    if (lines.length > 0) this.glyphLines.computeLineDistances();
    this.needsRender = true;
  }

  /**
   * N6: the animation selected in the timeline: its target outlined (as the pointer outlines a part) and its track drawn
   * over the image in the theme's ink (model space; the overlay's basis turns it Y up). Null clears both.
   */
  setMotionHint(hint: MotionHint | null): void {
    const ids = hint?.highlight ?? [];
    if (ids.length !== this.motionHighlight.length || ids.some((x, i) => x !== this.motionHighlight[i])) {
      this.motionHighlight = [...ids];
      this.updateLayers();
    }
    const put = (obj: THREE.LineSegments | THREE.Points, pts: readonly Vec3[]) => {
      const data: number[] = [];
      for (const p of pts) data.push(p[0], p[1], p[2]);
      obj.geometry.setAttribute('position', new THREE.Float32BufferAttribute(data, 3));
      obj.geometry.computeBoundingSphere();
      obj.visible = data.length > 0;
    };
    put(this.motionLines, hint?.lines ?? []);
    put(this.motionDots, hint?.dots ?? []);
    this.needsRender = true;
  }

  /**
   * O4: the plane of sharp focus of a tilted lens (core/focus-plane.ts `focusPlaneHint`), over the image in the theme's
   * ink: the square translucent, its outline and grid as lines, the focus point and the picked points as dots (model
   * space; the overlay's basis turns it Y up). Null clears it.
   */
  setFocusPlane(hint: FocusPlaneHint | null): void {
    const put = (obj: THREE.LineSegments | THREE.Points | THREE.Mesh, pts: readonly Vec3[]) => {
      const data: number[] = [];
      for (const p of pts) data.push(p[0], p[1], p[2]);
      obj.geometry.setAttribute('position', new THREE.Float32BufferAttribute(data, 3));
      obj.geometry.computeBoundingSphere();
      obj.visible = data.length > 0;
    };
    const q = hint?.quad;
    put(this.focusFill, q ? [q[0], q[1], q[2], q[0], q[2], q[3]] : []);
    put(this.focusLines, hint?.lines ?? []);
    put(this.focusDots, hint?.dots ?? []);
    this.needsRender = true;
  }

  /** Where an object (a light, a camera) is on the canvas now, CSS pixels; null behind the view (for checks). */
  objectAt(obj: ViewObject): { x: number; y: number } | null {
    const s = this.state;
    const placed = s ? objectFrame(s, obj, 'GLOBAL') : null;
    if (!placed || this.width <= 0) return null;
    const cam = this.camera;
    cam.updateMatrixWorld();
    const v = toThree(placed.frame.origin).project(cam);
    if (v.z < -1 || v.z > 1) return null;
    const [x, y] = shownOfSource(this.viewProfile(cam), this.profileView(), ((v.x + 1) / 2) * this.width, ((1 - v.y) / 2) * this.height);
    return { x, y };
  }

  /** The light or camera whose glyph is under a point (CSS pixels on the canvas), or null. */
  glyphAt(x: number, y: number): ViewObject | null {
    if (this.glyphs.length === 0 || this.width <= 0 || this.poseActive) return null;
    const cam = this.camera;
    cam.updateMatrixWorld();
    const v = new THREE.Vector3();
    // O2: where the screen shows them, through a traced lens's profile.
    const profile = this.viewProfile(cam);
    const view = this.profileView();
    const project = (p: Vec3) => {
      v.copy(toThree(p)).project(cam);
      if (v.z < -1 || v.z > 1) return null;
      const [x, y] = shownOfSource(profile, view, ((v.x + 1) / 2) * this.width, ((1 - v.y) / 2) * this.height);
      return { x, y };
    };
    return pickGlyph(this.glyphs, project, x, y);
  }

  /** World millimetres per CSS pixel at a model point, for handles of a constant size on screen. */
  private worldPerPixel(p: Vec3): number {
    const cam = this.camera;
    const h = Math.max(1, this.height);
    if (cam instanceof THREE.OrthographicCamera) return (cam.top - cam.bottom) / cam.zoom / h;
    const dir = cam.getWorldDirection(new THREE.Vector3());
    const d = Math.max(1e-6, toThree(p).sub(cam.position).dot(dir));
    return (2 * d * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / h;
  }

  private sizeGizmo(): void {
    const f = this.gizmo.frame;
    if (!f) return;
    this.gizmo.setPixelSize(this.worldPerPixel(f.origin), this.worldPerPixel(this.gizmo.aimTarget ?? f.origin));
  }

  private drawGizmo(cam: THREE.Camera): void {
    if (this.panoramaOf()) return;
    const gizmo = this.gizmo.visible && !this.gizmoPosed();
    // N6: the track of the animation selected in the timeline goes over everything too, also while it plays.
    const motion = this.motionLines.visible || this.motionDots.visible || this.focusLines.visible || this.brushCursor.group.visible;
    if (!gizmo && this.glyphs.length === 0 && !motion) return;
    // The glyphs of lights and cameras (L4) go with the gizmo, over everything; while the animation plays, not the gizmo.
    const shown = this.gizmo.root.visible;
    if (!gizmo) this.gizmo.root.visible = false;
    if (gizmo) this.sizeGizmo();
    this.renderer.autoClear = false;
    this.renderer.clearDepth();
    this.throughProfile(this.viewProfile(cam), () => this.renderer.render(this.overlayScene, cam));
    this.renderer.autoClear = true;
    this.gizmo.root.visible = shown;
  }

  /** The ray through what the screen shows at `x`, `y` (CSS pixels): through a traced lens's profile, its source (O2). */
  private rayAt(x: number, y: number): THREE.Raycaster {
    // K3: through a panorama, the panorama's own ray (one that sees nothing points nowhere).
    const pano = this.panoramaOf();
    if (pano) {
      if (!this.panoramaRay(pano, x, y)) {
        this.raycaster.set(this.persp.position, this.persp.getWorldDirection(new THREE.Vector3()));
        this.raycaster.far = 0;
      }
      return this.raycaster;
    }
    this.raycaster.near = 0;
    this.raycaster.far = Infinity;
    const p = this.sourceAt(x, y);
    const ndc = new THREE.Vector2((p.x / this.width) * 2 - 1, -(p.y / this.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycaster;
  }

  /** The handle under a point (CSS pixels on the canvas), highlighted; null when none. */
  gizmoHover(x: number, y: number): GizmoHandle | null {
    if (!this.gizmo.visible || this.gizmoPosed() || this.width <= 0) {
      if (this.gizmo.setHover(null)) this.needsRender = true;
      return null;
    }
    this.sizeGizmo();
    const id = this.gizmo.pick(this.rayAt(x, y));
    if (this.gizmo.setHover(id)) this.needsRender = true;
    return id;
  }

  /** Starts a drag on the handle under a point; null when there is none. */
  gizmoBegin(x: number, y: number): GizmoHandle | null {
    const id = this.gizmoHover(x, y);
    const frame = this.gizmo.frame;
    if (!id || !frame) return null;
    const rc = this.rayAt(x, y);
    const view = normalize(fromThree(this.camera.getWorldDirection(new THREE.Vector3())));
    // The drag measures on the undistorted picture, where the gizmo is drawn before the profile (O2).
    this.gizmoDragging = new GizmoDrag(id, frame, this.gizmo.baseWorldSize, modelRay(rc, fromThree), this.sourceAt(x, y), view, this.gizmo.aimTarget, this.gizmo.handleMode === 'SCALE' ? SCALE_CUBE_AT : null);
    this.gizmo.setActive(id);
    this.needsRender = true;
    return id;
  }

  /** What the drag did so far, measured from where it began (not snapped). */
  gizmoDrag(x: number, y: number): GizmoDelta | null {
    if (!this.gizmoDragging) return null;
    return this.gizmoDragging.update(modelRay(this.rayAt(x, y), fromThree), this.sourceAt(x, y));
  }

  gizmoEnd(): void {
    this.gizmoDragging = null;
    this.gizmo.setActive(null);
    this.needsRender = true;
  }

  status(): EngineStatus {
    const msaa = this.msaa();
    // K3: an automatic exposure draws with the path tracer's last reading of its image.
    const metered = this.state && autoExposure(this.state.image) ? { meteredEv: this.exposureMeter() } : {};
    return { samples: 1, seconds: this.lastFrameMs / 1000, converged: true, device: this.device, ...metered, ...(msaa ? { msaa } : {}), ...(this.particleStats ? { particles: { ...this.particleStats } } : {}), ...(this.volumeStats ? { volumes: { ...this.volumeStats } } : {}), ...(this.smokeStats ? { smoke: { ...this.smokeStats } } : {}), ...(this.strandStats ? { strands: { ...this.strandStats } } : {}), ...(this.glassStats ? { glass: { ...this.glassStats } } : {}), ...(this.weather.shown ? { parts: { ...this.weather.shown } } : {}) };
  }

  // ------------------------------------------------------------------ ambient effects (S4a)

  /** S7: the liquids' surfacer has come (or gone): the recorded liquids draw their frame's surface. */
  refreshLiquids(): void {
    if (!this.state) return;
    this.applyLiquidGeometry(this.state, playheadPose(this.state));
    this.needsRender = true;
  }

  /** rt.wasm for the particles (null: there is none; the region boxes are drawn instead). */
  setParticleEngine(rt: RtParticleExports | null): void {
    this.particleEngine = rt;
    this.particleCache.clear();
    if (this.state) this.syncEffects(this.state);
    this.needsRender = true;
  }

  /** The effect whose region box is drawn (the one being edited), or null. */
  setSelectedEffect(id: string | null): void {
    if (this.selectedEffect === id) return;
    this.selectedEffect = id;
    if (this.state) this.syncEffects(this.state);
    this.needsRender = true;
  }

  /** The particles an effect's material shows in the preview: its colour, and whether it is clear. */
  private effectLook(e: AmbientEffect): { color: readonly number[]; clear: boolean } {
    if (e.material) {
      const p = materialPreset(e.material);
      const c = p?.params.baseColor;
      const color = Array.isArray(c) && c.length >= 3 ? (c as number[]) : [0.8, 0.8, 0.8];
      return { color, clear: p?.family === 'GLASS' };
    }
    return { color: e.ownMaterial.baseColor, clear: e.ownMaterial.kind === 'GLASS' || e.ownMaterial.transmission > 0.6 };
  }

  private clearEffects(): void {
    for (const child of [...this.effectsRoot.children]) {
      this.effectsRoot.remove(child);
      const o = child as THREE.Mesh;
      o.geometry?.dispose();
      const m = o.material;
      if (Array.isArray(m)) m.forEach((x) => x.dispose());
      else m?.dispose();
    }
  }

  /** A region box as lines (model space): dashed for the boxes drawn instead of particles, solid for the selected one. */
  private boxLines(min: readonly number[], max: readonly number[], dashed: boolean): THREE.LineSegments {
    const box = new THREE.Box3(new THREE.Vector3(min[0], min[1], min[2]), new THREE.Vector3(max[0], max[1], max[2]));
    const geo = new THREE.EdgesGeometry(new THREE.BoxGeometry(box.max.x - box.min.x || 1e-3, box.max.y - box.min.y || 1e-3, box.max.z - box.min.z || 1e-3));
    const mat = dashed
      ? new THREE.LineDashedMaterial({ color: 0x9a9a9a, transparent: true, opacity: 0.8, dashSize: 6, gapSize: 4, depthWrite: false, toneMapped: false })
      : new THREE.LineBasicMaterial({ color: 0xd0d0d0, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false });
    const lines = new THREE.LineSegments(geo, mat);
    lines.position.copy(box.getCenter(new THREE.Vector3()));
    if (dashed) lines.computeLineDistances();
    lines.renderOrder = 2;
    return lines;
  }

  /** The particles of every effect from the engine's own simulator, at most PREVIEW_PARTICLES of each. */
  /**
   * S5: haze and ground fog as three.js's exponential fog (an approximation: the fog is one colour, with no light in it, and ground fog
   * is as thick everywhere as it is over the set's height share of the way); the light shafts are not drawn (they need the light's
   * transport: Full and Render). The meter says so (`status.volumesApprox`).
   */
  private syncFog(state: ProjectState): void {
    const f = fastFog(state);
    this.volumeStats = f ? { haze: f.haze, fog: f.fog, shafts: f.shafts } : null;
    if (!f || !(f.density > 0)) {
      this.scene.fog = null;
      return;
    }
    // A fog that is lit: a light grey that takes the scatter colour.
    this.scene.fog = new THREE.FogExp2(new THREE.Color().setRGB(f.color[0], f.color[1], f.color[2], THREE.LinearSRGBColorSpace), f.density);
  }

  /**
   * S6: the baked smoke and steam as soft points, one at the middle of every voxel dense enough (its opacity the voxel's density), from the same
   * frame the engine renders: an approximation (no light in it, no shadow, no scattering), which the meter says (`status.smokeApprox`).
   */
  private syncSmoke(state: ProjectState): void {
    this.smokeStats = null;
    const grids = activeSmoke(state);
    if (grids.length === 0) return;
    let shown = 0;
    for (const g of grids) {
      const sprites = smokeSprites(g.frame, { min: g.min, max: g.max });
      if (!sprites || sprites.count === 0) continue;
      shown += sprites.count;
      const centre: Vec3 = [(g.min[0] + g.max[0]) / 2, (g.min[1] + g.max[1]) / 2, (g.min[2] + g.max[2]) / 2];
      const px = Math.min(96, Math.max(4, (sprites.cellMm * 2.4) / Math.max(1e-6, this.worldPerPixel(centre))));
      const colors = new Float32Array(sprites.count * 4);
      for (let i = 0; i < sprites.count; i++) {
        colors[4 * i] = 0.8 * g.albedo[0];
        colors[4 * i + 1] = 0.8 * g.albedo[1];
        colors[4 * i + 2] = 0.8 * g.albedo[2];
        colors[4 * i + 3] = Math.min(0.55, sprites.alpha[i] * 0.9);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(sprites.positions, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 4));
      if (!this.smokeSprite && typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        const c = canvas.getContext('2d');
        if (c) {
          const grad = c.createRadialGradient(16, 16, 0, 16, 16, 16);
          grad.addColorStop(0, 'rgba(255,255,255,1)');
          grad.addColorStop(1, 'rgba(255,255,255,0)');
          c.fillStyle = grad;
          c.fillRect(0, 0, 32, 32);
          this.smokeSprite = new THREE.CanvasTexture(canvas);
        }
      }
      const mat = new THREE.PointsMaterial({ size: px, sizeAttenuation: false, vertexColors: true, transparent: true, depthWrite: false, ...(this.smokeSprite ? { map: this.smokeSprite } : {}) });
      const points = new THREE.Points(geo, mat);
      points.frustumCulled = false;
      this.effectsRoot.add(points);
    }
    const first = state.effects.find((e) => e.enabled && e.smoke?.cache);
    const cache = first?.smoke?.cache;
    this.smokeStats = { shown, frame: cache ? Math.min(cache.frames - 1, Math.round((Math.max(0, first.time) + Math.max(0, state.animation.playhead)) * cache.fps)) : 0, frames: cache?.frames ?? 0 };
  }

  private syncEffects(state: ProjectState): void {
    this.clearEffects();
    this.syncFog(state);
    this.syncSmoke(state);
    const rt = this.particleEngine;
    const enabled = state.effects.filter((e) => e.enabled && !isAirEffect(e));
    if (enabled.length === 0) {
      this.particleStats = null;
      this.particleCache.clear();
      return;
    }
    let shown = 0;
    let total = 0;
    const live = new Set<string>();
    for (const e of enabled) {
      live.add(e.id);
      const fields = effectFxam(state, e, 0, engineParticleCap());
      total += fields.count;
      const region = effectRegion(state, e);
      if (!rt) {
        this.effectsRoot.add(this.boxLines(region.min, region.max, true));
        continue;
      }
      const n = Math.min(fields.count, PREVIEW_PARTICLES);
      const payload = fxamPayload(fields);
      const key = `${n}|${Array.from(payload).join(',')}`;
      let cached = this.particleCache.get(e.id);
      if (!cached || cached.key !== key) {
        cached = { key, data: evalParticles(rt, payload, n), shapes: undefined };
        this.particleCache.set(e.id, cached);
      }
      const data = cached.data;
      if (!data || data.length === 0) continue;
      const count = data.length / PARTICLE_FLOATS;
      shown += count;
      const look = this.effectLook(e);
      const centre: Vec3 = [(region.min[0] + region.max[0]) / 2, (region.min[1] + region.max[1]) / 2, (region.min[2] + region.max[2]) / 2];
      const perPixel = this.worldPerPixel(centre);
      // S3: each particle's shape (a mix asks the module; one shape is the effect's, or the heaviest of its mix when the
      // module cannot say), and the particles of each way of drawing them.
      const one = SHAPE_INDEX[heaviestShape(e)];
      let shapes: Uint32Array | null = null;
      if (mixWeights(e) && hasShapeExport(rt)) {
        if (cached.shapes === undefined) cached.shapes = evalShapes(rt, payload, n);
        shapes = cached.shapes;
      }
      const dots: number[] = [];
      const streaks: number[] = [];
      const drops: number[] = [];
      for (let i = 0; i < count; i++) {
        const code = shapes && i < shapes.length ? shapes[i] : one;
        (code === 2 ? streaks : code === 3 ? drops : dots).push(i);
      }
      const color = new THREE.Color().setRGB(look.color[0], look.color[1], look.color[2], THREE.LinearSRGBColorSpace);
      if (streaks.length > 0) {
        // Streaks: thin cylinders along each capsule's segment, at least a pixel wide.
        const geo = new THREE.CylinderGeometry(1, 1, 1, 5, 1, true);
        const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: look.clear ? 0.35 : 0.9, depthWrite: false });
        const mesh = new THREE.InstancedMesh(geo, mat, streaks.length);
        const m = new THREE.Matrix4();
        const q = new THREE.Quaternion();
        const up = new THREE.Vector3(0, 1, 0);
        const axis = new THREE.Vector3();
        streaks.forEach((i, k) => {
          const o = i * PARTICLE_FLOATS;
          axis.set(data[o + 4], data[o + 5], data[o + 6]);
          const length = 2 * axis.length();
          if (length > 0) q.setFromUnitVectors(up, axis.normalize());
          else q.identity();
          const r = Math.max(data[o + 3], 0.5 * perPixel);
          m.compose(new THREE.Vector3(data[o], data[o + 1], data[o + 2]), q, new THREE.Vector3(r, Math.max(length, 2 * r), r));
          mesh.setMatrixAt(k, m);
        });
        mesh.instanceMatrix.needsUpdate = true;
        mesh.frustumCulled = false;
        this.effectsRoot.add(mesh);
      }
      if (drops.length > 0) {
        // S3, drops: the engine's outline turned about each drop's axis (its body at the particle's centre, the tip
        // along the axis), stretched to the drop's own length, never under half a pixel wide.
        const tail = Math.max(1e-3, e.dropTail);
        const outline = dropOutline(tail, e.dropTip).map(([x, y]) => new THREE.Vector2(x, y));
        const geo = new THREE.LatheGeometry(outline, 10);
        const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: look.clear ? 0.45 : 0.95, depthWrite: false });
        const mesh = new THREE.InstancedMesh(geo, mat, drops.length);
        const m = new THREE.Matrix4();
        const q = new THREE.Quaternion();
        const up = new THREE.Vector3(0, 1, 0);
        const axis = new THREE.Vector3();
        const tint = new THREE.Color();
        drops.forEach((i, k) => {
          const o = i * PARTICLE_FLOATS;
          axis.set(data[o + 4], data[o + 5], data[o + 6]);
          const length = axis.length();
          if (length > 0) q.setFromUnitVectors(up, axis.clone().normalize());
          else q.identity();
          const real = data[o + 3];
          const r = Math.max(real, 0.5 * perPixel);
          // The outline's tip sits `tail` body radii up: this drop's own length over it.
          const stretch = real > 0 && length > 0 ? length / (real * tail) : 1;
          m.compose(new THREE.Vector3(data[o], data[o + 1], data[o + 2]), q, new THREE.Vector3(r, r * stretch, r));
          mesh.setMatrixAt(k, m);
          const t = previewTint(tintSeed(data, i), e.palette, e.tintVar);
          mesh.setColorAt(k, tint.setRGB(t[0], t[1], t[2], THREE.LinearSRGBColorSpace));
        });
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.frustumCulled = false;
        this.effectsRoot.add(mesh);
      }
      if (dots.length > 0) {
        // Dots: as wide as the particle at the region's centre, never under a pixel and a half.
        const positions = new Float32Array(dots.length * 3);
        const colors = new Float32Array(dots.length * 3);
        dots.forEach((i, k) => {
          const o = i * PARTICLE_FLOATS;
          positions[k * 3] = data[o];
          positions[k * 3 + 1] = data[o + 1];
          positions[k * 3 + 2] = data[o + 2];
          const tint = previewTint(tintSeed(data, i), e.palette, e.tintVar);
          for (let c = 0; c < 3; c++) colors[k * 3 + c] = look.color[c] * tint[c];
        });
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        const px = Math.min(16, Math.max(1.5, e.sizeMm / Math.max(1e-6, perPixel)));
        const mat = new THREE.PointsMaterial({ size: px * this.dpr, sizeAttenuation: false, vertexColors: true, map: this.disc, transparent: true, opacity: look.clear ? 0.5 : 1, depthWrite: false, alphaTest: 0.05 });
        const points = new THREE.Points(geo, mat);
        points.frustumCulled = false;
        this.effectsRoot.add(points);
      }
    }
    for (const id of [...this.particleCache.keys()]) if (!live.has(id)) this.particleCache.delete(id);
    // The effect being edited shows its region.
    const sel = enabled.find((e) => e.id === this.selectedEffect);
    if (sel && rt) {
      const r = effectRegion(state, sel);
      this.effectsRoot.add(this.boxLines(r.min, r.max, false));
    }
    // While rt.wasm loads the boxes stand in for the particles and the meter waits.
    this.particleStats = rt === undefined ? null : { shown, total, boxesOnly: rt === null };
  }

  // ------------------------------------------------------------------ paint (E7c)

  /** A stroke in progress: the mask rows it wrote go to the part's overlay at once (see `PaintOverlays.live`). */
  paintLive(part: NodeId, layer: string, written: { tiles: Iterable<[number, Uint8Array]>; rows: readonly number[] }): void {
    this.paintOverlays.live(part, layer, written, this.objects);
    this.needsRender = true;
  }

  /** E7c: puts the brush's ring on the surface (scene units, Z up), or takes it away. */
  setBrushCursor(spec: CursorSpec | null): void {
    // The overlay root is the model's own space (Z up), as the gizmo's is: the picked point goes in as it is.
    this.brushCursor.place(spec, (v) => new THREE.Vector3(v[0], v[1], v[2]));
    this.needsRender = true;
  }

  /** How much the overlays have done (the bench and the tests): created, restyled, uploads, rows uploaded. */
  paintStats(): Readonly<{ created: number; restyled: number; uploads: number; rowsUploaded: number }> {
    return this.paintOverlays.stats;
  }

  /**
   * The length (scene units, mm) one pixel of the view is worth at a world point: the brush's radius in pixels becomes a
   * radius on the surface from this, with no second pick. A perspective view by the point's depth along the view, an
   * orthographic one by its zoom. Null with no view yet.
   */
  unitsPerPixel(point: Vec3): number | null {
    return this.state && this.height > 0 ? this.worldPerPixel(point) : null;
  }

  // ------------------------------------------------------------------ pick

  /**
   * What is under a point (CSS pixels on the canvas). Through a traced lens's profile the ray goes through the point of
   * the undistorted picture that the screen shows there (O2, `rayAt`): the part drawn under the cursor.
   */
  pick(x: number, y: number): PickHit | null {
    if (!this.state || this.width <= 0) return null;
    this.rayAt(x, y);
    const visible = (o: THREE.Object3D): boolean => {
      for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
      return true;
    };
    // Q1: through a section, what is cut away takes no click, and the cap of a cut solid is the solid: the caps' meshes
    // join the ray's, the back of a closed solid being what the engine reads as the cut (`firstKept`).
    // K3: what the camera does not see takes no click either.
    const meshes = [...this.objects.values(), ...this.section.capMeshes()].filter((o) => o instanceof THREE.Mesh && visible(o) && !PreviewEngine.hiddenToCamera(o));
    const found = this.section.firstKept(this.raycaster.intersectObjects(meshes, false), this.raycaster.ray);
    if (!found) return null;
    const { hit, cap } = found;
    const face = hit.face;
    if (!face) return null;
    const node = hit.object.userData.nodeId as NodeId;
    if (cap) {
      const n = fromThree(cap.normal);
      return { node, face: hit.faceIndex ?? 0, point: fromThree(cap.point), normal: [n[0], n[1], n[2]] };
    }
    const normal = face.normal.clone().transformDirection(hit.object.matrixWorld);
    const n = fromThree(normal);
    return { node, face: hit.faceIndex ?? 0, point: fromThree(hit.point), normal: [n[0], n[1], n[2]] };
  }

  /**
   * L10: the triangles of part `node` whose centre is within `radius` (mm) of `point` (model space), in model space: the
   * neighbourhood the smoothed normal of a Direct placement is averaged over (core/light-placement.ts). Null for a node that
   * is not a mesh of the view. A scan of the part's triangles, once per click.
   */
  surfaceTriangles(node: NodeId, point: Vec3, radius: number): Triangle[] | null {
    const obj = this.objects.get(node);
    if (!(obj instanceof THREE.Mesh) || !this.state) return null;
    this.modelRoot.updateMatrixWorld(true);
    obj.updateWorldMatrix(true, false);
    const pos = obj.geometry.getAttribute('position');
    if (!pos) return null;
    const index = obj.geometry.getIndex();
    const count = index ? index.count : pos.count;
    const m = obj.matrixWorld;
    const v = new THREE.Vector3();
    const world = (i: number): Vec3 => fromThree(v.fromBufferAttribute(pos, index ? index.getX(i) : i).applyMatrix4(m));
    const out: Triangle[] = [];
    const r2 = radius * radius;
    for (let i = 0; i + 2 < count; i += 3) {
      const a = world(i);
      const b = world(i + 1);
      const c = world(i + 2);
      const cx = (a[0] + b[0] + c[0]) / 3 - point[0];
      const cy = (a[1] + b[1] + c[1]) / 3 - point[1];
      const cz = (a[2] + b[2] + c[2]) / 3 - point[2];
      if (cx * cx + cy * cy + cz * cz <= r2) out.push([a, b, c]);
    }
    return out;
  }

  /** F1: a material that takes rays on both faces, for `pickAlong` (the engine's triangles have no back). */
  private readonly bothSides = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });

  /**
   * F1, focus with a click: what the ray from `origin` along `dir` (model space: the engine's chief ray of the clicked
   * pixel, render/focus-pick.ts) meets first, as the engine sees it: every visible part through both faces of each
   * triangle (the engine's are two-sided; the view draws the front ones only, so a part seen from behind, or a face
   * whose normal points away, let the old pick through to what lay behind it), and through a section what it keeps
   * (`firstKept`, the caps included). Null when it meets nothing.
   */
  pickAlong(origin: Vec3, dir: Vec3): PickHit | null {
    if (!this.state) return null;
    const o = toThree(origin);
    const d = toThree(dir).normalize();
    if (![o.x, o.y, o.z, d.x, d.y, d.z].every(Number.isFinite)) return null;
    this.raycaster.set(o, d);
    this.raycaster.near = 0;
    this.raycaster.far = Infinity;
    const visible = (obj: THREE.Object3D): boolean => {
      for (let p: THREE.Object3D | null = obj; p; p = p.parent) if (!p.visible) return false;
      return true;
    };
    this.modelRoot.updateMatrixWorld(true);
    const meshes = [...this.objects.values(), ...this.section.capMeshes()].filter((m): m is THREE.Mesh => m instanceof THREE.Mesh && visible(m));
    // Both faces: each part casts with a two-sided material (one material for all its groups: every triangle counts).
    // While a section cuts, the parts' materials are two-sided already and the caps decide the cut (`firstKept`).
    const swap = this.section.active ? [] : meshes;
    const own = swap.map((m) => m.material);
    for (const m of swap) m.material = this.bothSides;
    let hits: THREE.Intersection[];
    try {
      hits = this.raycaster.intersectObjects(meshes, false);
    } finally {
      swap.forEach((m, i) => (m.material = own[i]));
    }
    const found = this.section.firstKept(hits, this.raycaster.ray);
    if (!found || !found.hit.face) return null;
    const { hit, cap } = found;
    const node = hit.object.userData.nodeId as NodeId;
    if (cap) {
      const n = fromThree(cap.normal);
      return { node, face: hit.faceIndex ?? 0, point: fromThree(cap.point), normal: [n[0], n[1], n[2]] };
    }
    const n = fromThree(hit.face!.normal.clone().transformDirection(hit.object.matrixWorld));
    return { node, face: hit.faceIndex ?? 0, point: fromThree(hit.point), normal: [n[0], n[1], n[2]] };
  }

  // ------------------------------------------------------------------ box selection

  /** How the parts are projected as they are drawn now (core/box-select.ts): the viewport's size and a matrix for each part. */
  projection(): Projection | null {
    // K3: a panorama is not a projective image: no box selection through it.
    if (!this.state || this.width <= 0 || this.panoramaOf()) return null;
    const cam = this.camera;
    cam.updateMatrixWorld();
    const viewProj = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    // O2: the parts are where the screen shows them, through a traced lens's profile.
    const profile = this.viewProfile(cam);
    const view = this.profileView();
    return {
      width: this.width,
      height: this.height,
      ...(profile ? { shown: (x: number, y: number) => shownOfSource(profile, view, x, y) } : {}),
      mvp: (id) => {
        const obj = this.objects.get(id);
        // Q1: a part the section cuts away entirely is not there to select.
        // K3: nor one the camera does not see.
        if (!(obj instanceof THREE.Mesh) || this.section.removed(obj, true) || PreviewEngine.hiddenToCamera(obj)) return null;
        obj.updateWorldMatrix(true, false);
        return new THREE.Matrix4().multiplyMatrices(viewProj, obj.matrixWorld).elements.slice();
      },
    };
  }

  private idTarget: THREE.WebGLRenderTarget | null = null;
  private readonly idBlack = new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.DoubleSide, toneMapped: false });
  private readonly idColours = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, toneMapped: false });

  /**
   * The triangles of a part that show in a rectangle (CSS pixels), found by drawing the scene into an offscreen
   * target with a flat colour for each: the other parts in black (they hide what is behind them), the part with the
   * number of each triangle in its colour (and its own triangles hiding each other, as they do on the screen).
   * A pixel counts when the four around it show the same triangle: the one-pixel lines along a silhouette, where
   * the faces behind a ridge peep out by the rasterizer's rounding, are not what the person sees.
   * Null when it cannot be drawn (too many triangles to number, no geometry).
   */
  visibleTriangles(part: NodeId, rect: Rect): Set<number> | null {
    const state = this.state;
    const obj = this.objects.get(part);
    const node = state?.scene.nodes[part];
    const data = node?.mesh ? getMesh(node.mesh.id) : undefined;
    if (!state || !(obj instanceof THREE.Mesh) || !data || this.width <= 0 || this.height <= 0) return null;
    const T = Math.floor(data.indices.length / 3);
    if (T === 0 || T >= 0xffffff) return null;
    const W = Math.max(1, Math.round(this.width));
    const H = Math.max(1, Math.round(this.height));
    if (!this.idTarget || this.idTarget.width !== W || this.idTarget.height !== H) {
      this.idTarget?.dispose();
      this.idTarget = new THREE.WebGLRenderTarget(W, H, { magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter, depthBuffer: true });
    }
    // The rectangle in target pixels, and a ring of one more around it for the pixels at its border.
    const x0 = Math.min(W - 1, Math.max(0, Math.floor(rect.x0)));
    const x1 = Math.min(W, Math.max(x0 + 1, Math.ceil(rect.x1)));
    const y0 = Math.min(H - 1, Math.max(0, Math.floor(rect.y0)));
    const y1 = Math.min(H, Math.max(y0 + 1, Math.ceil(rect.y1)));
    const rx0 = Math.max(0, x0 - 1);
    const rx1 = Math.min(W, x1 + 1);
    const ry0 = Math.max(0, y0 - 1);
    const ry1 = Math.min(H, y1 + 1);
    // The part with an id in the colour of each triangle (not indexed: a colour for each corner).
    const pos = new Float32Array(T * 9);
    const col = new Uint8Array(T * 9);
    for (let t = 0; t < T; t++) {
      const id = t + 1;
      for (let k = 0; k < 3; k++) {
        const v = data.indices[3 * t + k];
        pos.set(data.positions.subarray(3 * v, 3 * v + 3), 9 * t + 3 * k);
        col[9 * t + 3 * k] = id & 255;
        col[9 * t + 3 * k + 1] = (id >> 8) & 255;
        col[9 * t + 3 * k + 2] = (id >> 16) & 255;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3, true));
    const ids = new THREE.Mesh(g, this.idColours);
    ids.frustumCulled = false;
    obj.add(ids);
    const r = this.renderer;
    const cam = this.camera;
    const was = { bg: this.scene.background, floor: this.floor.visible, lights: this.lightRoot.visible, grid: this.grid?.visible ?? false, part: obj.visible, faces: this.faceOverlay?.visible ?? false, drop: this.dropOverlay?.visible ?? false };
    const found = new Set<number>();
    try {
      this.scene.background = null;
      this.floor.visible = false;
      this.lightRoot.visible = false;
      if (this.grid) this.grid.visible = false;
      if (this.faceOverlay) this.faceOverlay.visible = false;
      if (this.dropOverlay) this.dropOverlay.visible = false;
      r.setRenderTarget(this.idTarget);
      r.setClearColor(0x000000, 1);
      r.clear();
      // Everything else is the occluder (K3: but what the camera does not see); the part is drawn after it, with its ids.
      ids.visible = false;
      obj.visible = false;
      const hidden = [...this.objects.values()].filter((o) => o !== obj && o.visible && PreviewEngine.hiddenToCamera(o));
      for (const o of hidden) o.visible = false;
      this.scene.overrideMaterial = this.idBlack;
      r.autoClear = false;
      r.render(this.scene, cam);
      this.scene.overrideMaterial = null;
      for (const o of hidden) o.visible = true;
      // Only `ids` (the part's child) is drawn now, as the root, over the depth of the rest.
      ids.visible = true;
      obj.visible = true;
      r.render(ids, cam);
      // O2: the pixel of the id pass that each pixel of the screen shows (through a traced lens's profile, its
      // source; otherwise itself), and the block of the id pass they need.
      const profile = this.viewProfile(cam);
      const view = this.profileView();
      const rw = rx1 - rx0;
      const src = new Int32Array(rw * (ry1 - ry0) * 2);
      let sx0 = profile ? W : rx0;
      let sx1 = profile ? 0 : rx1;
      let sy0 = profile ? H : ry0;
      let sy1 = profile ? 0 : ry1;
      for (let y = ry0; y < ry1; y++) {
        for (let x = rx0; x < rx1; x++) {
          let a = x;
          let b = y;
          if (profile) {
            const [sx, sy] = sourceOfShown(profile, view, ((x + 0.5) * this.width) / W, ((y + 0.5) * this.height) / H);
            a = Math.min(W - 1, Math.max(0, Math.floor((sx * W) / this.width)));
            b = Math.min(H - 1, Math.max(0, Math.floor((sy * H) / this.height)));
            sx0 = Math.min(sx0, a);
            sx1 = Math.max(sx1, a + 1);
            sy0 = Math.min(sy0, b);
            sy1 = Math.max(sy1, b + 1);
          }
          const k = ((y - ry0) * rw + (x - rx0)) * 2;
          src[k] = a;
          src[k + 1] = b;
        }
      }
      const pw = sx1 - sx0;
      const ph = sy1 - sy0;
      const buf = new Uint8Array(pw * ph * 4);
      r.readRenderTargetPixels(this.idTarget, sx0, H - sy1, pw, ph, buf);
      // Rows of the buffer run bottom up; `at` reads the id a pixel of the screen shows by its coordinates (-1 outside
      // the target).
      const at = (x: number, y: number): number => {
        if (x < 0 || y < 0 || x >= W || y >= H) return -1;
        const k = ((y - ry0) * rw + (x - rx0)) * 2;
        const i = ((sy1 - 1 - src[k + 1]) * pw + (src[k] - sx0)) * 4;
        return buf[i] | (buf[i + 1] << 8) | (buf[i + 2] << 16);
      };
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const id = at(x, y);
          if (id <= 0 || id > T || found.has(id - 1)) continue;
          // A neighbour outside the target does not count against the pixel (the face runs off the screen).
          const same = (nx: number, ny: number) => {
            const n = at(nx, ny);
            return n === id || n === -1;
          };
          if (same(x - 1, y) && same(x + 1, y) && same(x, y - 1) && same(x, y + 1)) found.add(id - 1);
        }
      }
    } finally {
      this.scene.overrideMaterial = null;
      r.setRenderTarget(null);
      r.autoClear = true;
      r.setClearColor(0x000000, 0);
      this.scene.background = was.bg;
      this.floor.visible = was.floor;
      this.lightRoot.visible = was.lights;
      if (this.grid) this.grid.visible = was.grid;
      obj.visible = was.part;
      if (this.faceOverlay) this.faceOverlay.visible = was.faces;
      if (this.dropOverlay) this.dropOverlay.visible = was.drop;
      ids.removeFromParent();
      g.dispose();
      this.needsRender = true;
    }
    return found;
  }

  // ------------------------------------------------------------------ render

  async render(opts: RenderOptions): Promise<ImageBitmap> {
    const s = this.state;
    if (!s || !this.renderer) throw new Error('engine not ready');
    if (opts.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    const gl = this.renderer.getContext();
    const max = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number;
    if (opts.width > max || opts.height > max) throw new Error(`${opts.width} × ${opts.height} > ${max}`);
    opts.onProgress?.({ jobId: null, progress: 0, samples: 0, seconds: 0 });
    // Let the progress paint before the (blocking) render.
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    if (opts.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    const t0 = performance.now();
    const cam = (opts.camera && s.camera.cameras[opts.camera]) || activeCamera(s);
    const bg = this.scene.background;
    // The floor grid is a working aid: never in a picture.
    const gridVisible = this.grid?.visible ?? false;
    if (this.grid) this.grid.visible = false;
    const out = document.createElement('canvas');
    out.width = opts.width;
    out.height = opts.height;
    let stillPlate: THREE.Texture | null = null;
    try {
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(opts.width, opts.height, false);
      if (this.renderer.domElement.width !== opts.width || gl.drawingBufferWidth !== opts.width || gl.drawingBufferHeight !== opts.height) {
        throw new Error(`${opts.width} × ${opts.height}`);
      }
      this.placeCamera(cam, opts.width, opts.height, opts.width, opts.height, false);
      // A picture's background image fills the whole picture (it is the output frame).
      const plate = !opts.transparent && s.environment.background === 'BACKPLATE' ? this.plateImage(s) : null;
      const whole = { x: 0, y: 0, width: opts.width, height: opts.height };
      if (plate) {
        stillPlate = backgroundTexture(plateCanvas(plate, s.environment.backplateFit, s.environment.color, opts.width, opts.height, whole));
        this.scene.background = stillPlate;
      } else if (!opts.transparent && s.environment.background === 'GRADIENT') {
        const g = s.environment.gradient;
        stillPlate = backgroundTexture(gradientCanvas(g.top, g.bottom, s.environment.color, opts.width, opts.height, whole));
        this.scene.background = stillPlate;
      }
      if (opts.transparent) this.scene.background = null;
      this.renderer.setClearColor(0x000000, 0);
      const three = cam.projection === 'ORTHOGRAPHIC' ? this.ortho : this.persp;
      // K3: a panorama through its six cube faces, the output frame the whole picture.
      if (isPanoramic(cam.projection)) this.drawPanorama(cam, opts.width, opts.height, false);
      else if (!this.drawFiltered(three, cam, this.finishDraw(cam, false))) this.renderer.render(this.scene, three);
      out.getContext('2d')!.drawImage(this.renderer.domElement, 0, 0);
    } finally {
      this.scene.background = bg;
      stillPlate?.dispose();
      if (this.grid) this.grid.visible = gridVisible;
      this.renderer.setPixelRatio(this.dpr);
      this.renderer.setSize(this.width, this.height, false);
      this.syncCamera(s, this.poseActive ? evaluate(s, s.animation.playhead) : null);
      this.needsRender = true;
    }
    const seconds = (performance.now() - t0) / 1000;
    opts.onProgress?.({ jobId: null, progress: 1, samples: 1, seconds });
    return createImageBitmap(out);
  }

  // ------------------------------------------------------------------ AI frame (phase X4)

  /** The visible parts as the passes draw them: mesh, node and the material key of every group (see PassMesh). */
  private passMeshes(): PassMesh[] {
    const s = this.state;
    if (!s) return [];
    this.scene.updateMatrixWorld(true);
    const visible = (o: THREE.Object3D): boolean => {
      for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
      return true;
    };
    const out: PassMesh[] = [];
    for (const [id, obj] of this.objects) {
      const node = s.scene.nodes[id];
      if (!node || !(obj instanceof THREE.Mesh) || !node.mesh || !visible(obj)) continue;
      const ids = obj.geometry.userData.materialIds as (string | null)[] | undefined;
      // Group 0 is the part's own material (assignMaterials); the others are the face materials, as they appeared.
      const keys = ids ? ids.map((m, i) => (i === 0 ? (node.material ?? null) : m)) : [node.material ?? null];
      out.push({ mesh: obj, node: id, keys });
    }
    return out;
  }

  /**
   * A frame for the AI step (AI-POST.md §4): the picture of a camera at `width × height` as the Fast mode
   * draws it (8-bit sRGB, straight RGBA, rows from the top; null when `colour` is off, for a picture the
   * path tracer draws) and the passes of §7.4 drawn at the same size from the same camera. `ids` come from
   * the engine's scene (`projectScene(...).ids`), so the part and material ids are the engine's.
   */
  aiFrame(opts: { width: number; height: number; camera?: string; ids: PassIds; colour: boolean; passes?: readonly PassKey[] }): { rgba: Uint8ClampedArray | null; passes: RenderPasses } {
    const s = this.state;
    if (!s || !this.renderer) throw new Error('engine not ready');
    const gl = this.renderer.getContext();
    const max = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number;
    if (opts.width > max || opts.height > max) throw new Error(`${opts.width} × ${opts.height} > ${max}`);
    const cam = (opts.camera && s.camera.cameras[opts.camera]) || activeCamera(s);
    const bg = this.scene.background;
    const gridVisible = this.grid?.visible ?? false;
    if (this.grid) this.grid.visible = false;
    try {
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(opts.width, opts.height, false);
      this.placeCamera(cam, opts.width, opts.height, opts.width, opts.height, false);
      const three = cam.projection === 'ORTHOGRAPHIC' ? this.ortho : this.persp;
      let rgba: Uint8ClampedArray | null = null;
      if (opts.colour) {
        if (gl.drawingBufferWidth !== opts.width || gl.drawingBufferHeight !== opts.height) throw new Error(`${opts.width} × ${opts.height}`);
        this.renderer.setClearColor(0x000000, 0);
        this.renderer.render(this.scene, three);
        const out = document.createElement('canvas');
        out.width = opts.width;
        out.height = opts.height;
        const g = out.getContext('2d', { willReadFrequently: true })!;
        g.drawImage(this.renderer.domElement, 0, 0);
        rgba = g.getImageData(0, 0, opts.width, opts.height).data;
      }
      // The images of three.js's axes in model space: the one place the Y-up is undone (toThree's inverse).
      const axes = [fromThree(new THREE.Vector3(1, 0, 0)), fromThree(new THREE.Vector3(0, 1, 0)), fromThree(new THREE.Vector3(0, 0, 1))] as const;
      const passes = drawPasses({
        renderer: this.renderer,
        camera: three,
        meshes: this.passMeshes(),
        ids: opts.ids,
        width: opts.width,
        height: opts.height,
        lens: lensOf(cam),
        axes,
        passes: opts.passes ?? [],
      });
      return { rgba, passes };
    } finally {
      this.scene.background = bg;
      if (this.grid) this.grid.visible = gridVisible;
      this.renderer.setPixelRatio(this.dpr);
      this.renderer.setSize(this.width, this.height, false);
      this.syncCamera(s, this.poseActive ? evaluate(s, s.animation.playhead) : null);
      this.needsRender = true;
    }
  }

  /** The viewport as it is now (one fresh frame), PNG. */
  capture(): Promise<Blob | null> {
    this.needsRender = true;
    this.frame();
    return new Promise((resolve) => this.renderer.domElement.toBlob((b) => resolve(b), 'image/png'));
  }

  dispose(): void {
    this.controls?.dispose();
    this.clearEffects();
    for (const m of this.scattered) m.dispose();
    for (const l of this.strandLines) {
      l.geometry.dispose();
      (l.material as THREE.Material).dispose();
    }
    this.gizmo.dispose();
    this.mirror.dispose();
    for (const g of this.geometries.values()) g.dispose();
    for (const m of this.allMaterials()) m.dispose();
    for (const m of this.knotMaterials.values()) m.dispose();
    this.paintOverlays.dispose();
    this.brushCursor.dispose();
    this.section.dispose();
    this.panorama.dispose();
    for (const m of this.hiddenMaterials.values()) m.dispose();
    this.textures.dispose();
    this.envTexture?.dispose();
    this.envMap?.dispose();
    this.maskTarget?.dispose();
    this.filterPass.dispose();
    this.glassMaps?.texture.dispose();
    this.pmrem?.dispose();
    this.plateTexture?.dispose();
    this.renderer?.dispose();
  }
}
