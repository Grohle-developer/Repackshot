// The gobo patterns of the catalogue (L11): the twelve masks phase A6 generated (public/assets/gobo, tools/assets/gobos.mjs),
// 1024 x 1024 grey, 255 where the light passes, covering [-1, 1]² with v up. Keys are stable: they are added, never renamed.
import type { Label } from './types';

export interface GoboEntry {
  /** The key of public/assets/gobo/index.json (the file is the key with `-` for `_`). */
  id: string;
  label: Label;
  /** What the mask is, for the card of the picker. */
  hint: Label;
}

export const GOBOS: readonly GoboEntry[] = [
  { id: 'window_2x3', label: { en: 'Window 2 × 3', es: 'Ventana 2 × 3' }, hint: { en: 'A window with six panes.', es: 'Una ventana de seis cristales.' } },
  { id: 'window_3x4', label: { en: 'Window 3 × 4', es: 'Ventana 3 × 4' }, hint: { en: 'A window with twelve panes.', es: 'Una ventana de doce cristales.' } },
  { id: 'window_arched', label: { en: 'Arched window', es: 'Ventana de arco' }, hint: { en: 'An arched window with a fan of bars.', es: 'Una ventana de arco con abanico.' } },
  { id: 'blinds', label: { en: 'Blinds', es: 'Persiana' }, hint: { en: 'Horizontal venetian blinds.', es: 'Persiana veneciana horizontal.' } },
  { id: 'blinds_angled', label: { en: 'Angled blinds', es: 'Persiana inclinada' }, hint: { en: 'Venetian blinds at 22 degrees.', es: 'Persiana veneciana a 22 grados.' } },
  { id: 'leaves', label: { en: 'Leaves', es: 'Hojas' }, hint: { en: 'The shadow of large leaves.', es: 'La sombra de hojas grandes.' } },
  { id: 'leaves_dense', label: { en: 'Dense leaves', es: 'Hojas densas' }, hint: { en: 'The shadow of small, dense foliage.', es: 'La sombra de follaje denso y menudo.' } },
  { id: 'dappled', label: { en: 'Dappled', es: 'Moteado' }, hint: { en: 'Dappled sunlight through a canopy.', es: 'Luz moteada entre el ramaje.' } },
  { id: 'dots', label: { en: 'Dots', es: 'Puntos' }, hint: { en: 'A grid of round holes.', es: 'Una rejilla de agujeros redondos.' } },
  { id: 'lines', label: { en: 'Lines', es: 'Líneas' }, hint: { en: 'Thin vertical lines of light.', es: 'Líneas finas de luz, verticales.' } },
  { id: 'radial_burst', label: { en: 'Burst', es: 'Ráfaga' }, hint: { en: 'A burst of rays from the centre.', es: 'Una ráfaga de rayos desde el centro.' } },
  { id: 'breakup_soft', label: { en: 'Soft breakup', es: 'Rotura suave' }, hint: { en: 'A soft, irregular breakup of the light.', es: 'Una rotura suave e irregular de la luz.' } },
];
