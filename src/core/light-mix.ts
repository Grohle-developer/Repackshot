// Light groups after the render (phase K8, SPEC §3.4): what gives light in the scene, gathered in at most eight groups,
// the mix (an intensity and a colour each), the picture a mix makes of the engine's `light1` … `light8` planes (their
// linear combination) and the scene whose own lights are the mixed ones. Pure: no DOM, no engine.
//
// The groups, in the order of their planes:
//
//   ENVIRONMENT   the environment (studio dome, sky, HDRI), as light and as the background the camera sees. It has no
//                 colour of its own in the scene, so it takes an intensity only.
//   EMITTERS      every emissive part (its material), the textures and the graphs that emit.
//   A … D         the lights the person put in that group.
//   a light's id  every other light, on its own. When there are more than planes left, the last plane is the rest of
//                 them together (REST).
//   BACKDROP      the background colour, gradient or image: it lights nothing and a mix does not change it.

import { kelvinToRgb } from './light-math';
import type { LightInstance } from './lighting';
import type { LightPassKey } from './passes';
import type { ProjectState } from './store';

/** The planes the engine has for the light groups (rt_core::scene::LIGHT_GROUPS). */
export const MAX_LIGHT_GROUPS = 8;

/** The groups lights can be put in together. Stable keys; `LightInstance.group` is one of them, or absent (on its own). */
export const LIGHT_GROUP_KEYS = ['A', 'B', 'C', 'D'] as const;
export type LightGroupKey = (typeof LIGHT_GROUP_KEYS)[number];

export type LightGroupKind = 'ENVIRONMENT' | 'EMITTERS' | 'LIGHTS' | 'BACKDROP';

/** One group: the plane `light<i + 1>` of the engine is the group at position i. */
export interface LightGroup {
  /** ENVIRONMENT, EMITTERS, BACKDROP, REST, `GROUP:A`… or `LIGHT:<id>`. */
  key: string;
  kind: LightGroupKind;
  /** The lights of a LIGHTS group. */
  lights: string[];
}

/** What a mix does to a group: its light times `intensity` times `color` (linear RGB, 1 1 1 leaves it). */
export interface GroupMix {
  intensity: number;
  color: [number, number, number];
}

/** The mix of a scene, by group key; a group that is not in it is as it was. */
export type LightMix = Readonly<Record<string, GroupMix>>;

export const NO_MIX: GroupMix = Object.freeze({ intensity: 1, color: [1, 1, 1] }) as GroupMix;

const groupOf = (l: LightInstance): LightGroupKey | null => ((LIGHT_GROUP_KEYS as readonly unknown[]).includes(l.group) ? (l.group as LightGroupKey) : null);

/** Whether a light is in the render (what io/rsb.ts writes). */
export const lightIsOn = (l: Pick<LightInstance, 'enabled' | 'power'>): boolean => l.enabled && l.power > 0;

/** The groups of a scene, at most `MAX_LIGHT_GROUPS`. */
export function lightGroupsOf(state: Pick<ProjectState, 'studio' | 'environment'>): LightGroup[] {
  const env = state.environment;
  const groups: LightGroup[] = [
    { key: 'ENVIRONMENT', kind: 'ENVIRONMENT', lights: [] },
    { key: 'EMITTERS', kind: 'EMITTERS', lights: [] },
  ];
  const backdrop = env.background === 'COLOR' || env.background === 'BACKPLATE' || env.background === 'GRADIENT';
  const room = MAX_LIGHT_GROUPS - groups.length - (backdrop ? 1 : 0);
  const lit: LightGroup[] = [];
  for (const l of state.studio.lights) {
    if (!lightIsOn(l)) continue;
    const g = groupOf(l);
    const key = g ? `GROUP:${g}` : `LIGHT:${l.id}`;
    const there = lit.find((x) => x.key === key);
    if (there) there.lights.push(l.id);
    else lit.push({ key, kind: 'LIGHTS', lights: [l.id] });
  }
  if (lit.length > room) lit.push({ key: 'REST', kind: 'LIGHTS', lights: lit.splice(room - 1).flatMap((x) => x.lights) });
  groups.push(...lit);
  if (backdrop) groups.push({ key: 'BACKDROP', kind: 'BACKDROP', lights: [] });
  return groups;
}

/** The engine's passes of the groups, in their order. */
export function lightPassKeys(groups: readonly LightGroup[]): LightPassKey[] {
  return groups.map((_, i) => `light${i + 1}` as LightPassKey);
}

