// The sample assets browser's commands (phase K7): open and close it, bring a downloaded model through the normal
// importers (the glTF reader, with its sheet, units and undo) and put a downloaded texture into the three slots of the
// selected material in one undo entry. The download itself is io/assets.ts through `services.assets`; a failure comes
// back as an `AssetError` and `assetErrorText` says it in words.

import { AssetError, type AssetProgress } from '../core/assets';
import type { ImageRef } from '../core/images';
import type { MaterialId } from '../core/materials';
import { newSlot, type TextureSlotKey } from '../core/textures';
import { modelAsset, textureAsset, type AnyAsset } from '../data/assets';
import { importFiles, pickFiles } from './commands';
import { materialLabel, dyn } from './names';
import type { Ctx } from './reactive';
import { L, lbl, t } from './strings';
import { readTextureFile } from './texture-commands';

export function openAssetsBrowser(ctx: Ctx, kind: 'models' | 'textures', material?: string): void {
  ctx.ui.set({ assetsBrowser: { kind, ...(material ? { material } : {}) } });
}

export function closeAssetsBrowser(ctx: Ctx): void {
  if (ctx.ui.get().assetsBrowser) ctx.ui.set({ assetsBrowser: null });
}

/** The sentence for a download that did not end well. */
export function assetErrorText(err: unknown, asset: AnyAsset): string {
  const name = lbl(asset.label);
  if (!(err instanceof AssetError)) return t('assets.error.other', { name });
  const source = asset.source === 'polyhaven' ? 'Poly Haven' : 'ambientCG';
  switch (err.code) {
    case 'offline':
      return t('assets.error.offline', { name });
    case 'network':
      return t(asset.source === 'ambientcg' ? 'assets.error.blocked' : 'assets.error.network', { name, source });
    case 'http':
      return t('assets.error.http', { name, source });
    case 'size':
    case 'sha256':
      return t('assets.error.hash', { name });
    case 'missing':
      return t('assets.error.missing', { name });
    case 'cancelled':
      return t('assets.error.cancelled', { name });
  }
}

const baseName = (path: string): string => path.split('/').pop() ?? path;

function fileOf(name: string, bytes: Uint8Array, type = ''): File {
  return new File([bytes as Uint8Array<ArrayBuffer>], name, { type });
}

/**
 * Downloads a model (or takes it from the cache) and sends it through the importers like a file dropped with its
 * buffer and images: the import sheet appears, nothing reaches the scene before Import. Throws an `AssetError`.
 */
export async function addSampleModel(ctx: Ctx, key: string, opts: { signal?: AbortSignal; onProgress?: (p: AssetProgress) => void } = {}): Promise<void> {
  const asset = modelAsset(key);
  const port = ctx.services.assets;
  if (!asset || !port) throw new AssetError('missing', key);
  const files = await port.load(asset, opts);
  const picked: File[] = [];
  for (const f of asset.files) {
    const bytes = files.get(f.path);
    if (!bytes) throw new AssetError('missing', f.path);
    picked.push(fileOf(baseName(f.path), bytes));
  }
  // The model first, then its buffer and images: importFiles pairs them as it does for files dropped together.
  picked.sort((a, b) => Number(b.name.toLowerCase().endsWith('.gltf')) - Number(a.name.toLowerCase().endsWith('.gltf')));
  closeAssetsBrowser(ctx);
  await importFiles(ctx, picked);
}

const SLOTS: readonly { slot: TextureSlotKey; map: 'color' | 'normal' | 'roughness' }[] = [
  { slot: 'color', map: 'color' },
  { slot: 'normal', map: 'normal' },
  { slot: 'roughness', map: 'roughness' },
];

/**
 * Downloads a texture set and puts its colour, normal and roughness maps into the material's slots, one undo entry.
 * `zip` is a file the person downloaded by hand (when the browser blocks the download): it is checked like a download.
 * Throws an `AssetError`; false when the material is gone or an image cannot be a texture (the toast says why).
 */
export async function applySampleTexture(ctx: Ctx, key: string, material: MaterialId, opts: { signal?: AbortSignal; onProgress?: (p: AssetProgress) => void; zip?: File } = {}): Promise<boolean> {
  const asset = textureAsset(key);
  const port = ctx.services.assets;
  if (!asset || !port) throw new AssetError('missing', key);
  if (opts.zip) await port.adopt(asset, new Uint8Array(await opts.zip.arrayBuffer()));
  const maps = await port.textureMaps(asset, await port.load(asset, opts));
  const m = ctx.store.get().materials[material];
  if (!m) return false;
  const refs: { slot: TextureSlotKey; ref: ImageRef }[] = [];
  for (const { slot, map } of SLOTS) {
    const ref = await readTextureFile(ctx, fileOf(baseName(asset.maps[map]), maps[map], 'image/jpeg'));
    if (!ref) return false;
    refs.push({ slot, ref });
  }
  ctx.store.transaction(L('undo.assetTexture', { name: asset.label.en, material: materialLabel(m) }), () => {
    for (const { slot, ref } of refs) {
      const prev = ctx.store.get().materials[material]?.textures[slot];
      ctx.store.dispatch({ type: 'texture/setSlot', material, slot, value: prev ? { ...prev, image: ref } : newSlot(slot, ref), label: L('undo.assetTexture', { name: asset.label.en, material: materialLabel(m) }) });
    }
  });
  closeAssetsBrowser(ctx);
  return true;
}

/** The zip of a texture the person downloaded from the source site, chosen with the file picker. */
export async function pickTextureZip(): Promise<File | null> {
  const [file] = await pickFiles('.zip,application/zip');
  return file ?? null;
}

/** The kind's word in the current language. */
export const kindLabel = (kind: string): string => t(dyn(`assets.kind.${kind}`));
