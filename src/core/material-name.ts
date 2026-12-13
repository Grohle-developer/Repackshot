// A material's name as the AI prompt and the pass legend give it (E8: moved from ai/prompt.ts, which re-exports it).

import { materialPreset } from '../data/materials';
import type { MaterialInstance } from './materials';

/** A material's name as the user sees it: its own name, else its catalogue label (in English). */
export function materialName(m: MaterialInstance): string {
  if (m.name && m.name.trim()) return m.name.trim();
  const preset = m.origin ? materialPreset(m.origin) : undefined;
  return preset?.label.en ?? 'material';
}
