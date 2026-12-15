// The one map of application actions and their shortcuts (ARCHITECTURE §6):
// it drives the keyboard, the command palette and the tooltips.

import { selectedNodes, type SelectionLevel } from '../core/scene';
import { PRIMITIVE_KINDS } from '../data/primitives';
import { NEW_LIGHT_KINDS } from '../core/lighting';
import { GUIDE_KEYS } from '../core/composition';
import { sameShortcut } from '../core/shortcut-spec';
import * as cmd from './commands';
import * as phys from './physics';
import type { ConfirmSpec } from './components/widgets';
import type { Ctx } from './reactive';
import { t, type StringKey } from './strings';
import { startTour } from './tour';
import { openMaterialEditor } from './graph-commands';
import { flipSection, toggleSection } from './section-commands';
import type { Tool } from './ui-state';
import { toggleFocusStack } from './stack-commands';
import { PRESENT_SHORTCUT, resetView, togglePresentation } from './presentation';
import { connectMouse3d } from './mouse3d';
import { togglePlacingTexture } from './texture-commands';
import { openUvEditor, toggleBrush } from './paint-commands';
import { toggleRecordingCamera } from './motion-commands';
import { toggleTracingWalk, walkAroundSelection } from './walk-commands';

export interface AppAction {
  id: string;
  label: StringKey;
  /** Shortcut spec: 'mod+k', 'shift+h', 'f', 'mod+enter'... */
  keys?: string;
  altKeys?: readonly string[];
  /** Listed in the command palette (default true). */
  palette?: boolean;
  /** Fires even while typing in a text field. */
  global?: boolean;
  run(ctx: Ctx): void | ConfirmSpec | null | Promise<void>;
}

/**
 * Whether the action fires while the person types in a text field: only the `global` ones do. Render and
 * Render now are not global on purpose — typing a prompt and pressing Ctrl/⌘ ⏎ must not start a render
 * the person did not ask for (the render window's own ⏎ already skips typing the same way).
 */
export function firesWhileTyping(a: AppAction): boolean {
  return a.global === true;
}

const setTool = (tool: Tool) => (ctx: Ctx) => cmd.setTool(ctx, tool);
const level = (l: SelectionLevel) => (ctx: Ctx) => cmd.setLevel(ctx, l);

