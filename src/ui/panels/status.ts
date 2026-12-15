// Status bar (UI.md §2.6): the Doctor (dot + count, opens its popover),
// parts, triangles, engine and device, samples and time; language and
// version on the right. Everything printed here comes from the state or
// from engine.status().

import { hasLightShaping } from '../../core/light-shaping';
import { doctorCheck } from '../../data/doctor';
import { effectPreset } from '../../data/effects';
import { warningCount, type DoctorResult } from '../../core/doctor';
import { ENGINE_CHECKS } from '../../core/doctor-engine';
import { activeCamera, isPanoramic } from '../../core/camera';
import { autoExposure } from '../../core/image-passes';
import { filterActive, filtersOf, opticsOf } from '../../core/optics';
import { allParts, triangleCount } from '../../core/scene';
import { fuzzOf, planFuzz } from '../../core/fuzz';
import type { ProjectState } from '../../core/store';
import { VERSION } from '../../core/version';
import * as cmd from '../commands';
import { confirmBox, openFloating } from '../components/widgets';
import { h } from '../dom';
import { cameraName, dyn } from '../names';
import { Scope, shallowEq, type Ctx } from '../reactive';
import { formatClock, formatNumber, getLang, isaLabel, lbl, t, type StringKey } from '../strings';
import { formatDuration } from './render-window';
import { partsMeterText } from '../sentence';
import { dismissRuntimeNote, fixRuntime } from '../ai-runtime-state';
import { installActive } from '../../core/updates';
import { cancelInstall, dismissUpdateNotice, downloadUpdate, installFaultText, installRequestFor, installText, installsOnAndroid, installUpdate, openReleaseNotes, restartNow, retryInstall, showConfirmation } from '../updates';

/** The sentence of a warning of the Doctor, in the current language (the state names the cameras it speaks of). */
/** M5b: a visible part wears a fabric with fuzz (the Fast view draws its sheen, not its fibres). A cheap look at the materials first. */
export function fuzzShown(state: ProjectState): boolean {
  if (!Object.values(state.materials).some((m) => fuzzOf(m.family, m.params))) return false;
  return planFuzz(state, null).parts.length > 0;
}

