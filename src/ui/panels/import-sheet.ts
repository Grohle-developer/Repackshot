// The import sheet (UI.md §2.3, SPEC §5): when a file is dropped or chosen the
// inspector shows this in line (nothing modal) instead of importing at once.
// It is titled with the file name and format, starts with the values the
// reader detected, and imports with Enter or the primary button; Esc and
// Cancel forget the file. The options live in the interface state
// (`importSheet.options`) so a language switch does not lose them; the model
// only changes when Import is pressed (commands.confirmImport).
//
// STEP and IGES (phase I2) open the sheet at once: a status line says where
// the read is (the reader downloading, reading, building parts, or why it
// failed) and the tessellation quality is live: changing it reads the file
// again, and the sheet is rebuilt with the new counts when it arrives.

import { ANGLE_DEG_RANGE, CHORD_PERCENT_RANGE, describePayload, IMPORT_UNITS, tessellationOf, textureSummary, type ImportMessage, type ImportOptions } from '../../core/import-options';
import { getMesh } from '../../core/meshes';
import { costText, estimateCost, tessellationBasis, type TessellationBasis } from '../../core/tessellation-estimate';
import * as cmd from '../commands';
import { field, numberField, segmented, toggle } from '../components/controls';
import { section } from '../components/section';
import { h, isTyping } from '../dom';
import { dyn } from '../names';
import type { Ctx, Scope } from '../reactive';
import { formatNumber, getLang, t } from '../strings';
import type { CadReadState } from '../ui-state';

/** The status line of a CAD read, in the interface language (numbers from the bytes the worker counted). */
export function cadStatusText(name: string, cad: CadReadState): string {
  const mb = (bytes: number) => formatNumber(bytes / 1e6, getLang(), 1);
  let text: string;
  switch (cad.stage) {
    case 'download':
      text = cad.total ? t('import.cad.download', { loaded: mb(cad.loaded ?? 0), total: mb(cad.total) }) : t('import.cad.downloadSize', { loaded: mb(cad.loaded ?? 0) });
      break;
    case 'start':
      text = t('import.cad.start');
      break;
    case 'read':
      text = t('import.cad.read', { name });
      break;
    case 'convert':
      text = t('import.cad.convert');
      break;
    case 'error':
      return t('import.cad.failed', { name, reason: cad.error ?? '' });
    default:
      return '';
  }
  return cad.confirm ? `${text} · ${t('import.cad.whenRead')}` : text;
}

/** A field whose control has the whole row: the label above it (long button labels). */
const wide = (label: string, ...controls: Node[]): HTMLElement => {
  const el = field(label, ...controls);
  el.classList.add('wide');
  return el;
};

/** A hint under a control, lined up with the controls. */
const aux = (text: string): HTMLElement => h('div', { class: 'note import-aux' }, text);

/** Pressing Enter anywhere imports, Esc cancels, unless a text field or another overlay owns the key. */
function installKeys(ctx: Ctx, scope: Scope): void {
  const onKey = (e: KeyboardEvent): void => {
    if (e.defaultPrevented || e.isComposing) return;
    const u = ctx.ui.get();
    if (!u.importSheet || u.paletteOpen || u.menuOpen || u.shortcutsOpen || u.pickMode || u.renderWindow || u.resultView || u.liveView) return;
    if (e.key === 'Escape' && !isTyping(e)) {
      e.preventDefault();
      e.stopPropagation();
      cmd.cancelImport(ctx);
    } else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !isTyping(e)) {
      e.preventDefault();
      e.stopPropagation();
      cmd.confirmImport(ctx);
    }
  };
  // Capture phase: the sheet is modal for the keyboard, so Esc does not also deselect and Enter does not press the focused button.
  document.addEventListener('keydown', onKey, true);
  scope.onDispose(() => document.removeEventListener('keydown', onKey, true));
}

/** The notes the Textures section says in its own words. */
const TEXTURE_NOTES = new Set<ImportMessage['code']>(['texturesKept', 'textureDropped', 'textureUnused']);

/**
 * The Textures section of the sheet (M2a): how many images come with the materials and their size, and each one
 * that does not with why (too large, not a PNG or JPEG, not among the chosen files, the project's 64 MB), with the
 * project's budget applied as Import would apply it; with the Default material, nothing.
 */
