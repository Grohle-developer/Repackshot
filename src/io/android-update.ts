// Installing a new version from inside the Android tablet app: the page's side of `RepackshotAndroid`'s update
// methods (packaging/android/.../Updater.java). The app downloads the APK of the release and its SHA256SUMS.txt,
// checks the sum, checks that the package is Repackshot's and newer, and hands it to Android's own installer, which
// asks the person, closes the app and puts the new version in place. The page asks and follows, exactly as it does
// with the desktop launcher (core/updates.ts `InstallerPort`, ui/updates.ts). Each method answers a JSON text: an
// update status (`parseInstallStatus`), or `{ "refused": "<code>", "message": "…" }` when the app will not start.

import { NativeError } from './native';
import { parseInstallStatus, type InstallRequest, type InstallerPort, type InstallStatus } from '../core/updates';

/** The update methods of `window.RepackshotAndroid` (an app from before them has none). */
export interface AndroidUpdateBridge {
  updateStatus(): string;
  updateInstall(tag: string, assetUrl: string, sumsUrl: string, size: number): string;
  updateCancel(): string;
}

/** The app's update methods when this page runs inside an Android app that has them; else null. */
export function androidUpdater(win: unknown = globalThis): AndroidUpdateBridge | null {
  const b = (win as { RepackshotAndroid?: Partial<AndroidUpdateBridge> } | null)?.RepackshotAndroid;
  return b && typeof b.updateStatus === 'function' && typeof b.updateInstall === 'function' && typeof b.updateCancel === 'function' ? (b as AndroidUpdateBridge) : null;
}

function read(text: unknown): InstallStatus {
  let raw: unknown;
  try {
    raw = JSON.parse(String(text));
  } catch {
    throw new NativeError(502, 'bad-answer', 'the app answered with something that is not JSON');
  }
  if (raw && typeof raw === 'object' && typeof (raw as { refused?: unknown }).refused === 'string') {
    const r = raw as { refused: string; message?: unknown };
    throw new NativeError(409, r.refused, typeof r.message === 'string' ? r.message : r.refused);
  }
  const status = parseInstallStatus(raw);
  if (!status) throw new NativeError(502, 'bad-answer', 'the app answered with something that is not an update status');
  return status;
}

/** The Android app as the interface's installer. The bridge's calls are synchronous; the port's are promises. */
export class AndroidInstaller implements InstallerPort {
  constructor(private readonly bridge: AndroidUpdateBridge) {}

  async status(): Promise<InstallStatus> {
    return read(this.bridge.updateStatus());
  }

  async install(req: InstallRequest): Promise<InstallStatus> {
    return read(this.bridge.updateInstall(req.tag, req.assetUrl, req.sumsUrl, req.size ?? 0));
  }

  async cancel(): Promise<InstallStatus> {
    return read(this.bridge.updateCancel());
  }
}