export function doctorSentence(r: DoctorResult, state: ProjectState): string {
  const d = r.detail;
  switch (r.key) {
    case 'scale':
      if (d.factor === 1000) return t('doctor.scale.metres', { actual: formatNumber(Number(d.actual), getLang(), 4) });
      if (d.factor === 0.001) return t('doctor.scale.micro', { actual: formatNumber(Number(d.actual), getLang(), 4) });
      return t(d.reason === 'preset' ? 'doctor.scale.preset' : 'doctor.scale.declared', { actual: Number(d.actual), expected: Number(d.expected) });
    case 'transform':
      return t('doctor.transform', { count: Number(d.count) });
    case 'origin':
      return t('doctor.origin', { gap: Number(d.floorGap) });
    case 'shading':
      return t('doctor.shading', { name: String(d.name) });
    case 'bevel':
      return t('doctor.bevel', { count: Number(d.count) });
    case 'clip':
      return t('doctor.clip', { clipStart: Number(d.clipStart) });
    case 'lights':
      return t('doctor.lights', { count: Number(d.count) });
    case 'aspect':
      return t('doctor.aspect', { count: Number(d.count), camera: cameraName(state, state.camera.cameras[String(d.camera)]), aspect: String(d.aspect), output: String(d.output) });
    case 'physics':
      return t('doctor.physics', { count: Number(d.count), name: String(d.name) });
    // K1: the interior Doctor.
    case 'interiorScale': {
      const actual = formatNumber(Number(d.actual), getLang(), 4);
      if (d.hint === 1000) return t('doctor.scale.metres', { actual });
      if (d.hint === 0.001) return t('doctor.scale.micro', { actual });
      const factor = formatNumber(Number(d.factor), getLang(), 4);
      return d.reason === 'small' ? t('doctor.interior.scaleSmall', { actual, min: Number(d.min), factor }) : t('doctor.interior.scaleLarge', { actual, max: Number(d.max), factor });
    }
    case 'interiorOpening':
      return t('doctor.interior.opening');
    case 'interiorGlass':
      return t('doctor.interior.glass', { count: Number(d.count), name: String(d.name) });
    case 'interiorLens':
      return t('doctor.interior.lens', { count: Number(d.count), camera: cameraName(state, state.camera.cameras[String(d.camera)]), focal: formatNumber(Number(d.focal), getLang(), 1), wide: Number(d.wide), fixed: Number(d.fixed) });
    case 'interiorEye': {
      const metres = (mm: number) => `${formatNumber(mm / 1000, getLang(), 2)} m`;
      return t('doctor.interior.eye', { count: Number(d.count), camera: cameraName(state, state.camera.cameras[String(d.camera)]), height: metres(Number(d.height)), min: metres(Number(d.min)), max: metres(Number(d.max)), fixed: metres(Number(d.fixed)) });
    }
    case 'interiorClip':
      return t('doctor.interior.clip', { count: Number(d.count), camera: cameraName(state, state.camera.cameras[String(d.camera)]), clip: formatNumber(Number(d.clip), getLang(), 2), wall: formatNumber(Number(d.wall), getLang(), 0), fixed: formatNumber(Number(d.fixed), getLang(), 2) });
    case 'interiorNormals':
      return t('doctor.interior.normals', { count: Number(d.count), name: String(d.name) });
    case 'particles': {
      const preset = effectPreset(String(d.preset));
      const name = String(d.name ?? '') || (preset ? lbl(preset.label) : '');
      return t('doctor.particles', { name, requested: formatNumber(Number(d.requested), getLang(), 0), cap: formatNumber(Number(d.cap), getLang(), 0) });
    }
    // D1: the checks that read the engine.
    case 'engine':
      switch (d.reason) {
        case 'noWasm':
          return t('doctor.engine.noWasm');
        case 'noWorkers':
          return t('doctor.engine.noWorkers');
        case 'outdated':
          return t('doctor.engine.outdated');
        case 'failed':
          return t('doctor.engine.failed');
        default:
          return d.setting ? t('doctor.engine.oneWorkerSetting', { auto: Number(d.auto) }) : d.cores ? t('doctor.engine.oneWorkerCores', { cores: Number(d.cores) }) : t('doctor.engine.oneWorker');
      }
    case 'simd':
      return t(`doctor.simd.${String(d.reason)}` as StringKey);
    case 'denoise':
      return t(`doctor.denoise.${String(d.reason)}` as StringKey);
    case 'color':
      return t('doctor.color', { percent: formatNumber(Number(d.percent), getLang(), 1) });
    case 'caustics':
      return t(d.reason === 'more' ? 'doctor.caustics.more' : 'doctor.caustics', { pixels: formatNumber(Number(d.pixels), getLang(), 0), samples: formatNumber(Number(d.samples), getLang(), 0), clamp: formatNumber(Number(d.clamp), getLang(), 1), to: formatNumber(Number(d.to), getLang(), 0) });
    case 'output':
      // N1: it warns only of a video this system cannot encode.
      return t('doctor.output.codec', { video: d.video === 'WEBM' ? 'WebM VP9' : 'MP4 H.264' });
    case 'budget':
      return t(d.reason === 'few' ? 'doctor.budget.few' : 'doctor.budget.cut', {
        wanted: formatNumber(Number(d.wanted), getLang(), 0),
        reach: formatNumber(Number(d.reach), getLang(), 0),
        budget: formatDuration(Number(d.budget)),
        need: formatDuration(Number(d.need)),
      });
    default:
      return '';
  }
}

/** Why a check of the Doctor cannot be told now (D1): the engine is loading, not running, not in Full mode, still measuring… */
export function doctorUnavailable(r: DoctorResult): string {
  const reason = r.detail.reason;
  return typeof reason === 'string' ? t(`doctor.unavailable.${reason}` as StringKey) : t('doctor.unavailable');
}

/**
 * What a row of the Doctor offers: a *Fix* when the project can be changed; for what it cannot but a Settings row holds
 * back (`detail.setting`, D1), the button that opens that row (the Doctor does not change application settings, which are
 * not undoable); *Not fixable here* for an engine check with nothing to change in the project (D1) and *Fix coming soon*
 * for a scene check that has no fix yet; *OK* for a healthy one; nothing for what cannot be told.
 */
