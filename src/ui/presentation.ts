// Presentation mode (phase Y3, UI.md §2.13): the product full screen and nothing that edits it, for showing to a client on
// a tablet or a laptop. Entering opens the store's sandbox (core/store.ts): every change made inside, an orbit, a variant,
// a studio, another camera, is shown and never kept: no undo entry, no revision, the project as clean or as dirty as it
// was. Leaving ends the sandbox and the project is back exactly as it was. The layer that draws the strips and the exit
// button is panels/presentation.ts; this file is the commands, the keys and the browser's full screen and back gesture.

import { findItem, savedStudioOf } from '../core/library';
import { activeCamera, type CameraId, type CameraState } from '../core/camera';
import { isArrowKey, keyOrbit, limitView, steppedAzimuth, turntableAzimuth, turntableDefault, viewOf } from '../core/presentation';
import * as cmd from './commands';
import type { Ctx, Scope } from './reactive';
import { t } from './strings';
import { effectiveMode, type Tool } from './ui-state';

/** What the mode keeps of the interface to give it back, and of the project's cameras to reset to. */
interface Session {
  /** The cameras as the project had them: Reset view and the zoom limits read them. */
  cameras: Record<CameraId, CameraState>;
  tool: Tool;
  lookThrough: ReturnType<Ctx['ui']['get']>['lookThrough'];
  workspace: ReturnType<Ctx['ui']['get']>['workspace'];
  /** A history entry was added for the back gesture and is still there. */
  pushed: boolean;
}

const sessions = new WeakMap<object, Session>();

/** The shortcut that enters the mode (the action `present`); `F5` reloads the page, `F11` is the browser's own full screen. */
export const PRESENT_SHORTCUT = 'shift+p';

/** The state the history entry of the back gesture carries. */
const HISTORY_MARK = 'repackshotPresentation';

export function isPresenting(ctx: Ctx): boolean {
  return ctx.ui.get().presenting !== null;
}

/** Why the mode cannot start now, as a string key, or null when it can. */
export function whyNotPresent(ctx: Ctx): 'present.empty' | 'present.busy' | null {
  const u = ctx.ui.get();
  if (ctx.store.get().scene.roots.length === 0) return 'present.empty';
  if (u.renderWindow || u.settingsWindow || u.materialEditor || u.lensEditor || u.lightMix || u.resultView || u.liveView) return 'present.busy';
  return null;
}

