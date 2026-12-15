// Mounts the interface: the five regions, theme, language, keyboard,
// panel folding and resizing, toasts and tooltips. A language switch
// rebuilds the interface in place (the viewport canvas is kept).

import type { Store } from '../core/store';
import * as cmd from './commands';
import { menuBarAccess } from './access-keys';
import { closePalette, openPalette } from './components/palette';
import { installTooltips, closeFloating } from './components/widgets';
import { h, isTyping } from './dom';
import { header } from './panels/header';
import { inspectorPanel } from './panels/inspector';
import { exportArSheet } from './panels/export-ar';
import { deliverablesDialog } from './panels/deliverables';
import { lensStackDialog } from './panels/lens-stack';
import { materialSheetDialog } from './panels/material-sheet';
import { uvEditorWindow } from './panels/uv-editor';
import { lightMixWindow } from './panels/light-mix';
import { renderWindow } from './panels/render-window';
import { viewerDone } from './panels/viewer-done';
import { assetsBrowser } from './panels/assets-browser';
import { settingsWindow } from './panels/settings-window';
import { materialEditor } from './panels/material-editor';
import { lensEditor } from './panels/lens-editor';
import { workspaceDock } from './panels/workspaces';
import { scenePanel } from './panels/scene';
import { statusBar } from './panels/status';
import { firstUseOverlay } from './panels/first-use';
import { presentationLayer } from './panels/presentation';
import { tourOverlay } from './panels/tour';
import { updatePrompt } from './panels/update-prompt';
import { viewportPanel } from './panels/viewport';
import type { AppServices } from './ports';
import { dynamic, Root, Scope, type Ctx } from './reactive';
import { preventedByGuard } from './guards';
import { ACTIONS, effectiveSpec, firesWhileTyping, matches } from './shortcuts';
import { lengthText, setLengthUnit } from './components/controls';
import { focusModeOf } from '../core/focus';
import { cameraName } from './names';
import { t } from './strings';
import { cssZoom } from './dom';
import { installSettingsEffects } from './settings-effects';
import { installMouse3d } from './mouse3d';
import { setLang } from './strings';
import { PANEL_MAX, PANEL_MIN, type UiStore } from './ui-state';
import { installCloseGuard, installWindowHost } from './window-host';

export interface App {
  ctx: Ctx;
  /** Resolves once the interface has painted. */
  painted: Promise<void>;
}

/**
 * The handle between a side panel and the viewport. A finger drags it as well as a mouse: `touch-action: none` (CSS)
 * keeps the browser from taking the gesture as a scroll, and a gesture the system cancels ends the drag. It is always
 * visible (a grip in the middle), and arrow keys move it once focused.
 */
export function resizer(ctx: Ctx, side: 'left' | 'right'): HTMLElement {
  const width = () => (side === 'left' ? ctx.ui.get().leftWidth : ctx.ui.get().rightWidth);
  const setWidth = (w: number) => {
    const v = Math.round(Math.max(PANEL_MIN, Math.min(PANEL_MAX, w)));
    ctx.ui.set(side === 'left' ? { leftWidth: v } : { rightWidth: v });
    el.setAttribute('aria-valuenow', String(v));
  };
  const el = h('div', {
    class: 'resizer',
    role: 'separator',
    tabindex: '0',
    'aria-orientation': 'vertical',
    'aria-label': t('app.resizePanel'),
    'aria-valuemin': String(PANEL_MIN),
    'aria-valuemax': String(PANEL_MAX),
    'aria-valuenow': String(width()),
    'data-tip': t('app.resizePanel'),
  });
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // A pointer that is already gone: the drag still follows the events it gets.
    }
    el.classList.add('is-dragging');
    const startX = e.clientX;
    const start = width();
    // The widths are in the panels' own pixels; the pointer moves in screen pixels (Interface size zooms them).
    const zoom = cssZoom(el);
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      setWidth(start + (side === 'left' ? ev.clientX - startX : startX - ev.clientX) / zoom);
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      el.classList.remove('is-dragging');
      el.removeEventListener('pointermove', move);
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) el.removeEventListener(type, end);
    };
    el.addEventListener('pointermove', move);
    // A touch the system takes back (a cancelled gesture) ends the drag as a lift does.
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) el.addEventListener(type, end);
  });
  el.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 64 : 16;
    const grow = side === 'left' ? 1 : -1;
    if (e.key === 'ArrowRight') setWidth(width() + step * grow);
    else if (e.key === 'ArrowLeft') setWidth(width() - step * grow);
    else if (e.key === 'Home') setWidth(PANEL_MIN);
    else if (e.key === 'End') setWidth(PANEL_MAX);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  return el;
}

function toasts(scope: Scope): HTMLElement {
  const el = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
  scope.watch(
    (_s, u) => u.toasts,
    (list) => el.replaceChildren(...list.map((x) => h('div', { class: 'toast' }, x.text))),
  );
  return el;
}

