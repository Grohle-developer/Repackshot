// The workspaces (UI.md §2.1 and §2.5, phase WS1): the tabs of the top bar and the dock each one fills.
// Render is the scene as it is lit and framed, with nothing under the viewport. Animation and Physics keep the
// viewport and the side panels and put their tools in a dock under them (Animation's is as tall as the person drags
// it). Queue takes the whole window under the top bar: its jobs and the results history need the room, not the scene.
// The Physics tab shows the bodies still awake while a simulation runs; the Queue tab the jobs waiting and, while one
// renders, a thin progress bar on its bottom edge, its name and the time left in the tooltip.

import { cssZoom, h, icon } from '../dom';
import { dyn } from '../names';
import { dynamic, type Ctx, type Scope } from '../reactive';
import { jobFileNames } from '../render-queue';
import { formatClock, t } from '../strings';
import { DOCK_MAX, DOCK_MIN, WORKSPACES, type Workspace } from '../ui-state';
import { animationDrawer } from './animation';
import { physicsDrawer } from './physics';
import { queueDrawer } from './queue';
import { videoWorkspace } from './video';

const ICONS: Record<Workspace, Parameters<typeof icon>[0]> = { render: 'sphere', animation: 'film', physics: 'drop', video: 'scissors', queue: 'queue' };

/** The name of a result without its extension. */
export function baseName(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/** The tabs of the top bar: one workspace at a time, ← → between them. */
export function workspaceTabs(ctx: Ctx, scope: Scope): HTMLElement {
  const { store, ui } = ctx;
  const tabs = new Map<Workspace, HTMLButtonElement>();
  for (const id of WORKSPACES) {
    const tab = h(
      'button',
      { type: 'button', class: 'ws-tab', role: 'tab', 'aria-selected': 'false', tabindex: -1, 'data-workspace': id, 'data-tip': t(dyn(`workspace.${id}.tip`)), onclick: () => ui.set({ workspace: id }) },
      icon(ICONS[id], 14),
      h('span', { class: 'ws-label' }, t(dyn(`workspace.${id}`))),
    ) as HTMLButtonElement;
    tabs.set(id, tab);
  }
  const list = h('div', { class: 'ws-tabs', role: 'tablist', 'aria-label': t('workspace.label'), 'data-guide': 'workspaces' }, ...tabs.values());
  list.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? WORKSPACES.length - 1 : step ? (WORKSPACES.indexOf(ui.get().workspace) + step + WORKSPACES.length) % WORKSPACES.length : -1;
    if (to < 0) return;
    e.preventDefault();
    e.stopPropagation();
    ui.set({ workspace: WORKSPACES[to] });
    tabs.get(WORKSPACES[to])?.focus();
  });
  scope.watch(
    (_s, u) => u.workspace,
    (w) => {
      for (const [id, tab] of tabs) {
        tab.setAttribute('aria-selected', String(id === w));
        tab.tabIndex = id === w ? 0 : -1;
      }
    },
  );

  // Physics: the bodies still awake, as the simulator counts them, while a run is on.
  const physTab = tabs.get('physics')!;
  const physBadge = h('span', { class: 'badge tabular', 'aria-hidden': 'true', style: 'display:none' });
  physTab.append(physBadge);
  scope.watch(
    (_s, u) => u.physics,
    (p) => {
      const on = p.state === 'RUNNING' || p.state === 'PAUSED';
      physBadge.textContent = on ? String(p.awake) : '';
      physBadge.style.display = on ? '' : 'none';
      physTab.classList.toggle('is-running', on);
    },
  );

  // Queue: the jobs waiting, and the progress of the one that renders.
  const queueTab = tabs.get('queue')!;
  const badge = h('span', { class: 'badge tabular', 'aria-hidden': 'true' });
  const edge = h('span', { class: 'progress-edge', style: 'width:0' });
  queueTab.append(badge, edge);
  scope.watch(
    (s) => [s.render.queue, s.render.running] as const,
    ([queue, running]) => {
      const waiting = queue.filter((j) => j.status === 'QUEUED' || j.status === 'RUNNING').length;
      badge.textContent = waiting > 0 ? String(waiting) : '';
      badge.style.display = waiting > 0 ? '' : 'none';
      const job = running?.jobId ? queue.find((j) => j.id === running.jobId) : undefined;
      edge.style.width = running ? `${Math.round(Math.min(1, running.progress) * 100)}%` : '0';
      queueTab.classList.toggle('is-running', running !== null);
      let tip = waiting === 0 ? t('render.queueEmptyTip') : t('render.queueTip', { n: waiting });
      if (running && job) {
        const name = baseName(jobFileNames(store.get(), job)[0] ?? '');
        const elapsed = job.startedAt ? (Date.now() - job.startedAt) / 1000 : running.seconds;
        const p = running.progress;
        const left = p > 0.02 ? (elapsed * (1 - p)) / p : null;
        tip = left === null ? t('render.queueRunningTip', { name }) : t('render.queueLeftTip', { name, left: formatClock(left) });
      }
      queueTab.setAttribute('data-tip', tip);
      queueTab.setAttribute('aria-label', `${t('workspace.queue')}: ${tip}`);
    },
    (a, b) => a[0] === b[0] && a[1] === b[1],
  );
  return list;
}

/** The top edge of the Animation dock: dragged, it gives the timeline more or less of the window. */
function dockResizer(ctx: Ctx): HTMLElement {
  const el = h('div', { class: 'dock-resizer', role: 'separator', 'aria-orientation': 'horizontal', 'aria-label': t('workspace.dockResize'), tabindex: 0 });
  const clamp = (v: number) => Math.round(Math.min(DOCK_MAX, Math.max(DOCK_MIN, v)));
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    const y0 = e.clientY;
    const start = ctx.ui.get().dockHeight;
    // The height is in the dock's own pixels; the pointer moves in screen pixels (Interface size zooms them).
    const zoom = cssZoom(el);
    el.classList.add('is-dragging');
    const move = (ev: PointerEvent) => ctx.ui.set({ dockHeight: clamp(start + (y0 - ev.clientY) / zoom) });
    const up = () => {
      el.classList.remove('is-dragging');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  });
  el.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowUp' ? 24 : e.key === 'ArrowDown' ? -24 : 0;
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    ctx.ui.set({ dockHeight: clamp(ctx.ui.get().dockHeight + d) });
  });
  return el;
}

/** What the workspace on screen puts under (or, for Queue, in place of) the viewport; nothing in Render. */
export function workspaceDock(ctx: Ctx, scope: Scope): HTMLElement {
  const body = dynamic(
    scope,
    (_s, u) => u.workspace,
    (sc, w) => (w === 'animation' ? animationDrawer(ctx, sc) : w === 'physics' ? physicsDrawer(ctx, sc) : w === 'video' ? videoWorkspace(ctx, sc) : w === 'queue' ? queueDrawer(ctx, sc) : null),
    undefined,
    'div',
    'dock-body',
  );
  const resizer = dockResizer(ctx);
  const dock = h('section', { class: 'dock', role: 'tabpanel' }, resizer, body);
  scope.watch(
    (_s, u) => [u.workspace, u.dockHeight] as const,
    ([w, hgt]) => {
      dock.dataset.workspace = w;
      dock.setAttribute('aria-label', t(dyn(`workspace.${w}`)));
      dock.style.setProperty('--dock-h', `${hgt}px`);
      resizer.style.display = w === 'animation' ? '' : 'none';
    },
    (a, b) => a[0] === b[0] && a[1] === b[1],
  );
  return dock;
}
