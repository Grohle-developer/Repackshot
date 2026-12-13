// G14: the bits of the passes' mask the shader reads (the bits of `RNDR.passes`: core/passes.ts `PASS_KEYS`, rt_core::passes). Apart from
// passes.ts so that the shader's source needs nothing but numbers.

import { PASS_KEYS, passMask } from '../../core/passes';

/** The passes of the camera ray's first hit, for each sample of the image: the albedo and the coverage. */
export const SAMPLED_BITS = passMask(['albedo', 'alpha']);
/** The passes of the ray through the centre of the pixel: all but those of the samples and of the paths. */
export const PATH_BITS = passMask(['shadow', 'reflection', 'light1', 'light2', 'light3', 'light4', 'light5', 'light6', 'light7', 'light8']);
export const EXACT_BITS = ((1 << PASS_KEYS.length) - 1) & ~(SAMPLED_BITS | PATH_BITS);
export const SHADOW_BIT = passMask(['shadow']);
export const REFLECTION_BIT = passMask(['reflection']);
/** The bit of the first light group; the others follow. */
export const LIGHT_BIT = passMask(['light1']);
export const LIGHTS_BITS = passMask(['light1', 'light2', 'light3', 'light4', 'light5', 'light6', 'light7', 'light8']);
