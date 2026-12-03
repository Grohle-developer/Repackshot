// Render window ▸ Output ▸ Output for (phase R1, UI.md §2.7): the output templates. Three rows of chips (general, shops,
// the person's own): any number of them, one job each; none, the window's own size and format. Under them, what each chosen
// one makes, what it would not meet of the shop's page as things stand, and where the numbers come from (the official page
// and the day it was read). With one of the person's own chosen, its editor. Choosing a template changes nothing of the
// scene: the framing is the job's.

import type { CameraState } from '../../core/camera';
import { isPanoramic } from '../../core/camera';
import { fillOf, hasContactShadow, isCropped, productBox, productPoints } from '../../core/output-frame';
import { checkOutput, NO_OUTPUTS, OUTPUT_LIMITS, outputsOf, resolveTemplate, type OutputIssue, type OutputsChoice, type OutputTemplate } from '../../core/outputs';
import { camerasOf, type RenderSettings } from '../../core/render';
import { hasModel } from '../../core/scene';
import type { ProjectState } from '../../core/store';
import { OUTPUT_TEMPLATES, outputTemplate, type OutputSpec, type TemplateBackground, type TemplateFormat } from '../../data/output-templates';
import * as cmd from '../commands';
import { numberField, segmented, slider, textField, toggle } from '../components/controls';
import { namePrompt } from '../components/library';
import { h, icon } from '../dom';
import { outputIssueText, outputSpecText, percentText } from '../output-text';
import type { Ctx } from '../reactive';
import { formatNumber, getLang, lbl, t } from '../strings';
import { dyn } from '../names';

interface Seen {
  nodes: unknown;
  animation: unknown;
  points: Float64Array;
}
let seen: Seen | null = null;

/** The product's vertices, kept while the scene and the timeline are the same (a million of them take a moment). */
function pointsOf(state: ProjectState): Float64Array {
  if (!seen || seen.nodes !== state.scene.nodes || seen.animation !== state.animation) seen = { nodes: state.scene.nodes, animation: state.animation, points: productPoints(state) };
  return seen.points;
}

/**
 * What the images of a template would not meet, before rendering: what depends on the render itself (the white around the
 * product, the size of the file) is measured when it is done.
 */
export function foreseenIssues(state: ProjectState, s: RenderSettings, tpl: OutputTemplate): OutputIssue[] {
  const choice = s.outputs ?? NO_OUTPUTS;
  const cams = camerasOf(state, s.camera).map((id) => state.camera.cameras[id]).filter((c): c is CameraState => !!c);
  const unframed = choice.frame && (cams.some((c) => isPanoramic(c.projection)) || !hasModel(state));
  // With the camera as it is, the worst of the cameras.
  const boxes = choice.frame ? [] : cams.map((c) => productBox(c, pointsOf(state), tpl.width / tpl.height)).filter((b) => b !== null);
  return checkOutput(tpl, {
    width: tpl.width,
    height: tpl.height,
    format: tpl.format,
    background: tpl.background,
    shadow: choice.shadow && hasContactShadow(state),
    fill: choice.frame ? (unframed ? null : tpl.fill) : boxes.length > 0 ? Math.min(...boxes.map(fillOf)) : null,
    cropped: boxes.some(isCropped),
    unframed,
    offWhite: null,
    bytes: null,
  });
}

/** The address of a page as it is read: its site. */
const siteOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