export const ACTIONS: readonly AppAction[] = [
  { id: 'palette', label: 'action.palette', keys: 'mod+k', palette: false, global: true, run: (ctx) => ctx.ui.set({ paletteOpen: true }) },
  { id: 'undo', label: 'action.undo', keys: 'mod+z', run: (ctx) => ctx.store.undo() },
  { id: 'redo', label: 'action.redo', keys: 'mod+shift+z', altKeys: ['mod+y'], run: (ctx) => ctx.store.redo() },
  { id: 'import', label: 'action.import', keys: 'mod+i', global: true, run: (ctx) => cmd.importDialog(ctx) },
  { id: 'replaceModel', label: 'action.replaceModel', run: (ctx) => cmd.replaceModelDialog(ctx) },
  { id: 'open', label: 'action.open', keys: 'mod+o', global: true, run: (ctx) => void cmd.openProject(ctx) },
  { id: 'save', label: 'action.save', keys: 'mod+s', global: true, run: (ctx) => void cmd.saveProject(ctx) },
  { id: 'saveAs', label: 'action.saveAs', keys: 'mod+shift+s', global: true, run: (ctx) => void cmd.saveProject(ctx, { saveAs: true }) },
  { id: 'render', label: 'action.render', keys: 'mod+enter', run: (ctx) => cmd.openRenderWindow(ctx) },
  { id: 'renderNow', label: 'action.renderNow', keys: 'mod+shift+enter', run: (ctx) => cmd.renderNow(ctx) },
  { id: 'viewportMode', label: 'action.viewportMode', keys: 'mod+shift+r', global: true, run: (ctx) => cmd.toggleViewportMode(ctx) },
  // U11: the live denoise of the Full viewport (the top bar's Denoise, the meter's, Advanced ▸ Denoise ▸ Viewport).
  { id: 'viewportDenoise', label: 'action.viewportDenoise', keys: 'd', run: (ctx) => cmd.toggleViewportDenoise(ctx) },
  { id: 'settings', label: 'action.settings', keys: 'mod+,', global: true, run: (ctx) => (ctx.ui.get().settingsWindow ? cmd.closeSettings(ctx) : cmd.openSettings(ctx)) },
  // Y3: the product alone, full screen, for showing it to a client (F5 reloads the page; F11 is the browser's own).
  { id: 'present', label: 'action.present', keys: PRESENT_SHORTCUT, run: (ctx) => togglePresentation(ctx) },
  // Y8: drag the selected part's texture mapping (T is free: the presentation mode's own T is read only there).
  { id: 'placeTexture', label: 'action.placeTexture', keys: 't', run: (ctx) => void togglePlacingTexture(ctx) },
  // E7c: paint effects and materials on the selected part with the brush (B, as Blender's texture paint has it).
  { id: 'brush', label: 'action.brush', keys: 'b', run: (ctx) => void toggleBrush(ctx) },
  // Y10: the UV editor.
  { id: 'uvEditor', label: 'action.uvEditor', run: (ctx) => void openUvEditor(ctx) },
  // N3: trace a camera walk on the floor (W for walk), and the one-click walk around the selection.
  { id: 'traceWalk', label: 'action.traceWalk', keys: 'w', run: (ctx) => void toggleTracingWalk(ctx) },
  { id: 'walkAround', label: 'action.walkAround', run: (ctx) => void walkAroundSelection(ctx) },
  // Y11: the 3D mouse's buttons run these two (Settings ▸ Input), so their keys remap like any other.
  { id: 'resetView', label: 'action.resetView', run: (ctx) => (ctx.ui.get().presenting ? resetView(ctx) : cmd.resetCameraView(ctx)) },
  { id: 'connectMouse3d', label: 'action.connectMouse3d', run: () => connectMouse3d() },
  // N5: record what is done with the viewport's camera into a camera bar (press again to stop).
  { id: 'recordCamera', label: 'action.recordCamera', run: (ctx) => toggleRecordingCamera(ctx) },
  { id: 'frame', label: 'action.frame', keys: 'f', run: (ctx) => cmd.frameSelection(ctx) },
  // L9: false colour by exposure zones, and the light meter.
  { id: 'falseColour', label: 'action.falseColour', keys: 'x', run: (ctx) => cmd.toggleFalseColour(ctx) },
  { id: 'lightMeter', label: 'action.lightMeter', keys: 'e', run: (ctx) => cmd.toggleLightMeter(ctx) },
  { id: 'tool.select', label: 'tool.select', keys: 'v', run: setTool('select') },
  { id: 'tool.orbit', label: 'tool.orbit', keys: 'o', run: setTool('orbit') },
  { id: 'tool.pan', label: 'tool.pan', keys: 'p', run: setTool('pan') },
  { id: 'tool.zoom', label: 'tool.zoom', keys: 'z', run: setTool('zoom') },
  { id: 'tool.move', label: 'action.move', keys: 'm', run: setTool('move') },
  { id: 'tool.scale', label: 'action.scale', keys: 's', run: setTool('scale') },
  { id: 'space.local', label: 'action.spaceLocal', keys: 'l', run: (ctx) => cmd.setSpace(ctx, 'LOCAL') },
  { id: 'space.global', label: 'action.spaceGlobal', keys: 'g', run: (ctx) => cmd.setSpace(ctx, 'GLOBAL') },
  { id: 'duplicate', label: 'action.duplicate', keys: 'mod+d', run: (ctx) => cmd.duplicate(ctx, false) },
  { id: 'duplicateLinked', label: 'action.duplicateLinked', keys: 'mod+shift+d', run: (ctx) => cmd.duplicate(ctx, true) },
  { id: 'group', label: 'action.group', keys: 'mod+g', run: (ctx) => cmd.groupSelection(ctx) },
  { id: 'ungroup', label: 'action.ungroup', keys: 'mod+shift+g', run: (ctx) => cmd.ungroupSelection(ctx) },
  { id: 'copyMaterial', label: 'action.copyMaterial', keys: 'mod+shift+c', run: (ctx) => cmd.copyMaterial(ctx) },
  { id: 'pasteMaterial', label: 'action.pasteMaterial', keys: 'mod+shift+v', run: (ctx) => cmd.pasteMaterial(ctx) },
  { id: 'hide', label: 'action.hide', keys: 'h', run: (ctx) => cmd.hideSelection(ctx) },
  { id: 'isolate', label: 'action.isolate', keys: 'shift+h', run: (ctx) => cmd.isolateSelection(ctx) },
  { id: 'showAll', label: 'action.showAll', keys: 'alt+h', run: (ctx) => cmd.showAll(ctx) },
  { id: 'level.MODEL', label: 'action.levelModel', keys: '1', run: level('MODEL') },
  { id: 'level.GROUP', label: 'action.levelGroup', keys: '2', run: level('GROUP') },
  { id: 'level.PART', label: 'action.levelPart', keys: '3', run: level('PART') },
  { id: 'level.FACES', label: 'action.levelFaces', keys: '4', run: level('FACES') },
  { id: 'panels', label: 'action.panels', keys: 'tab', run: (ctx) => cmd.togglePanels(ctx) },
  // Look through the selected light or camera (L4); Esc comes back first.
  { id: 'lookThrough', label: 'action.lookThrough', keys: 'mod+shift+l', run: (ctx) => cmd.toggleLookThrough(ctx) },
  // Esc leaves Look through first, then the move or the scale tool, then deselects.
  {
    id: 'deselect',
    label: 'action.deselect',
    keys: 'escape',
    palette: false,
    run: (ctx) => (ctx.ui.get().lookThrough ? cmd.exitLookThrough(ctx) : ctx.ui.get().tool === 'move' || ctx.ui.get().tool === 'scale' ? cmd.setTool(ctx, 'select') : cmd.deselect(ctx)),
  },
  { id: 'delete', label: 'action.delete', keys: 'delete', altKeys: ['backspace'], run: (ctx) => cmd.deleteSelection(ctx) },
  // Palette only.
  { id: 'example', label: 'action.example', run: (ctx) => cmd.loadExample(ctx) },
  { id: 'createStudio', label: 'action.createStudio', run: (ctx) => cmd.requestBuildStudio(ctx) },
  { id: 'rest', label: 'action.rest', run: (ctx) => cmd.restOnFloor(ctx) },
  { id: 'center', label: 'action.center', run: (ctx) => cmd.centerSelection(ctx) },
  { id: 'centerRest', label: 'action.centerRest', run: (ctx) => cmd.centerAndRest(ctx) },
  // Physics (S2): Drop the selection, and the physics bar.
  { id: 'drop', label: 'action.drop', run: (ctx) => phys.drop(ctx, selectedNodes(ctx.store.get())) },
  // S9: Drape over the part.
  { id: 'drape', label: 'action.drape', run: (ctx) => phys.drape(ctx, selectedNodes(ctx.store.get())) },
  { id: 'physics', label: 'action.physics', run: (ctx) => ctx.ui.set({ workspace: 'physics' }) },
  { id: 'reset', label: 'action.reset', run: (ctx) => cmd.resetTransform(ctx) },
  { id: 'cameraTarget', label: 'action.cameraTarget', run: (ctx) => cmd.setCameraTarget(ctx) },
  { id: 'patternLinear', label: 'action.patternLinear', run: (ctx) => cmd.createPattern(ctx, 'LINEAR') },
  { id: 'patternCircular', label: 'action.patternCircular', run: (ctx) => cmd.createPattern(ctx, 'CIRCULAR') },
  { id: 'unlink', label: 'action.unlink', run: (ctx) => cmd.unlinkMaterial(ctx) },
  { id: 'selectByMaterial', label: 'action.selectByMaterial', run: (ctx) => cmd.selectByMaterial(ctx) },
  { id: 'flip', label: 'action.flip', run: (ctx) => cmd.flipNormals(ctx) },
  { id: 'separateMaterial', label: 'action.separateMaterial', run: (ctx) => cmd.separateByMaterial(ctx) },
  { id: 'selectAll', label: 'action.selectAll', run: (ctx) => cmd.selectAllModel(ctx) },
  { id: 'queue', label: 'action.queue', run: (ctx) => cmd.enqueue(ctx) },
  { id: 'openQueue', label: 'action.openQueue', run: (ctx) => cmd.openQueue(ctx) },
  { id: 'openLastResult', label: 'action.openLastResult', run: (ctx) => cmd.openLastResult(ctx) },
  { id: 'newCamera', label: 'action.newCamera', run: (ctx) => cmd.newCamera(ctx) },
  { id: 'lightMix', label: 'action.lightMix', run: (ctx) => cmd.openLightMix(ctx) },
  { id: 'saveStudio', label: 'action.saveStudio', run: (ctx) => cmd.saveStudio(ctx) },
  { id: 'exportImage', label: 'action.exportImage', run: (ctx) => cmd.exportViewport(ctx) },
  { id: 'exportScene', label: 'action.exportScene', run: (ctx) => cmd.exportScene(ctx) },
  { id: 'animation', label: 'action.animation', run: (ctx) => ctx.ui.set({ workspace: 'animation' }) },
  { id: 'workspaceRender', label: 'action.workspaceRender', run: (ctx) => ctx.ui.set({ workspace: 'render' }) },
  { id: 'video', label: 'action.video', run: (ctx) => ctx.ui.set({ workspace: 'video' }) },
  { id: 'doctor', label: 'action.doctor', run: (ctx) => ctx.ui.set({ doctorOpen: true }) },
  { id: 'fixAll', label: 'action.fixAll', run: (ctx) => cmd.doctorFixAll(ctx) },
  { id: 'guide', label: 'action.guide', run: (ctx) => cmd.openGuide(ctx) },
  { id: 'tour', label: 'action.tour', run: (ctx) => void startTour(ctx, 'menu') },
  { id: 'themeDark', label: 'action.themeDark', run: (ctx) => cmd.setTheme(ctx, 'dark') },
  { id: 'themeLight', label: 'action.themeLight', run: (ctx) => cmd.setTheme(ctx, 'light') },
  { id: 'langEn', label: 'action.langEn', run: (ctx) => cmd.setLanguage(ctx, 'en') },
  { id: 'langEs', label: 'action.langEs', run: (ctx) => cmd.setLanguage(ctx, 'es') },
  // Add ▸ Primitive (phase U9), one entry per shape of the catalogue.
  ...PRIMITIVE_KINDS.map((k): AppAction => ({ id: `add.${k}`, label: `prim.add.${k}` as StringKey, run: (ctx) => cmd.addPrimitive(ctx, k) })),
  { id: 'convertMesh', label: 'primitive.convert', run: (ctx) => cmd.convertToMesh(ctx) },
  // Add ▸ Room (phase K2).
  { id: 'addRoom', label: 'action.addRoom', run: (ctx) => cmd.addRoom(ctx, 'ROOM') },
  { id: 'addCyclorama', label: 'action.addCyclorama', run: (ctx) => cmd.addRoom(ctx, 'CYCLORAMA') },
  // O7: Add ▸ Lens (from a prescription).
  { id: 'addLens', label: 'action.addLens', run: (ctx) => cmd.openLensStack(ctx) },
  { id: 'exampleRoom', label: 'action.room.example', run: (ctx) => cmd.addExampleRoom(ctx) },
  // Add light ▸ (phase L4), one entry per kind, and the Lights and cameras button of the view bar.
  ...NEW_LIGHT_KINDS.map((k): AppAction => ({ id: `addLight.${k}`, label: `lights.addAction.${k}` as StringKey, run: (ctx) => cmd.addLight(ctx, k) })),
  // L5: an IES profile asks for its file first.
  { id: 'addLight.IES', label: 'lights.addAction.IES', run: (ctx) => void cmd.addIesLight(ctx) },
  { id: 'glyphs', label: 'action.glyphs', run: (ctx) => cmd.toggleGlyphs(ctx) },
  // Y5: the composition guides of the camera frame, one entry each, and the golden spiral's flips.
  ...GUIDE_KEYS.map((k): AppAction => ({ id: `guides.${k}`, label: `action.guides.${k}` as StringKey, run: (ctx) => cmd.toggleGuide(ctx, k) })),
  { id: 'guides.flipH', label: 'action.guides.flipH', run: (ctx) => cmd.toggleSpiralFlip(ctx, 'H') },
  { id: 'guides.flipV', label: 'action.guides.flipV', run: (ctx) => cmd.toggleSpiralFlip(ctx, 'V') },
  // F1: the camera's focus by point, by object and by distance (the camera that is seen).
  { id: 'focusPoint', label: 'action.focusPoint', run: (ctx) => cmd.pickFocusPoint(ctx) },
  { id: 'focusObject', label: 'action.focusObject', run: (ctx) => cmd.pickFocusObject(ctx) },
  { id: 'focusSelection', label: 'action.focusSelection', run: (ctx) => cmd.focusOnNodes(ctx) },
  { id: 'focusDistance', label: 'action.focusDistance', run: (ctx) => cmd.setFocusMode(ctx, 'DISTANCE') },
  // C2: the focal length's switch of the camera that is seen.
  { id: 'keepFocusSize', label: 'action.keepFocusSize', run: (ctx) => cmd.toggleKeepFocusSize(ctx) },
  // O5: focus stacking of the camera that is seen.
  { id: 'focusStack', label: 'action.focusStack', run: (ctx) => toggleFocusStack(ctx) },
  // Q1: the section view.
  { id: 'section', label: 'action.section', run: (ctx) => toggleSection(ctx) },
  { id: 'sectionFlip', label: 'action.sectionFlip', run: (ctx) => flipSection(ctx) },
  // M3a: the material editor on the selection's material.
  { id: 'materialEditor', label: 'action.materialEditor', run: (ctx) => void openMaterialEditor(ctx) },
];

