// Optional URL parameters for demos and screenshots (documented in
// src/ui/README.md). Each one goes through the same commands a user would
// trigger, so the result is a normal, undoable state.

import { lightSetup } from '../data/light-setups';
import { materialPreset } from '../data/materials';
import { sequencePreset } from '../data/animation';
import { studioPreset } from '../data/studios';
import type { Lang } from '../data/types';
import type { ThemeSetting } from '../core/store';
import { GUIDE_KEYS, defaultGuides, toggleGuide, toggleSpiralFlip, type CompositionGuides } from '../core/composition';
import * as cmd from './commands';
import type { Ctx } from './reactive';
import { TOOLS, WORKSPACES, type Tool, type ViewportMode, type Workspace } from './ui-state';

export interface UrlParams {
  example: boolean;
  preset?: string;
  setup?: string;
  theme?: ThemeSetting;
  lang?: Lang;
  /** The workspace to open (`workspace=animation`; `drawer=` is the name it had before phase WS1). */
  workspace?: Workspace;
  panels?: 'collapsed';
  select?: string;
  catalog?: boolean;
  material?: string;
  sequence?: string;
  t?: number;
  guide?: number;
  tool?: Tool;
  /** The viewport mode (Fast or Full), for screenshots. */
  mode?: ViewportMode;
  /** Opens the render window in Image, Animation or (R2) 360 viewer mode. */
  render?: 'IMAGE' | 'ANIMATION' | 'VIEWER' | 'LINES';
  /** Opens the Settings window at a section, a part of one or a row (`ai.models`, `engine.threads`). */
  settings?: string;
  /** `?ai=synthetic`: the AI post-processing runs on the synthetic service (phase X4), for screenshots and demos; main.ts reads it. */
  ai?: 'synthetic';
  /**
   * The guided tour (phase U10; main.ts reads it once the interface has painted): `0` never starts by itself (the checks
   * and the screenshots that load the page with a fresh profile); `1` starts now; `auto` as a first start would, even
   * when the page is driven by automation (which otherwise never gets the tour).
   */
  tour?: '0' | '1' | 'auto';
  /**
   * Y5: the composition guides to draw inside the camera frame (`guides=thirds,spiral,fliph`): the seven guides by
   * name and `fliph` / `flipv` for the golden spiral, for captures and demos.
   */
  guides?: CompositionGuides;
}

export function readUrlParams(search: string): UrlParams {
  const q = new URLSearchParams(search);
  const out: UrlParams = { example: q.get('example') === '1' };
  const preset = q.get('preset')?.toUpperCase();
  if (preset && studioPreset(preset)) out.preset = preset;
  const setup = q.get('setup')?.toUpperCase();
  if (setup && (setup === 'PRESET' || lightSetup(setup))) out.setup = setup;
  const theme = q.get('theme');
  if (theme === 'dark' || theme === 'light' || theme === 'system') out.theme = theme;
  const lang = q.get('lang');
  if (lang === 'en' || lang === 'es') out.lang = lang;
  const workspace = q.get('workspace') ?? q.get('drawer');
  if (workspace && (WORKSPACES as readonly string[]).includes(workspace)) out.workspace = workspace as Workspace;
  if (q.get('panels') === 'collapsed') out.panels = 'collapsed';
  const select = q.get('select');
  if (select) out.select = select.toLowerCase();
  if (q.get('catalog') === '1' || q.get('catalog') === 'open') out.catalog = true;
  const material = q.get('material')?.toUpperCase();
  if (material && materialPreset(material)) out.material = material;
  const sequence = q.get('sequence')?.toUpperCase();
  if (sequence && sequencePreset(sequence)) out.sequence = sequence;
  const t = Number(q.get('t'));
  if (q.get('t') !== null && Number.isFinite(t)) out.t = Math.max(0, t);
  const guide = Number(q.get('guide'));
  if (q.get('guide') !== null && Number.isInteger(guide) && guide >= 1 && guide <= 6) out.guide = guide - 1;
  const tool = q.get('tool')?.toLowerCase();
  if (tool && (TOOLS as readonly string[]).includes(tool)) out.tool = tool as Tool;
  const mode = q.get('mode')?.toLowerCase();
  if (mode === 'fast' || mode === 'full') out.mode = mode === 'fast' ? 'FAST' : 'FULL';
  const render = q.get('render')?.toLowerCase();
  if (render === 'image' || render === 'animation' || render === 'viewer' || render === 'lines') out.render = render === 'image' ? 'IMAGE' : render === 'viewer' ? 'VIEWER' : render === 'lines' ? 'LINES' : 'ANIMATION';
  if (q.get('ai') === 'synthetic') out.ai = 'synthetic';
  const tour = q.get('tour');
  if (tour === '0' || tour === '1' || tour === 'auto') out.tour = tour;
  const guidesParam = q.get('guides');
  if (guidesParam !== null) out.guides = readGuidesParam(guidesParam);
  const settings = q.get('settings');
  if (settings !== null) out.settings = /^[A-Za-z0-9.]{0,64}$/.test(settings) ? settings : '';
  return out;
}

