// What the interface needs to know about downloading the sample assets (phase K7), without the network layer: the
// errors a download can end in, the progress it reports and the port main.ts fills in with io/assets.ts.

import type { AnyAsset, TextureAsset } from '../data/assets';

export type AssetErrorCode =
  /** The computer says it has no network and a file is not cached. */
  | 'offline'
  /** The request failed (no connection, or the browser refused a cross-origin answer). */
  | 'network'
  | 'http'
  /** The bytes are not the size the catalogue records. */
  | 'size'
  /** The bytes are not the file the catalogue pinned: they are thrown away. */
  | 'sha256'
  | 'cancelled'
  /** A map the catalogue names is not in the archive. */
  | 'missing';

export class AssetError extends Error {
  constructor(
    readonly code: AssetErrorCode,
    readonly file: string,
    message?: string,
  ) {
    super(message ?? `${code}: ${file}`);
  }
}

export interface AssetProgress {
  /** The file being fetched (its path in the asset) and its place among the asset's files. */
  file: string;
  index: number;
  count: number;
  /** Bytes of the whole asset done so far, and in all. */
  done: number;
  total: number;
}

export interface LoadOptions {
  signal?: AbortSignal;
  onProgress?: (p: AssetProgress) => void;
}

/** What the interface asks of the downloader. */
export interface AssetsPort {
  /** Whether every file of the asset is in the cache (and intact). */
  isCached(asset: AnyAsset): Promise<boolean>;
  /** Every file of the asset, by its path, fetched or from the cache; throws an `AssetError`. */
  load(asset: AnyAsset, opts?: LoadOptions): Promise<Map<string, Uint8Array>>;
  /** A file the person downloaded by hand (the single zip of a texture): checked like a download, then cached. */
  adopt(asset: AnyAsset, bytes: Uint8Array): Promise<void>;
  /** The three maps of a texture asset out of its zip, by slot. */
  textureMaps(asset: TextureAsset, files: Map<string, Uint8Array>): Promise<{ color: Uint8Array; normal: Uint8Array; roughness: Uint8Array }>;
  /** Whether the computer says it has a network. */
  online(): boolean;
}