/** Where Settings ▸ Keyboard shortcuts lists an action. */
export type ShortcutGroup = 'general' | 'view' | 'selection' | 'edit';
export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = ['general', 'view', 'selection', 'edit'];

export function shortcutGroup(id: string): ShortcutGroup {
  if (id.startsWith('level.') || ['hide', 'isolate', 'showAll', 'deselect', 'delete', 'selectAll'].includes(id)) return 'selection';
  if (id === 'tool.move' || id === 'tool.scale' || id === 'placeTexture' || id.startsWith('space.') || ['duplicate', 'duplicateLinked', 'group', 'ungroup', 'copyMaterial', 'pasteMaterial'].includes(id)) return 'edit';
  if (id.startsWith('tool.') || id === 'frame' || id === 'panels' || id === 'viewportMode' || id === 'viewportDenoise' || id === 'lookThrough' || id === 'present' || id === 'traceWalk' || id === 'walkAround' || id === 'recordCamera' || id === 'glyphs' || id.startsWith('guides.')) return 'view';
  return 'general';
}

export function actionById(id: string): AppAction | undefined {
  return ACTIONS.find((a) => a.id === id);
}

// ------------------------------------------------------------------ remapping (U8)

/** The shortcuts the person changed (Settings ▸ Shortcuts), by action id; kept in step by settings-effects. */
let remaps: Readonly<Record<string, string>> = {};

