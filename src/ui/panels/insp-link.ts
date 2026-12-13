// The inspector's Live link section (phase Y12, UI.md §5.1): the models of the project that are linked to a modelling
// program, each with its *Auto-update* switch and an *Update now* while a model it has not taken waits; the models that
// arrived and no model of the project is linked to, each with a button to replace one and link it; and, at the foot,
// the switch of the whole link, who has connected and *Pair again*. Only where the launcher offers the link (the
// desktop application).

import { linkedModels, programName, targetOf, type IncomingModel, type ModelLink } from '../../core/live-link';
import type { ProjectState } from '../../core/store';
import { modelsOf } from '../../core/reimport';
import { toggle } from '../components/controls';
import { section } from '../components/section';
import { h } from '../dom';
import { dismiss, pairAgain, refreshLinkStatus, replaceAndLink, setAutoUpdate, setLinkEnabled, unlink, updateNow } from '../link-commands';
import type { Ctx, Scope } from '../reactive';
import { dynamic } from '../reactive';
import { getLang, t } from '../strings';

/** "12 s ago", "3 min ago", "2 h ago". */
export function agoText(seconds: number): string {
  if (seconds < 90) return t('link.secondsAgo', { n: Math.max(0, Math.round(seconds)) });
  if (seconds < 5400) return t('link.minutesAgo', { n: Math.round(seconds / 60) });
  return t('link.hoursAgo', { n: Math.round(seconds / 3600) });
}

/** What a link names, in words: `Blender: Case and lid`, or the program alone. */
export function linkText(link: Pick<ModelLink, 'program' | 'object'>): string {
  const program = programName(link.program);
  return link.object ? t('link.of', { program, object: link.object }) : t('link.ofAny', { program });
}

function key(s: ProjectState, link: { waiting: IncomingModel[]; status: unknown }): string {
  const models = linkedModels(s).map((m) => `${m.id}:${s.scene.nodes[m.id].name}:${m.link.program}:${m.link.object}:${m.link.auto ? 1 : 0}:${m.link.file ?? ''}:${m.link.at ?? 0}`);
  return JSON.stringify([models, modelsOf(s).map((id) => `${id}:${s.scene.nodes[id].name}`), link.waiting.map((w) => w.seq), link.status, getLang()]);
}

export function linkSection(ctx: Ctx, scope: Scope): HTMLElement {
  const host = dynamic(
    scope,
    (s, u) => (ctx.services.link ? key(s, u.link) : ''),
    () => {
      if (!ctx.services.link) return null;
      const s = ctx.store.get();
      const u = ctx.ui.get();
      const linked = linkedModels(s);
      const rows: HTMLElement[] = [];
      for (const m of linked) {
        const node = s.scene.nodes[m.id];
        const waiting = u.link.waiting.filter((w) => targetOf(s, w) === m.id).pop();
        const auto = toggle(m.link.auto, (v) => setAutoUpdate(ctx, m.id, v), t('link.auto'));
        const last = m.link.file ? t('link.last', { file: m.link.file, when: agoText(Math.max(0, (Date.now() - (m.link.at ?? Date.now())) / 1000)) }) : t('link.lastNone');
        rows.push(
          h(
            'div',
            { class: 'stack', 'data-link-model': m.id, style: 'gap:4px' },
            h('div', { class: 'row' }, h('span', { style: 'flex:1', class: 'tabular' }, node.name), h('span', { class: 'note' }, linkText(m.link))),
            h('div', { class: 'note' }, last),
            h('div', { class: 'row', 'data-tip': t('link.autoAux') }, h('span', { style: 'flex:1' }, t('link.auto')), auto.el),
            waiting
              ? h(
                  'div',
                  { class: 'row' },
                  h('span', { class: 'note', style: 'flex:1' }, t('link.waiting', { program: programName(waiting.program), name: waiting.name })),
                  h('button', { type: 'button', class: 'btn btn-primary', 'data-action': 'link.updateNow', onclick: () => void updateNow(ctx, waiting) }, t('link.updateNow')),
                )
              : null,
            h('button', { type: 'button', class: 'btn', 'data-action': 'link.unlink', onclick: () => unlink(ctx, m.id) }, t('link.unlink')),
          ),
        );
      }
      // What arrived and belongs to no model: the first link is the person's to make.
      const models = modelsOf(s);
      for (const ev of u.link.waiting.filter((w) => !targetOf(s, w))) {
        rows.push(
          h(
            'div',
            { class: 'stack', 'data-link-unmatched': String(ev.seq), style: 'gap:4px' },
            h('div', { class: 'note' }, t('link.unmatched', { program: programName(ev.program), name: ev.name })),
            ...models.map((id) =>
              h('button', { type: 'button', class: 'btn', 'data-action': 'link.replaceAndLink', 'data-model': id, onclick: () => void replaceAndLink(ctx, ev, id) }, t('link.replaceAndLink', { model: s.scene.nodes[id].name })),
            ),
            h('button', { type: 'button', class: 'btn', 'data-action': 'link.dismiss', onclick: () => dismiss(ctx, ev) }, t('link.dismiss')),
          ),
        );
      }
      if (rows.length === 0) rows.push(h('div', { class: 'note', 'data-link-none': '' }, t('link.none')));
      const status = u.link.status;
      const on = toggle(status?.enabled ?? true, (v) => void setLinkEnabled(ctx, v), t('link.on'));
      return h(
        'div',
        { class: 'stack' },
        ...rows,
        h('div', { class: 'row', 'data-tip': t('link.onAux') }, h('span', { style: 'flex:1' }, t('link.on')), on.el),
        status && !status.enabled ? h('div', { class: 'note' }, t('link.off')) : null,
        status ? h('div', { class: 'note', 'data-link-seen': '' }, status.addonSeconds === null ? t('link.addonNever') : t('link.addonSeen', { n: status.addonSeconds })) : null,
        status ? h('div', { class: 'note', style: 'word-break:break-all', 'data-link-file': '' }, t('link.pairFile', { path: status.pairingFile })) : null,
        h('button', { type: 'button', class: 'btn', 'data-action': 'link.pairAgain', 'data-tip': t('link.pairAgainAux'), onclick: () => void pairAgain(ctx) }, t('link.pairAgain')),
      );
    },
  );
  const el = section(ctx, 'link', t('link.section'), host);
  // The section exists only where the launcher offers the link (and has answered).
  scope.watch(
    (_s, u) => !!ctx.services.link && u.link.status !== null,
    (shown) => {
      el.style.display = shown ? '' : 'none';
    },
  );
  void refreshLinkStatus(ctx);
  return el;
}
