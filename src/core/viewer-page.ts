// The product page of a 360° viewer (phase Y1): one exported page with every variant of the product in it, in place of
// one viewer for each. What it asks of a job: the views of each variant (core/viewer-views.ts has the views). The
// variant's full-size still, the Photo the page opens, is its first view's own picture (same size, seed and exposure):
// it is not rendered twice. Here is that plan, and the colour of a variant's swatch. Pure.

import { linearToSrgb } from './ai-image';
import type { CameraState } from './camera';
import { posedBounds } from './focus';
import { boxSize, isEmptyBox, type Vec3 } from './math';
import type { ProjectState } from './store';
import type { ProductVariant } from './variants';
import type { ViewerOutput } from './viewer-output';
import { viewerViews, type ViewerView } from './viewer-views';

/** One picture of a job of a product page: of which variant (its place in the page's list), and which view. */
export interface PagePlanItem {
  variant: number;
  view: ViewerView;
}

/** Whether a view is the one a variant's still is: the first, the camera's own height, the front. */
export const isStillView = (view: ViewerView): boolean => view.ring === 0 && view.step === 0;

/**
 * Every picture a job renders, in order: for a page, the views of each variant; for a plain viewer (`variants` 0), its
 * views alone. A page's stills are not in it: each is its variant's first view (`isStillView`).
 */
export function viewerPlan(cam: Pick<CameraState, 'elevation'>, v: ViewerOutput, variants: number): PagePlanItem[] {
  const views = viewerViews(cam, v);
  const out: PagePlanItem[] = [];
  for (let k = 0; k < Math.max(1, variants); k++) for (const view of views) out.push({ variant: k, view });
  return out;
}

/** A linear colour as `#rrggbb`. */
function hex(rgb: readonly number[]): string {
  return `#${[0, 1, 2].map((i) => Math.round(Math.max(0, Math.min(1, linearToSrgb(rgb[i] ?? 0))) * 255).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The colour of a variant's swatch, `#rrggbb`: the base colour of the material of its main part, the biggest part (by its
 * box) that the variant shows and gives a material. Null when no part does, or its material has no base colour (the
 * variant's thumbnail stands in).
 */
export function variantSwatch(state: ProjectState, variant: ProductVariant): string | null {
  let best: { size: number; colour: readonly number[] } | null = null;
  for (const [id, look] of Object.entries(variant.nodes)) {
    const node = state.scene.nodes[id];
    if (!node || node.kind !== 'PART' || !look.visible || !look.material) continue;
    const colour = state.materials[look.material]?.params.baseColor;
    if (!colour) continue;
    const box = posedBounds(state, id);
    const size: Vec3 = isEmptyBox(box) ? [0, 0, 0] : boxSize(box);
    const volume = size[0] * size[1] * size[2];
    if (!best || volume > best.size) best = { size: volume, colour };
  }
  return best ? hex(best.colour) : null;
}