/** Applies the remaps the settings document holds (called at start and whenever they change). */
export function setShortcutMap(map: Readonly<Record<string, string>>): void {
  remaps = map;
}

/** The shortcut an action runs: the person's remap, else its factory one. */
export function effectiveSpec(a: AppAction, map: Readonly<Record<string, string>> = remaps): string | undefined {
  const r = map[a.id];
  return r !== undefined ? r : a.keys;
}

/** Whether a key event picks an action: its shortcut in force, or one of its alternates. */
export function actionMatches(a: AppAction, e: KeyPress): boolean {
  const keys = effectiveSpec(a);
  if (!keys) return false;
  return [keys, ...(a.altKeys ?? [])].some((k) => matches(e, k));
}

/**
 * The combination a key press is, as a spec ('mod+shift+k'), or null when it is not one to assign: a lone
 * modifier, a dead key, a function key, a combination another part of the page owns (Ctrl/⌘ F finds, Ctrl/⌘ W
 * closes). Letters and digits read `e.code`, so a layout that types them elsewhere still names them; the named
 * keys and the comma read `e.key`.
 */
export function specFromEvent(e: KeyPress): string | null {
  if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Meta' || e.key === 'Alt' || e.key === 'AltGraph' || e.key === 'Dead') return null;
  const mod = e.ctrlKey || e.metaKey;
  // The page owns these whatever the action list says: find, close, reload. (AltGr is Ctrl + Alt on Windows:
  // it types characters, and its presses carry altKey, so it is not caught here.)
  if (e.key === 'F5' || (mod && !e.altKey && ['f', 'w', 'q'].includes(e.key.toLowerCase()))) return null;
  const named: Record<string, string> = { Enter: 'enter', Tab: 'tab', Escape: 'escape', Delete: 'delete', Backspace: 'backspace' };
  let key: string | null = null;
  const code = /^Key([A-Z])$/.exec(e.code)?.[1];
  if (code) key = code.toLowerCase();
  else if (/^Digit([0-9])$/.exec(e.code)) key = /^Digit([0-9])$/.exec(e.code)![1];
  else if (named[e.key]) key = named[e.key];
  else if (e.key === ',') key = ',';
  else if (/^[a-z0-9]$/i.test(e.key)) key = e.key.toLowerCase();
  if (key === null) return null;
  return [...(mod ? ['mod'] : []), ...(e.altKey ? ['alt'] : []), ...(e.shiftKey ? ['shift'] : []), key].join('+');
}