/** What the engine's `LGRP` says (rt_core::scene::LightGroups): the plane of every light, by its id, and of the rest. */
export function groupIndexes(groups: readonly LightGroup[]): { environment: number; emitters: number; backdrop: number; light: (id: string) => number } {
  const at = (key: string) => Math.max(0, groups.findIndex((g) => g.key === key));
  return { environment: at('ENVIRONMENT'), emitters: at('EMITTERS'), backdrop: at('BACKDROP'), light: (id) => Math.max(0, groups.findIndex((g) => g.lights.includes(id))) };
}

/** What each channel of a group's light is multiplied by. */
export function mixFactor(group: LightGroup, mix: LightMix): [number, number, number] {
  const m = mix[group.key];
  if (!m || group.kind === 'BACKDROP') return [1, 1, 1];
  const k = Math.max(0, m.intensity);
  // The environment has no colour to give the scene: its intensity only.
  return group.kind === 'ENVIRONMENT' ? [k, k, k] : [k * Math.max(0, m.color[0]), k * Math.max(0, m.color[1]), k * Math.max(0, m.color[2])];
}

/** Whether a mix leaves every group as it was. */
export function isNeutral(groups: readonly LightGroup[], mix: LightMix): boolean {
  return groups.every((g) => mixFactor(g, mix).every((v) => v === 1));
}

/** The linear combination of the groups' planes (3 floats a pixel each): opaque RGBA, linear. */
export function mixPlanes(groups: readonly LightGroup[], planes: readonly Float32Array[], mix: LightMix): Float32Array {
  const n = planes.length > 0 ? planes[0].length / 3 : 0;
  const out = new Float32Array(n * 4);
  planes.forEach((plane, g) => {
    const [r, gr, b] = mixFactor(groups[g], mix);
    if (r === 0 && gr === 0 && b === 0) return;
    for (let i = 0, o = 0; o < out.length; i += 3, o += 4) {
      out[o] += plane[i] * r;
      out[o + 1] += plane[i + 1] * gr;
      out[o + 2] += plane[i + 2] * b;
    }
  });
  for (let o = 3; o < out.length; o += 4) out[o] = 1;
  return out;
}

/** A light of `power` and `color` (its brightest channel 1) times a factor per channel. */
function times(power: number, color: readonly number[], f: readonly number[]): { power: number; color: [number, number, number] } {
  const c = [0, 1, 2].map((i) => color[i] * f[i]);
  const before = Math.max(color[0], color[1], color[2]);
  const peak = Math.max(c[0], c[1], c[2]);
  if (!(peak > 0) || !(before > 0)) return { power: 0, color: [color[0], color[1], color[2]] };
  // The colour stays as bright as it was; the power takes the difference.
  return { power: (power * peak) / before, color: [(c[0] * before) / peak, (c[1] * before) / peak, (c[2] * before) / peak] };
}

/**
 * The scene whose lights are the mixed ones: every light's power and colour, the strength of the environment, and the power
 * and colour of the emissive materials. A group the mix leaves as it was keeps its very values (a light keeps its colour
 * temperature). What a texture or a graph emits stays as it is.
 */
export function applyMix(state: ProjectState, groups: readonly LightGroup[], mix: LightMix): ProjectState {
  if (isNeutral(groups, mix)) return state;
  let next = state;
  for (const g of groups) {
    const f = mixFactor(g, mix);
    if (f.every((v) => v === 1)) continue;
    const white = f[0] === f[1] && f[1] === f[2];
    if (g.kind === 'ENVIRONMENT') next = { ...next, environment: { ...next.environment, strength: next.environment.strength * f[0] } };
    else if (g.kind === 'LIGHTS') {
      const lights = next.studio.lights.map((l) => {
        if (!g.lights.includes(l.id)) return l;
        return white ? { ...l, power: l.power * f[0] } : { ...l, ...times(l.power, l.color, f), kelvin: null };
      });
      next = { ...next, studio: { ...next.studio, lights, modified: true } };
    } else if (g.kind === 'EMITTERS') {
      const materials = { ...next.materials };
      for (const [id, m] of Object.entries(materials)) {
        if (m.family !== 'EMISSIVE' || m.graph) continue;
        const power = typeof m.params.emitPower === 'number' ? m.params.emitPower : 50;
        if (white) {
          materials[id] = { ...m, params: { ...m.params, emitPower: power * f[0] } };
          continue;
        }
        const own = m.params.emitKind === 'COLOR' && Array.isArray(m.params.emitColor) ? (m.params.emitColor as number[]) : kelvinToRgb(typeof m.params.temperature === 'number' ? m.params.temperature : 5600);
        const t = times(power, own, f);
        materials[id] = { ...m, params: { ...m.params, emitKind: 'COLOR', emitColor: [...t.color, 1], emitPower: t.power } };
      }
      next = { ...next, materials };
    }
  }
  return next;
}
