// The replace sheet (phase Y2, UI.md): File ▸ Replace model… reads a new version of a model's file, and before anything
// changes the inspector lists how its parts match the model's: the matched ones (collapsed, with the way they were
// matched), the ones to confirm (a choice each: the suggestion, another part of the file, or none), the parts of the
// project that found no match (drop them, or give their material to a part of the file), the new parts, and what
// Apply would remove. Apply replaces the model in one undo step; Esc and Cancel leave the project as it is.
// With several models in the project the sheet first asks which one is replaced.

import { rankCandidates, type PartFingerprint } from '../../core/reimport-match';
import { replaceModel, type ReplaceChoices } from '../../core/reimport';
import * as cmd from '../commands';
import { select, type SelectOption } from '../components/controls';
import { section } from '../components/section';
import { h, isTyping } from '../dom';
import { dyn } from '../names';
import type { Ctx, Scope } from '../reactive';
import { formatNumber, getLang, t } from '../strings';

const num = (n: number): string => formatNumber(n, getLang(), 0);
const named = (p: PartFingerprint | undefined): string => (p ? p.path.join(' / ') : '');
/** A part of the project by the names it has now (the person may have renamed it), from the model down. */
function currentName(ctx: Ctx, id: string, model: string): string {
  const nodes = ctx.store.get().scene.nodes;
  const names: string[] = [];
  for (let cur: string | null = id; cur && cur !== model; cur = nodes[cur]?.parent ?? null) names.unshift(nodes[cur]?.name ?? '');
  return names.join(' / ');
}
/** The most parts of the file offered for one part of the project. */
const OFFERED = 8;

/** Enter replaces, Esc cancels, unless a text field or another overlay owns the key. */
function installKeys(ctx: Ctx, scope: Scope): void {
  const onKey = (e: KeyboardEvent): void => {
    if (e.defaultPrevented || e.isComposing) return;
    const u = ctx.ui.get();
    if (!u.replaceSheet || u.paletteOpen || u.menuOpen || u.shortcutsOpen || u.pickMode || u.renderWindow || u.resultView || u.liveView) return;
    if (e.key === 'Escape' && !isTyping(e)) {
      e.preventDefault();
      e.stopPropagation();
      cmd.cancelReplace(ctx);
    } else if (e.key === 'Enter' && u.replaceSheet.stage === 'plan' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !isTyping(e) && !(e.target instanceof HTMLSelectElement)) {
      e.preventDefault();
      e.stopPropagation();
      cmd.applyReplace(ctx);
    }
  };
  document.addEventListener('keydown', onKey, true);
  scope.onDispose(() => document.removeEventListener('keydown', onKey, true));
}

/** A line of a list: the part's name and, at its right, a control or a note. */
const row = (label: string, right: Node | string): HTMLElement => h('div', { class: 'replace-row' }, h('span', { class: 'replace-name', title: label }, label), typeof right === 'string' ? h('span', { class: 'note' }, right) : right);

