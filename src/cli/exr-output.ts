// OpenEXR output of the command line (phase E8): `-o image.exr`. `rt` writes no EXR; it hands over the render's linear
// image (`--ai-inputs`, the RPL1 file) and the file is written here by the application's own encoder, from the same
// steps as the render window's (main.ts): the image adjustments, the exposure, alpha premultiplied, the colour space's
// primaries. Not denoised: the linear image is the film's own. No DOM, no Node.

import { convertLinear, PRIMARIES, type ColourSpace } from '../core/colour-space';
import { finishLinear, finishOf } from '../core/image-finish';
import type { ProjectState } from '../core/store';
import { decodeLinearImage } from '../io/ai-post';
import { encodeExr } from '../io/image';
import { straightExr } from '../core/linear-image';
import { exposureGain } from '../core/tonemap';

/** Whether an output path asks for an EXR. */
export const isExrPath = (path: string): boolean => /\.exr$/i.test(path);

/** The EXR of an `rt` linear image (`.rpl`): `ev` the render's exposure, `alpha` whether the file carries the coverage. */
export function exrOfLinear(rpl: Uint8Array, o: { ev: number; alpha: boolean; space: ColourSpace; image: ProjectState['image'] }): Uint8Array {
  const img = decodeLinearImage(rpl.buffer.slice(rpl.byteOffset, rpl.byteOffset + rpl.byteLength) as ArrayBuffer);
  const fin = finishOf(o.image);
  const fine = fin ? finishLinear(img.rgba, img.width, img.height, exposureGain(o.ev), fin, null) : img.rgba;
  const linear = straightExr(fine, o.ev);
  return encodeExr({ width: img.width, height: img.height, data: convertLinear(linear, o.space) }, { alpha: o.alpha, primaries: PRIMARIES[o.space] });
}
