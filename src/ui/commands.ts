// Commands: what buttons, the palette and the keyboard do. Each builds an
// action with a readable bilingual label and dispatches it; commands that
// need an inline confirmation return a ConfirmSpec for the caller to show
// where the user acted (UI.md §4.3).

import { makeLineDrawing } from './line-drawing-run';
import { materialPreset } from '../data/materials';
import { arParts, type ArFormat, type ArOptions } from '../core/ar-export';
import { hdriLibrary } from '../data/hdris';
import { envRecipe, type EnvPin } from '../data/environments';
import { highlightPosition, MAX_ENV_PINS, newPin, PIN_LIMITS, pinsOf, withAdded, withChanged, withRemoved, type PinShape } from '../core/env-pins';
import { STUDIO_PRESETS, studioPreset } from '../data/studios';
import type { DoctorCheckKey, IesRef, Label, Lang, SceneType, StudioPreset } from '../data/types';
import { sceneTypeEntry } from '../data/scene-types';
import { aiFileName } from '../core/ai-post';
import { aiImagesOf, aiVariantsOf } from '../core/results';
import { activeCamera, type CameraId, type CameraState, type FocusMode } from '../core/camera';
import { guidesOff, toggleGuide as toggleGuideChoice, toggleSpiralFlip as toggleSpiralFlipChoice, type GuideKey } from '../core/composition';
import { playheadPose } from '../core/animation';
import { opticsOf } from '../core/optics';
import type { TracedLens } from '../core/traced-lens';
import { buildExample, EXAMPLE_KEYS, type ExampleKey } from '../core/example';
import {
  applyImportOptions,
  centrePivot,
  defaultImportOptions,
  fitTextureBudget,
  withoutImages,
  ImportError,
  releaseImport,
  TESSELLATION_PRESETS,
  tessellationOf,
  tessellationPreset,
  type ImportDetected,
  type ImportMessage,
  type ImportOptions,
  type ImportPayload,
  type ImportProgress,
  type ImportTexture,
} from '../core/import-options';
import { imageByteSize, registerTextureImage } from '../core/texture-images';
import { textureImages } from '../core/textures';
import {
  addItem,
  cleanName,
  emptyLibrary,
  customSetupOf,
  findItem,
  fromCurrentProductType,
  fromCurrentRig,
  fromCameraLens,
  fromCurrentStudio,
  fromMaterialInstance,
  opticsWithLensItem,
  instanceFromItem,
  libraryIsEmpty,
  migrateSavedStudios,
  presetOfItem,
  removeItem,
  renameItem,
  savedStudioOf,
  allItems,
  type ImportResult,
  type Library,
  type LibraryItem,
  type LibraryKind,
  type LensItem,
} from '../core/library';
import { IES_MAX_BYTES, iesTextOf, parseIes, type IesError } from '../core/ies';
import { smoothRadius, smoothedNormal, directPlacement } from '../core/light-placement';
import { LIBRARY_PREFIX, isLibraryKey, presetRefOf, typeLightsUntouched, type NewLightKind } from '../core/lighting';
import { resolvePreset } from '../core/rig';
import { activeSet, setBackground, type SetPieceNames } from '../core/sets';
import { PREVIOUS_LIGHTS, previousLights, type PreviousLights } from '../core/previous-lights';
import { activeSetupFilters, lightsStyleOf, setupGroup, setupMatches } from '../core/setup-groups';
import { lightSetup } from '../data/light-setups';
import { isProjectName, PROJECT_EXTENSION } from '../core/project-names';
import { focusCameraOf, focusModeAction, focusObjectAction, lookThroughCamera, objectOf, sameObject, selectedObject, type ViewObject } from '../core/view-objects';
import { boxCenter, isEmptyBox } from '../core/math';
import { actionParts, assignAction, inventoryFor, partMaterials, type MaterialId } from '../core/materials';
import { imageIdsInUse, retainImages } from '../core/images';
import { retainMedia } from '../core/media';
import { embeddedImageIds, studiosToAdopt } from '../core/job-studios';
import { dropAction, type AssignAction, type DroppedMaterial, type DropTarget } from '../core/material-drop';
import { applyBox, facesInBox, itemsInBox, type BoxCombine, type BoxMode, type Rect } from '../core/box-select';
import { cadFaceRegion } from '../core/faces';
import { getMesh, retainMeshes } from '../core/meshes';
import { retainTiles, tilesInUse } from '../core/paint';
import { planBake, useBakedPatch, type BakeRequest } from '../core/env-bake';
import { boundsOf, hasProduct, meshIdsInUse, resolvePick, partsUnder, selectedNodes, type ModelPayload, type NodeId, type SelectionLevel } from '../core/scene';
import {
  cameraLookAt,
  defaultPatternParams,
  hasCadFaces,
  movableTargets,
  partsWithMaterial,
  type PatternSpec,
  type PivotMode,
  type Space,
} from '../core/transform';
import { fitSweep, placePrimitive, primitivesUnder } from '../core/primitive-ops';
import { addLensStack as addLensStackToStore, buildLensStack, normalizeLensStack, type LensStackNames, type LensStackOptions } from '../core/lens-stack';
import { lensPrescription } from '../data/lenses';
import { hiddenWall, placeRoom, wallToHide, type RoomAction, type RoomNames } from '../core/room-ops';
import { normalizeRoom, ROOM_PIECES, type OpeningKind, type RoomOpening, type RoomSpec, type RoomStyle, type RoomSurface, type RoomView } from '../core/room';
import { readTextureFile } from './texture-commands';
import type { PrimitiveKind } from '../data/primitives';
import type { Vec3 } from '../core/math';
import { createInitialState, type EnvironmentState, type ProjectState, type ThemeSetting } from '../core/store';
import {
  importIsSure,
  isSection,
  resetSection,
  resetSetting,
  SETTING_ROWS,
  withImportDefaults,
  withProjectDefaults,
  withSetting,
  type SectionId,
  type SettingKey,
  type Settings,
} from '../core/settings';
import { patchSettings, settingsOf, type RenderSettings } from '../core/render';
import { denoiseIn, toggledViewportDenoise } from '../core/caustics';
import { doctorCheck } from '../data/doctor';
import type { OutputSpec } from '../data/output-templates';
import { showFirstRunChooser } from '../core/models';
import type { ConfirmSpec } from './components/widgets';
import { downloadBlob } from './dom';
import { cameraLabel, cameraName, dyn, lightName, materialLabel, materialName, presetLabel, primitiveParamKey, setupLabel, studioLabel, targetLabel, thumbKey } from './names';
import type { Ctx } from './reactive';
import { isRendering, pauseQueue, queueMode, runOnly, startQueue, stopJob, studiosForJobs } from './render-queue';
import { effectiveMode, type CadReadState, type PendingImport, type Tool, type ViewportMode } from './ui-state';
import { L, formatClock, formatNumber, getLang, t, tIn, type StringKey } from './strings';
import { freeName, VARIANT_LIMITS, variantById } from '../core/variants';
import { needsSheet, type ModelLink } from '../core/live-link';
import { modelsOf, recordOptions, replaceModel, replaceOptions, planReplace, type ReplaceChoice } from '../core/reimport';

export type { ConfirmSpec };

// --- Project ---------------------------------------------------------------

export function exampleNames(): Record<ExampleKey, string> {
  const out = {} as Record<ExampleKey, string>;
  for (const k of EXAMPLE_KEYS) out[k] = t(dyn(`example.${k}`));
  return out;
}

export function loadExample(ctx: Ctx): void {
  const { store } = ctx;
  store.transaction(L('undo.example'), () => {
    store.dispatch({ type: 'scene/addModel', payload: buildExample(exampleNames()), replace: true });
    store.dispatch({ type: 'camera/frame' });
    // L6: the set in force (chosen, or the product type's own) dresses the product that came in.
    store.dispatch({ type: 'studio/fitSet', names: setPieceNames() });
  });
  ctx.ui.set({ importMessage: null });
}

/** Opens the system file picker. */
export function pickFiles(accept: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    input.addEventListener('change', () => {
      resolve(input.files ? [...input.files] : []);
      input.remove();
    });
    document.body.appendChild(input);
    input.click();
  });
}

/** CAD formats (phase I2): tessellated on import, so the sheet opens at once and reads them in the background. */
export const CAD_FORMATS = ['step', 'stp', 'iges', 'igs'];
/** Extensions read in this version (the importers live in src/io/import.ts; ui cannot import them: a test keeps both lists equal). */
export const READ_FORMATS = ['glb', 'gltf', 'obj', 'stl', 'fbx', '3dm', '3mf', 'ply', 'dae', 'usd', 'usda', 'usdc', 'usdz', ...CAD_FORMATS];
export const MODEL_ACCEPT = READ_FORMATS.map((f) => `.${f}`).join(',');
/**
 * Files that travel with a model (M2a): its material library, its buffers and its texture images. Chosen or
 * dropped with a model they are not imported themselves: the model's reader finds in them what it names.
 */
export const COMPANION_FORMATS = ['mtl', 'bin', 'png', 'jpg', 'jpeg', 'tga', 'bmp', 'gif', 'webp', 'tif', 'tiff', 'ktx2', 'dds'];
const IMPORT_ACCEPT = [...READ_FORMATS, ...COMPANION_FORMATS].map((f) => `.${f}`).join(',');
const extOf = (name: string): string => name.split('.').pop()?.toLowerCase() ?? '';
/**
 * Native files of other programs, which are not read (SPEC.md §5: proprietary, no public specification): the
 * program and the export that brings the model in best. CAD programs export STEP or IGES (every part, CAD face
 * and colour comes through); the others the one format that keeps most (objects, materials, vertex paint).
 */
export const NATIVE_FORMATS: Readonly<Record<string, { app: string; cad: true } | { app: string; format: string }>> = {
  sldprt: { app: 'SolidWorks', cad: true },
  sldasm: { app: 'SolidWorks', cad: true },
  slddrw: { app: 'SolidWorks', cad: true },
  f3d: { app: 'Fusion', cad: true },
  f3z: { app: 'Fusion', cad: true },
  ipt: { app: 'Inventor', cad: true },
  iam: { app: 'Inventor', cad: true },
  catpart: { app: 'CATIA', cad: true },
  catproduct: { app: 'CATIA', cad: true },
  par: { app: 'Solid Edge', cad: true },
  psm: { app: 'Solid Edge', cad: true },
  prt: { app: 'Creo / NX', cad: true },
  asm: { app: 'Creo / Solid Edge', cad: true },
  x_t: { app: 'Parasolid', cad: true },
  x_b: { app: 'Parasolid', cad: true },
  sat: { app: 'ACIS', cad: true },
  sab: { app: 'ACIS', cad: true },
  jt: { app: 'JT', cad: true },
  blend: { app: 'Blender', format: 'glTF 2.0 (.glb)' },
  nomad: { app: 'Nomad Sculpt', format: 'glTF (.glb)' },
  skp: { app: 'SketchUp', format: 'FBX (.fbx)' },
  max: { app: '3ds Max', format: 'FBX (.fbx)' },
  ma: { app: 'Maya', format: 'FBX (.fbx)' },
  mb: { app: 'Maya', format: 'FBX (.fbx)' },
  c4d: { app: 'Cinema 4D', format: 'FBX (.fbx)' },
  ztl: { app: 'ZBrush', format: 'FBX (.fbx)' },
  zpr: { app: 'ZBrush', format: 'FBX (.fbx)' },
  lxo: { app: 'Modo', format: 'FBX (.fbx)' },
  hip: { app: 'Houdini', format: 'USD (.usd)' },
  hiplc: { app: 'Houdini', format: 'USD (.usd)' },
  bip: { app: 'KeyShot', format: 'glTF (.glb)' },
  ksp: { app: 'KeyShot', format: 'glTF (.glb)' },
};

/** What to do with a native file of another program (the export to use), or null for any other file. */
export function nativeFormatAdvice(name: string): string | null {
  const native = name.includes('.') ? NATIVE_FORMATS[extOf(name)] : undefined;
  if (!native) return null;
  return 'cad' in native ? t('import.nativeCad', { name, app: native.app }) : t('import.nativeMesh', { name, app: native.app, format: native.format });
}

/** The files that came with the model of each queued file. */
const companionsOf = new WeakMap<File, ReadonlyMap<string, Blob>>();
/** Y2: the model a queued file replaces (File ▸ Replace model…). */
const replaceOf = new WeakMap<File, NodeId>();
/** Y12: the link a queued file came through (a modelling program sent it): it replaces on its own when the matcher is sure. */
const linkOf = new WeakMap<File, ModelLink>();

/** The sentence for a note or warning an importer attached. */
export function importMessageText(name: string, m: ImportMessage): string {
  const params: Record<string, string | number> = { name };
  for (const [k, v] of Object.entries(m.params)) params[k] = typeof v === 'number' ? formatNumber(v, getLang(), 4) : v;
  // M2a: why a texture image was not kept, and what kind of map has no slot, in words.
  if (m.code === 'textureDropped') params.reason = t(dyn(`texture.drop.${String(m.params.reason)}`));
  if (m.code === 'textureUnused') params.kind = t(dyn(`texture.unused.${String(m.params.kind)}`));
  return t(dyn(`import.msg.${m.code}`), params);
}

/** Shows what an importer reports (dropped triangles, a suspicious size...) as toasts, warnings first. */
function reportImport(ctx: Ctx, name: string, messages: readonly ImportMessage[]): void {
  for (const m of messages.slice(0, 2)) ctx.ui.toast(importMessageText(name, m));
}

// --- Importing: read, then the sheet, then the store ------------------------------------------------

/** Files waiting their turn while the sheet is open or a file is being read, per interface (there is one in the app). */
interface ImportQueue {
  waiting: File[];
  reading: boolean;
}
const queues = new WeakMap<object, ImportQueue>();
const queueOf = (ctx: Ctx): ImportQueue => {
  let q = queues.get(ctx.ui);
  if (!q) queues.set(ctx.ui, (q = { waiting: [], reading: false }));
  return q;
};
let sheetCounter = 0;

/**
 * A file dropped or chosen: it is read (in the units and axes of the file) and the inspector shows the import
 * sheet with the detected values; nothing reaches the scene until the person presses Import (UI.md §2.3).
 * Several files are shown one after the other.
 */
export async function importFiles(ctx: Ctx, files: readonly File[]): Promise<void> {
  // A project is opened, never imported: the drop zone and the Import dialog both end up here.
  const project = files.find(isProjectFile);
  if (project) {
    if (files.length > 1) ctx.ui.toast(t('project.dropIgnored'));
    return openProjectFile(ctx, project);
  }
  // Images, material libraries and buffers chosen with models go with them; alone, they are still reported below.
  const models = files.filter((f) => !COMPANION_FORMATS.includes(extOf(f.name)));
  const extras = files.filter((f) => COMPANION_FORMATS.includes(extOf(f.name)));
  const batch = models.length > 0 ? models : files;
  if (models.length > 0 && extras.length > 0) {
    const map = new Map<string, Blob>(extras.map((f) => [f.name, f]));
    for (const m of models) companionsOf.set(m, map);
  }
  const q = queueOf(ctx);
  q.waiting.push(...batch);
  const sheet = ctx.ui.get().importSheet;
  if (sheet) ctx.ui.set({ importSheet: { ...sheet, queued: q.waiting.length } });
  if (sheet || q.reading) return;
  q.reading = true;
  try {
    while (q.waiting.length > 0 && !ctx.ui.get().importSheet) await readNext(ctx, q);
  } finally {
    q.reading = false;
  }
}

async function readNext(ctx: Ctx, q: ImportQueue): Promise<void> {
  const file = q.waiting.shift()!;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (CAD_FORMATS.includes(ext)) {
    openCadSheet(ctx, file, ext === 'iges' || ext === 'igs' ? 'IGES' : 'STEP', q.waiting.length);
    return;
  }
  if (!READ_FORMATS.includes(ext)) {
    const msg = nativeFormatAdvice(file.name) ?? t('import.unknown', { name: file.name });
    ctx.ui.set({ importMessage: msg });
    ctx.ui.toast(msg);
    return;
  }
  ctx.ui.set({ importMessage: t('import.busy', { name: file.name }) });
  try {
    const companions = companionsOf.get(file);
    const read = await ctx.services.importFile(file, companions ? { companions } : undefined);
    const settings = ctx.ui.get().settings;
    const replace = replaceOf.get(file);
    const linked = replace ? linkOf.get(file) : undefined;
    const defaults = withImportDefaults(defaultImportOptions(read.detected, ctx.store.get().scene.roots.length > 0), read.detected, settings);
    // Y2: a replacement is read as the model was (when it was recorded), the sheet's values otherwise.
    const options = replace ? replaceOptions(defaults, ctx.store.get(), replace) : defaults;
    const id = ++sheetCounter;
    const importSheet: PendingImport = { id, name: file.name, format: read.format, payload: read, warnings: read.warnings, notes: read.notes, options, queued: q.waiting.length, ...(replace ? { replace } : {}), ...(linked ? { link: linked } : {}) };
    // A model that names files it did not come with is not sure: the sheet stays, to find them or go on without them.
    // Y12: what a modelling program sent has no import sheet of its own: the replace sheet (or no sheet at all) is the question.
    const sure = !!linked || (settings['import.sheet'] === 'UNSURE' && importIsSure(read.detected, read.warnings) && missingFiles(importSheet).length === 0 && !replace);
    sheetSources.set(ctx.ui, { sheet: id, file });
    ctx.ui.set({
      importMessage: t('import.sheetHint', { name: file.name }),
      rightCollapsed: sure ? ctx.ui.get().rightCollapsed : false,
      importSheet,
    });
    // Preferences ▸ Import defaults ▸ Only when unsure: a file that leaves no doubt imports with its values at once.
    if (sure) confirmImport(ctx);
  } catch (err) {
    const msg = t('import.failed', { name: file.name, reason: importErrorText(err) });
    ctx.ui.set({ importMessage: msg });
    ctx.ui.toast(msg);
  }
}

// --- Missing files: what a model names and did not come with, found later or left out ----------------------

/** The model file of the open sheet (not a CAD one), read again when the person finds the files it names. */
const sheetSources = new WeakMap<object, { sheet: number; file: File }>();

/** The last part of a path, lower case: how a named file is matched (io/mesh-common.ts companionKey does the same). */
const fileKey = (path: string): string => (path.split(/[\\/]/).pop() ?? path).toLowerCase();

/**
 * The files the model of a sheet names and were not among those chosen with it: its material libraries (OBJ) and
 * its texture images, each once, in the order the reader met them.
 */
export function missingFiles(sheet: PendingImport): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (name: string): void => {
    const n = name.trim();
    if (!n || seen.has(fileKey(n))) return;
    seen.add(fileKey(n));
    out.push(n);
  };
  for (const m of [...sheet.warnings, ...sheet.notes]) if (m.code === 'mtlIgnored') for (const f of String(m.params.files ?? '').split(', ')) add(f);
  for (const tex of sheet.payload.textures ?? []) if (tex.dropped === 'missing') add(tex.name);
  return out;
}

/** Whether the sheet can look for its missing files (a model read here, not a CAD file). */
export function canLocateMissing(ctx: Ctx): boolean {
  const sheet = ctx.ui.get().importSheet;
  const src = sheetSources.get(ctx.ui);
  return !!sheet && !sheet.cad && src?.sheet === sheet.id;
}

/**
 * Missing files ▸ Choose files… or Search a folder…: the files the person points at go with the model, which is read
 * again with them; the sheet keeps its options and says how many of the missing files were found. A folder is
 * searched whole (its subfolders too), by name, for the files a model may name.
 */
export async function locateMissing(ctx: Ctx, where: 'files' | 'folder'): Promise<void> {
  const sheet = ctx.ui.get().importSheet;
  const src = sheetSources.get(ctx.ui);
  if (!sheet || !src || sheet.cad || src.sheet !== sheet.id) return;
  const wanted = missingFiles(sheet);
  if (wanted.length === 0) return;
  const dialogs = ctx.services.dialogs;
  let chosen: File[];
  if (where === 'folder') {
    if (!dialogs) return;
    chosen = (await dialogs.openFolderFiles({ title: t('import.missing.folderTitle'), folderItem: t('dialog.folderItem') })) ?? [];
  } else {
    chosen = dialogs
      ? ((await dialogs.openFiles({ title: t('import.missing.filesTitle'), multiple: true, filters: [{ name: t('import.missing.filter'), extensions: [...COMPANION_FORMATS] }, allFiles()] })) ?? [])
      : await pickFiles(COMPANION_FORMATS.map((f) => `.${f}`).join(','), true);
  }
  const extras = chosen.filter((f) => COMPANION_FORMATS.includes(extOf(f.name)));
  if (extras.length === 0) {
    if (chosen.length > 0) ctx.ui.toast(t('import.missing.found', { found: 0, total: wanted.length }));
    return;
  }
  // What came with the model stays; the first file of a name wins (a folder may hold two of the same name).
  const companions = new Map<string, Blob>(companionsOf.get(src.file) ?? []);
  const have = new Set([...companions.keys()].map(fileKey));
  for (const f of extras) {
    if (have.has(fileKey(f.name))) continue;
    have.add(fileKey(f.name));
    companions.set(f.name, f);
  }
  companionsOf.set(src.file, companions);
  ctx.ui.set({ importMessage: t('import.busy', { name: src.file.name }) });
  try {
    const read = await ctx.services.importFile(src.file, { companions });
    const now = ctx.ui.get().importSheet;
    if (!now || now.id !== sheet.id) {
      releaseImport(read);
      return;
    }
    releaseImport(now.payload);
    const next: PendingImport = { ...now, rev: (now.rev ?? 0) + 1, format: read.format, payload: read, warnings: read.warnings, notes: read.notes };
    ctx.ui.set({ importMessage: t('import.sheetHint', { name: src.file.name }), importSheet: next });
    // A library found may name images of its own: the count is of the files missing before this search.
    const left = new Set(missingFiles(next).map(fileKey));
    const found = wanted.filter((w) => !left.has(fileKey(w))).length;
    ctx.ui.toast(t('import.missing.found', { found, total: wanted.length }));
  } catch (err) {
    const msg = t('import.failed', { name: src.file.name, reason: importErrorText(err) });
    ctx.ui.set({ importMessage: msg });
    ctx.ui.toast(msg);
  }
}