/**
 * Y5: `guides=thirds,spiral,fliph` — the seven guides by name (lower case), `fliph` and `flipv` for the golden
 * spiral's mirrors. Unknown names are ignored; a repeated one toggles again.
 */
function readGuidesParam(raw: string): CompositionGuides {
  let g = defaultGuides();
  for (const token of raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    const key = GUIDE_KEYS.find((k) => k.toLowerCase() === token);
    if (key) g = toggleGuide(g, key);
    else if (token === 'fliph') g = toggleSpiralFlip(g, 'H');
    else if (token === 'flipv') g = toggleSpiralFlip(g, 'V');
  }
  return g;
}

export function applyUrlParams(ctx: Ctx, p: UrlParams): void {
  if (p.example) cmd.loadExample(ctx);
  if (p.preset) {
    cmd.setProductType(ctx, p.preset);
    cmd.buildStudio(ctx);
  }
  if (p.setup) {
    cmd.chooseSetup(ctx, p.setup);
    // Show the chosen setup in the catalogue: its group (Sets or Lights, L7) and, for Lights, its style.
    if (p.setup !== 'PRESET') cmd.revealSetup(ctx, p.setup);
  }
  if (p.select) {
    const s = ctx.store.get();
    const node = Object.values(s.scene.nodes).find((n) => n.key === p.select || n.name.toLowerCase() === p.select);
    if (node) ctx.store.dispatch({ type: 'scene/select', ids: [node.id], mode: 'set', level: node.kind === 'MODEL' ? 'MODEL' : node.kind === 'GROUP' ? 'GROUP' : 'PART' });
  }
  if (p.material) cmd.requestAssign(ctx, { preset: p.material });
  if (p.catalog) {
    const s = ctx.store.get();
    const m = s.selection.ids.map((id) => s.scene.nodes[id]?.material).find(Boolean);
    const cat = m ? s.materials[m]?.category : undefined;
    ctx.ui.set({ catalogOpen: true, ...(cat ? { materialCategory: cat } : {}) });
  }
  if (p.sequence) ctx.store.dispatch({ type: 'anim/preset', key: p.sequence });
  if (p.t !== undefined) ctx.store.dispatch({ type: 'anim/playhead', t: p.t });
  if (p.workspace) ctx.ui.set({ workspace: p.workspace });
  if (p.panels === 'collapsed') ctx.ui.set({ leftCollapsed: true, rightCollapsed: true });
  if (p.guide !== undefined) ctx.ui.set({ guideStep: p.guide });
  if (p.tool) cmd.setTool(ctx, p.tool);
  // Y5: the composition guides inside the camera frame (interface state: remembered, never in the render).
  if (p.guides) ctx.ui.set({ guides: p.guides });
  // The chosen mode, applied as soon as the engine allows (Full waits for it to load).
  if (p.mode) ctx.ui.set({ viewportMode: p.mode });
  if (p.render) {
    if (ctx.store.get().render.mode !== p.render) ctx.store.dispatch({ type: 'render/set', patch: { mode: p.render } });
    cmd.openRenderWindow(ctx);
  }
  if (p.settings !== undefined) cmd.openSettings(ctx, p.settings || undefined);
}