export function outputTemplatesBlock(ctx: Ctx, p: { get(): RenderSettings; set(patch: Partial<RenderSettings>, gesture?: string): void; editing: boolean }): { el: HTMLElement; sync(): void } {
  const { store } = ctx;
  const choice = (): OutputsChoice => p.get().outputs ?? NO_OUTPUTS;
  const put = (patch: Partial<OutputsChoice>) => p.set({ outputs: { ...choice(), ...patch } });
  const toggleKey = (key: string) => {
    const keys = choice().keys;
    // A queued job is one output.
    if (p.editing) put({ keys: keys.includes(key) ? [] : [key] });
    else put({ keys: keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key] });
  };
  const chip = (key: string, label: string, tip: string) => h('button', { type: 'button', class: 'chip', 'data-output': key, 'data-tip': tip, onclick: () => toggleKey(key) }, label);
  const none = h('button', { type: 'button', class: 'chip', 'data-output': '', 'data-tip': t('out.noneTip'), onclick: () => put({ keys: [] }) }, t('out.none'));
  const group = (name: string, ...chips: Node[]) => h('div', { class: 'rw-out-group', role: 'group', 'aria-label': name }, h('span', { class: 'aux rw-out-name' }, name), h('div', { class: 'chips' }, ...chips));
  const chipsOf = (g: 'GENERIC' | 'MARKETPLACE') => OUTPUT_TEMPLATES.filter((x) => x.group === g).map((x) => chip(x.key, lbl(x.label), outputSpecText(x)));
  const mine = h('div', { class: 'chips' });
  const mineRow = h('div', { class: 'rw-out-group', role: 'group', 'aria-label': t('out.mine') }, h('span', { class: 'aux rw-out-name' }, t('out.mine')), mine);
  const host = h('div', { class: 'rw-out-prompt' });
  const saveBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-sm',
      'data-action': 'outputs.save',
      onclick: () => {
        const from = choice().keys.length === 1 ? choice().keys[0] : undefined;
        const base = from ? resolveTemplate(store.get().render.templates, from) : null;
        namePrompt(host, { label: t('out.savePrompt'), initial: base ? `${lbl(base.label)} 2` : t('out.newName'), onSave: (name) => cmd.addOutputTemplate(ctx, name, from) });
      },
    },
    icon('plus', 14),
    t('out.save'),
  );
  const frame = toggle(true, (v) => put({ frame: v }), t('out.frame'));
  const shadow = toggle(false, (v) => put({ shadow: v }), t('out.shadow'));
  const shadowBox = h('span', { class: 'rw-inline' }, shadow.el, h('span', { class: 'aux' }, t('out.shadow')));
  const how = h('div', { class: 'rw-inline rw-out-how' }, frame.el, h('span', { class: 'aux', 'data-tip': t('out.frameTip') }, t('out.frame')), shadowBox);
  const list = h('div', { class: 'rw-out-list', role: 'status' });
  const note = h('div', { class: 'note' }, t('out.note'));

  // ------------------------------------------------------------------ the editor of one of the person's own
  const key = () => choice().keys[0] ?? '';
  const patch = (x: Partial<OutputSpec & { name: string }>, gesture?: string) => cmd.setOutputTemplate(ctx, key(), x, gesture);
  const first = OUTPUT_TEMPLATES[0];
  const name = textField('', (v) => patch({ name: v }), t('out.name'));
  const w = numberField({ value: first.width, min: OUTPUT_LIMITS.minSide, max: OUTPUT_LIMITS.maxSide, step: 1, unit: 'px', ariaLabel: t('out.width'), onChange: (v, g) => patch({ width: v }, g) });
  const hgt = numberField({ value: first.height, min: OUTPUT_LIMITS.minSide, max: OUTPUT_LIMITS.maxSide, step: 1, unit: 'px', ariaLabel: t('out.height'), onChange: (v, g) => patch({ height: v }, g) });
  const background = segmented<TemplateBackground>(
    (['WHITE', 'TRANSPARENT', 'SCENE'] as const).map((b) => ({ value: b, label: t(dyn(`out.bg.${b}`)) })),
    first.background,
    (v) => v && patch({ background: v }),
    { ariaLabel: t('out.background') },
  );
  const fill = slider({
    value: first.fill * 100,
    min: OUTPUT_LIMITS.minFill * 100,
    max: OUTPUT_LIMITS.maxFill * 100,
    step: 1,
    format: (v) => percentText(v / 100, 1),
    ariaLabel: t('out.fill'),
    onChange: (v, g) => patch({ fill: v / 100 }, g),
  });
  const format = segmented<TemplateFormat>(
    [
      { value: 'JPEG', label: 'JPEG' },
      { value: 'PNG', label: 'PNG' },
    ],
    first.format,
    (v) => v && patch({ format: v }),
    { ariaLabel: t('rw.format') },
  );
  const quality = slider({ value: first.jpegQuality, min: 1, max: 100, step: 1, ariaLabel: t('rw.jpegQuality'), onChange: (v, g) => patch({ jpegQuality: v }, g) });
  const limit = numberField({
    value: 0,
    min: 0,
    max: 1000,
    step: 0.5,
    digits: 2,
    format: (v) => (v <= 0 ? t('out.noLimit') : `${formatNumber(v, getLang(), 2)} MB`),
    ariaLabel: t('out.limit'),
    onChange: (v, g) => patch({ maxBytes: v <= 0 ? null : v * 1_000_000 }, g),
  });
  const line = (label: string, ...c: Node[]) => h('div', { class: 'rw-inline' }, h('span', { class: 'aux rw-out-label' }, label), ...c);
  const removeBtn = h('button', { type: 'button', class: 'btn btn-sm', 'data-action': 'outputs.remove', onclick: () => cmd.removeOutputTemplate(ctx, key()) }, t('common.delete'));
  const editor = h(
    'div',
    { class: 'rw-out-editor', 'data-output-editor': '' },
    line(t('out.name'), name.el, removeBtn),
    line(t('rw.pixels'), w.el, h('span', { class: 'aux' }, '×'), hgt.el),
    line(t('out.background'), background.el),
    line(t('out.fill'), fill.el),
    line(t('rw.format'), format.el, quality.el),
    line(t('out.limit'), limit.el),
  );

  // In the window only while it edits something.
  const editorHost = h('div', { class: 'rw-out-prompt' });
  const el = h('div', { class: 'rw-stack', 'data-outputs': '' }, none, group(t('out.generic'), ...chipsOf('GENERIC')), group(t('out.shops'), ...chipsOf('MARKETPLACE')), mineRow, host, saveBtn, how, list, editorHost, note);

  const row = (state: ProjectState, s: RenderSettings, tpl: OutputTemplate): HTMLElement => {
    const entry = tpl.base ? outputTemplate(tpl.base) : undefined;
    const issues = foreseenIssues(state, s, tpl);
    const strict = issues.filter((x) => x.level !== 'ADVICE').length > 0;
    const source = entry?.source;
    return h(
      'div',
      { class: 'rw-out-item', 'data-output-item': tpl.key, 'data-issues': issues.map((x) => x.code).join(' ') },
      h('div', {}, h('b', {}, lbl(tpl.label)), ` · ${outputSpecText(tpl)}`),
      issues.length > 0
        ? h('div', { class: `note${strict ? ' warn-text' : ''}` }, issues.map(outputIssueText).join(' · '))
        : source
          ? h('div', { class: 'note' }, t('out.meets'))
          : null,
      source
        ? h('div', { class: 'note' }, `${t('out.source')} `, h('a', { href: source.url, target: '_blank', rel: 'noopener noreferrer', class: 'sw-link' }, siteOf(source.url), ' ↗'), ` · ${t('out.read', { date: source.consulted })}`)
        : null,
    );
  };

  let mineKey = '';
  const sync = () => {
    const state = store.get();
    const s = p.get();
    const c = choice();
    const anim = s.mode === 'ANIMATION';
    const own = state.render.templates;
    const chosen = outputsOf(own, c, anim).filter((x): x is OutputTemplate => x !== null);
    const k = own.map((o) => `${o.key}=${o.name}=${outputSpecText(o)}`).join('|');
    if (k !== mineKey) {
      mineKey = k;
      mine.replaceChildren(...own.map((o) => chip(o.key, o.name, outputSpecText(o))));
    }
    mineRow.style.display = own.length > 0 ? '' : 'none';
    for (const b of el.querySelectorAll<HTMLButtonElement>('[data-output]')) {
      const id = b.dataset.output ?? '';
      b.setAttribute('aria-pressed', String(id === '' ? chosen.length === 0 : c.keys.includes(id)));
      b.disabled = anim;
    }
    // A template is made in the project: not from the draft of a queued job.
    saveBtn.style.display = p.editing || anim || c.keys.length > 1 || own.length >= OUTPUT_LIMITS.own ? 'none' : '';
    how.style.display = chosen.length > 0 ? '' : 'none';
    frame.set(c.frame);
    shadow.set(c.shadow);
    shadowBox.style.display = hasContactShadow(state) && chosen.some((x) => x.background !== 'SCENE') ? '' : 'none';
    list.replaceChildren(...chosen.map((x) => row(state, s, x)));
    note.textContent = anim ? t('out.animation') : t('out.note');
    note.style.display = anim || chosen.length > 0 ? '' : 'none';
    const edited = !p.editing && !anim && c.keys.length === 1 ? own.find((o) => o.key === c.keys[0]) : undefined;
    if (!edited) editorHost.replaceChildren();
    else if (editor.parentElement !== editorHost) editorHost.replaceChildren(editor);
    if (edited) {
      name.set(edited.name);
      w.set(edited.width);
      hgt.set(edited.height);
      background.set(edited.background);
      fill.set(edited.fill * 100);
      format.set(edited.format);
      for (const b of format.el.querySelectorAll('button')) (b as HTMLButtonElement).disabled = edited.background === 'TRANSPARENT';
      quality.set(edited.jpegQuality);
      quality.el.style.display = edited.format === 'JPEG' ? '' : 'none';
      limit.set(edited.maxBytes === null ? 0 : edited.maxBytes / 1_000_000);
    }
  };
  return { el, sync };
}