/** Missing files ▸ Ignore: the sheet stops asking; Import brings the model without them, as it always could. */
export function ignoreMissing(ctx: Ctx): void {
  const sheet = ctx.ui.get().importSheet;
  if (sheet) ctx.ui.set({ importSheet: { ...sheet, missingIgnored: true } });
}

// --- CAD files: the sheet opens at once and the file is read (again, at another quality) behind it ----------

/** The CAD read of an interface: the file, its sheet, the read in flight and a re-read waiting for the fields to settle. */
interface CadRead {
  file: File;
  sheet: number;
  controller: AbortController | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** The tessellation of the payload on the sheet (or being read), to know when the options ask for another. */
  read: string;
}
const cadReads = new WeakMap<object, CadRead>();
/** How long the tessellation fields must rest before the file is read again. */
export const CAD_REREAD_DELAY_MS = 350;

const EMPTY_DETECTED: ImportDetected = { units: null, upAxis: 'Z', upAxisDeclared: false, size: 0, hasLayers: false, hiddenParts: 0 };
const emptyPayload = (): ImportPayload => ({ nodes: {}, roots: [], materials: {}, detected: { ...EMPTY_DETECTED } });
const tessellationKey = (o: ImportOptions): string => JSON.stringify(tessellationOf(o));

function setCad(ctx: Ctx, sheetId: number, patch: Partial<PendingImport> & { cad?: CadReadState }): void {
  const sheet = ctx.ui.get().importSheet;
  if (sheet && sheet.id === sheetId) ctx.ui.set({ importSheet: { ...sheet, ...patch } });
}

/** The sentence for an import that failed: the reason a CAD reader gave, or the reader's own message. */
export function importErrorText(err: unknown): string {
  if (err instanceof ImportError) return t(dyn(`import.error.${err.code}`));
  return err instanceof Error ? err.message : String(err);
}

function openCadSheet(ctx: Ctx, file: File, format: 'STEP' | 'IGES', queued: number): void {
  // The first read is at the CAD quality of Preferences ▸ Import defaults.
  const replace = replaceOf.get(file);
  const defaults = withImportDefaults(defaultImportOptions(EMPTY_DETECTED, ctx.store.get().scene.roots.length > 0), EMPTY_DETECTED, ctx.ui.get().settings);
  const options = replace ? replaceOptions(defaults, ctx.store.get(), replace) : defaults;
  const id = ++sheetCounter;
  ctx.ui.set({
    importMessage: t('import.sheetHint', { name: file.name }),
    rightCollapsed: false,
    importSheet: { id, rev: 0, name: file.name, format, payload: emptyPayload(), warnings: [], notes: [], options, queued, cad: { stage: 'start' }, ...(replace ? { replace } : {}) },
  });
  cadReads.set(ctx.ui, { file, sheet: id, controller: null, timer: null, read: '' });
  void readCad(ctx);
}

/** Reads the CAD file of the open sheet with the sheet's tessellation; the payload is replaced when it arrives. */
async function readCad(ctx: Ctx): Promise<void> {
  const r = cadReads.get(ctx.ui);
  const sheet = ctx.ui.get().importSheet;
  if (!r || !sheet || sheet.id !== r.sheet) return;
  r.controller?.abort();
  const controller = new AbortController();
  r.controller = controller;
  r.read = tessellationKey(sheet.options);
  const sheetId = sheet.id;
  const progress = (p: ImportProgress) => {
    if (controller.signal.aborted) return;
    const cad = ctx.ui.get().importSheet?.cad;
    setCad(ctx, sheetId, { cad: { ...p, confirm: cad?.confirm } });
  };
  setCad(ctx, sheetId, { cad: { stage: 'start', confirm: sheet.cad?.confirm } });
  try {
    const requested = tessellationOf(sheet.options);
    const read = await ctx.services.importFile(r.file, { tessellation: requested, signal: controller.signal, onProgress: progress });
    const now = ctx.ui.get().importSheet;
    if (controller.signal.aborted || !now || now.id !== sheetId) {
      releaseImport(read);
      return;
    }
    r.controller = null;
    releaseImport(now.payload);
    // The first read says the units the file declares: the sheet takes them, as it does for the other formats.
    const first = (now.rev ?? 0) === 0;
    const settings = ctx.ui.get().settings;
    const detected = withImportDefaults(defaultImportOptions(read.detected, ctx.store.get().scene.roots.length > 0), read.detected, settings);
    // Y2: a replacement keeps the units and axis the model was imported with, when they were recorded.
    const recorded = !!now.replace && !!ctx.store.get().scene.nodes[now.replace]?.source?.importOptions;
    const options = first && !recorded ? { ...now.options, units: detected.units, upAxis: detected.upAxis } : now.options;
    // Only when unsure: a CAD file that declares its units imports at once after its first read.
    const confirm = now.cad?.confirm === true || (first && !now.replace && settings['import.sheet'] === 'UNSURE' && importIsSure(read.detected, read.warnings));
    ctx.ui.set({ importSheet: { ...now, rev: (now.rev ?? 0) + 1, readAt: requested, format: read.format, payload: read, warnings: read.warnings, notes: read.notes, options, cad: { stage: 'ready' } } });
    if (confirm) confirmImport(ctx);
  } catch (err) {
    if (controller.signal.aborted || (err instanceof ImportError && err.code === 'aborted')) return;
    r.controller = null;
    const reason = importErrorText(err);
    setCad(ctx, sheetId, { cad: { stage: 'error', error: reason } });
    if (ctx.ui.get().importSheet?.id === sheetId) ctx.ui.set({ importMessage: t('import.failed', { name: r.file.name, reason }) });
  }
}

/** Stops the CAD read of the sheet (if any) and forgets it. */
function stopCad(ctx: Ctx): void {
  const r = cadReads.get(ctx.ui);
  if (!r) return;
  if (r.timer) clearTimeout(r.timer);
  r.controller?.abort();
  cadReads.delete(ctx.ui);
}

/** Changes some of the sheet's values. A new tessellation reads a CAD file again once the fields rest. */
export function setImportOptions(ctx: Ctx, patch: Partial<ImportOptions>): void {
  const sheet = ctx.ui.get().importSheet;
  if (!sheet) return;
  const options = { ...sheet.options, ...patch };
  if (patch.tessellation && patch.tessellation !== 'CUSTOM') Object.assign(options, TESSELLATION_PRESETS[patch.tessellation]);
  else if (patch.chordPercent !== undefined || patch.angleDeg !== undefined) {
    Object.assign(options, tessellationOf(options));
    options.tessellation = tessellationPreset(options);
  }
  const r = cadReads.get(ctx.ui);
  if (!r || r.sheet !== sheet.id || tessellationKey(options) === r.read) {
    ctx.ui.set({ importSheet: { ...sheet, options } });
    return;
  }
  // The counts on the sheet are of the old quality from now on: it says so, and Import waits for the new read.
  ctx.ui.set({ importSheet: { ...sheet, options, cad: { stage: 'read', confirm: sheet.cad?.confirm } } });
  if (r.timer) clearTimeout(r.timer);
  r.timer = setTimeout(() => {
    r.timer = null;
    void readCad(ctx);
  }, CAD_REREAD_DELAY_MS);
}

function closeSheet(ctx: Ctx): void {
  stopCad(ctx);
  ctx.ui.set({ importSheet: null, importMessage: null });
  if (queueOf(ctx).waiting.length > 0) void importFiles(ctx, []);
}

/** Import (Enter): applies the sheet's options to the file and adds the result to the scene. */
export function confirmImport(ctx: Ctx): void {
  const sheet = ctx.ui.get().importSheet;
  if (!sheet) return;
  if (sheet.cad && sheet.cad.stage !== 'ready') {
    // A CAD file still being read imports as soon as it is; one that failed cannot.
    if (sheet.cad.stage === 'error') ctx.ui.toast(t('import.failed', { name: sheet.name, reason: sheet.cad.error ?? '' }));
    else ctx.ui.set({ importSheet: { ...sheet, cad: { ...sheet.cad, confirm: true } } });
    return;
  }
  const { options, payload, name } = sheet;
  const applied = applyImportOptions(payload, options);
  if (applied.roots.length === 0) {
    // Every part is hidden in the file: say so and let the person turn "Import hidden layers" on.
    ctx.ui.toast(t('import.noParts', { name }));
    return;
  }
  releaseImport(payload, applied);
  // "Center" also puts the model's origin at the centre of its bounds, where the Doctor expects it.
  const placed = options.center ? centrePivot(applied) : applied;
  // M2a: the texture images that fit the project's budget go to the registry; the others leave their materials.
  const textures = projectTextures(ctx, applied.textures);
  const gone = new Set(textures.filter((x) => x.dropped && x.id).map((x) => x.id));
  for (const x of textures) {
    if (x.dropped || x.unused || !x.bytes) continue;
    try {
      registerTextureImage(x.name, x.bytes, x.id);
    } catch {
      gone.add(x.id);
    }
  }
  // Y2: the options are kept with the model, so that Replace model… reads its next version the same way.
  const rootId = placed.roots[0];
  const rootNode = rootId ? placed.nodes[rootId] : undefined;
  const named = Object.fromEntries(Object.entries(placed.nodes).map(([id, n]) => [id, { ...n, fileName: n.fileName ?? n.name }]));
  const nodes = rootNode?.source ? { ...named, [rootId]: { ...named[rootId], source: { ...rootNode.source, importOptions: recordOptions(options), ...(sheet.link ? { link: sheet.link } : {}) } } } : named;
  const model = { nodes, roots: placed.roots, materials: withoutImages(placed.materials, gone) };
  if (sheet.replace) {
    openReplaceSheet(ctx, sheet.replace, model, name, !!sheet.link);
    closeSheet(ctx);
    return;
  }
  // The Standard studio is already there: the part shows lit, centred, resting on the floor and framed.
  ctx.store.transaction(L('undo.import', { name }), () => {
    ctx.store.dispatch({ type: 'scene/addModel', payload: model, replace: options.mode === 'replace' });
    const roots = ctx.store.get().scene.roots;
    const added = [roots[roots.length - 1]];
    if (options.center) ctx.store.dispatch({ type: 'scene/center', ids: added });
    if (options.restOnFloor) ctx.store.dispatch({ type: 'scene/restOnFloor', ids: added });
    if (options.frameCamera) ctx.store.dispatch({ type: 'camera/frame' });
    // Reset transform returns to where the sheet placed the model.
    ctx.store.dispatch({ type: 'scene/setInitial', ids: added });
    // L6: the set in force (chosen, or the product type's own) dresses the product that came in.
    ctx.store.dispatch({ type: 'studio/fitSet', names: setPieceNames() });
  });
  ctx.ui.toast(t('import.done', { name }));
  const budget = textures.filter((x) => x.dropped === 'budget').map((x): ImportMessage => ({ code: 'textureDropped', params: { image: x.name, reason: 'budget' } }));
  reportImport(ctx, name, [...sheet.warnings, ...budget, ...sheet.notes, ...applied.notes]);
  closeSheet(ctx);
}

/** The texture images of an import with the project's budget applied (what the project holds already costs nothing again). */
export function projectTextures(ctx: Ctx, textures: readonly ImportTexture[]): ImportTexture[] {
  const inProject = new Map([...textureImages(ctx.store.get()).keys()].map((id) => [id, imageByteSize(id)] as const));
  return fitTextureBudget(textures, inProject);
}

/** Cancel (Esc): forgets the file. */
export function cancelImport(ctx: Ctx): void {
  const sheet = ctx.ui.get().importSheet;
  if (!sheet) return;
  releaseImport(sheet.payload);
  closeSheet(ctx);
}

/** "All files" in the system's dialogs. */
export const allFiles = () => ({ name: t('dialog.allFiles'), extensions: ['*'] });

export async function importDialog(ctx: Ctx): Promise<void> {
  // The desktop: the system's open dialog through the launcher; the browser: its file input.
  const dialogs = ctx.services.dialogs;
  // Several files: a model with its material library and textures (M2a) is chosen together.
  const files = dialogs
    ? ((await dialogs.openFiles({ title: t('dialog.importModel'), multiple: true, filters: [{ name: t('dialog.models'), extensions: [...READ_FORMATS] }, { name: t('dialog.modelFiles'), extensions: [...READ_FORMATS, ...COMPANION_FORMATS] }, allFiles()] })) ?? [])
    : await pickFiles(IMPORT_ACCEPT, true);
  if (files.length) await importFiles(ctx, files);
}

/**
 * Writes an export (a scene, the viewport's image, the library): where the person says in the system's save dialog on
 * the desktop, a download in the browser. Returns the name written, or null when nothing was.
 */
export async function saveExport(ctx: Ctx, blob: Blob, name: string, title: string, filter: { name: string; extensions: string[] }): Promise<string | null> {
  const dialogs = ctx.services.dialogs;
  if (!dialogs) {
    // Repackshot's own window (P3c) never downloads: WebView2 cancels it, and the dialogs come with the launcher.
    if (ctx.services.windowHost) {
      ctx.ui.toast(t('dialog.err.notReady'));
      return null;
    }
    downloadBlob(blob, name);
    return name;
  }
  const r = await dialogs.saveFile(blob, name, { title, filters: [filter] });
  if (r.kind === 'SAVED') return r.name;
  // A dialog that did not open has said why already (the launcher's error, in a toast).
  if (r.kind === 'FAILED' && r.reason !== 'dialog') ctx.ui.toast(t('dialog.saveFailed', { name, reason: r.reason }));
  return null;
}

/** The state of a new project, or of one just opened: nothing of the old one lingers in the interface. */
function replaceProject(ctx: Ctx, state: ProjectState): void {
  cancelImport(ctx);
  ctx.store.reset(state);
  // History is gone with the old project, and so are the geometry and the images only it used.
  retainMeshes(meshIdsInUse(state));
  retainTiles(tilesInUse(state));
  // N2b: the images of the studios its jobs keep a copy of, too.
  retainImages([...imageIdsInUse(state.environment), ...textureImages(state).keys(), ...embeddedImageIds(state.render.studios)]);
  // N7: and the media of the Video workspace.
  retainMedia(state.video.media.map((m) => m.id));
  ctx.ui.set({ labelTool: null, textureTool: null, walkTool: null, brushTool: null, uvEditor: null, catalogOpen: false, pickMode: null, wizard: null, importMessage: null, hover: null, renderWindow: null, lightMix: false, selectedClip: null, selectedClips: [] });
}

export function newProject(ctx: Ctx): void {
  const s = ctx.store.get();
  // A new project takes the defaults of Preferences (render, selection level); the open one never did.
  replaceProject(ctx, withProjectDefaults(createInitialState({ lang: s.meta.lang, theme: s.meta.theme }), ctx.ui.get().settings));
  // The next Save asks where: it is not the file of the project that was open.
  ctx.services.projectFiles.adopt(null);
}

function slug(s: string): string {
  return (
    s
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'repackshot'
  );
}

export function projectFileBase(ctx: Ctx): string {
  return slug(ctx.store.get().meta.name || t('app.untitled'));
}

/** A project's name as its file name (U2's slug), for a file that is not the open project's (a recovery copy). */
export function projectFileSlug(name: string): string {
  return slug(name || t('app.untitled'));
}

/** A project file: `.repack`, or `.repack.json` as projects were saved until v0.1.6. */
export function isProjectFile(file: { name: string }): boolean {
  return isProjectName(file.name);
}

/**
 * Saves the project. Without `saveAs`, to the file it came from or was last saved to when the browser lets it
 * (no dialog), otherwise it asks where, or downloads. Returns whether the file was written; the project is
 * clean only if nothing changed while it was being written.
 */
export async function saveProject(ctx: Ctx, opts: { saveAs?: boolean } = {}): Promise<boolean> {
  const { store, services } = ctx;
  const suggested = `${projectFileBase(ctx)}${PROJECT_EXTENSION}`;
  let revision = store.revision();
  const make = (): Blob => {
    revision = store.revision();
    // Y3: during a presentation the file carries the project, never the presentation's temporary look.
    return services.project.serialize(store.projectState());
  };
  let result;
  try {
    result = await services.projectFiles.save(make, suggested, { saveAs: opts.saveAs === true });
  } catch (err) {
    result = { kind: 'FAILED' as const, reason: err instanceof Error ? err.message : String(err) };
  }
  if (result.kind === 'CANCELLED') return false;
  if (result.kind === 'FAILED') {
    ctx.ui.toast(t('project.saveFailed', { name: suggested, reason: result.reason }));
    return false;
  }
  store.dispatch({ type: 'meta/saved', revision });
  ctx.ui.toast(t('toast.saved', { name: result.name }));
  return true;
}

/** What the unsaved-changes question can be told (it is the same question for every use). */
export interface UnsavedOptions {
  /** The third button, when "Don’t save" is not the word (quitting for an update). */
  leaveLabel?: string;
  /** The question ended without `proceed` running: Cancel or Esc, or a Save that wrote nothing (its dialog cancelled, a failure). */
  onStay?: () => void;
}

/**
 * Runs `proceed` now, or after asking when the project has unsaved changes (UI.md §4.3: in place, Save · Save as… ·
 * Don’t save, Cancel and Esc dismiss it). Save and Save as… write the project first and proceed only if it was
 * written: a dialog that is cancelled or a file that cannot be written stays where it was. The same question for
 * closing the window, New, Open and updating the application.
 */
export function afterUnsavedCheck(ctx: Ctx, message: string, proceed: () => void, opts: UnsavedOptions = {}): void {
  const q = unsavedQuestion(ctx, message, proceed, opts);
  if (!q) return;
  ctx.ui.set({ prompt: q.spec });
  const stay = opts.onStay;
  if (!stay) return;
  // The question goes away without a choice (Cancel, Esc, a click outside): the flow stays where it was. An option
  // closes the question first and runs after, in the same click, so the check waits a turn.
  const off = ctx.ui.subscribe((u) => {
    if (u.prompt === q.spec) return;
    off();
    queueMicrotask(() => {
      if (!q.chosen()) stay();
    });
  });
}

/** Told when the person answers the unsaved-changes question by discarding (Don't save, Quit without saving). */
const discardListeners = new Set<() => void>();

/** Listens for a deliberate discard of unsaved changes (U8: the recovery copy of them is cleared). Returns the off. */
export function onDiscardUnsaved(fn: () => void): () => void {
  discardListeners.add(fn);
  return () => void discardListeners.delete(fn);
}

/**
 * The question of `afterUnsavedCheck` for a caller that shows it itself, in its own place (a row of Settings, the
 * button that was pressed): `null` when the project has nothing unsaved and `proceed` has already run. `chosen` says
 * whether one of the three buttons was pressed (as opposed to Cancel or Esc).
 */
export function unsavedQuestion(ctx: Ctx, message: string, proceed: () => void, opts: UnsavedOptions = {}): { spec: ConfirmSpec; chosen: () => boolean } | null {
  if (!ctx.store.get().meta.dirty) {
    proceed();
    return null;
  }
  let chosen = false;
  const write = (saveAs: boolean) => () => {
    chosen = true;
    void saveProject(ctx, saveAs ? { saveAs: true } : {}).then((saved) => (saved ? proceed() : opts.onStay?.()));
  };
  const spec: ConfirmSpec = {
    message,
    options: [
      { label: t('project.save'), primary: true, run: write(false) },
      { label: t('project.saveAs'), run: write(true) },
      {
        label: opts.leaveLabel ?? t('project.dontSave'),
        run: () => {
          chosen = true;
          for (const fn of [...discardListeners]) fn();
          proceed();
        },
      },
    ],
  };
  return { spec, chosen: () => chosen };
}

/** New (menu): a fresh project, after asking when there are unsaved changes. */
export function requestNewProject(ctx: Ctx): void {
  afterUnsavedCheck(ctx, t('project.unsavedNew', { name: ctx.store.get().meta.name || t('app.untitled') }), () => newProject(ctx));
}

/** The sentence for a file that did not open (the technical reason is in the console, in English). */
export function projectFaultText(name: string, fault: { code: string; detail: string; schema?: number }): string {
  switch (fault.code) {
    case 'NOT_A_PROJECT':
      return t('project.err.notProject', { name });
    case 'NEWER_VERSION':
      return t('project.err.newer', { name, schema: fault.schema ?? 0 });
    case 'TOO_LARGE':
      return t('project.err.tooLarge', { name });
    default:
      return t('project.err.damaged', { name });
  }
}

/**
 * Opens a project file (the Open dialog, a dropped file): it is read and checked first, so a file that is not a
 * project, is from a newer version or is damaged says so and leaves the open project untouched; then, if there
 * are unsaved changes, the person is asked. The project replaces the open one and the history starts over:
 * the old states belong to another project (and their geometry is released), so undo stops at the opening.
 * `handle` is the file's place for Save (a dropped file's handle, when the browser gives one).
 */
export async function openProjectFile(ctx: Ctx, file: File, handle?: Promise<unknown> | unknown): Promise<void> {
  ctx.ui.set({ importMessage: t('project.opening', { name: file.name }) });
  let outcome;
  try {
    outcome = await ctx.services.project.open(file);
  } catch (err) {
    outcome = { ok: false as const, fault: { code: 'DAMAGED' as const, detail: err instanceof Error ? err.message : String(err) } };
  }
  ctx.ui.set({ importMessage: null });
  if (!outcome.ok) {
    console.warn(`project ${file.name}: ${outcome.fault.detail}`);
    ctx.ui.toast(projectFaultText(file.name, outcome.fault));
    return;
  }
  const { state, warnings } = outcome;
  const place: Promise<unknown> = Promise.resolve(handle).catch(() => null);
  afterUnsavedCheck(ctx, t('project.unsavedOpen', { name: ctx.store.get().meta.name || t('app.untitled'), file: file.name }), () => {
    const cur = ctx.store.get();
    // Language and theme are the person's, not the project's.
    replaceProject(ctx, { ...state, meta: { ...state.meta, lang: cur.meta.lang, theme: cur.meta.theme } });
    ctx.ui.toast(t('project.opened', { name: file.name }));
    for (const w of warnings) ctx.ui.toast(t(w.code === 'MISSING_IMAGES' ? 'project.warn.missingImages' : w.code === 'MISSING_MEDIA' ? 'project.warn.missingMedia' : 'project.warn.missingMeshes', { n: w.count }));
    void place.then((h) => ctx.services.projectFiles.adopt(h ?? null));
  });
}

