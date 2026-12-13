// The page's side of the launcher's live link (Y12, rt-app/src/link.rs): what the launcher says of it, the models a
// modelling program sent and the ones the page has used. Every call carries the launcher's token, as all of /api/* do;
// the add-on has its own token and its own routes, which the page never uses.

import type { IncomingModel, LinkPort, LinkStatus } from '../core/live-link';
import { NativeError, type NativeClient } from './native';

export class LauncherLink implements LinkPort {
  constructor(private readonly native: NativeClient) {}

  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await this.native.request(path, init);
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!res.ok) {
      const e = (body ?? {}) as { error?: string; message?: string };
      throw new NativeError(res.status, e.error ?? 'http', e.message ?? `${res.status}`);
    }
    return body as T;
  }

  async status(): Promise<LinkStatus> {
    const s = await this.json<{ enabled: boolean; pairingFile: string; addonSeconds?: number }>('/api/link/status');
    return { enabled: s.enabled, pairingFile: s.pairingFile, addonSeconds: typeof s.addonSeconds === 'number' ? s.addonSeconds : null };
  }

  events(after: number): Promise<{ enabled: boolean; seq: number; events: IncomingModel[] }> {
    return this.json(`/api/link/events?after=${Math.max(0, Math.floor(after))}`);
  }

  async file(seq: number): Promise<Blob> {
    const res = await this.native.request(`/api/link/incoming/${Math.floor(seq)}`);
    if (!res.ok) throw new NativeError(res.status, 'http', `${res.status}`);
    return res.blob();
  }

  async drop(seq: number): Promise<void> {
    const res = await this.native.request(`/api/link/incoming/${Math.floor(seq)}`, { method: 'DELETE' });
    // Already gone is as good as dropped.
    if (!res.ok && res.status !== 404) throw new NativeError(res.status, 'http', `${res.status}`);
  }

  async setEnabled(on: boolean): Promise<void> {
    await this.json('/api/link/enabled', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: on }) });
  }

  async pairAgain(): Promise<void> {
    await this.json('/api/link/rotate', { method: 'POST' });
  }
}