function applyTheme(setting: 'dark' | 'light' | 'system'): void {
  document.documentElement.dataset.theme = cmd.resolveTheme(setting);
}

/** Handles global shortcuts. Returns true when the event was used. */
function onKey(ctx: Ctx, e: KeyboardEvent): boolean {
  // A focused number field swallows plain keys (digits, letters) but not Ctrl/⌘ combinations.
  const spin = (e.target as HTMLElement | null)?.getAttribute?.('role') === 'spinbutton';
  const typing = isTyping(e) && !(spin && (e.ctrlKey || e.metaKey));
  const u = ctx.ui.get();
  // The guided tour is modal: its own listener (panels/tour.ts) took the keys it uses; the rest do nothing under it.
  if (u.tour || u.firstUse) return true;
  // Y3: the presentation shows the product and edits nothing: its own listener (ui/presentation.ts) took the keys it
  // uses; no shortcut of the editor runs under it.
  if (u.presenting) return true;
  // Y10: the UV editor is a window of its own: its listener took the keys it uses, and no shortcut of the editor runs under it.
  if (u.uvEditor) return true;
  if (e.key === 'Escape' && !typing) {
    if (u.pickMode) {
      ctx.ui.set({ pickMode: null });
      return true;
    }
    if (u.wizard) {
      ctx.ui.set({ wizard: null });
      return true;
    }
    if (u.doctorOpen) {
      ctx.ui.set({ doctorOpen: false });
      return true;
    }
  }
  // The Settings window is modal: only its own shortcut (Ctrl/⌘ , closes it) reaches the application.
  if (u.settingsWindow) {
    const own = ACTIONS.find((a) => a.id === 'settings');
    if (own && effectiveSpec(own) && matches(e, effectiveSpec(own)!)) {
      e.preventDefault();
      void own.run(ctx);
      return true;
    }
    return false;
  }
  // U8: the menu bar's access letter (Alt + the letter the application menu underlines) opens it.
  if (menuBarAccess(e, typing)) {
    e.preventDefault();
    return true;
  }
  // The render window and the results viewer (also in progress, U14) own the plain keys while they are open (their
  // own listeners handle ⏎, Esc, + - 0 1); shortcuts with Ctrl/⌘ still work.
  const live = u.liveView;
  const overlay = u.renderWindow !== null || u.lightMix || u.resultView !== null || (live !== null && ctx.store.get().render.queue.some((j) => j.id === live.jobId));
  for (const a of ACTIONS) {
    const keys = effectiveSpec(a);
    if (!keys) continue;
    const specs = [keys, ...(a.altKeys ?? [])];
    if (!specs.some((k) => matches(e, k))) continue;
    if (typing && !firesWhileTyping(a)) return false;
    if (overlay && !a.global && !keys.startsWith('mod+')) return false;
    // Tab folds the panels only when focus is not on a control (keyboard navigation keeps working).
    if (a.id === 'panels') {
      const f = document.activeElement;
      if (f && f !== document.body && !(f instanceof HTMLCanvasElement) && !f.classList.contains('vp')) return false;
    }
    e.preventDefault();
    void a.run(ctx);
    return true;
  }
  return false;
}

