// The words of `repackshot-cli import` (phase Y14): what the readers say while reading, and the names of a set's pieces,
// in English (the command line has one language; ARCHITECTURE: the command line may import core, data and io, not the
// interface). They are the interface's own sentences: tests/cli-import.test.ts checks every one against `ui/strings.ts`.

import type { ImportMessage, ImportMessageCode } from '../core/import-options';

export const IMPORT_WORDS: Readonly<Record<ImportMessageCode, string>> = {
  scaleSmall: '{name} measures {size} mm. If the file is in metres, the Doctor can scale it ×1000.',
  scaleLarge: '{name} measures {size} mm. If the file is in micrometres, the Doctor can scale it ÷1000.',
  mtlIgnored: 'The material libraries {files} were not among the files chosen with the model: parts start with a grey material named after usemtl. Choose or drop them together, with their images.',
  brepNoMesh: 'B-rep objects without a render mesh were skipped in {name} (count: {count}). Save the file with render meshes in Rhino, or export STEP.',
  unitsUnsupported: '{name} is in {unit}, which the sheet does not offer: choose the closest unit, or scale the model afterwards.',
  axisUnsupported: '{name} says {axis} is up, which the sheet does not offer: Y was preselected.',
  vertexColors: 'The file has vertex colours (painted colour), which are not used yet: the parts come in with their materials, without the paint.',
  usdUnsupported: '{name} has features this version does not read ({features}). The rest was imported.',
  texturesKept: '{count} texture images of {name} come with its materials ({size} MB).',
  textureDropped: 'The texture {image} was not kept: {reason}.',
  textureUnused: '{image} ({kind} map) has no slot in the materials: it was left out.',
  unitsConverted: '{name} is in {unit}, which the sheet does not offer: it was converted to millimetres.',
  cadEmptyFaces: '{count} CAD faces of {name} could not be tessellated and were left out.',
  degenerate: '{count} empty triangles dropped from {part}',
  badFace: '{count} malformed faces skipped',
  partialNormals: '{part} has normals on only some faces: they were recomputed',
};

/** A message of a reader in words. */
export const importMessageText = (m: ImportMessage): string => IMPORT_WORDS[m.code].replace(/\{(\w+)\}/g, (all, name: string) => (name in m.params ? String(m.params[name]) : all));

/** The pieces of a set (L6) by their names, as the interface's strings give them in English. */
export const SET_PIECE_NAMES = {
  cards: { CARD_WHITE: 'White card', CARD_BLACK: 'Black card', ALU_BRUSH: 'Silver card' },
  backdrop: 'Backdrop',
  floor: 'Set floor',
  pool: 'Pool of light',
};
