// G18: who rendered, in words: the graphics card or the CPU, and why not the card. The viewport's meter, the results and the launcher's log say it with these.

import type { MadeBy } from '../core/results';
import { dyn } from './names';
import { t } from './strings';

/** What of the scene (or of the image) is not the card's, in words: '' when that is not the reason. */
export function gpuWhyText(why: readonly string[]): string {
  const named = why.filter((w) => w !== 'NO_GPU' && w !== 'FAILED' && w !== 'COMPILING').map((w) => t(dyn(`viewport.gpuWhy.${w}`)));
  // (Several of them have commas of their own.)
  return [...new Set(named)].join('; ');
}

/** "GPU · its name", or "CPU". */
export const madeByName = (m: MadeBy): string => (m.gpu ? t('viewport.gpu', { name: m.gpu }) : t('rv.cpu'));

/** Why the CPU made an image with a card to be had ('': it was asked to, or there is none). */
export function madeByWhy(m: MadeBy): string {
  if (m.gpu || !m.why) return '';
  if (m.why.includes('FAILED')) return m.failure ? t('rv.cpuFailedWhy', { reason: m.failure }) : t('rv.cpuFailed');
  const list = gpuWhyText(m.why);
  return list ? t('rv.cpuWhy', { list }) : '';
}
