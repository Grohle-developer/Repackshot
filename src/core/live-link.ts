// Live links (phase Y12, docs/LINKS.md): a modelling program on this computer (Blender through its add-on, or any script)
// sends a model to the launcher; the page replaces the project's model with it through Y2's matching. This module is the
// pure part: what a model remembers about its link, which model an arrival belongs to, and when the Y2 sheet must open.
// The wire (rt-app/src/link.rs) and the commands (ui/link-commands.ts) are elsewhere.

import type { NodeId } from './scene';
import type { ReplacePlan } from './reimport';
import type { ProjectState } from './store';

/** What a model remembers about the program it is linked to (`ModelSource.link`, saved with the project). */
export interface ModelLink {
  /** The program that sends it (`blender`), as its add-on says it. */
  program: string;
  /** The object or collection it sends. Empty: whatever that program sends. */
  object: string;
  /** Replace when a model arrives; off, it waits for *Update now*. */
  auto: boolean;
  /** The file name of the last model received. */
  file?: string;
  /** When it arrived (milliseconds since the epoch). */
  at?: number;
}

/** One model that arrived at the launcher (`GET /api/link/events`). */
export interface IncomingModel {
  seq: number;
  name: string;
  program: string;
  object: string;
  format: string;
  bytes: number;
  /** Seconds since the epoch. */
  at: number;
}

/** What the launcher says about the link (`GET /api/link/status`). */
export interface LinkStatus {
  enabled: boolean;
  /** Where the add-on finds the port and its token. */
  pairingFile: string;
  /** Seconds since the add-on last called, or null when it has not since the launcher started. */
  addonSeconds: number | null;
}

/** The launcher's live link with modelling programs (rt-app/src/link.rs), seen from the page. */
export interface LinkPort {
  status(): Promise<LinkStatus>;
  /** The models that arrived after `after`; waits a moment for one (a long poll). */
  events(after: number): Promise<{ enabled: boolean; seq: number; events: IncomingModel[] }>;
  /** The bytes of a model that arrived. */
  file(seq: number): Promise<Blob>;
  /** Forgets a model that arrived (it was used, or the person let it go). */
  drop(seq: number): Promise<void>;
  setEnabled(on: boolean): Promise<void>;
  /** A new token for the add-ons: the ones paired before stop working. */
  pairAgain(): Promise<void>;
}

/** The program names the add-ons use, for the words in the interface. */
export const PROGRAMS: Readonly<Record<string, string>> = { blender: 'Blender' };

/** A program's name for people: `Blender`, else what the add-on said. */
export function programName(program: string): string {
  return PROGRAMS[program] ?? program;
}

/** The models of the project that remember a link. */
export function linkedModels(state: Pick<ProjectState, 'scene'>): { id: NodeId; link: ModelLink }[] {
  const out: { id: NodeId; link: ModelLink }[] = [];
  for (const id of state.scene.roots) {
    const n = state.scene.nodes[id];
    if (n?.kind === 'MODEL' && !n.setPiece && n.source?.link) out.push({ id, link: n.source.link });
  }
  return out;
}

/** The model a model that arrived belongs to: the first whose link names that program (and that object, when it names one). */
export function targetOf(state: Pick<ProjectState, 'scene'>, ev: Pick<IncomingModel, 'program' | 'object'>): NodeId | null {
  const exact = linkedModels(state).filter((m) => m.link.program === ev.program);
  return (exact.find((m) => m.link.object !== '' && m.link.object === ev.object) ?? exact.find((m) => m.link.object === ''))?.id ?? null;
}

/** The link a model gets when it is first linked to what arrived: the arrival's program and object, replacing on its own. */
export function linkFor(ev: Pick<IncomingModel, 'program' | 'object' | 'name'>, auto = true, now = Date.now()): ModelLink {
  return { program: ev.program, object: ev.object, auto, file: ev.name, at: now };
}

/** The link after a model arrived. */
export function received(link: ModelLink, ev: Pick<IncomingModel, 'name'>, now = Date.now()): ModelLink {
  return { ...link, file: ev.name, at: now };
}

/** Whether the matcher is unsure: a match to confirm, or parts lost while others came without a counterpart (a rename it could not follow). */
export function isUnsure(plan: Pick<ReplacePlan, 'match'>): boolean {
  const { matches, unmatchedOld, added } = plan.match;
  return matches.some((m) => m.low) || (unmatchedOld.length > 0 && added.length > 0);
}

/** Whether Y2's sheet opens for an arrival: always when Preferences say so, else when the matcher is unsure. */
export function needsSheet(plan: Pick<ReplacePlan, 'match'>, mode: 'UNSURE' | 'ALWAYS'): boolean {
  return mode === 'ALWAYS' || isUnsure(plan);
}
