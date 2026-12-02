// What takes part in a simulation, for the Physics workspace's table (phase WS4, UI.md §2.5): the bodies that fall,
// the cloth, the liquids and their sources, and what stays still for them to land on, each with the numbers that say
// how it behaves. Pure, from the scene as it is: the same things `startPlan` counts (core/start-plan.ts), one row each.
// Also the body presets (data/physics.ts): which one a body's numbers are, and the patch that gives it one.

import { BODY_PRESETS, PHYSICS_DEFAULTS, type BodyPresetKey } from '../data/physics';
import { clothParts, clothPropsOf } from './cloth';
import { isSource, liquidParts } from './liquid';
import { fabricPreset, type FabricKey } from '../data/fabrics';
import { physicsSpec, roleOf, type PhysicsPatch } from './physics';
import { effectiveVisible, partsUnder, productParts, type NodeId } from './scene';
import type { ProjectState } from './store';

export interface BodyRow {
  /** The node that moves (a part, or a group or model that falls as one body). */
  id: NodeId;
  name: string;
  /** The parts it is made of. */
  parts: number;
  /** kg/m³, as the simulator will be given it (its own, or its material's). */
  density: number;
  friction: number;
  bounciness: number;
  /** The preset its three numbers are, or null. */
  preset: BodyPresetKey | null;
}

export interface ClothRow {
  id: NodeId;
  name: string;
  fabric: FabricKey;
  /** g/m², its own or the fabric's. */
  weightGsm: number;
}

export interface LiquidRow {
  id: NodeId;
  name: string;
  /** data/liquids.ts key. */
  preset: string;
  /** It pours from a part over time (a tap) instead of filling a shape. */
  source: boolean;
  /** A source's flow, litres a minute. */
  flowLpm: number | null;
}

export interface SimulationOverview {
  bodies: BodyRow[];
  cloth: ClothRow[];
  liquids: LiquidRow[];
  /** Visible parts that stay still: what the rest lands on. */
  statics: number;
}

const close = (a: number, b: number, rel = 1e-6) => Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * rel);

/** The preset whose density, friction and bounciness these are, or null. */
export function presetOf(density: number, friction: number, bounciness: number): BodyPresetKey | null {
  return BODY_PRESETS.find((p) => close(density, p.density) && close(friction, p.friction) && close(bounciness, p.bounciness))?.key ?? null;
}

/** What `physics/set` is given to make a body behave like a preset; null for a key that is not one. */
export function presetPatch(key: string): PhysicsPatch | null {
  const p = BODY_PRESETS.find((x) => x.key === key);
  return p ? { density: p.density, friction: p.friction, bounciness: p.bounciness } : null;
}

/** The patch that gives a body back to its material and the defaults. */
export function clearedPatch(): PhysicsPatch {
  return { density: null, friction: PHYSICS_DEFAULTS.friction, bounciness: PHYSICS_DEFAULTS.bounciness };
}

export function simulationOverview(state: ProjectState): SimulationOverview {
  const spec = physicsSpec(state);
  const bodies: BodyRow[] = (spec?.bodies ?? []).map((b) => ({
    id: b.mover,
    name: state.scene.nodes[b.mover]?.name ?? '',
    parts: b.pieces.length,
    density: b.density,
    friction: b.friction,
    bounciness: b.bounciness,
    preset: presetOf(b.density, b.friction, b.bounciness),
  }));
  const cloth: ClothRow[] = clothParts(state).map((id) => {
    const props = clothPropsOf(state, id);
    const fabric = fabricPreset(props.fabric);
    return { id, name: state.scene.nodes[id]?.name ?? '', fabric: fabric.key, weightGsm: props.weightGsm ?? fabric.weightGsm };
  });
  const liquids: LiquidRow[] = liquidParts(state).map((id) => {
    const node = state.scene.nodes[id];
    const source = isSource(node);
    return { id, name: node.name, preset: node.liquid!.preset, source, flowLpm: source ? node.liquid!.emitter!.flowLpm : null };
  });
  const moving = new Set((spec?.bodies ?? []).flatMap((b) => b.pieces.map((p) => p.part)));
  const soft = new Set(cloth.map((c) => c.id));
  const statics = partsUnder(state, state.scene.roots).filter((p) => !moving.has(p) && !soft.has(p) && !state.scene.nodes[p]?.liquid && effectiveVisible(state, p)).length;
  return { bodies, cloth, liquids, statics };
}

/** The parts *Everything falls* makes dynamic: the product's (not the set, not a backdrop), visible, solid and still. */
export function partsToDrop(state: ProjectState): NodeId[] {
  // Not the ones that already move with a group or a model that falls as one body.
  const moving = new Set((physicsSpec(state)?.bodies ?? []).flatMap((b) => b.pieces.map((p) => p.part)));
  return productParts(state, true).filter((p) => {
    const node = state.scene.nodes[p];
    return !!node && !node.liquid && !moving.has(p) && roleOf(node) === 'STATIC';
  });
}

/** The nodes *Nothing moves* gives back: every one with the Dynamic or the Cloth role (a liquid stays a liquid). */
export function nodesThatMove(state: ProjectState): NodeId[] {
  return Object.values(state.scene.nodes)
    .filter((n) => !n.liquid && (roleOf(n) === 'DYNAMIC' || roleOf(n) === 'CLOTH'))
    .map((n) => n.id);
}
