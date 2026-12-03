// Physics data (phase S2): the density a part falls with, by the category of its material, and the
// surface parameters a part has until the inspector's Physics section sets its own. Keys are the material
// categories of src/data/materials.ts (stable); values are typical densities of what each category holds, kg/m³.

import type { Label, MaterialCategory } from './types';

/** Typical density of each material category, kg/m³: steel and brass for metals, ABS and acrylic for plastics,
 * a hardwood, a folded textile, soda-lime glass, a bulb's glass for emitters, water for everything else. */
export const DENSITY_BY_CATEGORY: Readonly<Record<MaterialCategory, number>> = {
  METAL: 7800,
  PLASTIC: 1100,
  WOOD: 700,
  FABRIC: 400,
  GLASS: 2500,
  EMISSIVE: 2500,
  OTHER: 1000,
};

/** The simulator's default density (rt-phys `DEFAULT_DENSITY`), kg/m³: a part without a material. */
export const DEFAULT_DENSITY = 1000;

/** What a part has until it is given its own: Coulomb friction (static and dynamic) and bounciness (restitution). */
export const PHYSICS_DEFAULTS = {
  friction: 0.5,
  bounciness: 0.2,
} as const;

/** The floor's surface (the studio floor at z = 0 is always there for the simulator). */
export const FLOOR_SURFACE = {
  friction: 0.6,
  bounciness: 0.2,
} as const;

/** Limits of the inspector's fields. */
export const PHYSICS_LIMITS = {
  density: { min: 1, max: 25000 },
  friction: { min: 0, max: 2 },
  bounciness: { min: 0, max: 1 },
} as const;

/** The roles of the inspector, in order. CLOTH (S9). LIQUID (S7): choosing it converts the part. */
export const PHYSICS_ROLES = ['STATIC', 'DYNAMIC', 'CLOTH', 'LIQUID'] as const;
export type PhysicsRoleKey = (typeof PHYSICS_ROLES)[number];

/** Roles that exist in this version. */
export const BUILT_ROLES: ReadonlySet<PhysicsRoleKey> = new Set<PhysicsRoleKey>(['STATIC', 'DYNAMIC', 'CLOTH', 'LIQUID']);

/** Longest a simulation runs before it stops by itself, settled or not: simulated seconds. */
export const MAX_SIMULATED_SECONDS = 30;

/**
 * WS4: how long a simulation of bodies and cloth runs before it stops by itself, simulated seconds: the project's
 * *Stop after* (the default is MAX_SIMULATED_SECONDS). Rain, dust, snow and liquids keep their own times.
 */
export const SIMULATION_LIMITS = {
  seconds: { min: 1, max: 120, default: MAX_SIMULATED_SECONDS },
} as const;

export type BodyPresetKey = 'RUBBER' | 'PLASTIC' | 'WOOD' | 'METAL' | 'GLASS' | 'STONE' | 'FOAM' | 'CARDBOARD';

/**
 * WS4: what a body behaves like, in one click: its density (kg/m³), its friction and its bounciness. Typical values of
 * each material (a solid rubber, ABS, a hardwood, steel, soda-lime glass, granite, a packing foam, corrugated board);
 * proposals for the lead's verdict (rule 11). The keys are stable (rule 7).
 */
export const BODY_PRESETS: readonly { key: BodyPresetKey; label: Label; density: number; friction: number; bounciness: number }[] = [
  { key: 'RUBBER', label: { en: 'Rubber', es: 'Goma' }, density: 1100, friction: 0.9, bounciness: 0.8 },
  { key: 'PLASTIC', label: { en: 'Plastic', es: 'Plástico' }, density: 1050, friction: 0.4, bounciness: 0.45 },
  { key: 'WOOD', label: { en: 'Wood', es: 'Madera' }, density: 700, friction: 0.5, bounciness: 0.35 },
  { key: 'METAL', label: { en: 'Metal', es: 'Metal' }, density: 7800, friction: 0.4, bounciness: 0.25 },
  { key: 'GLASS', label: { en: 'Glass', es: 'Vidrio' }, density: 2500, friction: 0.3, bounciness: 0.3 },
  { key: 'STONE', label: { en: 'Stone', es: 'Piedra' }, density: 2700, friction: 0.7, bounciness: 0.1 },
  { key: 'FOAM', label: { en: 'Foam', es: 'Espuma' }, density: 40, friction: 0.8, bounciness: 0.15 },
  { key: 'CARDBOARD', label: { en: 'Cardboard', es: 'Cartón' }, density: 250, friction: 0.6, bounciness: 0.1 },
];
