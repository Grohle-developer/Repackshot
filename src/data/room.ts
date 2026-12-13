// What a new room's surfaces are made of, and what the inspector offers for each (phase K2). Keys of the material
// catalogue (data/materials.ts), which are stable; the glass is a catalogue glass made a thin wall in core/room-ops.ts.

/** The catalogue material a surface starts with. */
export const ROOM_SURFACE_MATERIAL: Readonly<Record<string, string>> = {
  FLOOR: 'OAK',
  CEILING: 'WHITE_STUDIO',
  WALL_FRONT: 'WHITE_STUDIO',
  WALL_BACK: 'WHITE_STUDIO',
  WALL_LEFT: 'WHITE_STUDIO',
  WALL_RIGHT: 'WHITE_STUDIO',
  SKIRTING: 'WHITE_STUDIO',
  GLASS: 'GLASS_CLEAR',
  VIEW: 'PANEL',
  SWEEP: 'WHITE_STUDIO',
};

/** The catalogue key of the window glass: clear glass, set as a thin wall (it does not refract). */
export const WINDOW_GLASS_PRESET = 'GLASS_CLEAR';

/** The finishes the inspector lists for a surface (the part's own Material section has the whole catalogue). */
export const ROOM_SURFACE_CHOICES: Readonly<Record<string, readonly string[]>> = {
  FLOOR: ['OAK', 'WALNUT', 'MAPLE', 'BIRCH', 'BAMBOO', 'CONCRETE', 'CERAMIC', 'WHITE_STUDIO'],
  WALLS: ['WHITE_STUDIO', 'CONCRETE', 'CERAMIC', 'PAPER', 'FELT', 'OAK', 'CARD_BLACK'],
  CEILING: ['WHITE_STUDIO', 'CONCRETE', 'PAPER', 'OAK'],
  SKIRTING: ['WHITE_STUDIO', 'OAK', 'WALNUT', 'CARD_BLACK'],
};