const reducedMotion = (): boolean => {
  try {
    return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
};

// ------------------------------------------------------------------ entering and leaving

/** Enters the mode: the project goes into the sandbox, the interface to the product alone, the screen to full screen when it may. */
export function enterPresentation(ctx: Ctx): boolean {
  if (isPresenting(ctx)) return true;
  const why = whyNotPresent(ctx);
  if (why) {
    ctx.ui.toast(t(why));
    return false;
  }
  const { store, ui } = ctx;
  const u = ui.get();
  store.beginSandbox();
  sessions.set(ui, { cameras: { ...store.get().camera.cameras }, tool: u.tool, lookThrough: u.lookThrough, workspace: u.workspace, pushed: false });
  // The product alone: nothing selected, the camera free to move.
  store.dispatch({ type: 'scene/select', ids: [], mode: 'set' });
  unlockActive(ctx);
  ui.set({ presenting: { turntable: turntableDefault(reducedMotion()), variant: null, studio: null, fullscreen: false }, lookThrough: null, hover: null, labelTool: null, textureTool: null, walkTool: null, pickMode: null, paletteOpen: false, workspace: 'render' });
  // Drag and the wheel move the camera whatever the person's mouse scheme says: the Orbit tool.
  cmd.setTool(ctx, 'orbit');
  void askFullscreen(ctx);
  pushBackEntry(ctx);
  return true;
}

/** Leaves the mode: the project is as it was, the interface as it was. */
export function exitPresentation(ctx: Ctx): void {
  const { store, ui } = ctx;
  if (!ui.get().presenting) return;
  const session = sessions.get(ui);
  sessions.delete(ui);
  if (store.sandboxed()) store.endSandbox();
  ui.set({ presenting: null, ...(session ? { lookThrough: session.lookThrough, workspace: session.workspace } : {}) });
  if (session) cmd.setTool(ctx, session.tool);
  leaveFullscreen();
  if (session?.pushed) popBackEntry();
}

/** Palette, menu and shortcut: enters, or leaves when it is on. */
export function togglePresentation(ctx: Ctx): void {
  if (isPresenting(ctx)) exitPresentation(ctx);
  else enterPresentation(ctx);
}

// ------------------------------------------------------------------ what the strips do (all inside the sandbox)

function unlockActive(ctx: Ctx): void {
  const cam = activeCamera(ctx.store.get());
  if (cam?.locked) ctx.store.dispatch({ type: 'camera/set', id: cam.id, patch: { locked: false } });
}

/** Puts a variant on the product for the presentation. */
export function chooseVariant(ctx: Ctx, id: string): void {
  if (!ctx.ui.get().presenting || !ctx.store.get().variants.list.some((v) => v.id === id)) return;
  ctx.store.dispatch({ type: 'variant/apply', id });
  ctx.ui.set({ presenting: { ...ctx.ui.get().presenting!, variant: id } });
}

/** Looks through another saved camera. */
export function chooseCamera(ctx: Ctx, id: CameraId): void {
  if (!ctx.ui.get().presenting || !ctx.store.get().camera.cameras[id]) return;
  ctx.store.dispatch({ type: 'camera/activate', id });
  unlockActive(ctx);
}

/** Lights the product with a studio saved with the project or one of the library's. Still inside the sandbox. */
export function chooseStudio(ctx: Ctx, id: string): void {
  if (!ctx.ui.get().presenting) return;
  const own = ctx.store.get().studio.saved.some((s) => s.id === id);
  const item = own ? undefined : findItem(ctx.ui.get().library, 'studio', id);
  if (!own && !item) return;
  ctx.store.dispatch(item ? { type: 'studio/restore', id, snapshot: savedStudioOf(item) } : { type: 'studio/restore', id });
  unlockActive(ctx);
  ctx.ui.set({ presenting: { ...ctx.ui.get().presenting!, studio: id } });
}

// ------------------------------------------------------------------ the view

/** An arrow key: turns the product, or tilts the view, by a step. */
export function turn(ctx: Ctx, key: string): boolean {
  const cam = activeCamera(ctx.store.get());
  if (!ctx.ui.get().presenting || !cam || !isArrowKey(key)) return false;
  ctx.store.dispatch({ type: 'camera/set', id: cam.id, patch: keyOrbit(cam, key) });
  return true;
}

export function toggleTurntable(ctx: Ctx): void {
  const p = ctx.ui.get().presenting;
  if (p) ctx.ui.set({ presenting: { ...p, turntable: !p.turntable } });
}

/** Where a stepped turntable (Full) is: when it started, the azimuth it started from and the last one it set. */
const stepClocks = new WeakMap<object, { t: number; base: number; last: number }>();

/**
 * One frame of the turntable. In Fast the active camera turns continuously by `seconds` of its turn. In Full it steps
 * (core/presentation.ts): the camera is only touched while a move lasts, so the path tracer is left alone to refine
 * while it holds. A camera the person moved meanwhile (a drag, a key, another camera) starts the steps again from there.
 */
export function turntableStep(ctx: Ctx, seconds: number): void {
  const cam = activeCamera(ctx.store.get());
  if (!ctx.ui.get().presenting?.turntable || !cam) return;
  if (effectiveMode(ctx.ui.get()) === 'FULL') {
    let clock = stepClocks.get(ctx.ui);
    if (!clock || Math.abs(cam.azimuth - clock.last) > 1e-6) clock = { t: 0, base: cam.azimuth, last: cam.azimuth };
    clock.t += Math.min(0.1, Math.max(0, seconds));
    const azimuth = steppedAzimuth(clock.base, clock.t);
    stepClocks.set(ctx.ui, clock);
    if (azimuth !== clock.last) {
      clock.last = azimuth;
      ctx.store.dispatch({ type: 'camera/set', id: cam.id, patch: { azimuth } });
    }
    return;
  }
  ctx.store.dispatch({ type: 'camera/set', id: cam.id, patch: { azimuth: turntableAzimuth(cam.azimuth, seconds) } });
}

/** Reset view: the active camera's view as the project had it. */
export function resetView(ctx: Ctx): void {
  const session = sessions.get(ctx.ui);
  const cam = activeCamera(ctx.store.get());
  const base = cam ? session?.cameras[cam.id] : undefined;
  if (!cam || !base) return;
  ctx.store.dispatch({ type: 'camera/set', id: cam.id, patch: viewOf(base) });
}

/** Keeps the active camera within the zoom limits (called after a camera change inside the mode). */
export function limitZoom(ctx: Ctx): void {
  const cam = activeCamera(ctx.store.get());
  const base = cam ? sessions.get(ctx.ui)?.cameras[cam.id] : undefined;
  if (!cam || !base) return;
  const patch = limitView(cam, base);
  if (patch) ctx.store.dispatch({ type: 'camera/set', id: cam.id, patch });
}

/** The keys of the mode; true when one was used. Everything else does nothing here: nothing edits. */
export function presentationKey(ctx: Ctx, e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>): boolean {
  if (!ctx.ui.get().presenting) return false;
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  if (e.key === 'Escape') {
    exitPresentation(ctx);
    return true;
  }
  if (turn(ctx, e.key)) return true;
  if (e.key === 't' || e.key === 'T') {
    toggleTurntable(ctx);
    return true;
  }
  if (e.key === 'r' || e.key === 'R' || e.key === 'Home') {
    resetView(ctx);
    return true;
  }
  return false;
}

// ------------------------------------------------------------------ full screen and the back gesture (a browser)

/** Asks for real full screen; where it is refused (iOS, some WebViews) the page-filling layer is what shows. */
async function askFullscreen(ctx: Ctx): Promise<void> {
  if (typeof document === 'undefined') return;
  const el = document.documentElement;
  if (!document.fullscreenEnabled || typeof el.requestFullscreen !== 'function') return;
  try {
    await el.requestFullscreen({ navigationUI: 'hide' });
    const p = ctx.ui.get().presenting;
    if (p) ctx.ui.set({ presenting: { ...p, fullscreen: true } });
    // Left while it was being granted.
    else leaveFullscreen();
  } catch {
    // Refused: the layer fills the page.
  }
}

function leaveFullscreen(): void {
  if (typeof document === 'undefined' || !document.fullscreenElement) return;
  void document.exitFullscreen().catch(() => undefined);
}

/** The back gesture (the Android tablet's, the browser's back button) leaves: one history entry is added for it. */
function pushBackEntry(ctx: Ctx): void {
  const session = sessions.get(ctx.ui);
  if (!session || typeof history === 'undefined') return;
  try {
    history.pushState({ [HISTORY_MARK]: 1 }, '');
    session.pushed = true;
  } catch {
    // A page that may not touch its history has no back gesture to take.
  }
}

function popBackEntry(): void {
  try {
    if (history.state && history.state[HISTORY_MARK]) history.back();
  } catch {
    // Nothing to take back.
  }
}

/**
 * What the mode listens to for as long as its layer lives: the keys, the camera limits, the page leaving full screen
 * or going back, another project taking the place of this one. Everything goes when the layer's scope does.
 */
export function installPresentationEvents(ctx: Ctx, scope: Scope): void {
  const onKey = (e: KeyboardEvent) => {
    // A first-use guide on screen owns the keys (its own listener); the app's shortcuts do not run in here.
    if (ctx.ui.get().firstUse || ctx.ui.get().tour) return;
    if (presentationKey(ctx, e)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  window.addEventListener('keydown', onKey, true);
  scope.onDispose(() => window.removeEventListener('keydown', onKey, true));

  scope.onDispose(
    ctx.store.subscribe((_s, _prev, action) => {
      if (action.type === 'camera/set') limitZoom(ctx);
      // Another project took the sandbox's place (the store ended it): the mode goes with it.
      if (action.type === 'history/reset') exitPresentation(ctx);
    }),
  );

  // Full screen left by the browser's own Esc, or by a gesture of the desktop window: the mode is over.
  const onFullscreen = () => {
    const p = ctx.ui.get().presenting;
    if (p?.fullscreen && !document.fullscreenElement) {
      // Already out: do not ask to leave again.
      ctx.ui.set({ presenting: { ...p, fullscreen: false } });
      exitPresentation(ctx);
    }
  };
  document.addEventListener('fullscreenchange', onFullscreen);
  scope.onDispose(() => document.removeEventListener('fullscreenchange', onFullscreen));

  const onPop = () => {
    const session = sessions.get(ctx.ui);
    if (!session?.pushed || !ctx.ui.get().presenting) return;
    // The entry is gone already: leaving must not take another one back.
    session.pushed = false;
    exitPresentation(ctx);
  };
  window.addEventListener('popstate', onPop);
  scope.onDispose(() => window.removeEventListener('popstate', onPop));
}