/** Another action the spec would take from (its primary, or one of its alternates). */
export interface RemapConflict {
  other: AppAction;
  /** The spec takes an alternate of the action (Ctrl/⌘ Y is Redo's alternate), not its primary: no swap. */
  viaAlternate: boolean;
}

/** The action a spec is already in use by, or null when it is free. */
export function remapConflict(id: string, spec: string, map: Readonly<Record<string, string>> = remaps): RemapConflict | null {
  for (const a of ACTIONS) {
    if (a.id === id) continue;
    const primary = effectiveSpec(a, map);
    if (primary !== undefined && sameShortcut(primary, spec)) return { other: a, viaAlternate: false };
    if ((a.altKeys ?? []).some((k) => sameShortcut(k, spec))) return { other: a, viaAlternate: true };
  }
  return null;
}

/** The map with one action's shortcut changed; a value equal to the factory one is not a change and is left out. */
export function withRemap(map: Readonly<Record<string, string>>, id: string, spec: string): Record<string, string> {
  const a = actionById(id);
  const out = { ...map };
  if (a && a.keys === spec) delete out[id];
  else out[id] = spec;
  return out;
}

/**
 * The map with two actions' shortcuts swapped (the answer to a conflict): each takes the primary the other had.
 * A factory shortcut moving to another action is stored; one returning to its own action is left out.
 */