export function replaceSheetPanel(ctx: Ctx, scope: Scope): HTMLElement {
  const sheet = ctx.ui.get().replaceSheet!;
  installKeys(ctx, scope);
  if (sheet.stage === 'pick') {
    const state = ctx.store.get();
    const buttons = sheet.models.map((id) => {
      const n = state.scene.nodes[id];
      const parts = Object.values(state.scene.nodes).filter((x) => x.kind === 'PART' && x.mesh && isUnder(state.scene.nodes, x.id, id)).length;
      return h('button', { type: 'button', class: 'btn replace-model', 'data-replace-model': id, onclick: () => void cmd.replaceModelDialog(ctx, id) }, h('span', { class: 'replace-name' }, n?.name ?? id), h('span', { class: 'note' }, t('replace.pick.parts', { n: num(parts) })));
    });
    return h(
      'div',
      { class: 'import-sheet', 'data-replace-sheet': 'pick', role: 'form', 'aria-label': t('replace.pick.title') },
      h('div', { class: 'import-head' }, h('div', { class: 'import-title' }, t('replace.pick.title')), h('div', { class: 'note' }, t('replace.pick.hint'))),
      h('div', { class: 'stack replace-list' }, ...buttons),
      h('div', { class: 'import-actions' }, h('button', { type: 'button', class: 'btn', 'data-replace': 'cancel', onclick: () => cmd.cancelReplace(ctx) }, t('common.cancel'))),
    );
  }

  const { plan, choices } = sheet;
  const state = ctx.store.get();
  const oldOf = new Map(plan.olds.map((p) => [p.id, p]));
  const newOf = new Map(plan.news.map((p) => [p.id, p]));
  const claimed = (except: string): Set<string> => new Set(Object.entries(choices).filter(([id, c]) => id !== except && c.to !== null).map(([, c]) => c.to!));
  const modelName = state.scene.nodes[sheet.model]?.name ?? '';
  const oldName = (id: string): string => currentName(ctx, id, sheet.model);

  const matches = plan.match.matches;
  const strong = matches.filter((m) => !m.low);
  const check = matches.filter((m) => m.low);
  const gone = plan.match.unmatchedOld;
  const fresh = plan.news.filter((p) => !Object.values(choices).some((c) => c.to === p.id));

  /** The parts of the file a part of the project may go to, the most alike first: its suggestion leads. */
  const offers = (old: string, suggested: string | null): SelectOption[] => {
    const taken = claimed(old);
    const pool = plan.news.filter((p) => !taken.has(p.id));
    const ranked = rankCandidates(oldOf.get(old)!, pool, plan.diag)
      .filter((r) => r.id !== suggested)
      .slice(0, OFFERED - (suggested ? 1 : 0))
      .map((r) => r.id);
    return [...(suggested && !taken.has(suggested) ? [suggested] : []), ...ranked].map((id) => ({ value: id, label: named(newOf.get(id)) }));
  };

  const matchedList = h('div', { class: 'stack replace-list' }, ...strong.map((m) => row(oldName(m.old), `${named(newOf.get(m.next))} · ${t(dyn(`replace.method.${m.method}`))}`)));
  if (strong.length === 0) matchedList.append(h('div', { class: 'note' }, t('replace.none')));

  const checkList = h(
    'div',
    { class: 'stack replace-list' },
    h('div', { class: 'note' }, t('replace.check.hint')),
    ...check.map((m) => {
      const c = choices[m.old];
      const options: SelectOption[] = [
        ...offers(m.old, m.next).map((o) => (o.value === m.next ? { ...o, label: t('replace.check.suggested', { name: o.label }) } : o)),
        { value: '', label: t('replace.drop') },
      ];
      const sel = select(options, c?.to ?? '', (v) => cmd.setReplaceChoice(ctx, m.old, { to: v === '' ? null : v, scope: 'FULL' }), oldName(m.old));
      return h('div', { 'data-replace-check': m.old }, row(oldName(m.old), sel.el));
    }),
  );

  const goneList = h(
    'div',
    { class: 'stack replace-list' },
    h('div', { class: 'note' }, t('replace.gone.hint')),
    ...gone.map((id) => {
      const c = choices[id];
      const options: SelectOption[] = [{ value: '', label: t('replace.drop') }, ...offers(id, null).map((o) => ({ value: o.value, label: t('replace.keepMaterial', { name: o.label }) }))];
      // Whatever it was set to, the list keeps showing it, even if another part took the file's part since.
      const current = c?.to ?? '';
      if (current !== '' && !options.some((o) => o.value === current)) options.push({ value: current, label: t('replace.keepMaterial', { name: named(newOf.get(current)) }) });
      const sel = select(options, current, (v) => cmd.setReplaceChoice(ctx, id, { to: v === '' ? null : v, scope: v === '' ? 'FULL' : 'MATERIAL' }), oldName(id));
      return h('div', { 'data-replace-gone': id }, row(oldName(id), sel.el));
    }),
  );

  const freshList = h('div', { class: 'stack replace-list' }, h('div', { class: 'note' }, t('replace.new.hint')), ...fresh.map((p) => h('div', { class: 'replace-row', 'data-replace-new': p.id }, h('span', { class: 'replace-name', title: named(p) }, named(p)))));

  // What Apply would do, from the same function it will call.
  const { report } = replaceModel(state, sheet.model, sheet.payload, choices as ReplaceChoices);
  const effects: string[] = [];
  if (report.dropped.length > 0) effects.push(t('replace.effect.dropped', { n: num(report.dropped.length) }));
  if (report.clipsRemoved > 0) effects.push(t('replace.effect.clips', { n: num(report.clipsRemoved) }));
  if (report.variantEntriesRemoved > 0) effects.push(t('replace.effect.variants', { n: num(report.variantEntriesRemoved) }));
  if (report.labelsOff.length > 0) effects.push(t('replace.effect.labels', { n: num(report.labelsOff.reduce((a, l) => a + l.count, 0)) }));
  if (report.faceMaterialsDropped.length > 0) effects.push(t('replace.effect.faces', { n: num(report.faceMaterialsDropped.length) }));
  const effectList = h('div', { class: 'stack', 'data-replace-effects': '' }, ...(effects.length > 0 ? effects.map((e) => h('div', { class: 'note import-note' }, e)) : [h('div', { class: 'note' }, t('replace.effect.none'))]));

  const actions = h(
    'div',
    { class: 'import-actions' },
    h('button', { type: 'button', class: 'btn btn-primary', 'data-replace': 'apply', onclick: () => cmd.applyReplace(ctx) }, t('replace.apply')),
    h('button', { type: 'button', class: 'btn', 'data-replace': 'cancel', onclick: () => cmd.cancelReplace(ctx) }, t('common.cancel')),
    h('span', { class: 'note import-keys' }, t('replace.keys')),
  );

  return h(
    'div',
    { class: 'import-sheet', 'data-replace-sheet': 'plan', 'data-replace-id': String(sheet.id), role: 'form', 'aria-label': t('replace.title', { name: modelName }) },
    h(
      'div',
      { class: 'import-head' },
      h('div', { class: 'import-title-row' }, h('div', { class: 'import-title', title: modelName }, t('replace.title', { name: modelName }))),
      h('div', { class: 'note' }, t('replace.file', { file: sheet.file })),
      h('div', { class: 'note tabular', 'data-replace-summary': '' }, t('replace.summary', { matched: num(strong.length), check: num(check.length), gone: num(gone.length), added: num(fresh.length) })),
    ),
    check.length > 0 ? section(ctx, 'replace.check', t('replace.section.check'), checkList) : null,
    gone.length > 0 ? section(ctx, 'replace.gone', t('replace.section.gone'), goneList) : null,
    section(ctx, 'replace.matched', t('replace.section.matched'), matchedList, null, true),
    fresh.length > 0 ? section(ctx, 'replace.new', t('replace.section.new'), freshList, null, true) : null,
    section(ctx, 'replace.effects', t('replace.section.effects'), effectList),
    actions,
  );
}

function isUnder(nodes: Readonly<Record<string, { parent: string | null }>>, id: string, ancestor: string): boolean {
  for (let cur: string | null = id; cur; cur = nodes[cur]?.parent ?? null) if (cur === ancestor) return true;
  return false;
}