/**
 * General ▸ On start ▸ Last project: the file opened or saved last is offered in the header (reading it again needs
 * a click, the browser's permission). True when there was one to offer; otherwise the start is an empty project.
 */
export async function offerLastProject(ctx: Ctx): Promise<boolean> {
  const pf = ctx.services.projectFiles;
  const last = pf.last ? await pf.last() : null;
  if (!last || !pf.reopen) return false;
  const reopen = pf.reopen.bind(pf);
  ctx.ui.set({
    prompt: {
      message: t('project.reopenLast', { name: last.name }),
      options: [
        {
          label: t('project.reopen'),
          primary: true,
          run: () =>
            void reopen(last.handle).then((file) => {
              if (file) void openProjectFile(ctx, file, last.handle);
              else ctx.ui.toast(t('project.reopenFailed', { name: last.name }));
            }),
        },
      ],
      cancelLabel: t('project.notNow'),
    },
  });
  return true;
}

/** Open (menu, Ctrl/⌘ O): the dialog, then `openProjectFile`. */
export async function openProject(ctx: Ctx): Promise<void> {
  const picked = await ctx.services.projectFiles.pick();
  if (picked) await openProjectFile(ctx, picked.file, picked.handle);
}

/**
 * Opens the project file passed on the command line (a double-click in the file manager): `fetchFile`
 * reads it from the launcher (`GET /api/startup-project`, null when none was passed). True when a file
 * was opened, so the startup preference (the example, the last project) is skipped: an explicit file wins.
 */
export async function openStartupProject(ctx: Ctx, fetchFile: () => Promise<File | null>): Promise<boolean> {
  let file: File | null = null;
  try {
    file = await fetchFile();
  } catch {
    return false;
  }
  if (!file) return false;
  await openProjectFile(ctx, file);
  return true;
}

/**
 * The files of a drop and, for each, the promise of its file handle when the browser gives one (Chromium: Save
 * then writes back to the dropped project). Call it inside the drop event: the handles are only there then.
 */
export function readDrop(dt: DataTransfer | null): { files: File[]; handles: Promise<unknown>[] } {
  const files: File[] = [];
  const handles: Promise<unknown>[] = [];
  for (const item of dt ? [...dt.items] : []) {
    const file = item.kind === 'file' ? item.getAsFile() : null;
    if (!file) continue;
    files.push(file);
    const get = (item as { getAsFileSystemHandle?: () => Promise<unknown> }).getAsFileSystemHandle;
    handles.push(get ? get.call(item).catch(() => null) : Promise.resolve(null));
  }
  // Browsers that list the files but not the items.
  if (files.length === 0 && dt) {
    for (const f of dt.files) {
      files.push(f);
      handles.push(Promise.resolve(null));
    }
  }
  return { files, handles };
}

// --- Environment images (E5) -------------------------------------------------------------------

const HDRI_EXTENSIONS = ['hdr', 'exr', 'rgbe', 'pic'];
const PLATE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp'];

/** One image file to read: the system's open dialog on the desktop (through the launcher), the file input in the browser. */
export async function pickImage(ctx: Ctx, title: StringKey, kind: StringKey, extensions: readonly string[]): Promise<File | undefined> {
  const dialogs = ctx.services.dialogs;
  const files = dialogs
    ? ((await dialogs.openFiles({ title: t(title), filters: [{ name: t(kind), extensions: [...extensions] }, allFiles()] })) ?? [])
    : await pickFiles(extensions.map((e) => `.${e}`).join(','));
  return files[0];
}

/** An HDRI file by its name (dropped on the window it lights the scene instead of being imported). */
export function isHdriFile(file: File): boolean {
  return /\.(hdr|exr|rgbe|pic)$/i.test(file.name);
}

/** The toast for an image the environment could not take (the reader's error code: io/hdri.ts ImageFileError). */
export function imageErrorText(name: string, err: unknown, plate: boolean): string {
  const code = (err as { code?: unknown } | null)?.code;
  const detail = err instanceof Error ? err.message : String(err);
  if (code === 'FORMAT') return t(plate ? 'env.error.plateFormat' : 'env.error.hdriFormat', { name });
  if (code === 'TOO_LARGE') return t('env.error.tooLarge', { name });
  if (code === 'UNSUPPORTED') return t('env.error.unsupported', { name, detail });
  return t('env.error.damaged', { name, detail });
}

/** Environment ▸ Load HDRI…: the file lights the scene (kind HDRI), in one undoable step. */
export async function loadEnvironmentHdri(ctx: Ctx, file?: File): Promise<boolean> {
  const f = file ?? (await pickImage(ctx, 'dialog.loadHdri', 'dialog.hdri', HDRI_EXTENSIONS));
  if (!f) return false;
  try {
    const ref = await ctx.services.images.loadHdri(f);
    ctx.store.dispatch({ type: 'env/set', patch: { kind: 'HDRI', hdri: ref }, label: L('undo.envHdri', { name: ref.name }) });
    return true;
  } catch (err) {
    ctx.ui.toast(imageErrorText(f.name, err, false));
    return false;
  }
}

/**
 * Environment ▸ HDRI ▸ the library: a panorama that ships with the app
 * (public/hdris/, Poly Haven, CC0). It goes through the same reader as a picked
 * file, so the state, the undo and the project file are the same.
 */
export async function loadLibraryHdri(ctx: Ctx, key: string): Promise<boolean> {
  const entry = hdriLibrary(key);
  if (!entry) return false;
  try {
    const ref = await ctx.services.images.loadLibraryHdri(key);
    // The undo entry names the panorama in each language (the history is relabelled when the language changes).
    const label = { en: tIn('en', 'undo.envHdri', { name: entry.label.en }), es: tIn('es', 'undo.envHdri', { name: entry.label.es }) };
    ctx.store.dispatch({ type: 'env/set', patch: { kind: 'HDRI', hdri: ref }, label });
    return true;
  } catch (err) {
    console.warn(`library HDRI ${key}:`, err);
    ctx.ui.toast(t('env.libraryFailed'));
    return false;
  }
}

/**
 * W2: Environment ▸ Environments ▸ a recipe: our own code builds the panorama (core/env-recipes.ts), it is registered as an
 * HDRI under the name that identifies the recipe (`recipeFileName`), and lights the scene in one undoable step.
 */
export async function applyEnvironmentRecipe(ctx: Ctx, key: string): Promise<boolean> {
  const recipe = envRecipe(key);
  if (!recipe) return false;
  try {
    const ref = await ctx.services.images.loadRecipe(key);
    const label = { en: tIn('en', 'undo.envRecipe', { name: recipe.label.en }), es: tIn('es', 'undo.envRecipe', { name: recipe.label.es }) };
    ctx.store.dispatch({ type: 'env/set', patch: { kind: 'HDRI', hdri: ref, bakedFrom: undefined }, label });
    return true;
  } catch (err) {
    console.warn(`environment recipe ${key}:`, err);
    ctx.ui.toast(t('env.recipeFailed'));
    return false;
  }
}

/** W2: Environment ▸ Save the environment as a file: the current environment, as .hdr or .exr at the chosen width. */
export async function exportEnvironment(ctx: Ctx, req: { width: number; format: 'HDR' | 'EXR' }): Promise<boolean> {
  try {
    const file = await ctx.services.images.environmentFile(ctx.store.get().environment, req.width, req.format);
    const blob = new Blob([file.bytes as Uint8Array<ArrayBuffer>], { type: req.format === 'HDR' ? 'image/vnd.radiance' : 'image/x-exr' });
    const written = await saveExport(ctx, blob, file.name, t('dialog.saveEnvironment'), { name: t('dialog.environmentFiles'), extensions: [req.format.toLowerCase()] });
    if (written) ctx.ui.toast(t('env.export.saved', { name: written }));
    return written !== null;
  } catch (err) {
    ctx.ui.toast(t('env.export.failed', { reason: err instanceof Error ? err.message : String(err) }));
    return false;
  }
}

/** Environment ▸ Background image ▸ Load image…: the picture behind the part (background BACKPLATE). */
export async function loadBackplateImage(ctx: Ctx, file?: File): Promise<boolean> {
  const f = file ?? (await pickImage(ctx, 'dialog.loadPlate', 'dialog.images', PLATE_EXTENSIONS));
  if (!f) return false;
  try {
    const ref = await ctx.services.images.loadBackplate(f);
    ctx.store.dispatch({ type: 'env/set', patch: { background: 'BACKPLATE', backplate: ref }, label: L('undo.envPlate', { name: ref.name }) });
    return true;
  } catch (err) {
    ctx.ui.toast(imageErrorText(f.name, err, true));
    return false;
  }
}

/** Files dropped on the window: a project opens, an HDRI lights the scene, models go to the import sheet. */
export function dropFiles(ctx: Ctx, files: readonly File[], handles: readonly Promise<unknown>[] = []): void {
  const i = files.findIndex(isProjectFile);
  if (i >= 0) {
    if (files.length > 1) ctx.ui.toast(t('project.dropIgnored'));
    void openProjectFile(ctx, files[i], handles[i]);
    return;
  }
  // An HDRI lights the scene; an IES profile (L5) is a new light; the other files are models.
  const hdri = files.find(isHdriFile);
  if (hdri) void loadEnvironmentHdri(ctx, hdri);
  const ies = files.find(isIesFile);
  if (ies) void addIesLight(ctx, ies);
  const models = files.filter((f) => !isHdriFile(f) && !isIesFile(f));
  if (models.length > 0) void importFiles(ctx, models);
}

/** The engine's scene for the output image, as the RSB file `rt` renders on the command line. */
export async function exportScene(ctx: Ctx): Promise<void> {
  const saved = await saveExport(ctx, ctx.services.exportScene(ctx.store.get()), `${projectFileBase(ctx)}.rsb`, t('dialog.exportScene'), { name: t('dialog.scene'), extensions: ['rsb'] });
  if (saved) ctx.ui.toast(t('toast.saved', { name: saved }));
}

export async function exportViewport(ctx: Ctx): Promise<void> {
  const blob = await ctx.services.captureViewport();
  if (!blob) return;
  const saved = await saveExport(ctx, blob, `${projectFileBase(ctx)}-viewport.png`, t('dialog.exportImage'), { name: t('dialog.pngImage'), extensions: ['png'] });
  if (saved) ctx.ui.toast(t('toast.saved', { name: saved }));
}

export function renameProject(ctx: Ctx, name: string): void {
  ctx.store.dispatch({ type: 'meta/rename', name: name.trim(), label: L('undo.renameProject') });
}

// --- Preferences ---------------------------------------------------------------

export function setTheme(ctx: Ctx, theme: ThemeSetting): void {
  setSetting(ctx, 'general.theme', theme);
}