export function doctorRowAction(r: DoctorResult): { kind: 'fix' } | { kind: 'settings'; setting: string } | { kind: 'noFix' } | { kind: 'soon' } | { kind: 'ok' } | null {
  if (r.status === 'OK') return { kind: 'ok' };
  if (r.status !== 'WARN') return null;
  if (r.fixable) return { kind: 'fix' };
  if (typeof r.detail.setting === 'string') return { kind: 'settings', setting: r.detail.setting };
  return { kind: ENGINE_CHECKS.has(r.key) ? 'noFix' : 'soon' };
}

function doctorPopover(ctx: Ctx, scope: Scope): HTMLElement {
  const el = h('div', { class: 'doctor', role: 'dialog', 'aria-label': t('doctor.title') });
  scope.watch(
    (s) => s.doctor.results,
    (results) => {
      const fixable = results.some((r) => r.status === 'WARN' && r.fixable);
      const rows = results.map((r) => {
        const check = doctorCheck(r.key)!;
        const warn = r.status === 'WARN';
        const text = warn ? doctorSentence(r, ctx.store.get()) : r.status === 'UNAVAILABLE' ? doctorUnavailable(r) : lbl(check.checks);
        let action: HTMLElement | null = null;
        const what = doctorRowAction(r);
        if (what?.kind === 'fix') action = h('button', { type: 'button', class: 'btn', 'data-tip': lbl(check.fix), onclick: () => cmd.doctorFix(ctx, r.key) }, t('doctor.fix'));
        else if (what?.kind === 'settings') {
          const setting = what.setting;
          action = h('button', { type: 'button', class: 'btn', 'data-tip': t('doctor.openSettingsTip'), onclick: () => { ctx.ui.set({ doctorOpen: false }); cmd.openSettings(ctx, setting); } }, t('doctor.openSettings'));
        } else if (what) action = h('span', { class: 'aux' }, t(what.kind === 'noFix' ? 'doctor.noFix' : what.kind === 'soon' ? 'doctor.fixSoon' : 'doctor.ok'));
        return h(
          'div',
          { class: `doctor-row${warn ? ' is-warn' : ''}` },
          h('span', { class: `status-dot${warn ? ' is-filled' : ''}`, style: r.status === 'UNAVAILABLE' ? 'opacity:0.4' : '' }),
          h('div', null, h('div', { class: 'doctor-title' }, lbl(check.label)), h('div', { class: 'note' }, text)),
          action,
        );
      });
      el.replaceChildren(
        h('div', { class: 'row', style: 'justify-content:space-between;padding:2px 4px 6px' }, h('strong', null, t('doctor.title')), h('button', { type: 'button', class: 'btn btn-primary', disabled: !fixable, onclick: () => cmd.doctorFixAll(ctx) }, t('doctor.fixAll'))),
        ...rows,
      );
    },
  );
  return el;
}

/**
 * A newer version was found at startup: one quiet line (the asking itself happens in the startup window,
 * panels/update-prompt.ts). On the desktop *Install and restart* does it from inside the application and
 * the line then follows the install (Downloading… 45 %, Verifying…, Installing…, or why it failed with
 * Try again); elsewhere *Download* opens the package for this computer (or the release page). *Release
 * notes* opens the page, *Later* hides the line until the next start.
 */
