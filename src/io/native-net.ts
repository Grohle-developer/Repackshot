// The page's side of the launcher's network render (Y13, rt-app/src/net/): what it says of the helper, the paired
// computers and the last shared render, and the few things the person can do. Every call carries the launcher's token
// like all of /api/*. The keys of the pairs never reach the page: the launcher signs the requests itself.

import { parseNetStatus, type NetPort, type NetStatus } from '../core/net-render';
import { NativeError, type NativeClient } from './native';

export class LauncherNet implements NetPort {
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

  private post(path: string, body?: unknown): Promise<NetStatus> {
    return this.json<unknown>(path, { method: 'POST', ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) }).then(parseNetStatus);
  }

  async status(): Promise<NetStatus> {
    return parseNetStatus(await this.json<unknown>('/api/net/status'));
  }

  setHelper(on: boolean, port?: number): Promise<NetStatus> {
    return this.post('/api/net/helper', { enabled: on, ...(port !== undefined ? { port } : {}) });
  }

  openCode(): Promise<NetStatus> {
    return this.post('/api/net/code');
  }

  setUse(on: boolean): Promise<NetStatus> {
    return this.post('/api/net/use', { enabled: on });
  }

  pair(address: string, code: string): Promise<NetStatus> {
    return this.post('/api/net/pair', { address, code });
  }

  async forgetHelper(id: string): Promise<void> {
    await this.forget(`/api/net/helpers/${encodeURIComponent(id)}`);
  }

  async forgetClient(id: string): Promise<void> {
    await this.forget(`/api/net/clients/${encodeURIComponent(id)}`);
  }

  private async forget(path: string): Promise<void> {
    const res = await this.native.request(path, { method: 'DELETE' });
    // Already gone is as good as forgotten.
    if (!res.ok && res.status !== 404) throw new NativeError(res.status, 'http', `${res.status}`);
  }

  async check(id: string): Promise<{ ms: number; threads: number | null }> {
    const r = await this.json<{ ms?: number; threads?: number }>(`/api/net/helpers/${encodeURIComponent(id)}/check`, { method: 'POST' });
    return { ms: typeof r.ms === 'number' ? r.ms : 0, threads: typeof r.threads === 'number' ? r.threads : null };
  }
}