export function swappedRemap(map: Readonly<Record<string, string>>, id: string, otherId: string): Record<string, string> | null {
  const a = actionById(id);
  const b = actionById(otherId);
  if (!a || !b) return null;
  const mine = effectiveSpec(a, map) ?? a.keys ?? '';
  const theirs = effectiveSpec(b, map) ?? b.keys ?? '';
  const out = { ...map };
  for (const [who, spec] of [
    [a, theirs],
    [b, mine],
  ] as const) {
    if (who.keys === spec) delete out[who.id];
    else out[who.id] = spec;
  }
  return out;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * The fields of a key press the shortcut decisions read (the whole KeyboardEvent in the interface, a plain
 * object in the tests — the same shape `guards.ts` reads).
 */
export interface KeyPress {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

interface Parsed {
  mod: boolean;
  shift: boolean;
  alt: boolean;
  key: string;
}

function parse(spec: string): Parsed {
  const parts = spec.toLowerCase().split('+');
  return { mod: parts.includes('mod'), shift: parts.includes('shift'), alt: parts.includes('alt'), key: parts[parts.length - 1] };
}

/** Whether a keyboard event matches a shortcut spec. */
export function matches(e: KeyPress, spec: string): boolean {
  const p = parse(spec);
  const mod = e.ctrlKey || e.metaKey;
  if (p.mod !== mod || p.shift !== e.shiftKey || p.alt !== e.altKey) return false;
  const k = p.key;
  if (k.length === 1 && /[a-z]/.test(k)) return e.code === `Key${k.toUpperCase()}` || e.key.toLowerCase() === k;
  if (k.length === 1 && /[0-9]/.test(k)) return e.code === `Digit${k}` || e.key === k;
  const names: Record<string, string> = { enter: 'Enter', tab: 'Tab', escape: 'Escape', delete: 'Delete', backspace: 'Backspace' };
  return e.key === (names[k] ?? k);
}

/** A shortcut as the user reads it ("Ctrl K", "⌘ ⇧ Z", "Alt H"). */
export function kbdText(spec: string | undefined): string {
  if (!spec) return '';
  const p = parse(spec);
  const out: string[] = [];
  if (p.mod) out.push(isMac ? '⌘' : 'Ctrl');
  if (p.alt) out.push(isMac ? '⌥' : 'Alt');
  if (p.shift) out.push('⇧');
  const names: Record<string, string> = { enter: '⏎', tab: t('key.tab'), escape: t('key.escape'), delete: t('key.delete'), backspace: '⌫' };
  out.push(names[p.key] ?? p.key.toUpperCase());
  return out.join(' ');
}

/** The shortcut text of an action, for tooltips: the shortcut in force, remaps included. */
export function kbdFor(id: string): string {
  const a = actionById(id);
  return a ? kbdText(effectiveSpec(a)) : '';
}