function updateNotice(ctx: Ctx, scope: Scope): HTMLElement {
  const el = h('span', { class: 'update-notice', role: 'status', 'aria-live': 'polite' });
  // The question about unsaved changes opens above the button that was pressed, in its place (UI.md §4.3).
  const askFrom = (button: HTMLElement) => (spec: Parameters<typeof confirmBox>[0]) => {
    let close = () => undefined as void;
    close = openFloating(button, confirmBox(spec, () => close()), { above: true });
  };
  scope.watch(
    (_s, u) => [u.updates.notice, u.updates.install, u.desktop] as const,
    ([release, install]) => {
      el.hidden = !release;
      el.dataset.version = release?.version ?? '';
      el.dataset.install = install.status.state;
      if (!release) {
        el.replaceChildren();
        return;
      }
      const status = install.status;
      const notes = h('button', { type: 'button', class: 'btn-link update-notes', onclick: () => openReleaseNotes(ctx, release) }, t('up.notes'));
      if (installActive(status)) {
        const ready = status.state === 'INSTALLING' && status.ready;
        const parts: HTMLElement[] = [h('span', { class: 'update-text update-progress' }, ready && install.deferred ? t('up.restartWaiting') : installText(status, installsOnAndroid(ctx)))];
        if (ready && install.deferred) parts.push(h('button', { type: 'button', class: 'btn-link update-restart', onclick: () => restartNow(ctx) }, t('up.restartNow')));
        else if (status.awaiting && installsOnAndroid(ctx)) parts.push(h('button', { type: 'button', class: 'btn-link update-confirm', onclick: () => void showConfirmation(ctx, release) }, t('up.showConfirm')));
        if (!(ready && install.deferred) && (status.state !== 'INSTALLING' || installsOnAndroid(ctx))) parts.push(h('button', { type: 'button', class: 'btn-link update-cancel', onclick: () => void cancelInstall(ctx) }, t('common.cancel')));
        el.replaceChildren(...parts, h('span', { class: 'sep' }));
        return;
      }
      if (status.state === 'FAILED') {
        const retry = status.error !== 'not-updatable';
        el.replaceChildren(
          h('span', { class: 'update-text is-fault', 'data-tip': status.message ?? undefined }, t('up.failedInstall', { reason: installFaultText(status.error) })),
          retry
            ? h('button', { type: 'button', class: 'btn-link update-retry', onclick: (e: Event) => retryInstall(ctx, release, askFrom(e.currentTarget as HTMLElement)) }, t('up.retry'))
            : h('button', { type: 'button', class: 'btn-link update-download', onclick: () => downloadUpdate(ctx, release) }, t('up.download')),
          notes,
          h('button', { type: 'button', class: 'btn-link update-later', onclick: () => dismissUpdateNotice(ctx) }, t('up.later')),
          h('span', { class: 'sep' }),
        );
        return;
      }
      const installable = installRequestFor(ctx, release) !== null;
      el.replaceChildren(
        h('span', { class: 'update-text' }, t('up.available', { version: release.version })),
        installable
          ? h('button', { type: 'button', class: 'btn-link update-install', onclick: (e: Event) => installUpdate(ctx, release, askFrom(e.currentTarget as HTMLElement)) }, t('up.install'))
          : h('button', { type: 'button', class: 'btn-link update-download', onclick: () => downloadUpdate(ctx, release) }, t('up.download')),
        notes,
        h('button', { type: 'button', class: 'btn-link update-later', onclick: () => dismissUpdateNotice(ctx) }, t('up.later')),
        h('span', { class: 'sep' }),
      );
    },
    shallowEq,
  );
  return el;
}

/**
 * The inference runtime is missing (or does not start) while a model is installed: one quiet line at the start of the
 * session (phase U10), never a window. *Install* downloads the build (or opens Microsoft's page for Visual C++), the
 * words open Settings ▸ AI post-processing, *Later* hides it until the next start.
 */
function runtimeNote(ctx: Ctx, scope: Scope): HTMLElement {
  const el = h('span', { class: 'update-notice runtime-note', role: 'status', 'aria-live': 'polite', 'data-runtime-note': '' });
  scope.watch(
    (_s, u) => u.runtimeNote.warning,
    (w) => {
      el.hidden = !w;
      el.dataset.kind = w?.kind ?? '';
      if (!w) {
        el.replaceChildren();
        return;
      }
      const kind = w.kind === 'MISSING' || w.kind === 'PAUSED' || w.kind === 'VC_RUNTIME' || w.kind === 'BROKEN' ? w.kind : 'MISSING';
      const fix = w.kind === 'MISSING' || w.kind === 'PAUSED' || w.kind === 'VC_RUNTIME';
      const parts: HTMLElement[] = [h('button', { type: 'button', class: 'btn-link update-text', 'data-tip': t('rt.note.settings'), onclick: () => cmd.openSettings(ctx, 'ai.runtime') }, t(`rt.note.${kind}`))];
      if (fix) {
        parts.push(
          h(
            'button',
            {
              type: 'button',
              class: 'btn-link update-download',
              'data-tip': w.kind === 'VC_RUNTIME' ? t('rt.note.vcTip') : undefined,
              onclick: () => {
                dismissRuntimeNote(ctx);
                void fixRuntime(ctx, w);
              },
            },
            t(w.kind === 'PAUSED' ? 'rt.note.resume' : 'rt.note.install'),
          ),
        );
      }
      parts.push(h('button', { type: 'button', class: 'btn-link update-later', onclick: () => dismissRuntimeNote(ctx) }, t('up.later')));
      el.replaceChildren(...parts, h('span', { class: 'sep' }));
    },
  );
  return el;
}