function texturesBlock(ctx: Ctx, scope: Scope): HTMLElement {
  const el = h('div', { class: 'stack', 'data-import-textures': '' });
  scope.watch(
    (_s, u) => [u.importSheet?.payload, u.importSheet?.options.materials] as const,
    ([payload, policy]) => {
      if (!payload) return;
      const textures = cmd.projectTextures(ctx, payload.textures ?? []);
      const sum = textureSummary(textures);
      const mb = (bytes: number) => formatNumber(Math.max(0.1, Math.round(bytes / 1e5) / 10), getLang(), 1);
      const rows: HTMLElement[] = [];
      if (policy === 'default' && textures.length > 0) rows.push(h('div', { class: 'note' }, t('import.textures.default')));
      else if (textures.length === 0) rows.push(h('div', { class: 'note' }, t('import.textures.none')));
      else {
        rows.push(h('div', { class: 'note tabular', 'data-import-textures-kept': String(sum.kept) }, t('import.textures.kept', { count: formatNumber(sum.kept, getLang(), 0), size: mb(sum.bytes) })));
        for (const d of sum.dropped) rows.push(h('div', { class: 'note import-note', 'data-import-texture-dropped': d.dropped ?? '' }, t('import.textures.dropped', { image: d.name, reason: t(dyn(`texture.drop.${d.dropped}`)) })));
        for (const u of sum.unused) rows.push(h('div', { class: 'note import-note' }, t('import.textures.unused', { image: u.name, kind: t(dyn(`texture.unused.${u.unused}`)) })));
      }
      rows.push(aux(t('import.textures.limits')));
      el.replaceChildren(...rows);
    },
    (a, b) => a[0] === b[0] && a[1] === b[1],
  );
  return el;
}

/**
 * Missing files: what the model names (its material library, its images) and did not come with it, with the ways to
 * find them (choose the files, or a folder to search; the folder only on the desktop, whose dialogs can list one) and
 * to go on without them. Empty when nothing is missing, after Ignore, and for CAD files.
 */
function missingBlock(ctx: Ctx, scope: Scope): HTMLElement {
  const el = h('div', { class: 'stack import-missing', 'data-import-missing': '' });
  scope.watch(
    (_s, u) => [u.importSheet?.payload, u.importSheet?.missingIgnored] as const,
    () => {
      const sheet = ctx.ui.get().importSheet;
      const names = sheet && cmd.canLocateMissing(ctx) && !sheet.missingIgnored ? cmd.missingFiles(sheet) : [];
      if (names.length === 0) {
        el.replaceChildren();
        el.hidden = true;
        return;
      }
      el.hidden = false;
      const buttons = h(
        'div',
        { class: 'import-missing-actions' },
        h('button', { type: 'button', class: 'btn', 'data-missing': 'files', onclick: () => void cmd.locateMissing(ctx, 'files') }, t('import.missing.files')),
        ctx.services.dialogs ? h('button', { type: 'button', class: 'btn', 'data-missing': 'folder', onclick: () => void cmd.locateMissing(ctx, 'folder') }, t('import.missing.folder')) : null,
        h('button', { type: 'button', class: 'btn', 'data-missing': 'ignore', onclick: () => cmd.ignoreMissing(ctx) }, t('import.missing.ignore')),
      );
      el.replaceChildren(
        h('div', { class: 'import-missing-title' }, t('import.missing.title', { n: formatNumber(names.length, getLang(), 0) })),
        h('ul', { class: 'import-missing-list' }, ...names.map((n) => h('li', { class: 'note tabular', 'data-missing-file': n }, n))),
        aux(t('import.missing.hint')),
        buttons,
      );
    },
    (a, b) => a[0] === b[0] && a[1] === b[1],
  );
  return el;
}

/** The line under the CAD quality: what the options would cost, from the model as read ("about", never a promise). */
export function costLine(basis: TessellationBasis | null, o: Pick<ImportOptions, 'chordPercent' | 'angleDeg'>): string {
  if (!basis) return t('import.cost.soon');
  return t('import.cost', { ...costText(estimateCost(basis, tessellationOf(o))) });
}