export function mountApp(root: HTMLElement, store: Store, ui: UiStore, services: AppServices): App {
  const ctx: Ctx = { store, ui, services };
  const reactive = new Root(ctx);
  let scope: Scope | null = null;
  let shell: HTMLElement | null = null;

  const build = () => {
    scope?.dispose();
    scope = new Scope(reactive);
    const sc = scope;
    setLang(store.get().meta.lang);
    setLengthUnit(ui.get().settings['general.units']);
    document.documentElement.lang = store.get().meta.lang;
    const left = scenePanel(ctx, sc);
    left.appendChild(resizer(ctx, 'left'));
    const right = inspectorPanel(ctx, sc);
    right.appendChild(resizer(ctx, 'right'));
    // The render window floats over everything but menus and toasts; it is DOM, never part of a canvas.
    const windowHost = dynamic(
      sc,
      (_s, u) => (u.renderWindow ? (u.renderWindow.kind === 'EDIT' ? `edit:${u.renderWindow.jobId}` : 'new') : null),
      (wsc, key) => (key ? renderWindow(ctx, wsc) : null),
      undefined,
      'div',
      'rw-mount',
    );
    // K8: the light mixer.
    const mixHost = dynamic(sc, (_s, u) => (u.lightMix ? 'open' : null), (msc, key) => (key ? lightMixWindow(ctx, msc) : null), undefined, 'div', 'rw-mount');
    // The Settings window (UI.md §2.9).
    const settingsHost = dynamic(sc, (_s, u) => (u.settingsWindow ? 'open' : null), (wsc, key) => (key ? settingsWindow(ctx, wsc) : null), undefined, 'div', 'sw-mount');
    // K7: the sample assets browser, over the application like the Settings window.
    const assetsHost = dynamic(sc, (_s, u) => (u.assetsBrowser ? `${u.assetsBrowser.kind}:${u.assetsBrowser.material ?? ''}` : null), (asc, key) => (key ? assetsBrowser(ctx, asc) : null), undefined, 'div', 'sw-mount');
    // The material editor (UI.md §2.10, M3a): over the application without dimming it, one material at a time.
    const editorHost = dynamic(sc, (_s, u) => u.materialEditor?.material ?? null, (esc, key) => (key ? materialEditor(ctx, esc) : null), undefined, 'div', 'me-mount');
    // The lens editor (UI.md §2.11, O2c): over the application without dimming it, one camera's lens at a time.
    const lensEditorHost = dynamic(sc, (_s, u) => u.lensEditor?.camera ?? null, (esc, key) => (key ? lensEditor(ctx, esc) : null), undefined, 'div', 'le-mount');
    // The guided tour (phase U10) is over everything, windows included, and owns the keys and the pointer while it is up.
    const tourHost = dynamic(sc, (_s, u) => (u.tour ? 'on' : null), (tsc, key) => (key ? tourOverlay(ctx, tsc) : null), undefined, 'div', 'tour-mount');
    // A first-use guide (UI.md §4.8) is the tour's look for one feature: over everything, modal like the tour.
    const guideHost = dynamic(sc, (_s, u) => u.firstUse?.id ?? null, (gsc, key) => (key ? firstUseOverlay(ctx, gsc) : null), undefined, 'div', 'tour-mount');
    // The window that asks about a newer version at startup, over everything but the tour.
    const updateHost = dynamic(sc, (_s, u) => u.updates.prompt?.version ?? null, (usc, key) => (key ? updatePrompt(ctx, usc) : null), undefined, 'div', 'up-mount');
    // R2: after a 360° viewer's export, its iframe to paste in a page.
    const viewerDoneHost = dynamic(sc, (_s, u) => u.viewerDone, (vsc, done) => (done ? viewerDone(ctx, vsc, done) : null), undefined, 'div', 'vd-mount');
    // Y4: the sheet of the AR export (USDZ, glTF binary).
    const exportArHost = dynamic(sc, (_s, u) => u.exportAr, (asc, key) => (key ? exportArSheet(ctx, asc) : null), undefined, 'div', 'ar-mount');
    // Y9: the material sheet's dialog (one picture with a ball of each material).
    const sheetHost = dynamic(sc, (_s, u) => (u.materialSheet ? 'open' : null), (ssc, key) => (key ? materialSheetDialog(ctx, ssc) : null), undefined, 'div', 'ar-mount');
    // Y10: the UV editor's window.
    const uvHost = dynamic(sc, (_s, u) => (u.uvEditor ? `${u.uvEditor.part}|${u.uvEditor.set}` : null), (usc, key) => (key ? uvEditorWindow(ctx, usc) : null), undefined, 'div', 'ar-mount');
    // Y3: the presentation mode's layer (the strips and the way out) over the viewport, which fills the screen.
    const presentHost = dynamic(sc, (_s, u) => (u.presenting ? 'on' : null), (psc, key) => (key ? presentationLayer(ctx, psc) : null), undefined, 'div', 'pres-mount');
    // K6: the furniture deliverables' dialog.
    const deliverHost = dynamic(sc, (_s, u) => (u.deliverables ? 'open' : null), (dsc, key) => (key ? deliverablesDialog(ctx, dsc) : null), undefined, 'div', 'ar-mount');
    // O7: the dialog of Add ▸ Lens (from a prescription).
    const lensStackHost = dynamic(sc, (_s, u) => (u.lensStack ? 'open' : null), (lsc, key) => (key ? lensStackDialog(ctx, lsc) : null), undefined, 'div', 'ar-mount');
    const next = h('div', { class: 'app' }, header(ctx, sc), left, viewportPanel(ctx, sc), right, workspaceDock(ctx, sc), statusBar(ctx, sc), toasts(sc), editorHost, lensEditorHost, windowHost, mixHost, settingsHost, assetsHost, viewerDoneHost, exportArHost, sheetHost, lensStackHost, uvHost, deliverHost, presentHost, tourHost, guideHost, updateHost);
    sc.watch(
      (_s, u) => [u.leftCollapsed, u.rightCollapsed, u.leftWidth, u.rightWidth, u.narrow, u.workspace, u.presenting !== null, u.brushTool !== null] as const,
      ([lc, rc, lw, rw, narrow, workspace, presenting, brushing]) => {
        // The brush (E7c): its dock takes the inspector's place beside the image while it is on (layout.css).
        next.toggleAttribute('data-brushing', brushing);
        next.toggleAttribute('data-presenting', presenting);
        next.dataset.left = lc ? 'collapsed' : 'open';
        next.dataset.right = rc ? 'collapsed' : 'open';
        next.dataset.workspace = workspace;
        next.toggleAttribute('data-narrow', narrow);
        next.style.setProperty('--left-w', narrow || lc ? 'var(--rail)' : `${lw}px`);
        next.style.setProperty('--right-w', narrow || rc ? 'var(--rail)' : `${rw}px`);
      },
      (a, b) => a.every((x, i) => x === b[i]),
    );
    if (shell) shell.replaceWith(next);
    else root.appendChild(next);
    shell = next;
  };

  build();
  let lang = store.get().meta.lang;
  store.subscribe((s) => {
    if (s.meta.lang !== lang) {
      lang = s.meta.lang;
      closeFloating();
      closePalette();
      build();
    }
  });
  // The interface units change every length field: the interface is rebuilt, like for a language.
  let units = ui.get().settings['general.units'];
  ui.subscribe((u) => {
    if (u.settings['general.units'] !== units) {
      units = u.settings['general.units'];
      closeFloating();
      build();
    }
  });
  installSettingsEffects(ctx);
  // Y11: a 3D mouse, when the browser has WebHID; its buttons run actions of the shortcut map.
  installMouse3d(ctx, { run: (id) => void ACTIONS.find((a) => a.id === id)?.run(ctx) });

  // Theme, live.
  let theme = store.get().meta.theme;
  applyTheme(theme);
  store.subscribe((s) => {
    if (s.meta.theme !== theme) {
      theme = s.meta.theme;
      applyTheme(theme);
    }
  });
  try {
    window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => applyTheme(store.get().meta.theme));
  } catch {
    // Old browsers: the theme just does not follow live changes of the OS.
  }

  // F1: a camera whose focus point's part, or whose object, went away falls back to its last distance (core/focus.ts
  // syncFocus); it says so (an undo, a redo or the camera's own change says nothing).
  store.subscribe((s, prev, action) => {
    if (action.type === 'history/undo' || action.type === 'history/redo' || action.type === 'history/reset' || action.type === 'camera/set') return;
    if (s.camera === prev.camera) return;
    for (const [id, cam] of Object.entries(s.camera.cameras)) {
      const was = prev.camera.cameras[id];
      if (!was || focusModeOf(was) === 'DISTANCE' || focusModeOf(cam) !== 'DISTANCE') continue;
      const node = focusModeOf(was) === 'POINT' ? was.focusPoint?.node : was.focusObject;
      const name = (node ? prev.scene.nodes[node]?.name : '') || t('camera.focusPart');
      ui.toast(t('camera.focusLost', { camera: cameraName(s, cam), name, distance: lengthText(cam.focusDistance) }));
    }
  });

  // Palette.
  ui.subscribe((u, prev) => {
    if (u.paletteOpen && !prev.paletteOpen && !u.presenting) openPalette(ctx);
    if (u.paletteOpen && u.presenting) ui.set({ paletteOpen: false });
    if (!u.paletteOpen && prev.paletteOpen) closePalette();
  });

  // Narrow windows: side panels become drawers over the viewport.
  const checkNarrow = () => {
    const narrow = window.innerWidth < 1100;
    if (narrow !== ui.get().narrow) ui.set(narrow ? { narrow, leftCollapsed: true, rightCollapsed: true } : { narrow });
  };
  checkNarrow();
  window.addEventListener('resize', checkNarrow);

  document.addEventListener('keydown', (e) => {
    // The guards (guards.ts) prevent the browser's own action of keys such as Ctrl/⌘ S or D; the application's
    // shortcut for the key still runs.
    if (e.defaultPrevented && !preventedByGuard(e)) return;
    onKey(ctx, e);
  });

  // Files dropped anywhere in the window that the viewport did not take: a browser would navigate to them (and
  // leave the project behind); a project opens and models go to the import sheet.
  const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
  document.addEventListener('dragover', (e) => {
    if (!e.defaultPrevented && hasFiles(e)) e.preventDefault();
  });
  document.addEventListener('drop', (e) => {
    if (e.defaultPrevented || !hasFiles(e)) return;
    e.preventDefault();
    const { files, handles } = cmd.readDrop(e.dataTransfer);
    cmd.dropFiles(ctx, files, handles);
  });

  // Closing with unsaved changes: in a browser the browser asks (its own words), unless General ▸ Confirm before
  // closing is off; in Repackshot's own desktop window the window asks the page and we ask in our interface.
  installCloseGuard(ctx, window, services.windowHost);
  installWindowHost(ctx);
  installTooltips();

  const painted = new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  return { ctx, painted };
}