export function statusBar(ctx: Ctx, scope: Scope): HTMLElement {
  const { store, ui, services } = ctx;
  const dot = h('span', { class: 'status-dot' });
  const label = h('span');
  const doctorBtn = h('button', { type: 'button', class: 'doctor-btn', 'aria-haspopup': 'dialog' }, dot, label);
  let popScope: Scope | null = null;
  const openDoctor = () => {
    popScope?.dispose();
    popScope = scope.child();
    const sc = popScope;
    openFloating(doctorBtn, doctorPopover(ctx, sc), {
      above: true,
      onClose: () => {
        sc.dispose();
        if (ui.get().doctorOpen) ui.set({ doctorOpen: false });
      },
    });
  };
  doctorBtn.addEventListener('click', () => ui.set({ doctorOpen: !ui.get().doctorOpen }));
  scope.watch((_s, u) => u.doctorOpen, (open) => {
    if (open) openDoctor();
    else popScope?.dispose();
  });
  scope.watch(
    (s) => s.doctor.results,
    (results) => {
      const n = warningCount(results);
      dot.classList.toggle('is-filled', n > 0);
      label.className = n > 0 ? 'warn-text' : '';
      label.textContent = n === 0 ? t('status.allGood') : n === 1 ? t('status.warning') : t('status.warnings', { n });
    },
  );
  const counts = h('span', { class: 'tabular' });
  scope.watch(
    (s) => s.scene.nodes,
    () => {
      const s = store.get();
      const n = allParts(s).length;
      counts.textContent = `${n === 1 ? t('status.part') : t('status.parts', { n })} · ${t('status.triangles', { n: formatNumber(triangleCount(s), getLang(), 0) })}`;
    },
  );
  const engine = h('span');
  const samples = h('span', { class: 'tabular' });
  // S4a: what the preview draws of the ambient effects, as the engine evaluated them (hidden without effects).
  const particlesSep = h('span', { class: 'sep', style: 'display:none' });
  const particles = h('span', { class: 'tabular', 'data-meter': 'particles', style: 'display:none' });
  const exposureSep = h('span', { class: 'sep', style: 'display:none' });
  const exposure = h('span', { class: 'tabular', 'data-meter': 'exposure', style: 'display:none' });
  const port = services.viewport;
  if (port) {
    let last = 0;
    let trailing = 0;
    const update = () => {
      const now = performance.now();
      if (now - last < 500) {
        if (!trailing) trailing = window.setTimeout(() => ((trailing = 0), (last = 0), update()), 500 - (now - last));
        return;
      }
      last = now;
      const st = port.status();
      // The Fast viewport's filters are an approximation (rule 10: it says so).
      const cam = activeCamera(store.get());
      const filtersApprox = port.kind !== 'pathtracer' && filtersOf(opticsOf(cam)).some(filterActive) ? ` · ${t('status.filtersApprox')}` : '';
      // O2: and so is its picture of a traced lens (distortion and falloff from the engine's tables).
      const lensApprox = port.kind !== 'pathtracer' && !!opticsOf(cam).traced && cam.projection !== 'ORTHOGRAPHIC' ? ` · ${t('status.lensApprox')}` : '';
      // K3: and so is its panorama (six cube faces).
      const panoApprox = port.kind !== 'pathtracer' && isPanoramic(cam.projection) ? ` · ${t('status.panorama')}` : '';
      // S3b: and so is its front glass, drawn from the engine's drops and motes (the numbers are the engine's).
      const g = port.kind !== 'pathtracer' ? st.glass : undefined;
      const glassApprox = !g ? '' : ` · ${g.noEngine ? t('status.glassNoEngine') : t('status.glassApprox', { drops: formatNumber(g.drops, getLang(), 0), motes: formatNumber(g.motes, getLang(), 0) })}`;
      // S3c: and the recorded rain, dust and snow on the parts (the simulation's numbers). S3d: what is there of it.
      const wp = port.kind !== 'pathtracer' ? st.parts : undefined;
      const partsApprox = wp ? ` · ${partsMeterText(wp, getLang())}` : '';
      // S5: and the volumes: haze and fog as a plain fog, no light shafts.
      const volumesApprox = port.kind !== 'pathtracer' && st.volumes ? ` · ${t('status.volumesApprox')}` : '';
      // S6: and the baked smoke, drawn as soft points.
      const smokeApprox = port.kind !== 'pathtracer' && st.smoke ? ` · ${t('status.smokeApprox')}` : '';
      // S8: and the strands, drawn as lines.
      const strandsApprox = port.kind !== 'pathtracer' && st.strands ? ` · ${t('status.strandsApprox')}` : '';
      // L11: and the shape of a light: a spot's gobo is a projected map, a panel's profile and gobo and a spot's hot centre are not drawn.
      const shapesApprox = port.kind !== 'pathtracer' && store.get().studio.lights.some((l) => l.enabled && hasLightShaping(l)) ? ` · ${t('status.shapesApprox')}` : '';
      // M5b: and the fuzz of a fabric, which the Fast view shows as its sheen alone.
      const fuzzApprox = port.kind !== 'pathtracer' && fuzzShown(store.get()) ? ` · ${t('status.fuzzApprox')}` : '';
      const approx = filtersApprox + lensApprox + panoApprox + glassApprox + partsApprox + volumesApprox + smokeApprox + strandsApprox + fuzzApprox + shapesApprox;
      engine.textContent =
        port.kind !== 'pathtracer'
          ? t('status.engineFast', { device: st.device }) + approx
          : st.gpu
            ? t('status.engineGpu', { name: st.gpu.name })
            : st.native
            ? t('status.engineNative', { threads: st.threads ?? 0, isa: isaLabel(st.isa) })
            : t('status.engineFull', { workers: st.workers ?? 0, isa: st.simd ? t('status.isaSimd') : t('status.isaScalar') });
      const n = st.samples === 1 ? t('viewport.sample') : t('viewport.samples', { n: formatNumber(st.samples, getLang(), 0) });
      // The path tracer reports the time it has been converging; the preview, the time of its last frame.
      samples.textContent = port.kind === 'pathtracer' ? `${n} · ${formatClock(st.seconds)}` : `${n} · ${formatNumber(st.seconds * 1000, getLang(), 1)} ms`;
      // K3: the automatic exposure's reading, as the engine's image metered it (rule 10).
      const auto = autoExposure(store.get().image);
      exposureSep.style.display = exposure.style.display = auto ? '' : 'none';
      if (auto) exposure.textContent = typeof st.meteredEv === 'number' ? t('status.autoExposure', { ev: `${st.meteredEv >= 0 ? '+' : ''}${formatNumber(st.meteredEv, getLang(), 2)}` }) : t('status.autoExposureNone');
      const p = port.kind === 'preview' ? st.particles : undefined;
      particles.style.display = particlesSep.style.display = p ? '' : 'none';
      if (p) particles.textContent = p.boxesOnly ? t('status.particlesBoxes') : t('status.particles', { shown: formatNumber(p.shown, getLang(), 0), total: formatNumber(p.total, getLang(), 0) });
    };
    scope.onDispose(port.onFrame(update));
    scope.onDispose(() => window.clearTimeout(trailing));
    update();
  } else engine.textContent = t('status.noEngine');
  const langBtn = h('button', { type: 'button', class: 'doctor-btn', onclick: () => cmd.setLanguage(ctx, store.get().meta.lang === 'en' ? 'es' : 'en'), 'data-tip': t('menu.language') }, t(dyn(`lang.${store.get().meta.lang}`)));
  return h(
    'footer',
    { class: 'status' },
    doctorBtn,
    h('span', { class: 'sep' }),
    counts,
    h('span', { class: 'sep' }),
    engine,
    h('span', { class: 'sep' }),
    samples,
    exposureSep,
    exposure,
    particlesSep,
    particles,
    h('div', { class: 'status-right' }, runtimeNote(ctx, scope), updateNotice(ctx, scope), langBtn, h('span', { class: 'tabular' }, `v${VERSION}`)),
  );
}