/** The theme actually shown for a setting ('system' follows the OS, dark unless it asks for light). */
export function resolveTheme(setting: ThemeSetting): 'dark' | 'light' {
  if (setting !== 'system') return setting;
  try {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function setLanguage(ctx: Ctx, lang: Lang): void {
  setSetting(ctx, 'general.lang', lang);
}

// --- Settings (UI.md §2.9): application state, saved at once, never undone ------------------------------

/** Replaces the settings; the theme and the language also reach the project's meta, which the interface follows. */
export function applySettings(ctx: Ctx, next: Settings): void {
  if (next !== ctx.ui.get().settings) ctx.ui.set({ settings: next });
  const meta = ctx.store.get().meta;
  if (meta.theme !== next['general.theme']) ctx.store.dispatch({ type: 'meta/theme', theme: next['general.theme'] });
  if (meta.lang !== next['general.lang']) ctx.store.dispatch({ type: 'meta/lang', lang: next['general.lang'] });
}

export function setSetting<K extends SettingKey>(ctx: Ctx, key: K, value: Settings[K]): void {
  applySettings(ctx, withSetting(ctx.ui.get().settings, key, value));
}

export function resetOneSetting(ctx: Ctx, key: SettingKey): void {
  applySettings(ctx, resetSetting(ctx.ui.get().settings, key));
}

/** Reset this section; the number of settings that changed back. */
export function resetSettingsSection(ctx: Ctx, section: SectionId): number {
  const before = ctx.ui.get().settings;
  const after = resetSection(before, section);
  const n = (Object.keys(before) as SettingKey[]).filter((k) => before[k] !== after[k]).length;
  applySettings(ctx, after);
  return n;
}

/**
 * Opens the Settings window: at the section last opened, at a section (`engine`), at a part of one
 * (`ai.models`), or at a row (`engine.threads`), which is brought into view and highlighted.
 */
export function openSettings(ctx: Ctx, target?: string, opts: { chooser?: boolean } = {}): void {
  let section: SectionId = ctx.ui.get().settingsSection;
  let focus: string | null = null;
  if (target) {
    if (isSection(target)) section = target;
    else {
      const row = SETTING_ROWS.find((r) => r.id === target);
      const head = target.split('.')[0];
      if (row) section = row.section;
      else if (isSection(head)) section = head;
      focus = target;
    }
  }
  if (section === 'desktop' && !ctx.ui.get().desktop) section = 'general';
  const nonce = (ctx.ui.get().settingsWindow?.nonce ?? 0) + 1;
  ctx.ui.set({ settingsWindow: { section, focus, nonce, ...(opts.chooser ? { chooser: true } : {}) }, settingsSection: section, paletteOpen: false, renderWindow: null });
}

export function closeSettings(ctx: Ctx): void {
  if (ctx.ui.get().settingsWindow) ctx.ui.set({ settingsWindow: null });
}

/**
 * The desktop portable's first start (AI-POST.md §2.2): the Settings window opens at AI ▸ Models as a chooser
 * (one, several or none), once. main.ts calls it when the launcher answers.
 */
export function maybeShowModelChooser(ctx: Ctx, o: { portable: boolean; pending: boolean }): boolean {
  const show = showFirstRunChooser({ desktop: ctx.ui.get().desktop !== null, portable: o.portable, pending: o.pending, shown: ctx.ui.get().chooserShown });
  if (show) {
    openSettings(ctx, 'ai.models', { chooser: true });
    ctx.ui.set({ chooserShown: true });
  }
  return show;
}

/**
 * What the desktop installer chose (`pending-models.json`, read at the first start) that is the person's from then on
 * (phase U10): the page of the installer asks *Run on the graphics card / the processor*, and the processor is the
 * only answer that differs from what the application decides alone (AI-POST.md §2.4), so it becomes
 * Settings ▸ AI post-processing ▸ Run on. The inference runtime the installer ticked is the launcher's to download
 * (`Ai::start_pending_runtime`), and the models are the manager's. Returns what was set.
 */
export function applyInstallerChoice(ctx: Ctx, pending: { device: 'gpu' | 'cpu' }): boolean {
  if (pending.device !== 'cpu' || ctx.ui.get().settings['ai.device'] === 'CPU') return false;
  setSetting(ctx, 'ai.device', 'CPU');
  return true;
}

/** The person already answered our own question about closing (Ctrl/⌘ W on the desktop): the page closes without another. */
let closeAnswered = false;

/** Whether closing the page should ask first (General ▸ Confirm before closing; the page's beforeunload asks it). */
export function shouldConfirmClose(ctx: Ctx): boolean {
  return !closeAnswered && ctx.ui.get().settings['general.confirmClose'] && ctx.store.get().meta.dirty;
}

/** The close questions on screen (closing again while one is asked does not stack another). */
const closeQuestions = new WeakSet<ConfirmSpec>();

/**
 * Closing the desktop window, the one flow for every way to ask it: Ctrl/⌘ W and Ctrl/⌘ Q (guards.ts) and, in
 * Repackshot's own window (P3c), the window's own close (its close button, Alt F4, the taskbar, the system menu, which
 * the window turns into `close-requested`). Our unsaved-changes question (UI.md §4.3, when General ▸ Confirm before
 * closing is on: Save · Save as… · Don't save, and Cancel), then the window closes: `close-ok` to our own window, `window.close()` in
 * the browser's app window. Never the browser's own "Leave?" dialog.
 */
export function requestCloseWindow(ctx: Ctx): void {
  const go = closeWindowNow(ctx);
  if (!go) return;
  if (!ctx.ui.get().settings['general.confirmClose']) return go();
  const asking = ctx.ui.get().prompt;
  if (asking && closeQuestions.has(asking)) return;
  afterUnsavedCheck(ctx, t('project.unsavedClose', { name: ctx.store.get().meta.name || t('app.untitled') }), go);
  const spec = ctx.ui.get().prompt;
  if (!spec || spec === asking) return;
  closeQuestions.add(spec);
  // The question sits under the project name, in the header: the Settings window, which is modal, makes way.
  if (ctx.ui.get().settingsWindow) ctx.ui.set({ settingsWindow: null });
}

/** What closes this window without asking (our own window, or the app window of the browser's); null where nothing can. */
function closeWindowNow(ctx: Ctx): (() => void) | null {
  const host = ctx.services.windowHost;
  const close = ctx.services.desktop?.closeWindow;
  if (!host && !close) return null;
  return () => {
    // Our own window has no beforeunload to quieten: it closes when told.
    if (host) return host.closeOk();
    if (!close) return;
    closeAnswered = true;
    close();
    // A window that did not close (the browser refused): the next close asks again.
    setTimeout(() => (closeAnswered = false), 1500);
  };
}

/**
 * The new version is installed and the launcher waits for this window to close, to start it (phase P5). The same
 * question as closing about unsaved changes, if there are some now that the person has not answered for already (they
 * may have gone on working while the package downloaded: `unchangedSince` is the project’s revision when they answered),
 * worded for the update; then the window closes. `onStay` when it does not: Cancel or Esc, a Save
 * that wrote nothing, or no way to close the window from here. The question sits under the project name, so Settings,
 * which is modal, makes way. Returns whether anything was done.
 */
export function closeForUpdate(ctx: Ctx, onStay: () => void, unchangedSince: number | null = null): boolean {
  const go = closeWindowNow(ctx);
  if (!go) return false;
  // The person answered the question when the update began: the same project, the same answer.
  if (unchangedSince !== null && ctx.store.revision() === unchangedSince) {
    go();
    return true;
  }
  const name = ctx.store.get().meta.name || t('app.untitled');
  afterUnsavedCheck(ctx, t('project.unsavedUpdate', { name }), go, { leaveLabel: t('project.quitWithout'), onStay });
  if (ctx.ui.get().prompt && ctx.ui.get().settingsWindow) ctx.ui.set({ settingsWindow: null });
  return true;
}

/** Settings ▸ Render engine ▸ Measure performance: a real run of the example scene with the engine in use. */
let measuring: AbortController | null = null;
export async function measurePerformance(ctx: Ctx, seconds = 10): Promise<void> {
  if (measuring) return;
  const controller = new AbortController();
  measuring = controller;
  const startedAt = performance.now();
  ctx.ui.set({ perf: { state: 'RUNNING', startedAt, elapsed: 0 } });
  try {
    const result = await ctx.services.engine.measure({ seconds, signal: controller.signal, onProgress: (elapsed) => ctx.ui.set({ perf: { state: 'RUNNING', startedAt, elapsed } }) });
    ctx.ui.set({ perf: { state: 'DONE', result }, throughput: result.pixelSamplesPerSecond });
  } catch (err) {
    if (controller.signal.aborted) ctx.ui.set({ perf: { state: 'STOPPED' } });
    else ctx.ui.set({ perf: { state: 'FAILED', reason: err instanceof Error ? err.message : String(err) } });
  } finally {
    measuring = null;
  }
}

export function stopMeasuring(): void {
  measuring?.abort();
}

/** What this computer has, for the AI models (once per session unless asked again). */
export async function detectHardware(ctx: Ctx, again = false): Promise<void> {
  const h = ctx.ui.get().hardware;
  if (h.state === 'DETECTING' || (h.state === 'DONE' && !again)) return;
  ctx.ui.set({ hardware: { state: 'DETECTING', info: h.info } });
  try {
    ctx.ui.set({ hardware: { state: 'DONE', info: await ctx.services.hardware(again) } });
  } catch (err) {
    ctx.ui.set({ hardware: { state: 'DONE', info: { detected: false, where: ctx.ui.get().desktop ? 'desktop' : 'web', error: err instanceof Error ? err.message : String(err), cores: null, ramGiB: null, gpus: [], webgpu: null, maxBufferBytes: null } } });
  }
}

// --- Selection -------------------------------------------------------------------

export function setLevel(ctx: Ctx, level: SelectionLevel): void {
  const s = ctx.store.get();
  const nodes = selectedNodes(s);
  let ids: NodeId[] = nodes;
  if (level === 'MODEL' || level === 'GROUP') {
    ids = [...new Set(nodes.map((id) => (s.scene.nodes[id].kind === 'PART' || level === 'MODEL' ? resolvePick(s, partsUnder(s, [id])[0] ?? id, level) : id)))];
  } else if (level === 'PART') {
    ids = partsUnder(s, nodes);
  } else if (level === 'FACES') {
    ids = partsUnder(s, nodes).slice(0, 1);
  }
  ctx.store.dispatch({ type: 'scene/select', ids, mode: 'set', level });
}

/** What a click at the Faces level does with the faces already selected. */
export type FaceClick = 'set' | 'add' | 'toggle' | 'remove';

/**
 * A click on a face at the Faces level (phase M1). The whole face under the pointer: a CAD face of a STEP or IGES
 * part, otherwise the surface that continues from the triangle (core/faces.ts). `loose` (Shift) takes only the
 * triangle that was hit. `mode`: replace the selection with it (plain click), add it (Shift), take it in or out
 * (Ctrl: out when the triangle that was hit is already selected), take it out (Alt).
 */
export function selectFaceAt(ctx: Ctx, part: NodeId, tri: number, how: { loose?: boolean; mode?: FaceClick } = {}): void {
  const s = ctx.store.get();
  const node = s.scene.nodes[part];
  if (!node || node.kind !== 'PART') return;
  const data = node.mesh ? getMesh(node.mesh.id) : undefined;
  const indices = how.loose || !data ? [tri] : cadFaceRegion(data, tri, { faceRanges: node.faceRanges });
  if (indices.length === 0) return;
  const held = s.selection.faces?.part === part && s.selection.faces.indices.includes(tri);
  const mode = how.mode ?? 'set';
  ctx.store.dispatch({ type: 'scene/selectFaces', part, indices, mode: mode === 'toggle' ? (held ? 'remove' : 'add') : mode });
}

/** The part that selection by box works on at the Faces level: the selected one, else the one at the middle of the box. */
function facesTarget(ctx: Ctx, rect: Rect): NodeId | null {
  const s = ctx.store.get();
  const chosen = s.selection.faces?.part ?? partsUnder(s, selectedNodes(s))[0];
  if (chosen && s.scene.nodes[chosen]?.kind === 'PART') return chosen;
  const hit = ctx.services.viewport?.pick((rect.x0 + rect.x1) / 2, (rect.y0 + rect.y1) / 2);
  return hit && s.scene.nodes[hit.node]?.kind === 'PART' ? hit.node : null;
}

/**
 * Selection by box with the Select tool (UI.md §4.1; core/box-select.ts has the rules): the models, groups or parts
 * the rectangle reaches at the level in force, or at Faces the whole faces of the part being worked on that show in it
 * (`xray`: also the hidden ones). `combine` replaces the selection, adds to it or takes from it. Returns how many items
 * (faces' triangles) it reached; null when the viewport cannot project the parts. Selection is not undoable.
 */
export function selectInBox(ctx: Ctx, box: { rect: Rect; mode: BoxMode }, combine: BoxCombine, opts: { xray?: boolean } = {}): number | null {
  const port = ctx.services.viewport;
  const projection = port?.projection();
  if (!port || !projection) return null;
  const s = ctx.store.get();
  if (s.selection.level !== 'FACES') {
    const hit = itemsInBox(s, box.rect, box.mode, s.selection.level, projection);
    ctx.store.dispatch({ type: 'scene/select', ids: applyBox(selectedNodes(s), hit, combine), mode: 'set', level: s.selection.level });
    return hit.length;
  }
  const part = facesTarget(ctx, box.rect);
  const node = part ? s.scene.nodes[part] : undefined;
  const data = node?.mesh ? getMesh(node.mesh.id) : undefined;
  const mvp = part ? projection.mvp(part) : null;
  if (!part || !node || !data || !mvp) {
    if (combine === 'replace') ctx.store.dispatch({ type: 'scene/select', ids: [], mode: 'set', level: 'FACES' });
    return 0;
  }
  // What shows through the rectangle; a viewport that cannot tell leaves the geometry to decide, as X-ray does.
  const visible = opts.xray ? null : port.visibleTriangles(part, box.rect);
  const indices = facesInBox({ data, faceRanges: node.faceRanges, mvp, width: projection.width, height: projection.height, shown: projection.shown, rect: box.rect, mode: box.mode, visible });
  ctx.store.dispatch({ type: 'scene/selectFaces', part, indices, mode: combine === 'replace' ? 'set' : combine });
  return indices.length;
}

export function deselect(ctx: Ctx): void {
  ctx.store.dispatch({ type: 'scene/select', ids: [], mode: 'set' });
}

export function selectAllModel(ctx: Ctx): void {
  ctx.store.dispatch({ type: 'scene/select', ids: [...ctx.store.get().scene.roots], mode: 'set', level: 'MODEL' });
}

function selectionOrAll(ctx: Ctx): NodeId[] {
  return selectedNodes(ctx.store.get());
}

export function frameSelection(ctx: Ctx, ids?: NodeId[]): void {
  const target = ids ?? selectionOrAll(ctx);
  ctx.store.dispatch({ type: 'camera/frame', ids: target, label: L('undo.frame') });
}

/** Reset view (the 3D mouse's second button, and the palette): the camera's three-quarter view, framed on the scene. */
export function resetCameraView(ctx: Ctx): void {
  ctx.store.dispatch({ type: 'camera/view', view: 'THREE_QUARTER', label: L('undo.resetView') });
}

export function hideSelection(ctx: Ctx, ids?: NodeId[], visible = false): void {
  const s = ctx.store.get();
  const target = ids ?? selectedNodes(s);
  if (!target.length) return;
  ctx.store.dispatch({ type: 'scene/setVisible', ids: target, visible, label: L(visible ? 'undo.show' : 'undo.hide', { target: targetLabel(s, target) }) });
}

/** K3: Visible to camera, on or off for some nodes (the selection by default); one undo step. */
export function setCameraHidden(ctx: Ctx, ids: NodeId[] | undefined, hidden: boolean): void {
  const s = ctx.store.get();
  const target = ids ?? selectedNodes(s);
  if (!target.length) return;
  ctx.store.dispatch({ type: 'scene/setCameraHidden', ids: target, hidden, label: L(hidden ? 'undo.cameraHidden' : 'undo.cameraShown', { target: targetLabel(s, target) }) });
}

export function isolateSelection(ctx: Ctx, ids?: NodeId[]): void {
  const s = ctx.store.get();
  const target = ids ?? selectedNodes(s);
  if (!target.length) return;
  ctx.store.dispatch({ type: 'scene/isolate', ids: target, label: L('undo.isolate', { target: targetLabel(s, target) }) });
}

export function showAll(ctx: Ctx): void {
  ctx.store.dispatch({ type: 'scene/showAll', label: L('undo.showAll') });
}

export function deleteSelection(ctx: Ctx, ids?: NodeId[]): void {
  const s = ctx.store.get();
  const target = ids ?? selectedNodes(s);
  if (target.length) {
    ctx.store.dispatch({ type: 'scene/delete', ids: target, label: L('undo.delete', { target: targetLabel(s, target) }) });
    return;
  }
  const lightId = s.selection.ids.find((id) => s.studio.lights.some((l) => l.id === id));
  if (lightId) {
    deleteLight(ctx, lightId);
    return;
  }
  const camId = s.selection.ids.find((id) => s.camera.cameras[id]);
  if (camId) deleteCamera(ctx, camId);
}

// --- Lights (phase L4) -----------------------------------------------------------

/** A light's name in both languages, for the undo history. */
export function lightLabel(state: ProjectState, id: string): Label {
  return { en: lightName(state, id, 'en'), es: lightName(state, id, 'es') };
}

/** Add light ▸ (UI.md §2.2): a new own light in front of and above the part, switched on and selected. */
export function addLight(ctx: Ctx, kind: NewLightKind): void {
  ctx.store.dispatch({ type: 'studio/addLight', kind, label: L('undo.addLight', { name: L(dyn(`lightName.${kind === 'RECTANGLE' || kind === 'DISK' ? 'AREA' : kind}`)) }) });
  ctx.ui.set({ sceneTab: 'lights' });
}

// --- IES lights (phase L5) ---------------------------------------------------------------------

const IES_EXTENSIONS = ['ies'];

/** An IES file by its name (dropped on the window it becomes a light). */
export function isIesFile(file: File): boolean {
  return /\.ies$/i.test(file.name);
}

/** The sentence for a file that is not a profile the engine reads (the refusal's code and numbers: core/ies.ts). */
export function iesErrorText(name: string, err: IesError): string {
  return t(dyn(`ies.error.${err.code}`), { name, ...err.params });
}

/**
 * A file read as the profile a light keeps (its text, and its name: the luminaire's description, else the file's name);
 * null, with a toast that says why, when it is not a profile the engine reads (a refusal of core/ies.ts).
 */
export async function readIesFile(ctx: Ctx, file: File): Promise<IesRef | null> {
  if (file.size > IES_MAX_BYTES) {
    ctx.ui.toast(t('ies.error.TooLarge', { name: file.name }));
    return null;
  }
  let text: string;
  try {
    text = iesTextOf(new Uint8Array(await file.arrayBuffer()));
  } catch {
    ctx.ui.toast(t('ies.error.read', { name: file.name }));
    return null;
  }
  const read = parseIes(text);
  if (!read.ok) {
    ctx.ui.toast(iesErrorText(file.name, read.error));
    return null;
  }
  return { name: read.profile.name || file.name.replace(/\.ies$/i, ''), text };
}

/** Add light ▸ IES…: a file of the photometric profile of a lamp becomes a new light, in front of and above the part, selected. */
export async function addIesLight(ctx: Ctx, file?: File): Promise<boolean> {
  const f = file ?? (await pickImage(ctx, 'dialog.loadIes', 'dialog.iesFiles', IES_EXTENSIONS));
  if (!f) return false;
  const ies = await readIesFile(ctx, f);
  if (!ies) return false;
  ctx.store.dispatch({ type: 'studio/addIesLight', ies, label: L('undo.addIesLight', { name: ies.name }) });
  ctx.ui.set({ sceneTab: 'lights' });
  return true;
}

/** Change… (the light's profile): another file for the same light, which keeps its place and its level. */
export async function replaceIesProfile(ctx: Ctx, id: string, file?: File): Promise<boolean> {
  const light = ctx.store.get().studio.lights.find((l) => l.id === id);
  if (!light) return false;
  const f = file ?? (await pickImage(ctx, 'dialog.loadIes', 'dialog.iesFiles', IES_EXTENSIONS));
  if (!f) return false;
  const ies = await readIesFile(ctx, f);
  if (!ies) return false;
  const now = ctx.store.get().studio.lights.find((l) => l.id === id);
  if (!now) return false;
  const base = now.ies?.base ?? Math.max(now.power, 1e-6);
  ctx.store.dispatch({ type: 'studio/setLight', id, patch: { type: 'IES', ies: { ...ies, base } }, label: L('undo.replaceIes', { name: lightLabel(ctx.store.get(), id) }) });
  return true;
}

export function duplicateLight(ctx: Ctx, id: string): void {
  const s = ctx.store.get();
  if (!s.studio.lights.some((l) => l.id === id)) return;
  ctx.store.dispatch({ type: 'studio/duplicateLight', id, label: L('undo.duplicateLight', { name: lightLabel(s, id) }) });
}

export function deleteLight(ctx: Ctx, id: string): void {
  const s = ctx.store.get();
  if (!s.studio.lights.some((l) => l.id === id)) return;
  if (sameObject(ctx.ui.get().lookThrough, { kind: 'LIGHT', id })) exitLookThrough(ctx);
  ctx.store.dispatch({ type: 'studio/deleteLight', id, label: L('undo.deleteLight', { name: lightLabel(s, id) }) });
}

/** Aim at… a world point; null: at the centre of the product again (where the setup's lights aim). */
export function aimLight(ctx: Ctx, id: string, target: Vec3 | null): void {
  const s = ctx.store.get();
  ctx.store.dispatch({ type: 'studio/aimLight', id, target, label: L('undo.aimLight', { name: lightLabel(s, id) }) });
}

/** Aims a light at the centre of some nodes' bounds (the part menu's Aim a light ▸); none: at the product's centre. */
export function aimLightAtNodes(ctx: Ctx, id: string, nodes: readonly NodeId[]): void {
  const s = ctx.store.get();
  const b = nodes.length > 0 ? boundsOf(s, nodes) : null;
  aimLight(ctx, id, b && !isEmptyBox(b) ? boxCenter(b) : null);
}


/** The next click on a part aims the light there (`part`: at the centre of the part clicked). */
export function pickAim(ctx: Ctx, id: string, part: boolean): void {
  const pm = ctx.ui.get().pickMode;
  ctx.ui.set({ pickMode: pm?.kind === 'aim' && pm.light === id && pm.part === part ? null : { kind: 'aim', light: id, part } });
}

/** Place on surface: the next click on a part puts the light over it along its normal, aiming at it. */
export function pickSurface(ctx: Ctx, id: string): void {
  const pm = ctx.ui.get().pickMode;
  ctx.ui.set({ pickMode: pm?.kind === 'surface' && pm.light === id ? null : { kind: 'surface', light: id } });
}

/**
 * L10, Direct: the light goes over `point` of `node` along the surface's smoothed normal (averaged over the neighbourhood, so a
 * faceted CAD part does not throw it off), at the distance it had from its aim, aiming at the point. If another part is in the
 * way (or the light would be inside one) it is pushed along its ray to just in front of it, and a toast says so; with no room
 * it stays where it was asked and the toast warns. One undo entry.
 */
export function directLight(ctx: Ctx, id: string, node: NodeId, point: Vec3, facet: Vec3): void {
  const s = ctx.store.get();
  const light = s.studio.lights.find((l) => l.id === id);
  if (!light) return;
  const port = ctx.services.viewport;
  const tris = port?.surfaceTriangles?.(node, point, smoothRadius(s.scene.partSizeMm));
  const normal = tris ? smoothedNormal(tris, point, facet, smoothRadius(s.scene.partSizeMm)) : facet;
  const placed = directPlacement(s, light, point, normal, port?.castRay ? (o, d) => port.castRay!(o, d) : null);
  if (!placed) return;
  ctx.store.dispatch({ type: 'studio/placeOnSurface', id, point, normal: placed.normal, reach: placed.reach, label: L('undo.placeDirect', { name: lightLabel(s, id) }) });
  const o = placed.obstacle;
  if (o.status === 'clear') return;
  const name = lightName(s, id, getLang());
  const what = (o.node && s.scene.nodes[o.node]?.name) || t('light.obstacle.part');
  ctx.ui.toast(t(o.status === 'pushed' ? 'light.obstacle.pushed' : 'light.obstacle.blocked', { light: name, part: what }));
}

// --- W1: the pins of the environment ------------------------------------------------

/** Adds a pin of `shape` to the environment (one undo step); a toast says so when it has the most it takes. */
export function addEnvPin(ctx: Ctx, shape: PinShape): void {
  const env = ctx.store.get().environment;
  const count = pinsOf(env).length;
  const pins = withAdded(env.pins, newPin(shape, wrapAzimuth(-40 + 70 * count), 35));
  if (!pins) {
    ctx.ui.toast(t('env.pins.full', { max: MAX_ENV_PINS }));
    return;
  }
  ctx.store.dispatch({ type: 'env/set', patch: { pins }, label: L('undo.pinAdd') });
}

const wrapAzimuth = (az: number): number => ((((az + 180) % 360) + 360) % 360) - 180;

/** Changes pin number `i`: `what` names the control for the undo entry; a `gesture` joins a drag into one step. */
export function editEnvPin(ctx: Ctx, i: number, patch: Partial<EnvPin>, what: StringKey, gesture?: string): void {
  const env = ctx.store.get().environment;
  if (i < 0 || i >= pinsOf(env).length) return;
  ctx.store.dispatch({ type: 'env/set', patch: { pins: withChanged(env.pins, i, patch) }, gesture, label: L('undo.pinEdit', { n: i + 1, what: L(what) }) });
}

/** A pin dragged on the environment's preview: its azimuth and elevation, one undo step per drag. */
export function moveEnvPin(ctx: Ctx, i: number, az: number, el: number, gesture?: string): void {
  const env = ctx.store.get().environment;
  if (i < 0 || i >= pinsOf(env).length) return;
  ctx.store.dispatch({ type: 'env/set', patch: { pins: withChanged(env.pins, i, { az: wrapAzimuth(az), el: Math.min(PIN_LIMITS.el.max, Math.max(PIN_LIMITS.el.min, el)) }) }, gesture, label: L('undo.pinMove', { n: i + 1 }) });
}

export function removeEnvPin(ctx: Ctx, i: number): void {
  const env = ctx.store.get().environment;
  if (i < 0 || i >= pinsOf(env).length) return;
  const pins = withRemoved(env.pins, i);
  ctx.store.dispatch({ type: 'env/set', patch: { pins: pins.length > 0 ? pins : undefined }, label: L('undo.pinRemove', { n: i + 1 }) });
}

/** Place highlight: the next click on the product puts pin `i` where the environment is reflected there; again, or Esc, cancels. */
export function pickPinHighlight(ctx: Ctx, i: number): void {
  const pm = ctx.ui.get().pickMode;
  ctx.ui.set({ pickMode: pm?.kind === 'highlight' && pm.pin === i ? null : { kind: 'highlight', pin: i } });
}

/**
 * Place highlight, the click: pin `i` goes where the camera's ray, mirrored about the surface's smoothed normal (L10's, so a
 * faceted CAD part does not throw it off) at `point`, comes from. One undo step.
 */
export function placePinHighlight(ctx: Ctx, i: number, node: NodeId, point: Vec3, facet: Vec3): void {
  const s = ctx.store.get();
  if (i < 0 || i >= pinsOf(s.environment).length) return;
  const tris = ctx.services.viewport?.surfaceTriangles?.(node, point, smoothRadius(s.scene.partSizeMm));
  const normal = tris ? smoothedNormal(tris, point, facet, smoothRadius(s.scene.partSizeMm)) : facet;
  const at = highlightPosition(s, point, normal);
  if (!at) {
    ctx.ui.toast(t('env.pin.placeNone'));
    return;
  }
  ctx.store.dispatch({ type: 'env/set', patch: { pins: withChanged(s.environment.pins, i, at) }, label: L('undo.pinPlace', { n: i + 1 }) });
  ctx.ui.toast(t('env.pin.placed', { n: i + 1 }));
}

/** Orbit: a drag on the viewport carries the light around the product (or the point a click picks); again, or Esc, ends it. */
export function pickOrbit(ctx: Ctx, id: string): void {
  const pm = ctx.ui.get().pickMode;
  ctx.ui.set({ pickMode: pm?.kind === 'orbit' && pm.light === id ? null : { kind: 'orbit', light: id, centre: null } });
}

/** The click of an aim or surface pick mode, on a point of a part (`node`). */
export function finishLightPick(ctx: Ctx, pm: { kind: 'aim' | 'surface'; light: string; part?: boolean }, node: NodeId, point: Vec3, normal: Vec3): void {
  const s = ctx.store.get();
  if (pm.kind === 'surface') {
    directLight(ctx, pm.light, node, point, normal);
    return;
  }
  const b = pm.part ? boundsOf(s, [node]) : null;
  aimLight(ctx, pm.light, b && !isEmptyBox(b) ? boxCenter(b) : point);
}

// --- Lights and cameras in the viewport (L4) ----------------------------------------

/** Lights and cameras (the view bar): every light's and saved camera's glyph, or only the selected one's. */
export function toggleGlyphs(ctx: Ctx): void {
  ctx.ui.set({ showGlyphs: !ctx.ui.get().showGlyphs });
}

// --- Composition guides (Y5) ---------------------------------------------------------

/**
 * One composition guide on or off inside the camera frame (the view bar's Composition guides). Interface
 * state, like Lights and cameras: remembered with the layout, never undone, and drawn over the viewport only,
 * so no render, capture or export has it.
 */
export function toggleGuide(ctx: Ctx, key: GuideKey): void {
  ctx.ui.set({ guides: toggleGuideChoice(ctx.ui.get().guides, key) });
}

/** The golden spiral mirrored horizontally or vertically: its eye moves to another corner of the frame. */
export function toggleSpiralFlip(ctx: Ctx, axis: 'H' | 'V'): void {
  ctx.ui.set({ guides: toggleSpiralFlipChoice(ctx.ui.get().guides, axis) });
}

/** Every guide off (the spiral's flips are kept for when it comes back). */
export function clearGuides(ctx: Ctx): void {
  ctx.ui.set({ guides: guidesOff(ctx.ui.get().guides) });
}

/** What Look through would look through now: the given object, or the one selected; null when there is none. */
export function lookThroughTarget(ctx: Ctx, obj?: ViewObject | null): ViewObject | null {
  const s = ctx.store.get();
  const o = obj ?? selectedObject(s);
  return o && lookThroughCamera(s, o) ? o : null;
}

/**
 * Look through (Ctrl/⌘ ⇧ L): the viewport looks from the selected light or saved camera, and orbiting, panning and
 * zooming move it; again (or Esc) returns to the active camera. Nothing to look through: a toast says so.
 */
export function toggleLookThrough(ctx: Ctx, obj?: ViewObject | null): void {
  if (ctx.ui.get().lookThrough && (!obj || sameObject(obj, ctx.ui.get().lookThrough))) {
    exitLookThrough(ctx);
    return;
  }
  const target = lookThroughTarget(ctx, obj);
  if (!target) {
    ctx.ui.toast(t('viewport.lookThroughNone'));
    return;
  }
  ctx.ui.set({ lookThrough: target, pickMode: null });
}

export function exitLookThrough(ctx: Ctx): void {
  if (ctx.ui.get().lookThrough) ctx.ui.set({ lookThrough: null });
}

/** A click on a glyph: the light or camera is selected (Ctrl/⌘ on the selected one takes it out). */
export function selectObject(ctx: Ctx, obj: ViewObject, mode: 'set' | 'toggle' = 'set'): void {
  const s = ctx.store.get();
  if (!objectOf(s, obj.id)) return;
  if (mode === 'toggle' && s.selection.ids.includes(obj.id)) {
    ctx.store.dispatch({ type: 'scene/select', ids: [], mode: 'set' });
    return;
  }
  ctx.store.dispatch({ type: 'scene/select', ids: [obj.id], mode: 'set' });
}

export function restOnFloor(ctx: Ctx, ids?: NodeId[]): void {
  const s = ctx.store.get();
  const chosen = ids ?? selectedNodes(s);
  // Nothing chosen: the whole scene. Locked nodes stay where they are.
  const target = chosen.length ? movable(ctx, chosen) : chosen;
  if (chosen.length && !target.length) return;
  ctx.store.dispatch({ type: 'scene/restOnFloor', ids: target, label: L('undo.rest', { target: targetLabel(s, target) }) });
}

export function centerSelection(ctx: Ctx, ids?: NodeId[]): void {
  const s = ctx.store.get();
  const chosen = ids ?? selectedNodes(s);
  const target = chosen.length ? movable(ctx, chosen) : chosen;
  if (chosen.length && !target.length) return;
  ctx.store.dispatch({ type: 'scene/center', ids: target, label: L('undo.center', { target: targetLabel(s, target) }) });
}

export function setLocked(ctx: Ctx, ids: NodeId[], locked: boolean): void {
  const s = ctx.store.get();
  ctx.store.dispatch({ type: 'scene/setLocked', ids, locked, label: L(locked ? 'undo.lock' : 'undo.unlock', { target: targetLabel(s, ids) }) });
}

export function renameNode(ctx: Ctx, id: NodeId, name: string): void {
  const s = ctx.store.get();
  ctx.store.dispatch({ type: 'scene/rename', id, name, label: L('undo.rename', { target: targetLabel(s, [id]) }) });
}

// --- Move tool and operations on parts (phase U3) -------------------------------------

export function setTool(ctx: Ctx, tool: Tool): void {
  ctx.ui.set({ tool });
  ctx.services.viewport?.setTool(tool);
}

// --- Viewport mode (UI.md §2.1) -------------------------------------------------------

/** The reason Full cannot run now, or null when it can. */
export function fullModeReason(ctx: Ctx): StringKey | null {
  switch (ctx.ui.get().engine) {
    case 'READY':
      return null;
    case 'LOADING':
      return 'header.fullLoading';
    case 'NO_WASM':
      return 'header.fullNoWasm';
    case 'NO_WORKERS':
      return 'header.fullNoWorkers';
    case 'OUTDATED':
      return 'header.fullOutdated';
    default:
      return 'header.fullFailed';
  }
}

/** Fast (rasterised preview) or Full (the path tracer) in the viewport: interface state, remembered, not undone. */
export function setViewportMode(ctx: Ctx, mode: ViewportMode): void {
  if (mode === 'FULL') {
    const reason = fullModeReason(ctx);
    if (reason) {
      ctx.ui.toast(t(reason));
      return;
    }
  }
  ctx.ui.set({ viewportMode: mode });
}

/** Ctrl/⌘ ⇧ R. */
export function toggleViewportMode(ctx: Ctx): void {
  setViewportMode(ctx, effectiveMode(ctx.ui.get()) === 'FULL' ? 'FAST' : 'FULL');
}

/**
 * U11: the Full viewport's live denoise is on. There is one switch: the Viewport part of Render settings ▸ Advanced ▸
 * Denoise (the project's, saved with it), which the top bar's Denoise, the meter's button and `D` all show and turn.
 */
export function viewportDenoiseOn(s: ProjectState): boolean {
  return denoiseIn(s.render.advanced.denoise, 'VIEWPORT');
}

/** U11: why the live denoise switch cannot be used now (null: it can): it applies to Full mode. */
export function viewportDenoiseReason(ctx: Ctx): StringKey | null {
  return effectiveMode(ctx.ui.get()) === 'FULL' ? null : 'header.denoiseFastTip';
}

/**
 * U11: turns the Full viewport's live denoise (the top bar, the meter, `D`): the Viewport part of Advanced ▸ Denoise,
 * through the store, one undo step. It edits the project's settings even while the render window edits a job of the
 * queue. In Fast mode it does nothing and says why.
 */
export function toggleViewportDenoise(ctx: Ctx): void {
  const why = viewportDenoiseReason(ctx);
  if (why) {
    ctx.ui.toast(t(why));
    return;
  }
  const advanced = ctx.store.get().render.advanced;
  const denoise = toggledViewportDenoise(advanced.denoise);
  ctx.store.dispatch({ type: 'render/set', patch: { advanced: { ...advanced, denoise } }, label: L(denoiseIn(denoise, 'VIEWPORT') ? 'undo.denoiseOn' : 'undo.denoiseOff') });
}

/**
 * L9: false colour by exposure zones on the viewport (core/zones.ts). It reads the path-traced image: in the Fast view
 * there is no linear image, so it says so instead of turning on.
 */
export function toggleFalseColour(ctx: Ctx): void {
  const on = !ctx.ui.get().falseColour;
  if (on && ctx.services.viewport?.kind !== 'pathtracer') {
    ctx.ui.toast(t('viewport.zonesFast'));
    return;
  }
  ctx.ui.set({ falseColour: on });
}

/** L9: the light meter: a click reads a spot, a drag an area. It changes nothing in the project. */
export function toggleLightMeter(ctx: Ctx): void {
  const on = !ctx.ui.get().meterTool;
  if (on && ctx.services.viewport?.kind !== 'pathtracer') ctx.ui.toast(t('viewport.zonesFast'));
  ctx.ui.set({ meterTool: on });
}

/**
 * L9: bakes the light setup to an environment: a job at the end of the render queue (core/env-bake.ts), which renders the
 * lights and the set from the product's centre without the product, saves the panorama and keeps it as an environment.
 * The queue starts if it is not running.
 */
export function bakeLights(ctx: Ctx, req: BakeRequest): boolean {
  const state = ctx.store.get();
  if (!hasProduct(state)) {
    ctx.ui.toast(t('bake.noProduct'));
    return false;
  }
  ctx.store.dispatch({ type: 'render/enqueueBake', at: Date.now(), bake: planBake(state, req), label: L('undo.envBake') });
  ctx.ui.toast(t('bake.queued'));
  startQueue(ctx);
  return true;
}

/**
 * L9: the baked environment in place of the lights, in one undo step: the panorama is the environment's HDRI (as it comes:
 * rotation 0, strength 1) and every light that was on is switched off. The one the last bake made in this session, or the
 * project's own (an environment that records the setup it was baked from).
 */
export function useBakedEnvironment(ctx: Ctx): boolean {
  const state = ctx.store.get();
  const env = state.environment;
  const baked = ctx.ui.get().bakedEnvironment ?? (env.hdri && env.bakedFrom ? { ref: env.hdri, from: env.bakedFrom } : null);
  if (!baked) return false;
  const hidden = Object.values(state.scene.nodes)
    .filter((n) => n.kind === 'PART' && n.visible && n.setPiece !== undefined && n.setPiece.kind !== 'FLOOR')
    .map((n) => n.id);
  ctx.store.transaction(L('undo.envBakeUse'), () => {
    ctx.store.dispatch({ type: 'env/set', patch: { hdri: baked.ref, bakedFrom: baked.from, ...useBakedPatch() } });
    for (const light of ctx.store.get().studio.lights) if (light.enabled) ctx.store.dispatch({ type: 'studio/setLight', id: light.id, patch: { enabled: false } });
    // The panorama holds the set's cards and backdrop: standing in the scene too they would show twice, as geometry and
    // in the light. The floor stays: it receives the product's shadow and reflection, which a panorama made without the
    // product cannot hold (the shadow catcher, a plane of the engine, is not a node and stays as it is).
    if (hidden.length > 0) ctx.store.dispatch({ type: 'scene/setVisible', ids: hidden, visible: false });
  });
  ctx.ui.toast(hidden.length > 0 ? t('bake.usedHidden', { n: hidden.length }) : t('bake.used'));
  return true;
}

export function setSpace(ctx: Ctx, space: Space): void {
  ctx.ui.set({ space });
}

/** The selection an operation acts on (the part of a face selection), or the given ids. */
function targetsOf(ctx: Ctx, ids?: NodeId[]): NodeId[] {
  return ids ?? selectedNodes(ctx.store.get());
}

/** The targets that can move; says so when the selection is locked. */
function movable(ctx: Ctx, ids?: NodeId[]): NodeId[] {
  const s = ctx.store.get();
  const target = targetsOf(ctx, ids);
  const out = movableTargets(s, target);
  if (target.length > 0 && out.length === 0) ctx.ui.toast(t('toast.locked', { target: targetLabel(s, target)[getLang()] }));
  return out;
}

/** Move (menu): selects the nodes and turns on the move tool. */
export function startMove(ctx: Ctx, ids?: NodeId[]): void {
  if (ids) ctx.store.dispatch({ type: 'scene/select', ids, mode: 'set' });
  setTool(ctx, 'move');
}

// --- Primitives and scale (phase U9) ---------------------------------------------------------

/**
 * Add ▸ Primitive: a new shape where a studio would put it (core/primitive-ops.ts): a box or a pedestal under the
 * product, which is lifted onto it, a flat or a sweep under it, anything else beside it. One action, one undo step.
 */
export function addPrimitive(ctx: Ctx, kind: PrimitiveKind): void {
  const s = ctx.store.get();
  const place = placePrimitive(s, kind);
  const name = L(dyn(`prim.${kind}`));
  const label = place.role === 'BASE' && place.lift ? L('undo.addBase', { name, target: targetLabel(s, place.lift.ids) }) : L('undo.addPrimitive', { name });
  ctx.store.dispatch({
    type: 'scene/addPrimitive',
    kind,
    params: place.params,
    position: place.position,
    ...(place.rotation ? { rotation: place.rotation } : {}),
    name: t(dyn(`prim.${kind}`)),
    ...(place.lift ? { lift: place.lift } : {}),
    label,
  });
}

/** Fit to camera (an infinity sweep): it faces the active camera again and covers its frame; one undo step. */
export function fitToCamera(ctx: Ctx, id: NodeId): void {
  const s = ctx.store.get();
  if (s.scene.nodes[id]?.primitive?.kind !== 'SWEEP') return;
  const fit = fitSweep(s);
  ctx.store.dispatch({ type: 'scene/fitPrimitive', id, params: fit.params, position: fit.position, rotation: fit.rotation, label: L('undo.fitSweep', { target: targetLabel(s, [id]) }) });
}

/** A measure of a primitive (the inspector): the mesh is made again, a drag of the field is one undo step. */
export function setPrimitiveParam(ctx: Ctx, id: NodeId, key: string, value: number, gesture?: string): void {
  const s = ctx.store.get();
  const node = s.scene.nodes[id];
  if (!node?.primitive) return;
  ctx.store.dispatch({ type: 'scene/setPrimitive', id, params: { [key]: value }, gesture, label: L('undo.primitive', { param: L(primitiveParamKey(node.primitive.kind, key)), target: targetLabel(s, [id]) }) });
}

/** Convert to mesh: the primitives under the nodes keep their geometry and stop being parametric. */
export function convertToMesh(ctx: Ctx, ids?: NodeId[]): void {
  const s = ctx.store.get();
  const target = primitivesUnder(s, targetsOf(ctx, ids));
  if (!target.length) return;
  ctx.store.dispatch({ type: 'scene/convertPrimitive', ids: target, label: L('undo.convertMesh', { target: targetLabel(s, target) }) });
}

// --- The room (phase K2) -----------------------------------------------------------------

/** A history label that survives a language switch: the same sentence in both, each with its own words. */
const both = (key: StringKey, params: (lang: Lang) => Record<string, string | number>): Label => ({ en: tIn('en', key, params('en')), es: tIn('es', key, params('es')) });

/** The names a room's nodes take, in the interface's language. */
export function roomNames(): RoomNames {
  const pieces = Object.fromEntries(ROOM_PIECES.map((p) => [p, t(dyn(`room.piece.${p}`))])) as RoomNames['pieces'];
  return { room: t('room.name'), pieces, glass: t('room.piece.GLASS') };
}

/** Add ▸ Room (or Cyclorama): around the product, or on the floor of an empty scene; one undo step. */
export function addRoom(ctx: Ctx, style: RoomStyle = 'ROOM'): void {
  const place = placeRoom(ctx.store.get());
  const spec = normalizeRoom({ ...place.spec, style });
  const key: StringKey = style === 'CYCLORAMA' ? 'room.cyclorama' : 'room.name';
  const names = roomNames();
  if (style === 'CYCLORAMA') names.room = t('room.cyclorama');
  ctx.store.dispatch({ type: 'room/add', spec, position: place.position, names, label: both('undo.addRoom', (lang) => ({ name: tIn(lang, key) })) });
}

/** O7: the names the parts of a generated lens take, in the language of the interface now. */
export function lensStackNames(): LensStackNames {
  return {
    root: t('lensStack.name.root'),
    elements: t('lensStack.name.elements'),
    barrel: t('lensStack.name.barrel'),
    iris: t('lensStack.name.iris'),
    blade: t('lensStack.name.blade'),
    tube: t('lensStack.name.tube'),
    baffle: t('lensStack.name.baffle'),
    element: t('lensStack.name.element'),
    roleFront: t('lensStack.name.roleFront'),
    roleRear: t('lensStack.name.roleRear'),
    roleDoubletFront: t('lensStack.name.roleDoubletFront'),
    roleDoubletRear: t('lensStack.name.roleDoubletRear'),
    roleCementedMiddle: t('lensStack.name.roleCementedMiddle'),
  };
}

/** Add ▸ Lens (from a prescription)…: opens the dialog. */
export function openLensStack(ctx: Ctx): void {
  ctx.ui.set({ lensStack: true });
}

/** The dialog's Add: the lens goes into the scene lying on the floor, as one undo step (the first product frames the camera). */
export function addLensFromPrescription(ctx: Ctx, options: Partial<LensStackOptions>): void {
  const clean = normalizeLensStack(options);
  const p = lensPrescription(clean.prescription)!;
  const first = ctx.store.get().scene.roots.length === 0;
  const build = buildLensStack(clean, lensStackNames(), p.name[getLang()]);
  const name = build.payload.nodes.lens.name;
  ctx.store.transaction(L('undo.addLens', { name }), () => {
    addLensStackToStore(ctx.store, build, L('undo.addLens', { name }));
    if (first) {
      ctx.store.dispatch({ type: 'camera/frame' });
      ctx.store.dispatch({ type: 'studio/fitSet', names: setPieceNames() });
    }
  });
  ctx.ui.set({ lensStack: false });
}

/** Load example room: the default room with a sofa and a floor lamp, one undo step. */
export function addExampleRoom(ctx: Ctx): void {
  ctx.store.dispatch({ type: 'room/addExample', names: roomNames(), sofa: t('room.example.sofa'), lamp: t('room.example.lamp'), label: L('undo.addExampleRoom') });
}

/** A measure of a room (the inspector): its surfaces are made again, and a drag of the field is one undo step. */
export function setRoom(ctx: Ctx, id: NodeId, patch: Extract<RoomAction, { type: 'room/set' }>['patch'], param: StringKey, gesture?: string): void {
  const s = ctx.store.get();
  if (!s.scene.nodes[id]?.room) return;
  const target = targetLabel(s, [id]);
  ctx.store.dispatch({ type: 'room/set', id, patch, names: roomNames(), gesture, label: both('undo.roomSet', (lang) => ({ param: tIn(lang, param), target: target[lang] })) });
}

/** The name of an opening in a room: "Window 1", numbered among its kind. */
export function openingName(room: RoomSpec, opening: string, lang: Lang = getLang()): string {
  const o = room.openings.find((x) => x.id === opening);
  if (!o) return opening;
  const n = room.openings.filter((x) => x.kind === o.kind).indexOf(o) + 1;
  return tIn(lang, 'room.opening.title', { kind: tIn(lang, dyn(`room.opening.${o.kind}`)), n });
}

/** One field of an opening, from the inspector or from a handle; a drag is one undo step (a gesture token). */
export function setOpening(ctx: Ctx, id: NodeId, opening: string, patch: Partial<Omit<RoomOpening, 'id'>>, how: 'field' | 'move' | 'resize', param?: StringKey, gesture?: string): void {
  const spec = ctx.store.get().scene.nodes[id]?.room;
  if (!spec) return;
  const who = (lang: Lang) => openingName(spec, opening, lang);
  const label =
    how === 'move'
      ? both('undo.roomMoveOpening', (lang) => ({ opening: who(lang) }))
      : how === 'resize'
        ? both('undo.roomResizeOpening', (lang) => ({ opening: who(lang) }))
        : both('undo.roomOpening', (lang) => ({ param: tIn(lang, param ?? 'room.opening.width'), opening: who(lang) }));
  ctx.store.dispatch({ type: 'room/setOpening', id, opening, patch, names: roomNames(), gesture, label });
}

/** Add a window or a door to a room (a free place on a wall); a toast when no wall has room. */
export function addOpening(ctx: Ctx, id: NodeId, kind: OpeningKind): void {
  const s = ctx.store.get();
  const before = s.scene.nodes[id]?.room?.openings.length;
  if (before === undefined) return;
  const target = targetLabel(s, [id]);
  ctx.store.dispatch({ type: 'room/addOpening', id, kind, names: roomNames(), label: both('undo.roomAddOpening', (lang) => ({ kind: tIn(lang, dyn(`room.opening.${kind}`)).toLowerCase(), target: target[lang] })) });
  if (ctx.store.get().scene.nodes[id]?.room?.openings.length === before) ctx.ui.toast(t('room.noRoom'));
}

export function removeOpening(ctx: Ctx, id: NodeId, opening: string): void {
  const spec = ctx.store.get().scene.nodes[id]?.room;
  if (!spec) return;
  ctx.store.dispatch({ type: 'room/removeOpening', id, opening, names: roomNames(), label: both('undo.roomRemoveOpening', (lang) => ({ opening: openingName(spec, opening, lang) })) });
}

/** A catalogue finish for a surface of the room. */
export function setRoomSurface(ctx: Ctx, id: NodeId, surface: RoomSurface, preset: string): void {
  const s = ctx.store.get();
  if (!s.scene.nodes[id]?.room) return;
  const target = targetLabel(s, [id]);
  const material = presetLabel(preset);
  ctx.store.dispatch({
    type: 'room/setSurface',
    id,
    surface,
    preset,
    names: roomNames(),
    label: both('undo.roomSurface', (lang) => ({ surface: tIn(lang, dyn(`room.surface.${surface}`)).toLowerCase(), target: target[lang], material: material[lang] })),
  });
}

/** Hide the wall on the camera side, or show every wall again when one is hidden. */
export function toggleHideWall(ctx: Ctx, id: NodeId): void {
  const s = ctx.store.get();
  if (!s.scene.nodes[id]?.room) return;
  const wall = hiddenWall(s, id) ? null : wallToHide(s, id);
  if (!hiddenWall(s, id) && !wall) return;
  const target = targetLabel(s, [id]);
  const label = wall
    ? both('undo.roomHideWall', (lang) => ({ wall: tIn(lang, dyn(`room.wall.${wall}`)).toLowerCase(), target: target[lang] }))
    : both('undo.roomShowWalls', (lang) => ({ target: target[lang] }));
  ctx.store.dispatch({ type: 'room/hideWall', id, wall, label });
}

/** The exterior view: on or off, parallax, distance; its picture is chosen with `loadViewImage`. */
export function setRoomView(ctx: Ctx, id: NodeId, view: Partial<RoomView>, gesture?: string): void {
  const s = ctx.store.get();
  if (!s.scene.nodes[id]?.room) return;
  const target = targetLabel(s, [id]);
  ctx.store.dispatch({ type: 'room/set', id, patch: { view }, names: roomNames(), gesture, label: both('undo.roomView', (lang) => ({ target: target[lang] })) });
}

/** Choose the image of the exterior view (the system's dialog on the desktop, the file input in the browser). */
export async function loadViewImage(ctx: Ctx, id: NodeId, file?: File): Promise<boolean> {
  const ref = await readTextureFile(ctx, file);
  if (!ref) return false;
  const target = targetLabel(ctx.store.get(), [id]);
  ctx.store.dispatch({ type: 'room/setViewImage', id, image: ref, names: roomNames(), label: both('undo.roomViewImage', (lang) => ({ target: target[lang], name: ref.name })) });
  return true;
}

export function clearViewImage(ctx: Ctx, id: NodeId): void {
  const target = targetLabel(ctx.store.get(), [id]);
  ctx.store.dispatch({ type: 'room/setViewImage', id, image: null, names: roomNames(), label: both('undo.roomViewClear', (lang) => ({ target: target[lang] })) });
}

/** Convert to meshes: the surfaces keep their geometry and stop following the measures. */
export function convertRoom(ctx: Ctx, id: NodeId): void {
  const s = ctx.store.get();
  if (!s.scene.nodes[id]?.room) return;
  const target = targetLabel(s, [id]);
  ctx.store.dispatch({ type: 'room/convert', ids: [id], label: both('undo.roomConvert', (lang) => ({ target: target[lang] })) });
}

/** The Scale tool (S): the gizmo with only its scale handles. */
export function startScale(ctx: Ctx, ids?: NodeId[]): void {
  if (ids) ctx.store.dispatch({ type: 'scene/select', ids, mode: 'set' });
  setTool(ctx, 'scale');
}

/** Scale… ▸ Apply: the selection scaled by `factors` about its pivot, along the axes in force; one undo step. */
export function scaleSelection(ctx: Ctx, factors: Vec3, ids?: NodeId[], space: Space = ctx.ui.get().space): void {
  const target = movable(ctx, ids);
  if (!target.length || factors.every((f) => f === 1) || factors.some((f) => !(f > 0) || !Number.isFinite(f))) return;
  ctx.store.dispatch({ type: 'scene/scale', ids: target, factors: [factors[0], factors[1], factors[2]], space, label: L('undo.scale', { target: targetLabel(ctx.store.get(), target) }) });
}

/** Scale… ▸ Reset scale: each node back to the scale it entered the scene with, about its own pivot. */
export function resetScale(ctx: Ctx, ids?: NodeId[]): void {
  const target = movable(ctx, ids);
  if (!target.length) return;
  ctx.store.dispatch({ type: 'scene/resetScale', ids: target, label: L('undo.resetScale', { target: targetLabel(ctx.store.get(), target) }) });
}

export function centerAndRest(ctx: Ctx, ids?: NodeId[]): void {
  const target = movable(ctx, ids);
  if (!target.length) return;
  ctx.store.dispatch({ type: 'scene/centerAndRest', ids: target, label: L('undo.centerRest', { target: targetLabel(ctx.store.get(), target) }) });
}

export function resetTransform(ctx: Ctx, ids?: NodeId[]): void {
  const target = movable(ctx, ids);
  if (!target.length) return;
  ctx.store.dispatch({ type: 'scene/resetTransform', ids: target, label: L('undo.reset', { target: targetLabel(ctx.store.get(), target) }) });
}

export function setPivot(ctx: Ctx, mode: PivotMode, ids?: NodeId[], point?: [number, number, number]): void {
  const target = targetsOf(ctx, ids);
  if (!target.length) return;
  if (mode === 'CUSTOM' && !point) {
    pickPivot(ctx, target);
    return;
  }
  ctx.store.dispatch({ type: 'scene/setPivot', ids: target, mode, point, label: L('undo.pivot', { target: targetLabel(ctx.store.get(), target), mode: L(dyn(`pivot.${mode}`)) }) });
}

/** Set from click: the next click on a part puts the pivot there. */
export function pickPivot(ctx: Ctx, ids?: NodeId[]): void {
  const target = targetsOf(ctx, ids);
  if (!target.length) return;
  ctx.ui.set({ pickMode: { kind: 'pivot', ids: target } });
}

export function setCameraTarget(ctx: Ctx, ids?: NodeId[]): void {
  const s = ctx.store.get();
  const target = targetsOf(ctx, ids);
  const patch = target.length ? cameraLookAt(s, target) : null;
  if (!patch) return;
  const cam = activeCamera(s);
  ctx.store.dispatch({ type: 'camera/set', id: cam.id, patch, label: L('undo.cameraTarget', { target: targetLabel(s, target) }) });
}

export function duplicate(ctx: Ctx, linked: boolean, ids?: NodeId[]): void {
  const s = ctx.store.get();
  const target = targetsOf(ctx, ids);
  if (!target.length) return;
  ctx.store.dispatch({ type: 'scene/duplicate', ids: target, linked, label: L(linked ? 'undo.duplicateLinked' : 'undo.duplicate', { target: targetLabel(s, target) }) });
}

/** "Group 3": the next free number among the names in use. */
function freshName(ctx: Ctx, key: 'name.group' | 'name.pattern'): string {
  const names = new Set(Object.values(ctx.store.get().scene.nodes).map((n) => n.name));
  let n = 1;
  while (names.has(t(key, { n }))) n++;
  return t(key, { n });
}

export function groupSelection(ctx: Ctx, ids?: NodeId[]): void {
  const target = movable(ctx, ids);
  if (!target.length) return;
  ctx.store.dispatch({ type: 'scene/group', ids: target, name: freshName(ctx, 'name.group'), label: L('undo.group', { target: targetLabel(ctx.store.get(), target) }) });
}

export function ungroupSelection(ctx: Ctx, ids?: NodeId[]): void {
  const s = ctx.store.get();
  const groups = targetsOf(ctx, ids).filter((id) => s.scene.nodes[id]?.kind === 'GROUP');
  if (!groups.length) return;
  ctx.store.dispatch({ type: 'scene/ungroup', ids: groups, label: L('undo.ungroup', { target: targetLabel(s, groups) }) });
}

export function moveToGroup(ctx: Ctx, parent: NodeId | null, ids?: NodeId[]): void {
  const target = movable(ctx, ids);
  if (!target.length) return;
  const s = ctx.store.get();
  const group = parent ? { en: s.scene.nodes[parent].name, es: s.scene.nodes[parent].name } : L('ops.topLevel');
  ctx.store.dispatch({ type: 'scene/reparent', ids: target, parent, label: L('undo.moveToGroup', { target: targetLabel(s, target), group }) });
}

/** Pattern ▸ Linear / Circular: makes the pattern and selects its group, whose inspector edits it. */
export function createPattern(ctx: Ctx, kind: PatternSpec['kind'], ids?: NodeId[]): void {
  const target = movable(ctx, ids);
  if (!target.length) return;
  const s = ctx.store.get();
  ctx.store.dispatch({
    type: 'scene/pattern',
    ids: target,
    params: defaultPatternParams(s, target, kind),
    name: freshName(ctx, 'name.pattern'),
    label: L(kind === 'LINEAR' ? 'undo.patternLINEAR' : 'undo.patternCIRCULAR', { target: targetLabel(s, target) }),
  });
  ctx.ui.set({ rightCollapsed: false });
}

export function editPattern(ctx: Ctx, id: NodeId, patch: Partial<Omit<PatternSpec, 'sources'>>, gesture?: string): void {
  const s = ctx.store.get();
  ctx.store.dispatch({ type: 'scene/editPattern', id, patch, gesture, label: L('undo.editPattern', { target: targetLabel(s, [id]) }) });
}

export function toggleLock(ctx: Ctx, ids?: NodeId[]): void {
  const s = ctx.store.get();
  const target = targetsOf(ctx, ids);
  if (!target.length) return;
  setLocked(ctx, target, !target.every((id) => s.scene.nodes[id]?.locked));
}

/** Hide, or show again when everything targeted is hidden. */
export function toggleHide(ctx: Ctx, ids?: NodeId[]): void {
  const s = ctx.store.get();
  const target = targetsOf(ctx, ids);
  if (!target.length) return;
  hideSelection(ctx, target, target.every((id) => s.scene.nodes[id]?.visible === false));
}

// Materials of parts.

/** Every material the parts under the targets carry, in order. */
export function materialsOf(ctx: Ctx, ids?: NodeId[]): MaterialId[] {
  const s = ctx.store.get();
  const out: MaterialId[] = [];
  for (const p of partsUnder(s, targetsOf(ctx, ids))) for (const m of partMaterials(s.scene.nodes[p])) if (!out.includes(m)) out.push(m);
  return out;
}

export function unlinkMaterial(ctx: Ctx, ids?: NodeId[]): void {
  const s = ctx.store.get();
  const parts = partsUnder(s, targetsOf(ctx, ids));
  if (!parts.length) return;
  ctx.store.dispatch({ type: 'material/unlink', parts, label: L('undo.unlink', { target: targetLabel(s, targetsOf(ctx, ids)) }) });
}

/** Link with…: the next click on a part shares its material with these parts. */
export function pickLinkMaterial(ctx: Ctx, ids?: NodeId[]): void {
  const parts = partsUnder(ctx.store.get(), targetsOf(ctx, ids));
  if (parts.length) ctx.ui.set({ pickMode: { kind: 'link', parts } });
}

/** The parts take the material instance of `source` (its whole-part material, or the first it carries). */
export function linkMaterial(ctx: Ctx, parts: NodeId[], source: NodeId): void {
  const s = ctx.store.get();
  const node = s.scene.nodes[source];
  const mat = node ? (node.material ?? partMaterials(node)[0]) : undefined;
  const targets = parts.filter((p) => p !== source && s.scene.nodes[p]);
  if (!mat || !targets.length) return;
  ctx.store.dispatch({ type: 'material/assign', material: mat, targets, mode: 'REPLACE', label: L('undo.link', { target: targetLabel(s, targets), source: targetLabel(s, [source]) }) });
}

export function copyMaterial(ctx: Ctx, ids?: NodeId[]): void {
  const s = ctx.store.get();
  const mats = materialsOf(ctx, ids);
  if (mats.length !== 1) {
    if (mats.length > 1) ctx.ui.toast(t('toast.oneMaterial'));
    return;
  }
  const mat = s.materials[mats[0]];
  ctx.ui.set({ materialClipboard: mat });
  ctx.ui.toast(t('toast.copied', { material: materialName(mat) }));
}

export function pasteMaterial(ctx: Ctx, ids?: NodeId[]): void {
  const s = ctx.store.get();
  const clip = ctx.ui.get().materialClipboard;
  const target = targetsOf(ctx, ids);
  if (!clip) {
    ctx.ui.toast(t('toast.nothingToPaste'));
    return;
  }
  if (!partsUnder(s, target).length) return;
  ctx.store.dispatch({ type: 'material/paste', instance: clip, targets: target, label: L('undo.paste', { material: materialLabel(clip), target: targetLabel(s, target) }) });
}

export function selectByMaterial(ctx: Ctx, ids?: NodeId[]): void {
  const mats = materialsOf(ctx, ids);
  if (mats.length !== 1) return;
  ctx.store.dispatch({ type: 'scene/select', ids: partsWithMaterial(ctx.store.get(), mats[0]), mode: 'set', level: 'PART' });
}

// Geometry.

export function flipNormals(ctx: Ctx, ids?: NodeId[]): void {
  const s = ctx.store.get();
  const target = targetsOf(ctx, ids);
  if (!partsUnder(s, target).length) return;
  ctx.store.dispatch({ type: 'scene/flipNormals', ids: target, label: L('undo.flip', { target: targetLabel(s, target) }) });
}

export function setSmoothAngle(ctx: Ctx, deg: number, gesture?: string, ids?: NodeId[]): void {
  const s = ctx.store.get();
  const target = targetsOf(ctx, ids);
  if (!partsUnder(s, target).length) return;
  ctx.store.dispatch({ type: 'scene/setSmoothAngle', ids: target, deg, gesture, label: L('undo.smoothAngle', { target: targetLabel(s, target) }) });
}

export function separateByMaterial(ctx: Ctx, ids?: NodeId[]): void {
  const s = ctx.store.get();
  const target = targetsOf(ctx, ids);
  const names: Record<MaterialId, string> = {};
  for (const m of materialsOf(ctx, target)) names[m] = materialName(s.materials[m]);
  ctx.store.dispatch({ type: 'scene/separateByMaterial', ids: target, names, label: L('undo.separate', { target: targetLabel(s, target) }) });
}

/** Separate by CAD faces (STEP, IGES): each part under the targets with CAD faces becomes one part per face. */
export function separateByCadFaces(ctx: Ctx, ids?: NodeId[]): void {
  const s = ctx.store.get();
  const target = targetsOf(ctx, ids);
  if (!hasCadFaces(s, target)) return;
  ctx.store.dispatch({ type: 'scene/separateByCadFaces', ids: target, label: L('undo.separateCad', { target: targetLabel(s, target) }) });
}

/** Opens the inspector on a field of the selection and focuses it (Smoothing…, Rename from the viewport). */
export function focusInspectorField(ctx: Ctx, field: string, section = 'part'): void {
  revealInspectorSection(ctx, section, () => {
    const el = document.querySelector(`[data-field="${field}"]`) as HTMLElement | null;
    el?.scrollIntoView({ block: 'center' });
    (el?.matches('input, [tabindex]') ? el : (el?.querySelector('input, [tabindex]') as HTMLElement | null))?.focus();
  });
}

/** Opens the right panel, expands an inspector section and scrolls it into view (without focusing anything). */
export function revealInspectorSection(ctx: Ctx, section: string, then?: () => void): void {
  ctx.ui.set({ rightCollapsed: false });
  if (typeof document === 'undefined' || typeof requestAnimationFrame === 'undefined') return;
  requestAnimationFrame(() => {
    const sec = document.querySelector(`[data-section="${section}"]`);
    if (sec?.hasAttribute('data-collapsed')) (sec.querySelector('.section-head') as HTMLElement | null)?.click();
    if (then) then();
    else sec?.scrollIntoView({ block: 'nearest' });
  });
}

// --- Studio, light and materials ----------------------------------------------------

export function setProductType(ctx: Ctx, key: string): void {
  if (isLibraryKey(key)) {
    // An own type: its definition goes into the project, which keeps it if the library item is deleted later.
    const item = findItem(ctx.ui.get().library, 'productType', key.slice(LIBRARY_PREFIX.length));
    const custom: StudioPreset | undefined = item ? presetOfItem(item) : (ctx.store.get().studio.customPreset ?? undefined);
    if (!custom || custom.key !== key) return;
    ctx.store.dispatch({ type: 'studio/setPreset', key, custom, label: L('undo.productType', { name: custom.label }) });
    return;
  }
  if (!studioPreset(key)) return;
  ctx.store.dispatch({ type: 'studio/setPreset', key, label: L('undo.productType', { name: studioLabel(key) }) });
}

/**
 * The scene type (K1): Product, Interior or Catalogue. It rewrites the starting values (data/scene-types.ts) in one undo
 * step and leaves every control where it is. The Light section follows to the recipes of Interior, which has a style of
 * its own, and comes back to All when Interior is left.
 */
export function setSceneType(ctx: Ctx, type: SceneType): void {
  if (ctx.store.get().scene.type === type) return;
  ctx.store.dispatch({ type: 'scene/setType', sceneType: type, label: L('undo.sceneType', { name: sceneTypeEntry(type).label }) });
  const style = ctx.ui.get().lightStyle;
  if (type === 'INTERIOR') ctx.ui.set({ lightGroup: 'LIGHTS', lightStyle: 'INTERIOR' });
  else if (style === 'INTERIOR') ctx.ui.set({ lightStyle: 'ALL' });
}

export function buildStudio(ctx: Ctx): void {
  ctx.store.dispatch({ type: 'studio/build', names: setPieceNames(), label: L('undo.createStudio') });
}

/** What the pieces of a set (L6) are called in the interface's language. */
export function setPieceNames(): SetPieceNames {
  return {
    cards: { CARD_WHITE: t('set.card.CARD_WHITE'), CARD_BLACK: t('set.card.CARD_BLACK'), ALU_BRUSH: t('set.card.ALU_BRUSH') },
    backdrop: t('set.backdrop'),
    floor: t('set.floor'),
    pool: t('set.pool'),
  };
}

/** Use the set's camera (L6): the view the set in force suggests, the product framed again. One undo step. */
export function useSetCamera(ctx: Ctx): void {
  ctx.store.dispatch({ type: 'studio/useSetCamera', label: L('undo.setCamera') });
}

/**
 * The set's backdrop on or off (L6). A sweep is a part of the scene: it is shown or hidden. A colour or a gradient is
 * the background: off, the product type's background comes back; on, the set's.
 */
export function toggleSetBackdrop(ctx: Ctx, on: boolean): void {
  const s = ctx.store.get();
  const set = activeSet(s);
  if (!set?.backdrop || !setBackground(set)) return;
  const preset = resolvePreset(presetRefOf(s.studio));
  const b = set.backdrop;
  let patch: Partial<EnvironmentState>;
  if (!on) {
    patch = preset
      ? { background: preset.background === 'FLAT' ? 'COLOR' : 'ENVIRONMENT', color: [preset.backgroundColor[0], preset.backgroundColor[1], preset.backgroundColor[2], preset.backgroundColor[3]] }
      : { background: 'ENVIRONMENT' };
  } else if (b.kind === 'GRADIENT') {
    const top = b.top ?? [0.1, 0.1, 0.1];
    const bottom = b.bottom ?? [0.02, 0.02, 0.02];
    patch = { background: 'GRADIENT', gradient: { top, bottom }, color: [bottom[0], bottom[1], bottom[2], 1] };
  } else {
    const c = b.color ?? [0.5, 0.5, 0.5];
    patch = { background: 'COLOR', color: [c[0], c[1], c[2], 1] };
  }
  ctx.store.dispatch({ type: 'env/set', patch, label: L('undo.setBackdrop') });
}

/** "Create studio": asks first when a studio is already built. */
export function requestBuildStudio(ctx: Ctx): ConfirmSpec | null {
  if (!ctx.store.get().studio.built) {
    buildStudio(ctx);
    return null;
  }
  return {
    message: t('product.replace'),
    options: [{ label: t('common.yes'), primary: true, run: () => buildStudio(ctx) }],
    cancelLabel: t('common.no'),
  };
}

/** What a setup is called: the catalogue label, or the name of the library item behind a `LIB:` key. */
function setupName(ctx: Ctx, key: string): Label {
  if (!isLibraryKey(key)) return setupLabel(key);
  const name = findItem(ctx.ui.get().library, 'lightSetup', key.slice(LIBRARY_PREFIX.length))?.name ?? ctx.store.get().studio.customSetup?.name ?? key;
  return { en: name, es: name };
}

/**
 * Puts a setup in force (a catalogue key or an own one). `previous` (L7) says what happens to the lights there are:
 * absent, they are replaced and the undo entry is the plain one (what a URL or a fix asks for); Replace, Hide or Add,
 * the answer is in the undo entry's name. One undo step either way.
 */
export function chooseSetup(ctx: Ctx, key: string, previous?: PreviousLights): void {
  const name = setupName(ctx, key);
  const label = previous ? L(`undo.setupPrevious.${previous}` as StringKey, { name }) : L('undo.setup', { name });
  // The lights kept are named after where they came from, in the interface's language ("Key · Rembrandt").
  const keptNames = previous === 'HIDE' || previous === 'ADD' ? keptLightNames(ctx) : undefined;
  const extra = previous ? { previous, ...(keptNames ? { keptNames } : {}) } : {};
  if (isLibraryKey(key)) {
    // An own setup is applied like a catalogue one: normalised to the exposure of the product type in force.
    const item = findItem(ctx.ui.get().library, 'lightSetup', key.slice(LIBRARY_PREFIX.length));
    if (item) ctx.store.dispatch({ type: 'studio/applySetup', setup: customSetupOf(item), ...extra, label });
    return;
  }
  ctx.store.dispatch({ type: 'studio/setSetup', key, names: setPieceNames(), ...extra, label });
}

/** The names the lights there are would keep (L7): a setup's light its name and the setup's; an own one its own. */
function keptLightNames(ctx: Ctx): Record<string, string> {
  const s = ctx.store.get();
  const lang = getLang();
  const from = setupName(ctx, s.studio.lightSetup)[lang];
  const out: Record<string, string> = {};
  for (const l of previousLights(s)) if (!l.name) out[l.id] = l.own ? lightName(s, l.id, lang) : `${lightName(s, l.id, lang)} · ${from}`;
  return out;
}

/**
 * Choosing a setup or a set (L7). With lights in the scene, what happens to them: the choice remembered in Settings
 * (`light.previous`), or a question with Replace, Hide and Add (and Remember my choice). Without lights, choosing
 * the setup in force again, or (C1) over the product type's own lights untouched (`typeLightsUntouched`: nothing of
 * the person's to keep), it is put in force as it always was: the lights there are are replaced, whatever was
 * remembered.
 */
export function requestSetup(ctx: Ctx, key: string): ConfirmSpec | null {
  const s = ctx.store.get();
  if (previousLights(s).length === 0 || s.studio.lightSetup === key || typeLightsUntouched(s)) {
    chooseSetup(ctx, key);
    return null;
  }
  const remembered = ctx.ui.get().settings['light.previous'];
  if (remembered !== 'ASK') {
    chooseSetup(ctx, key, remembered);
    return null;
  }
  const name = setupName(ctx, key)[getLang()];
  const answer = (mode: PreviousLights) => (remember?: boolean) => {
    if (remember) setSetting(ctx, 'light.previous', mode);
    chooseSetup(ctx, key, mode);
  };
  return {
    message: t(s.studio.modified ? 'light.previousModified' : 'light.previous', { setup: name }),
    options: PREVIOUS_LIGHTS.map((mode, i) => ({ label: t(`light.previous.${mode}` as StringKey), title: t(`light.previous.${mode}.aux` as StringKey), primary: i === 0, run: answer(mode) })),
    remember: t('light.previous.remember'),
    rememberAux: t('light.previous.rememberAux'),
  };
}

/**
 * Shows a setup in the light catalogue (a URL, the scene type): its group, and for a Lights entry its style; the Sets
 * filters are left as they are unless they hide it.
 */
export function revealSetup(ctx: Ctx, key: string): void {
  const s = ctx.store.get();
  const preset = presetRefOf(s.studio);
  const group = setupGroup(key, preset);
  if (group === 'LIGHTS') {
    const style = lightsStyleOf(key, preset);
    ctx.ui.set({ lightGroup: 'LIGHTS', ...(style && key !== 'PRESET' ? { lightStyle: style } : {}) });
    return;
  }
  const setup = lightSetup(key);
  const hidden = setup ? !setupMatches(setup, activeSetupFilters('SETS', ctx.ui.get().lightFilters), preset) : false;
  ctx.ui.set({ lightGroup: 'SETS', ...(hidden ? { lightFilters: {} } : {}) });
}

/** What a dragged or chosen material is, before it is resolved: a catalogue key, an instance, or a library item. */
export interface MaterialRef {
  preset?: string;
  material?: MaterialId;
  library?: string;
}

/**
 * The name of what an assignment reaches, in both languages: a node, "3 parts", "1 face of Body". `faces` is how
 * many faces the triangles of the target are (a drop reaches one; the selection may hold several, or loose triangles).
 */
function assignTarget(s: ProjectState, base: AssignAction, whole: boolean, faces?: number): Label {
  if (base.faces) {
    const part = s.scene.nodes[base.faces.part]?.name ?? '';
    const n = faces ?? base.faces.indices.length;
    return n === 1 ? L('inspector.face', { part }) : L('inspector.faces', { n, part });
  }
  return targetLabel(s, whole ? [] : base.targets);
}

/**
 * Does the assignment, or returns the inline confirmation when the target holds materials that differ among
 * themselves (UI §4.1): replace all, or keep the ones there are. One undo entry either way.
 */
function submitAssign(ctx: Ctx, base: AssignAction, matLabel: Label, tgt: Label): ConfirmSpec | null {
  const s = ctx.store.get();
  const label = L(base.copy ? 'undo.assignCopy' : 'undo.assign', { material: matLabel, target: tgt });
  const inv = inventoryFor(s, base);
  if (actionParts(s, base).length === 0) return null;
  if (!inv.needsConfirm) {
    ctx.store.dispatch({ ...base, label });
    return null;
  }
  const lang = getLang();
  const list = inv.entries.map((e) => materialName(s.materials[e.material], lang)).join(', ');
  return {
    message: t('material.inventory', { target: tgt, n: inv.entries.length, list }),
    options: [
      { label: t('material.replaceAll'), primary: true, run: () => ctx.store.dispatch({ ...base, label }) },
      { label: t('material.keepExisting'), run: () => ctx.store.dispatch({ ...base, mode: 'KEEP', label }) },
    ],
  };
}

/** The assignment source of a reference and its name, or null when what it names is gone (a deleted library item). */
function resolveMaterialRef(ctx: Ctx, src: MaterialRef): { source: DroppedMaterial; name: Label } | null {
  const s = ctx.store.get();
  if (src.library) {
    // A material of the library (by item id) is offered to the store as the instance the item describes.
    const item = findItem(ctx.ui.get().library, 'material', src.library);
    return item ? { source: { library: { id: item.id, instance: instanceFromItem(item) } }, name: { en: item.name, es: item.name } } : null;
  }
  if (src.material) return s.materials[src.material] ? { source: { material: src.material }, name: materialLabel(s.materials[src.material]) } : null;
  if (src.preset) return materialPreset(src.preset) ? { source: { preset: src.preset }, name: presetLabel(src.preset) } : null;
  return null;
}

/**
 * Assigns a material to the selection at its level (UI §4.1). When the
 * target holds different materials, returns the inventory to confirm.
 */
export function requestAssign(ctx: Ctx, src: MaterialRef, ids?: NodeId[]): ConfirmSpec | null {
  const s = ctx.store.get();
  const ref = resolveMaterialRef(ctx, src);
  if (!ref) return null;
  const base = assignAction(s, ref.source, 'REPLACE', ids);
  return submitAssign(ctx, base, ref.name, assignTarget(s, base, !ids && selectedNodes(s).length === 0 && base.targets.length === s.scene.roots.length));
}

/**
 * A material dropped on something (UI §2.2, §2.3; the rules are in core/material-drop.ts): one assignment, one
 * undo entry ("Assign Gold to Body"). `copy` (Alt) gives the target an instance of its own. May return the
 * inline confirmation, like `requestAssign`.
 */
export function requestDrop(ctx: Ctx, src: MaterialRef, target: DropTarget, copy = false): ConfirmSpec | null {
  const s = ctx.store.get();
  const ref = resolveMaterialRef(ctx, src);
  if (!ref) return null;
  const base = dropAction(ref.source, target, copy);
  return submitAssign(ctx, base, ref.name, assignTarget(s, base, false, 1));
}

/** Parses a drag payload: "preset:GOLD", "material:m3" or "library:<id>" (a material of the user's library). */
export function parseMaterialDrag(data: string): MaterialRef | null {
  if (data.startsWith('preset:')) return { preset: data.slice(7) };
  if (data.startsWith('material:')) return { material: data.slice(9) };
  if (data.startsWith('library:')) return { library: data.slice(8) };
  return null;
}

// --- Camera ---------------------------------------------------------------------

export function newCamera(ctx: Ctx): void {
  const n = Object.keys(ctx.store.get().camera.cameras).length + 1;
  ctx.store.dispatch({ type: 'camera/add', name: t('cameras.default', { n }), label: L('undo.newCamera') });
}

/**
 * Opens a camera's own inspector (name, Activate, Look through, lens and placement): selects it, so the inspector shows
 * it with its name in the breadcrumb, shows the Cameras tab with it marked, and brings the section into view. The
 * pencil of the viewport's camera list and of the scene's camera section.
 */
export function editCamera(ctx: Ctx, id: string): void {
  if (!ctx.store.get().camera.cameras[id]) return;
  ctx.ui.set({ sceneTab: 'cameras' });
  ctx.store.dispatch({ type: 'scene/select', ids: [id], mode: 'set' });
  revealInspectorSection(ctx, 'cameraEdit');
}

// --- F1: focus by distance, point and object -------------------------------------------------

/** The camera the focus commands act on: `camera` when named, else the one looked through, the shot's at the playhead or the active. */
export function focusCamera(ctx: Ctx, camera?: string): CameraState | null {
  const s = ctx.store.get();
  return focusCameraOf(s, ctx.ui.get().lookThrough, playheadPose(s), camera);
}

/** Starts the pick of a focus point (the next click on a part), for `camera` or the camera that is seen; again ends it. */
export function pickFocusPoint(ctx: Ctx, camera?: string): void {
  const pm = ctx.ui.get().pickMode;
  ctx.ui.set({ pickMode: pm?.kind === 'focus' ? null : { kind: 'focus', ...(camera ? { camera } : {}) } });
}

/** Starts the pick of an object to keep in focus (a part, group or model at the selection level); again ends it. */
export function pickFocusObject(ctx: Ctx, camera?: string): void {
  const pm = ctx.ui.get().pickMode;
  ctx.ui.set({ pickMode: pm?.kind === 'focusObject' ? null : { kind: 'focusObject', ...(camera ? { camera } : {}) } });
}

/** Keeps a node in focus (the first of `ids`, the selection's by default): the scene tree's and the palette's way. */
export function focusOnNodes(ctx: Ctx, ids?: readonly NodeId[], camera?: string): void {
  const s = ctx.store.get();
  const id = (ids ?? selectedNodes(s)).find((n) => s.scene.nodes[n]);
  if (!id) return;
  const action = focusObjectAction(s, ctx.ui.get().lookThrough, id, { label: L('undo.focusObject', { name: s.scene.nodes[id].name }) }, playheadPose(s), camera);
  if (action) ctx.store.dispatch(action);
}

/**
 * The camera's Focus mode (the segmented control): Distance keeps the distance it is focused at now; Point and Object
 * go back to the point or the object it kept, or start their pick when it has none.
 */
export function setFocusMode(ctx: Ctx, mode: FocusMode, camera?: string): void {
  const cam = focusCamera(ctx, camera);
  if (!cam) return;
  const s = ctx.store.get();
  const action = focusModeAction(s, cam.id, mode, { label: L('undo.focusMode', { mode: L(dyn(`camera.focusMode.${mode}`)) }) }, playheadPose(s));
  if (action) {
    if (ctx.ui.get().pickMode?.kind === 'focus' || ctx.ui.get().pickMode?.kind === 'focusObject') ctx.ui.set({ pickMode: null });
    ctx.store.dispatch(action);
    return;
  }
  if (mode === 'POINT') pickFocusPoint(ctx, camera);
  else if (mode === 'OBJECT') pickFocusObject(ctx, camera);
  else if (ctx.ui.get().pickMode?.kind === 'focus' || ctx.ui.get().pickMode?.kind === 'focusObject') ctx.ui.set({ pickMode: null });
}

/**
 * C2: switches *Keep the size of what is in focus* of `camera` (the camera that is seen by default) on or off, one undo
 * entry, and says which it is now (the palette's way; the inspector has the switch itself).
 */
export function toggleKeepFocusSize(ctx: Ctx, camera?: string): void {
  const cam = focusCamera(ctx, camera);
  if (!cam) return;
  const on = cam.keepFocusSize !== true;
  ctx.store.dispatch({ type: 'camera/set', id: cam.id, patch: { keepFocusSize: on }, label: editLabel('camera', 'camera.keepFocusSize') });
  ctx.ui.toast(t(on ? 'toast.keepFocusSizeOn' : 'toast.keepFocusSizeOff', { camera: cameraName(ctx.store.get(), cam) }));
}

export function activateCamera(ctx: Ctx, id: string): void {
  const s = ctx.store.get();
  ctx.store.dispatch({ type: 'camera/activate', id, label: L('undo.activateCamera', { name: cameraLabel(s, s.camera.cameras[id]) }) });
}

export function deleteCamera(ctx: Ctx, id: string): void {
  const s = ctx.store.get();
  if (Object.keys(s.camera.cameras).length <= 1) {
    ctx.ui.toast(t('cameras.deleteLast'));
    return;
  }
  ctx.store.dispatch({ type: 'camera/delete', id, label: L('undo.deleteCamera', { name: cameraLabel(s, s.camera.cameras[id]) }) });
}

export function duplicateCamera(ctx: Ctx, id: string): void {
  const s = ctx.store.get();
  const name = `${cameraName(s, s.camera.cameras[id])} 2`;
  ctx.store.dispatch({ type: 'camera/add', from: id, name, label: L('undo.newCamera') });
}

export function toggleCameraLock(ctx: Ctx): void {
  const cam = activeCamera(ctx.store.get());
  ctx.store.dispatch({ type: 'camera/set', id: cam.id, patch: { locked: !cam.locked }, label: L('undo.camera', { what: L(cam.locked ? 'viewport.unlockCamera' : 'viewport.lockCamera') }) });
}

export function toggleProjection(ctx: Ctx): void {
  const cam = activeCamera(ctx.store.get());
  const projection = cam.projection === 'PERSPECTIVE' ? 'ORTHOGRAPHIC' : 'PERSPECTIVE';
  ctx.store.dispatch({ type: 'camera/set', id: cam.id, patch: { projection }, label: L('undo.camera', { what: L(projection === 'PERSPECTIVE' ? 'viewport.perspective' : 'viewport.ortho') }) });
}

// --- Studios --------------------------------------------------------------------

/**
 * Saves the scene as a studio of the library (the Studios tab). Without a name (the palette, the shortcut) it
 * gets "Studio N" and can be renamed in the tab.
 */
export async function saveStudio(ctx: Ctx, name?: string): Promise<void> {
  const lib = ctx.ui.get().library;
  const given = name === undefined ? '' : cleanName(name);
  const chosen = given || t('studios.default', { n: lib.studios.length + 1 });
  const state = ctx.store.get();
  const thumb = await captureThumb(ctx);
  commitItem(ctx, (l) => fromCurrentStudio(state, l, chosen, { thumb }));
}

/** Restores a studio of the library or, failing that, one saved inside the project (older files). One undo entry. */
export function restoreStudio(ctx: Ctx, id: string): void {
  const item = findItem(ctx.ui.get().library, 'studio', id);
  if (item) {
    ctx.store.dispatch({ type: 'studio/restore', id, snapshot: savedStudioOf(item), label: L('undo.restoreStudio', { name: item.name }) });
    return;
  }
  const st = ctx.store.get().studio.saved.find((x) => x.id === id);
  if (!st) return;
  ctx.store.dispatch({ type: 'studio/restore', id, label: L('undo.restoreStudio', { name: st.name }) });
}

/** A studio saved inside the project (an older file) moves to the library; it leaves the project (undoable). */
export function moveStudioToLibrary(ctx: Ctx, id: string): void {
  const st = ctx.store.get().studio.saved.find((x) => x.id === id);
  if (!st) return;
  ctx.ui.set({ library: migrateSavedStudios(ctx.ui.get().library, [st]) });
  ctx.store.dispatch({ type: 'studio/deleteSaved', id, label: L('undo.deleteStudio', { name: st.name }) });
  ctx.ui.toast(t('library.saved', { name: st.name }));
}

/**
 * N2b, *Add to my library*: a studio that came in the project (a copy a job keeps) and is not in the library goes into
 * it, under its own id, so the window lists it and the jobs find it there too. The library has no undo (U4): it is the
 * person's, not the project's; the project does not change.
 */
export function addProjectStudioToLibrary(ctx: Ctx, id: string): void {
  const st = studiosToAdopt(ctx.store.get(), ctx.ui.get().library).find((x) => x.id === id);
  if (!st) return;
  const { id: _id, name, ...studio } = st;
  commitItem(ctx, () => ({ id: st.id, name, createdAt: Date.now(), kind: 'studio', studio }));
}

// --- The user's library (U4) --------------------------------------------------------

/** Size of the pictures of setups, product types and studios. */
const THUMB_W = 160;
const THUMB_H = 120;

async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${blob.type || 'image/jpeg'};base64,${btoa(bin)}`;
}

/**
 * A 160 × 120 picture of the viewport as the engine draws it now: the preview engine renders one rasterised
 * frame at that size (a few milliseconds), so the picture is the product's own render, not a drawing. Undefined
 * when there is no engine or a render is running; the item then shows a generic icon.
 */
export async function captureThumb(ctx: Ctx): Promise<string | undefined> {
  if (!ctx.services.viewport || isRendering(ctx) || ctx.store.get().render.running) return undefined;
  try {
    const blob = await ctx.services.renderImage({ width: THUMB_W, height: THUMB_H, maxSamples: 1, maxSeconds: 1, transparent: false, format: 'JPEG', quick: true });
    return await blobToDataUrl(blob);
  } catch {
    return undefined;
  }
}

/** Adds an item made from the library as it is right now (it may have changed while a picture was rendered). */
function commitItem(ctx: Ctx, make: (lib: Library) => LibraryItem | null): void {
  const lib = ctx.ui.get().library;
  const item = make(lib);
  if (!item) return;
  const next = addItem(lib, item);
  if (next === lib) return;
  ctx.ui.set({ library: next });
  const saved = allItems(next).find((i) => i.id === item.id);
  ctx.ui.toast(t('library.saved', { name: saved?.name ?? item.name }));
}

/** The name the inline field starts with. */
export function suggestMaterialName(ctx: Ctx, id: MaterialId): string {
  const m = ctx.store.get().materials[id];
  if (!m) return '';
  return m.name || (m.origin ? presetLabel(m.origin)[getLang()] : materialName(m));
}

export function suggestSetupName(ctx: Ctx): string {
  const s = ctx.store.get();
  return s.studio.lightSetup === 'PRESET' ? studioLabel(s.studio.preset, s.studio.customPreset)[getLang()] : setupName(ctx, s.studio.lightSetup)[getLang()];
}

export function suggestTypeName(ctx: Ctx): string {
  const s = ctx.store.get();
  return studioLabel(s.studio.preset, s.studio.customPreset)[getLang()];
}

// --- V1: the product's variants (core/variants.ts) ---------------------------------------------------------

/** The name a new variant is offered: "Variant n", the first that is free. */
export function suggestVariantName(ctx: Ctx): string {
  const list = ctx.store.get().variants.list;
  return freeName(list, t('variants.default', { n: list.length + 1 }));
}

/** Takes the look of the scene as a new variant. One undo entry. */
export async function saveVariant(ctx: Ctx, name: string): Promise<void> {
  if (ctx.store.get().variants.list.length >= VARIANT_LIMITS.max) {
    ctx.ui.toast(t('variants.full', { n: VARIANT_LIMITS.max }));
    return;
  }
  const thumb = await variantThumb(ctx);
  ctx.store.dispatch({ type: 'variant/add', name, ...thumb, label: L('undo.variant.add', { name: name.trim() }) });
}

/** V1b: the picture of the look on the scene; none when it changed while the picture was made, or none can be made. */
async function variantThumb(ctx: Ctx): Promise<{ thumb?: string }> {
  const before = ctx.store.get();
  const thumb = await captureThumb(ctx);
  const now = ctx.store.get();
  return thumb && now.scene.nodes === before.scene.nodes && now.materials === before.materials ? { thumb } : {};
}

/** Puts a variant on the scene: the material and the visibility of every node it holds. One undo entry. */
export function applyVariant(ctx: Ctx, id: string): void {
  const v = variantById(ctx.store.get(), id);
  if (v) ctx.store.dispatch({ type: 'variant/apply', id, label: L('undo.variant.apply', { name: v.name }) });
}

/** Takes the look of the scene again into a variant. One undo entry. */
export async function updateVariant(ctx: Ctx, id: string): Promise<void> {
  if (!variantById(ctx.store.get(), id)) return;
  const thumb = await variantThumb(ctx);
  const v = variantById(ctx.store.get(), id);
  if (v) ctx.store.dispatch({ type: 'variant/update', id, ...thumb, label: L('undo.variant.update', { name: v.name }) });
}

export function renameVariant(ctx: Ctx, id: string, name: string): void {
  const v = variantById(ctx.store.get(), id);
  if (v) ctx.store.dispatch({ type: 'variant/rename', id, name, label: L('undo.variant.rename', { name: v.name }) });
}

export function deleteVariant(ctx: Ctx, id: string): void {
  const v = variantById(ctx.store.get(), id);
  if (v) ctx.store.dispatch({ type: 'variant/remove', id, label: L('undo.variant.remove', { name: v.name }) });
}

export function suggestStudioName(ctx: Ctx): string {
  return t('studios.default', { n: ctx.ui.get().library.studios.length + 1 });
}

/** Save material as…: the sphere is rendered by the product, like the catalogue's. */
export async function saveMaterialToLibrary(ctx: Ctx, id: MaterialId, name: string): Promise<void> {
  const mat = ctx.store.get().materials[id];
  if (!mat || !cleanName(name)) return;
  const thumb = (await ctx.services.viewport?.materialThumbnail(mat, thumbKey(mat)).catch(() => null)) ?? undefined;
  commitItem(ctx, (lib) => fromMaterialInstance(lib, mat, name, { thumb }));
}

/** Save light setup as…: the lights as they are, with a picture of the viewport. */
export async function saveSetupToLibrary(ctx: Ctx, name: string): Promise<void> {
  const state = ctx.store.get();
  if (!cleanName(name)) return;
  if (!fromCurrentRig(state, ctx.ui.get().library, name)) {
    ctx.ui.toast(t('library.noRig'));
    return;
  }
  const thumb = await captureThumb(ctx);
  commitItem(ctx, (lib) => fromCurrentRig(state, lib, name, { thumb }));
}

/** Save as product type…: the studio on screen as a type of your own. */
export async function saveProductTypeToLibrary(ctx: Ctx, name: string): Promise<void> {
  const state = ctx.store.get();
  if (!cleanName(name)) return;
  const thumb = await captureThumb(ctx);
  commitItem(ctx, (lib) => fromCurrentProductType(state, lib, name, { thumb }));
}

/** Save lens as… (O2): the camera's traced lens, its iris and artistic knobs, as a lens of one's own. */
export function saveLensToLibrary(ctx: Ctx, camId: CameraId, name: string, traced?: TracedLens): void {
  const cam = ctx.store.get().camera.cameras[camId];
  if (!cam || !cleanName(name)) return;
  // O2c: the lens editor saves the lens it has (checked by the engine), with the camera's iris and knobs.
  commitItem(ctx, (lib) => fromCameraLens(lib, traced ? { ...opticsOf(cam), traced } : cam.optics, name));
}

/** Puts a lens of one's own on camera `camId` (one undo entry). */
export function applyLibraryLens(ctx: Ctx, camId: CameraId, item: LensItem): void {
  const cam = ctx.store.get().camera.cameras[camId];
  if (!cam) return;
  ctx.store.dispatch({ type: 'camera/set', id: camId, patch: { optics: opticsWithLensItem(opticsOf(cam), item) }, label: editLabel('camera', 'camera.lensChoice') });
}

export function renameLibraryItem(ctx: Ctx, kind: LibraryKind, id: string, name: string): void {
  ctx.ui.set({ library: renameItem(ctx.ui.get().library, kind, id, name) });
}

/**
 * Deletes an item of the library. The project does not depend on the library: a material in use stays as the
 * instance it is (no longer linked to the item), a setup or a product type in use stays as the values it set.
 */
export function deleteLibraryItem(ctx: Ctx, kind: LibraryKind, id: string): void {
  const lib = ctx.ui.get().library;
  const item = allItems(lib).find((i) => i.kind === kind && i.id === id);
  if (!item) return;
  ctx.ui.set({ library: removeItem(lib, kind, id) });
  if (kind === 'material') ctx.store.dispatch({ type: 'material/unlinkLibrary', library: id, label: L('undo.libraryRemoved', { name: { en: item.name, es: item.name } }) });
}

/** Export library: the JSON file, downloaded (the browser) or where the save dialog says (the desktop). */
export async function exportLibraryFile(ctx: Ctx): Promise<void> {
  const lib = ctx.ui.get().library;
  if (libraryIsEmpty(lib)) {
    ctx.ui.toast(t('library.exportEmpty'));
    return;
  }
  const name = await saveExport(ctx, ctx.services.library.export(lib), 'repackshot-library.json', t('dialog.exportLibrary'), { name: t('dialog.library'), extensions: ['json'] });
  if (name) ctx.ui.toast(t('library.exported', { n: allItems(lib).length, name }));
}

/** Y4: opens the sheet of the AR export; a project with nothing to export says so instead. */
export function openExportAr(ctx: Ctx, format: ArFormat): void {
  if (arParts(ctx.store.get(), { parts: 'VISIBLE' }).length === 0) {
    ctx.ui.toast(t('ar.nothing'));
    return;
  }
  ctx.ui.set({ exportAr: format });
}

/** Y4: bakes the scene and saves it where the person says (the desktop) or downloads it (the browser); false when nothing was written. */
export async function exportArFile(ctx: Ctx, opts: ArOptions, progress?: (done: number, total: number) => void): Promise<boolean> {
  try {
    const r = await ctx.services.exportAr(ctx.store.get(), opts, { ...(progress ? { progress } : {}), tick: () => new Promise((resolve) => setTimeout(resolve, 0)) });
    const ext = r.fileName.split('.').pop()!;
    const usdz = opts.format === 'USDZ';
    const name = await saveExport(ctx, r.blob, r.fileName, t(usdz ? 'dialog.exportUsdz' : 'dialog.exportGlb'), { name: t(usdz ? 'dialog.usdz' : 'dialog.glb'), extensions: [ext] });
    if (name) ctx.ui.toast(t('ar.done', { name, parts: r.parts, tris: r.triangles }));
    return name !== null;
  } catch (err) {
    ctx.ui.toast(t('ar.failed', { reason: err instanceof Error ? err.message : String(err) }));
    return false;
  }
}

/** Merges the text of a library file into the library and says what happened. */
export function importLibraryText(ctx: Ctx, text: string): ImportResult {
  const r = ctx.services.library.import(text, ctx.ui.get().library);
  if (r.error) {
    ctx.ui.toast(t('library.importFailed', { reason: r.error }));
    return r;
  }
  if (r.lib !== ctx.ui.get().library) ctx.ui.set({ library: r.lib });
  if (r.skipped.length === 0) {
    ctx.ui.toast(t('library.imported', { added: r.added }));
  } else {
    const first = r.skipped[0];
    const reason = first.code === 'duplicate' ? t('library.skip.duplicate') : `${t('library.skip.invalid')} (${first.reason})`;
    ctx.ui.toast(t('library.importedSkipped', { added: r.added, skipped: r.skipped.length, reason }));
  }
  return r;
}

export async function importLibraryFile(ctx: Ctx, file: File): Promise<void> {
  importLibraryText(ctx, await file.text());
}

/** Import library: the system file picker, then the merge. */
export async function importLibraryDialog(ctx: Ctx): Promise<void> {
  const dialogs = ctx.services.dialogs;
  const [file] = dialogs ? ((await dialogs.openFiles({ title: t('dialog.importLibrary'), filters: [{ name: t('dialog.library'), extensions: ['json'] }, allFiles()] })) ?? []) : await pickFiles('.json,application/json');
  if (file) await importLibraryFile(ctx, file);
}

// --- Doctor ---------------------------------------------------------------------

export function doctorFix(ctx: Ctx, key: DoctorCheckKey): void {
  const c = doctorCheck(key);
  ctx.store.dispatch({ type: 'doctor/fix', key, label: L('undo.doctor', { name: c?.label ?? { en: key, es: key } }) });
}

export function doctorFixAll(ctx: Ctx): void {
  ctx.store.dispatch({ type: 'doctor/fixAll', label: L('undo.doctorAll') });
}

// --- Panels and guide -------------------------------------------------------------

export function togglePanels(ctx: Ctx): void {
  const u = ctx.ui.get();
  const both = u.leftCollapsed && u.rightCollapsed;
  ctx.ui.set({ leftCollapsed: !both, rightCollapsed: !both });
}

export function openGuide(ctx: Ctx): void {
  ctx.ui.set({ guideStep: 0, rightCollapsed: false });
}

// --- Render (UI.md §2.5, §2.7, §2.8) -----------------------------------------------------

/** Opens the render window (Render…, Ctrl/⌘ ⏎); pressed while it is open, renders. */
export function openRenderWindow(ctx: Ctx): void {
  const w = ctx.ui.get().renderWindow;
  if (w) {
    void renderFromWindow(ctx);
    return;
  }
  ctx.ui.set({ renderWindow: { kind: 'NEW' }, paletteOpen: false });
}

/** K8: opens and closes the light mixer. */
export function openLightMix(ctx: Ctx): void {
  ctx.ui.set({ lightMix: true, renderWindow: null, paletteOpen: false });
}

export function closeLightMix(ctx: Ctx): void {
  if (ctx.ui.get().lightMix) ctx.ui.set({ lightMix: false });
}

/** K8: keeps the scene with a light mix in its lights (`state`) as a studio of the library; the open scene does not change. */
export function saveMixedStudio(ctx: Ctx, name: string, state: ProjectState): void {
  const lib = ctx.ui.get().library;
  const chosen = cleanName(name) || t('studios.default', { n: lib.studios.length + 1 });
  commitItem(ctx, (l) => fromCurrentStudio(state, l, chosen, {}));
}

/**
 * E5b-2: the render window hands the viewport the pointer to drag the region out: the window closes and the frame waits for
 * the rectangle (Esc cancels). A region that is off is switched on by the drag itself.
 */
export function drawRegion(ctx: Ctx): void {
  ctx.ui.set({ renderWindow: null, regionDraw: true });
}

export function closeRenderWindow(ctx: Ctx): void {
  if (ctx.ui.get().renderWindow) ctx.ui.set({ renderWindow: null });
}

/** The settings the window shows: the project's, or the draft of the job being edited. */
export function windowSettings(ctx: Ctx): RenderSettings {
  const w = ctx.ui.get().renderWindow;
  return w?.kind === 'EDIT' ? w.draft : settingsOf(ctx.store.get().render);
}

/** Changes a setting of the window: the project's (undoable, one entry per gesture), or the draft of an edit. `label`: the undo entry's name (default: Render settings). */
export function setRenderSettings(ctx: Ctx, patch: Partial<RenderSettings>, gesture?: string, label?: Label): void {
  const w = ctx.ui.get().renderWindow;
  if (w?.kind === 'EDIT') {
    ctx.ui.set({ renderWindow: { ...w, draft: patchSettings(w.draft, patch) } });
    return;
  }
  ctx.store.dispatch({ type: 'render/set', patch, label: label ?? L('undo.render'), ...(gesture ? { gesture } : {}) });
}

/** R1: a template of the person's own, made from the one `from` names or from the window's size and format; it becomes the one chosen. */
export function addOutputTemplate(ctx: Ctx, name: string, from?: string): void {
  ctx.store.dispatch({ type: 'render/addTemplate', name, ...(from ? { from } : {}), label: L('undo.output.add', { name }) });
}

export function setOutputTemplate(ctx: Ctx, key: string, patch: Partial<OutputSpec & { name: string }>, gesture?: string): void {
  const name = ctx.store.get().render.templates.find((x) => x.key === key)?.name ?? '';
  ctx.store.dispatch({ type: 'render/setTemplate', key, patch, label: L('undo.output.set', { name }), ...(gesture ? { gesture } : {}) });
}

export function removeOutputTemplate(ctx: Ctx, key: string): void {
  const name = ctx.store.get().render.templates.find((x) => x.key === key)?.name ?? '';
  ctx.store.dispatch({ type: 'render/removeTemplate', key, label: L('undo.output.remove', { name }) });
}

/** Asks again for the folder's permission while the click still counts as a user gesture. */
async function folderAccess(ctx: Ctx, s: RenderSettings): Promise<void> {
  if (s.destination.kind !== 'FOLDER') return;
  if (!(await ctx.services.files.ensureAccess(s.destination.id))) ctx.ui.toast(t(ctx.services.files.desktop ? 'rw.folderDeniedDesktop' : 'rw.folderDenied'));
}

/** Adds jobs made from settings (first or last); returns the new jobs' ids. */
function enqueueSettings(ctx: Ctx, settings: RenderSettings, position: 'FIRST' | 'LAST'): string[] {
  const before = new Set(ctx.store.get().render.queue.map((j) => j.id));
  // N2: "All studios" stands for the saved studios as the window lists them. N2b: each comes with the studio itself, and
  // the project keeps a copy of the ones its new jobs use.
  ctx.store.dispatch({ type: 'render/enqueue', at: Date.now(), position, settings, studios: studiosForJobs(ctx, settings), label: L('undo.enqueue') });
  return ctx.store.get().render.queue.filter((j) => !before.has(j.id)).map((j) => j.id);
}

/**
 * Render: the job (one per camera with "All cameras") goes first in the queue and starts now; the
 * window closes and the Queue button shows the progress. "Render just this one".
 */
export async function renderFromWindow(ctx: Ctx): Promise<void> {
  const w = ctx.ui.get().renderWindow;
  if (w?.kind === 'EDIT') {
    saveJobEdit(ctx);
    return;
  }
  const settings = settingsOf(ctx.store.get().render);
  closeRenderWindow(ctx);
  await renderWith(ctx, settings);
}

/** Ctrl/⌘ ⇧ ⏎: renders at once with the window's last settings, without opening it. */
export async function renderNow(ctx: Ctx): Promise<void> {
  const w = ctx.ui.get().renderWindow;
  if (w) {
    await renderFromWindow(ctx);
    return;
  }
  await renderWith(ctx, settingsOf(ctx.store.get().render));
}

async function renderWith(ctx: Ctx, settings: RenderSettings): Promise<void> {
  // Y6: a line drawing is not a render job: it is made at once, without the engine or the queue.
  if (settings.mode === 'LINES') {
    await folderAccess(ctx, settings);
    await makeLineDrawing(ctx, settings);
    return;
  }
  const access = folderAccess(ctx, settings);
  const ids = enqueueSettings(ctx, settings, 'FIRST');
  await access;
  if (ids.length === 0) return;
  if (runOnly(ctx, ids) === 'NEXT') ctx.ui.toast(t('rw.startsAfter'));
}

/** + Add to queue: last in the queue, not started; the window stays open for the next one. */
export async function addToQueueFromWindow(ctx: Ctx): Promise<void> {
  const w = ctx.ui.get().renderWindow;
  if (w?.kind === 'EDIT') return;
  const settings = settingsOf(ctx.store.get().render);
  if (settings.mode === 'LINES') return;
  const access = folderAccess(ctx, settings);
  enqueueSettings(ctx, settings, 'LAST');
  await access;
  const n = ctx.store.get().render.queue.filter((j) => j.status === 'QUEUED' || j.status === 'RUNNING').length;
  ctx.ui.toast(n === 1 ? t('rw.added1') : t('rw.added', { n }));
}

/** The palette's "Add to queue": the window's settings, last in the queue. */
export function enqueue(ctx: Ctx): void {
  if (ctx.store.get().render.mode === 'LINES') {
    void makeLineDrawing(ctx, settingsOf(ctx.store.get().render));
    return;
  }
  const ids = enqueueSettings(ctx, settingsOf(ctx.store.get().render), 'LAST');
  if (ids.length === 0) return;
  const n = ctx.store.get().render.queue.filter((j) => j.status === 'QUEUED' || j.status === 'RUNNING').length;
  ctx.ui.toast(n === 1 ? t('rw.added1') : t('rw.added', { n }));
}

/** Edit: the window opens with the job's settings and Save changes. */
export function editJob(ctx: Ctx, id: string): void {
  const job = ctx.store.get().render.queue.find((j) => j.id === id);
  if (!job || job.status === 'RUNNING') return;
  ctx.ui.set({ renderWindow: { kind: 'EDIT', jobId: id, draft: job.settings } });
}

export function saveJobEdit(ctx: Ctx): void {
  const w = ctx.ui.get().renderWindow;
  if (w?.kind !== 'EDIT') return;
  ctx.store.dispatch({ type: 'render/updateJob', id: w.jobId, settings: w.draft, studios: studiosForJobs(ctx, w.draft), label: L('undo.editJob') });
  ctx.ui.set({ renderWindow: null });
  ctx.ui.toast(t('rw.saved'));
}

export function duplicateJob(ctx: Ctx, id: string): void {
  ctx.store.dispatch({ type: 'render/duplicateJob', id, at: Date.now(), label: L('undo.duplicateJob') });
}

export function removeJob(ctx: Ctx, id: string): void {
  ctx.store.dispatch({ type: 'render/removeJob', id, label: L('undo.removeJob') });
  // Its live view goes with it (U14).
  if (ctx.ui.get().liveView?.jobId === id) closeLive(ctx);
}

export function moveJob(ctx: Ctx, id: string, to: number): void {
  ctx.store.dispatch({ type: 'render/moveJob', id, to, label: L('undo.moveJob') });
}

export function clearFinished(ctx: Ctx): void {
  ctx.store.dispatch({ type: 'render/clearFinished', label: L('undo.clearFinished') });
}

/** Start queue / Pause / Resume: the drawer's one button. */
export function toggleQueue(ctx: Ctx): void {
  const mode = queueMode(ctx);
  if (mode === 'IDLE' || mode === 'PAUSED') startQueue(ctx);
  else pauseQueue(ctx);
}

export { isRendering, queueMode, stopJob };

export function openQueue(ctx: Ctx): void {
  ctx.ui.set({ workspace: 'queue' });
}

// --- Results -------------------------------------------------------------------------------

/** Loads the results history (at start). */
export async function loadResults(ctx: Ctx): Promise<void> {
  try {
    const [persistent, list] = await Promise.all([ctx.services.results.persistent(), ctx.services.results.list()]);
    ctx.ui.set({ results: list, resultsStorage: persistent ? 'PERSISTENT' : 'MEMORY' });
  } catch {
    ctx.ui.set({ resultsStorage: 'MEMORY' });
  }
}

export function openResult(ctx: Ctx, id: string): void {
  if (!ctx.ui.get().results.some((r) => r.id === id)) {
    ctx.ui.toast(t('rv.missing'));
    return;
  }
  ctx.ui.set({ resultView: { id, compare: null, split: 'SPLIT', position: 0.5 }, renderWindow: null, liveView: null, liveFrame: null });
}

/**
 * A click (or ⏎) on a queue row (UI.md §2.5): a finished job opens its result in the viewer, as before; one that renders
 * or waits opens the live view (U14, the results viewer in progress): its picture as it accumulates, or a line saying it
 * has not started. A job that ended without a result does nothing.
 */
export function selectJob(ctx: Ctx, id: string): void {
  const job = ctx.store.get().render.queue.find((j) => j.id === id);
  if (!job) return;
  if (job.status === 'RUNNING' || job.status === 'QUEUED') {
    watchJob(ctx, id);
    return;
  }
  const results = ctx.ui.get().results;
  const result = job.resultIds.map((r) => results.find((m) => m.id === r)).find(Boolean);
  if (result) openResult(ctx, result.id);
}

let liveOpenings = 0;

/** U14: the live view on a job of the queue (it replaces the results viewer; the picture of another job goes). */
export function watchJob(ctx: Ctx, id: string): void {
  const u = ctx.ui.get();
  if (!ctx.store.get().render.queue.some((j) => j.id === id)) return;
  ctx.ui.set({ liveView: { jobId: id, box: u.liveView?.box ?? null, opened: ++liveOpenings }, resultView: null, renderWindow: null, ...(u.liveFrame && u.liveFrame.jobId !== id ? { liveFrame: null } : {}) });
}

/** U14: closes the live view; the job goes on rendering, and no more pictures of it are made. */
export function closeLive(ctx: Ctx): void {
  if (ctx.ui.get().liveView || ctx.ui.get().liveFrame) ctx.ui.set({ liveView: null, liveFrame: null });
}

export function openLastResult(ctx: Ctx): void {
  const r = ctx.ui.get().results[0];
  if (r) openResult(ctx, r.id);
  else ctx.ui.toast(t('render.noResult'));
}

export function closeResult(ctx: Ctx): void {
  if (ctx.ui.get().resultView) ctx.ui.set({ resultView: null });
}

/** Saves a result again (to the folder it went to, or a download). `which`: the engine's image (default) or the one the AI made. */
/** Saves a result's file again where it went: the render, or an AI image (`variant`, 1-based: X4b) under its own name. */
export async function saveResultAgain(ctx: Ctx, id: string, which: 'RENDER' | 'AI' = 'RENDER', variant = 1): Promise<void> {
  const meta = ctx.ui.get().results.find((r) => r.id === id);
  const blobs = meta ? await ctx.services.results.get(id) : null;
  const blob = which === 'AI' ? [blobs?.ai ?? null, ...(blobs?.aiMore ?? [])][variant - 1] : blobs?.file;
  if (!meta || !blobs || !blob) {
    ctx.ui.toast(t('rv.missing'));
    return;
  }
  const name = which === 'AI' ? (aiVariantsOf(meta)[variant - 1]?.name ?? aiFileName(meta.name, variant)) : meta.name;
  if (meta.savedTo.kind === 'FOLDER') await ctx.services.files.ensureAccess(meta.savedTo.id);
  const where = await ctx.services.files.save(meta.savedTo, name, blob);
  ctx.ui.toast(where === 'FOLDER' && meta.savedTo.kind === 'FOLDER' ? t('render.doneFolder', { name, folder: meta.savedTo.name }) : t('render.done', { name }));
}

/** Results viewer ▸ Save all (X4b): every AI image of a result again, each under its own name (`_AI`, `_AI_2`…). */
export async function saveAllVariants(ctx: Ctx, id: string): Promise<void> {
  const meta = ctx.ui.get().results.find((r) => r.id === id);
  const blobs = meta ? await ctx.services.results.get(id) : null;
  const list = [blobs?.ai ?? null, ...(blobs?.aiMore ?? [])];
  const images = meta ? aiImagesOf(meta).filter((v) => list[v.variant - 1]) : [];
  if (!meta || !blobs || images.length === 0) {
    ctx.ui.toast(t('rv.missing'));
    return;
  }
  if (meta.savedTo.kind === 'FOLDER') await ctx.services.files.ensureAccess(meta.savedTo.id);
  let where: 'FOLDER' | 'DOWNLOAD' = 'DOWNLOAD';
  for (const v of images) where = await ctx.services.files.save(meta.savedTo, v.info.name || aiFileName(meta.name, v.variant), list[v.variant - 1]!);
  ctx.ui.toast(where === 'FOLDER' && meta.savedTo.kind === 'FOLDER' ? t('rv.savedAllFolder', { n: images.length, folder: meta.savedTo.name }) : t('rv.savedAll', { n: images.length }));
}

export async function deleteResult(ctx: Ctx, id: string): Promise<void> {
  try {
    await ctx.services.results.remove(id);
  } catch {
    // Gone already.
  }
  const v = ctx.ui.get().resultView;
  ctx.ui.set({
    results: ctx.ui.get().results.filter((r) => r.id !== id),
    ...(v && v.id === id ? { resultView: null } : v && v.compare === id ? { resultView: { ...v, compare: null } } : {}),
  });
}

/** Settings ▸ Storage ▸ Library ▸ Free up: the library emptied (main.ts saves it like any other change). */
export function clearLibrary(ctx: Ctx): void {
  ctx.ui.set({ library: emptyLibrary() });
}

export async function clearHistory(ctx: Ctx): Promise<void> {
  try {
    await ctx.services.results.clear();
  } catch {
    // Nothing to clear.
  }
  ctx.ui.set({ results: [], resultView: null });
}

/** Choose folder…: the browser's folder picker; the folder becomes the destination. */
export async function chooseFolder(ctx: Ctx): Promise<void> {
  const f = await ctx.services.files.chooseFolder();
  if (f) setRenderSettings(ctx, { destination: { kind: 'FOLDER', id: f.id, name: f.name } });
}

// --- Labels for value edits ----------------------------------------------------------

/** "Image: Exposure"-style label for a continuous edit. */
export function editLabel(group: 'env' | 'image' | 'camera', what: StringKey) {
  return L(group === 'env' ? 'undo.env' : group === 'image' ? 'undo.image' : 'undo.camera', { what: L(what) });
}

export function productTypes() {
  return STUDIO_PRESETS;
}

export { formatClock };

// --- Y2: Replace model… -------------------------------------------------------------------------------------

/** The model a node belongs to, or null. */
function modelOf(state: ProjectState, id: NodeId): NodeId | null {
  for (let cur: NodeId | null = id; cur; cur = state.scene.nodes[cur]?.parent ?? null) if (state.scene.nodes[cur]?.kind === 'MODEL') return cur;
  return null;
}

/**
 * File ▸ Replace model…: reads a new version of a model's file and opens the replace sheet. With several models in
 * the project it asks which one first (`model` names it when the menu already did).
 */
export async function replaceModelDialog(ctx: Ctx, model?: NodeId): Promise<void> {
  const s = ctx.store.get();
  const models = modelsOf(s);
  if (models.length === 0) {
    ctx.ui.toast(t('replace.noModel'));
    return;
  }
  if (!model && models.length > 1) {
    ctx.ui.set({ rightCollapsed: false, importSheet: null, replaceSheet: { id: ++sheetCounter, stage: 'pick', models } });
    return;
  }
  const target = model ?? models[0];
  if (!s.scene.nodes[target] || modelOf(s, target) !== target) return;
  ctx.ui.set({ replaceSheet: null });
  const dialogs = ctx.services.dialogs;
  const files = dialogs
    ? ((await dialogs.openFiles({ title: t('replace.dialog', { name: s.scene.nodes[target].name }), multiple: true, filters: [{ name: t('dialog.models'), extensions: [...READ_FORMATS] }, { name: t('dialog.modelFiles'), extensions: [...READ_FORMATS, ...COMPANION_FORMATS] }, allFiles()] })) ?? [])
    : await pickFiles(IMPORT_ACCEPT, true);
  const candidates = files.filter((f) => !COMPANION_FORMATS.includes(extOf(f.name)) && !isProjectFile(f));
  if (candidates.length === 0) {
    if (files.length > 0) ctx.ui.toast(t('replace.noFile'));
    return;
  }
  // One file replaces the model; the rest of a drop would be new models, so only the first goes (with its companions).
  replaceOf.set(candidates[0], target);
  await importFiles(ctx, [candidates[0], ...files.filter((f) => COMPANION_FORMATS.includes(extOf(f.name)))]);
}

/** The new version's model is read: the sheet opens over the project, nothing has changed yet. */
function openReplaceSheet(ctx: Ctx, model: NodeId, payload: ModelPayload, file: string, fromLink = false): void {
  const state = ctx.store.get();
  if (!state.scene.nodes[model]) {
    releaseImport(payload);
    ctx.ui.toast(t('replace.gone'));
    return;
  }
  const plan = planReplace(state, model, payload);
  ctx.ui.set({
    rightCollapsed: false,
    importMessage: null,
    replaceSheet: { id: ++sheetCounter, stage: 'plan', model, file, payload, plan, choices: { ...plan.choices } },
  });
  // Y12: a model a modelling program sent applies at once when the matcher is sure and Preferences do not ask for the sheet.
  if (fromLink && !needsSheet(plan, ctx.ui.get().settings['link.sheet'])) applyReplace(ctx);
  else if (fromLink) ctx.ui.toast(t('link.sheetOpen', { name: file }));
}

/**
 * Y12: replaces `model` with a file a modelling program sent, as File ▸ Replace model… does with a file the person
 * chose: the same import path, one undo step, and the model remembers `link`. Resolves when the file has been read and
 * either applied or handed to the replace sheet.
 */
export async function replaceFromLink(ctx: Ctx, file: File, model: NodeId, link: ModelLink): Promise<void> {
  replaceOf.set(file, model);
  linkOf.set(file, link);
  await importFiles(ctx, [file]);
}

/** What becomes of one part of the project, from the sheet's lists. */
export function setReplaceChoice(ctx: Ctx, part: NodeId, choice: ReplaceChoice): void {
  const sheet = ctx.ui.get().replaceSheet;
  if (!sheet || sheet.stage !== 'plan') return;
  const choices = { ...sheet.choices };
  // A part of the file goes to one part of the project only: whoever had it before is let go.
  if (choice.to !== null) for (const [id, c] of Object.entries(choices)) if (id !== part && c.to === choice.to) choices[id] = { to: null, scope: 'FULL' };
  choices[part] = choice;
  ctx.ui.set({ replaceSheet: { ...sheet, choices } });
}

/** Apply: the model is replaced, in one undo step; what could not be kept is told. */
export function applyReplace(ctx: Ctx): void {
  const sheet = ctx.ui.get().replaceSheet;
  if (!sheet || sheet.stage !== 'plan') return;
  const state = ctx.store.get();
  const old = state.scene.nodes[sheet.model];
  if (!old) {
    cancelReplace(ctx);
    ctx.ui.toast(t('replace.gone'));
    return;
  }
  const { report } = replaceModel(state, sheet.model, sheet.payload, sheet.choices);
  ctx.store.dispatch({ type: 'scene/replaceModel', model: sheet.model, payload: sheet.payload, choices: sheet.choices, label: L('undo.replaceModel', { name: old.name }) });
  ctx.ui.set({ replaceSheet: null });
  ctx.ui.toast(t('replace.done', { name: report.model, carried: report.carried }));
  const n = (k: number): string => formatNumber(k, getLang(), 0);
  if (report.dropped.length > 0) ctx.ui.toast(t('replace.droppedParts', { n: n(report.dropped.length), names: report.dropped.slice(0, 4).join(', ') }));
  if (report.labelsOff.length > 0) ctx.ui.toast(t('replace.labelsOff', { n: n(report.labelsOff.reduce((a, l) => a + l.count, 0)), names: report.labelsOff.map((l) => l.part).join(', ') }));
  if (report.clipsRemoved + report.variantEntriesRemoved + report.referencesCleared > 0) {
    ctx.ui.toast(t('replace.cleared', { clips: n(report.clipsRemoved), variants: n(report.variantEntriesRemoved), other: n(report.referencesCleared) }));
  }
}

/** Cancel: the new version is forgotten and the project is as it was. */
export function cancelReplace(ctx: Ctx): void {
  const sheet = ctx.ui.get().replaceSheet;
  if (!sheet) return;
  if (sheet.stage === 'plan') releaseImport(sheet.payload);
  ctx.ui.set({ replaceSheet: null });
}