export function importSheet(ctx: Ctx, scope: Scope): HTMLElement {
  const sheet = ctx.ui.get().importSheet!;
  const { detected } = sheet.payload;
  const o = sheet.options;
  const set = (patch: Partial<ImportOptions>): void => cmd.setImportOptions(ctx, patch);
  const counts = describePayload(sheet.payload);
  const num = (n: number) => formatNumber(n, getLang(), 0);
  const cad = sheet.cad !== undefined;
  /** The file's CAD faces (STEP, IGES, the breps of a 3DM): what "By CAD face" separates. */
  const cadFaces = Object.values(sheet.payload.nodes).reduce((a, n) => a + (n.faceRanges?.length ?? 0), 0);
  const faces = cad || cadFaces > 0;
  /** The file has been read (always, except a CAD file the first time). */
  const read = !cad || (sheet.rev ?? 0) > 0;

  // Title, format and what is in the file; for CAD, where the read is.
  const queued = h('div', { class: 'note' });
  const status = h('div', { class: 'note import-status', role: 'status', 'aria-live': 'polite', 'data-import-status': '' });
  const head = h(
    'div',
    { class: 'import-head' },
    h('div', { class: 'import-title-row' }, h('div', { class: 'import-title', title: sheet.name }, sheet.name), h('span', { class: 'import-format' }, sheet.format)),
    read ? h('div', { class: 'note tabular', 'data-import-summary': '' }, t('import.sheet.summary', { parts: num(counts.parts), groups: num(counts.groups), triangles: num(counts.triangles), materials: num(counts.materials) })) : null,
    cad ? status : null,
    // What became of the textures has its own section below.
    // The libraries not found are listed under Missing files, with what to do about them.
    ...[...sheet.warnings, ...sheet.notes]
      .filter((m) => !TEXTURE_NOTES.has(m.code) && !(m.code === 'mtlIgnored' && cmd.canLocateMissing(ctx)))
      .map((m) => h('div', { class: 'note import-note' }, cmd.importMessageText(sheet.name, m))),
    queued,
    missingBlock(ctx, scope),
  );

  // Placement.
  const units = segmented(
    IMPORT_UNITS.map((u) => ({ value: u, label: t(dyn(`import.unit.${u}`)) })),
    o.units,
    (v) => set({ units: v }),
    { full: true, ariaLabel: t('import.units') },
  );
  const unitsAux = detected.units ? t('import.aux.fromFile') : sheet.cad && (sheet.rev ?? 0) === 0 ? t('import.aux.fromFileWhenRead') : detected.size > 0 && detected.size < 1 ? t('import.aux.guessed') : t('import.aux.undeclared');
  const upAxis = segmented(
    [
      { value: 'Y' as const, label: 'Y' },
      { value: 'Z' as const, label: 'Z' },
    ],
    o.upAxis,
    (v) => set({ upAxis: v }),
    { full: true, ariaLabel: t('import.upAxis') },
  );
  const center = toggle(o.center, (v) => set({ center: v }), t('import.center'));
  const rest = toggle(o.restOnFloor, (v) => set({ restOnFloor: v }), t('import.rest'));
  const frame = toggle(o.frameCamera, (v) => set({ frameCamera: v }), t('import.frame'));
  const mode = segmented(
    [
      { value: 'add' as const, label: t('import.scene.add') },
      { value: 'replace' as const, label: t('import.scene.replace') },
    ],
    o.mode,
    (v) => set({ mode: v }),
    { full: true, ariaLabel: t('import.scene') },
  );
  const placement = h(
    'div',
    { class: 'stack' },
    field(t('import.units'), units.el),
    aux(unitsAux),
    field(t('import.upAxis'), upAxis.el),
    aux(detected.upAxisDeclared ? t('import.aux.fromFile') : t('import.aux.byFormat')),
    field(t('import.center'), center.el),
    field(t('import.rest'), rest.el),
    field(t('import.frame'), frame.el),
    wide(t('import.scene'), mode.el),
  );

  // Parts and materials.
  const groupBy = segmented(
    [
      { value: 'object' as const, label: t('import.group.object') },
      { value: 'material' as const, label: t('import.group.material') },
      { value: 'layer' as const, label: t('import.group.layer'), disabled: !detected.hasLayers, title: detected.hasLayers ? undefined : t('import.aux.noLayers') },
    ],
    o.groupBy,
    (v) => set({ groupBy: v }),
    { full: true, ariaLabel: t('import.groupBy') },
  );
  const materials = segmented(
    [
      { value: 'keep' as const, label: t('import.materials.keep') },
      { value: 'default' as const, label: t('import.materials.default') },
    ],
    o.materials,
    (v) => set({ materials: v }),
    { full: true, ariaLabel: t('import.materials') },
  );
  // By CAD face needs the faces STEP and IGES keep; other formats have none.
  const separate = segmented(
    [
      { value: 'none' as const, label: t('import.separate.none') },
      { value: 'material' as const, label: t('import.separate.material') },
      { value: 'face' as const, label: t('import.separate.face'), disabled: !faces, title: faces ? undefined : t('import.aux.cadSoon') },
    ],
    o.separate,
    (v) => set({ separate: v }),
    { full: true, ariaLabel: t('import.separate') },
  );
  const content = h(
    'div',
    { class: 'stack' },
    field(t('import.groupBy'), groupBy.el),
    ...(detected.hasLayers ? [] : [aux(t('import.aux.noLayers'))]),
    wide(t('import.materials'), materials.el),
    wide(t('import.separate'), separate.el),
    aux(faces ? (read ? t('import.aux.cadFaces', { n: num(cadFaces) }) : t('import.aux.cadFacesSoon')) : `${t('import.separate.face')}: ${t('import.aux.cadSoon')}`),
  );

  // Mesh: the tessellation is live for STEP and IGES (presets and the two values behind them), off for the rest.
  const tessellation = segmented(
    [
      { value: 'LOW' as const, label: t('import.tessellation.low'), disabled: !cad },
      { value: 'MEDIUM' as const, label: t('import.tessellation.medium'), disabled: !cad },
      { value: 'HIGH' as const, label: t('import.tessellation.high'), disabled: !cad },
    ],
    o.tessellation === 'CUSTOM' ? null : o.tessellation,
    (v) => set({ tessellation: v }),
    { full: true, ariaLabel: t('import.tessellation') },
  );
  const chord = numberField({
    value: o.chordPercent,
    min: CHORD_PERCENT_RANGE[0],
    max: CHORD_PERCENT_RANGE[1],
    step: 0.01,
    digits: 3,
    unit: '%',
    ariaLabel: t('import.tessellation.chord'),
    onChange: (v) => set({ chordPercent: v }),
  });
  const angle = numberField({
    value: o.angleDeg,
    min: ANGLE_DEG_RANGE[0],
    max: ANGLE_DEG_RANGE[1],
    step: 1,
    digits: 0,
    unit: '°',
    ariaLabel: t('import.tessellation.angle'),
    onChange: (v) => set({ angleDeg: v }),
  });
  // The cost of the quality, estimated from the faces as read (phase Y7); live with the preset and the fields.
  const basis = cad && read ? tessellationBasis(sheet.payload, sheet.readAt ?? tessellationOf(o), getMesh) : null;
  const cost = h('div', { class: 'note import-aux import-cost', 'data-import-cost': '', title: t('import.cost.title') }, costLine(basis, o));
  const hidden = toggle(o.importHidden, (v) => set({ importHidden: v }), t('import.hidden'), detected.hiddenParts === 0);
  const flip = toggle(o.flipNormals, (v) => set({ flipNormals: v }), t('import.flip'));
  const mesh = h(
    'div',
    { class: 'stack' },
    field(t('import.tessellation'), tessellation.el),
    ...(cad
      ? [field(t('import.tessellation.chord'), chord.el), field(t('import.tessellation.angle'), angle.el), cost, aux(t('import.aux.tessellation'))]
      : [aux(t('import.aux.cadOnly'))]),
    field(t('import.hidden'), hidden.el),
    aux(detected.hiddenParts > 0 ? t('import.aux.hidden', { n: num(detected.hiddenParts) }) : t('import.aux.noHidden')),
    field(t('import.flip'), flip.el),
  );

  const actions = h(
    'div',
    { class: 'import-actions' },
    h('button', { type: 'button', class: 'btn btn-primary', 'data-import': 'confirm', onclick: () => cmd.confirmImport(ctx) }, t('import.confirm')),
    h('button', { type: 'button', class: 'btn', 'data-import': 'cancel', onclick: () => cmd.cancelImport(ctx) }, t('common.cancel')),
    h('span', { class: 'note import-keys' }, t('import.keys')),
  );

  // Keep the controls in step with the options (a language switch rebuilds them from the same values).
  scope.watch(
    (_s, u) => u.importSheet?.options,
    (opts) => {
      if (!opts) return;
      units.set(opts.units);
      upAxis.set(opts.upAxis);
      center.set(opts.center);
      rest.set(opts.restOnFloor);
      frame.set(opts.frameCamera);
      mode.set(opts.mode);
      groupBy.set(opts.groupBy);
      materials.set(opts.materials);
      separate.set(opts.separate);
      tessellation.set(opts.tessellation === 'CUSTOM' ? null : opts.tessellation);
      chord.set(opts.chordPercent);
      angle.set(opts.angleDeg);
      cost.textContent = costLine(basis, opts);
      hidden.set(opts.importHidden);
      flip.set(opts.flipNormals);
    },
  );
  scope.watch(
    (_s, u) => u.importSheet?.queued ?? 0,
    (n) => (queued.textContent = n > 0 ? t('import.sheet.queued', { n: num(n) }) : ''),
  );
  const confirmBtn = actions.querySelector<HTMLButtonElement>('[data-import="confirm"]')!;
  scope.watch(
    (_s, u) => u.importSheet?.cad,
    (state) => {
      status.textContent = state ? cadStatusText(sheet.name, state) : '';
      status.dataset.stage = state?.stage ?? '';
      // Nothing to import from a CAD file that failed: Cancel, or another quality, is what is left.
      confirmBtn.disabled = state?.stage === 'error';
    },
  );
  installKeys(ctx, scope);

  return h(
    'div',
    { class: 'import-sheet', 'data-import-sheet': String(sheet.id), role: 'form', 'aria-label': sheet.name },
    head,
    section(ctx, 'import.placement', t('import.sheet.placement'), placement),
    section(ctx, 'import.content', t('import.sheet.content'), content),
    section(ctx, 'import.mesh', t('import.sheet.mesh'), mesh),
    section(ctx, 'import.textures', t('import.sheet.textures'), texturesBlock(ctx, scope)),
    actions,
  );
}
