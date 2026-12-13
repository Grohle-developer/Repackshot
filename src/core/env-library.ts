// The environment gallery's model (phase W2): the 39 recipes of src/data/environments.ts and the eight preloaded
// panoramas of src/data/hdris.ts as one list of items, grouped by kind, with a search that reads the names in both
// languages, the purpose and the key. No interface in here: the Environment section (ui/panels/insp-scene.ts) draws it.

import { ENV_GROUPS, ENV_RECIPES, type EnvGroup } from '../data/environments';
import { HDRI_LIBRARY } from '../data/hdris';
import type { Label } from '../data/types';

/** The widths a map is offered at when it is saved (the engine keeps up to 4096). */
export const ENV_WIDTHS: readonly number[] = [512, 1024, 2048, 4096];
export const DEFAULT_EXPORT_WIDTH = 2048;
export type EnvExportFormat = 'HDR' | 'EXR';
export const ENV_EXPORT_FORMATS: readonly EnvExportFormat[] = ['EXR', 'HDR'];

/** What a gallery group is: a recipe group, or the preloaded panoramas. */
export type GalleryGroup = EnvGroup | 'PANORAMA';
export const GALLERY_GROUPS: readonly GalleryGroup[] = [...ENV_GROUPS, 'PANORAMA'];

export interface GalleryItem {
  /** `RECIPE:<key>` or `PANORAMA:<key>`: unique across the gallery. */
  id: string;
  kind: 'RECIPE' | 'PANORAMA';
  key: string;
  group: GalleryGroup;
  label: Label;
  purpose: Label;
  /** The thumbnail under public/, relative to the app's base. */
  thumb: string;
}

/** The file a recipe is applied as, and recognised by (it is the HDRI's name in the project). */
export function recipeFileName(key: string): string {
  return `repackshot-env-${key.toLowerCase()}.hdr`;
}

/** The recipe key an HDRI file name stands for, or null when it is not one of ours. */
export function recipeOfFileName(name: string | undefined | null): string | null {
  const m = /^repackshot-env-(.+)\.hdr$/.exec(name ?? '');
  if (!m) return null;
  const r = ENV_RECIPES.find((x) => x.key.toLowerCase() === m[1]);
  return r ? r.key : null;
}

/** The thumbnail of a recipe under public/thumbs/environments/. */
export function recipeThumb(key: string): string {
  return `thumbs/environments/${key.toLowerCase()}.png`;
}

export function galleryItems(): GalleryItem[] {
  const recipes = ENV_RECIPES.map((r): GalleryItem => ({ id: `RECIPE:${r.key}`, kind: 'RECIPE', key: r.key, group: r.group, label: r.label, purpose: r.purpose, thumb: recipeThumb(r.key) }));
  const panoramas = HDRI_LIBRARY.map(
    (e): GalleryItem => ({
      id: `PANORAMA:${e.key}`,
      kind: 'PANORAMA',
      key: e.key,
      group: 'PANORAMA',
      label: e.label,
      purpose: { en: `Photograph by ${Object.keys(e.authors).join(', ')}, ${e.licence}.`, es: `Fotografía de ${Object.keys(e.authors).join(', ')}, ${e.licence}.` },
      thumb: `hdris/${e.thumb}`,
    }),
  );
  return [...recipes, ...panoramas];
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** The items a query keeps: every word of it is in the name (either language), the purpose, the key or the group's word. */
export function searchGallery(items: readonly GalleryItem[], query: string, groupWords: Partial<Record<GalleryGroup, string>> = {}): GalleryItem[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...items];
  return items.filter((it) => {
    const hay = fold([it.label.en, it.label.es, it.purpose.en, it.purpose.es, it.key.replace(/_/g, ' '), groupWords[it.group] ?? ''].join(' '));
    return words.every((w) => hay.includes(w));
  });
}

/** The items of each group in gallery order, leaving out the groups with none. */
export function groupGallery(items: readonly GalleryItem[]): { group: GalleryGroup; items: GalleryItem[] }[] {
  return GALLERY_GROUPS.map((group) => ({ group, items: items.filter((i) => i.group === group) })).filter((g) => g.items.length > 0);
}
