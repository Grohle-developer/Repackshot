// Rendering across computers (phase Y13), the page's side: what the desktop launcher says of it (rt-app/src/net/), the
// pairing code and address a person types, and the words that say what a shared render did. The launcher does the
// sharing (the queue's tiles go to the paired helpers and the local engine alike, a helper that fails gives its tiles
// back) and checks every request; the page only asks it, and shows what it answers.
//
// Privacy, as the design says (docs/NETWORK-RENDER.md): off until the person turns it on; only computers paired with a
// code shown on the helper; addresses typed, never found by broadcasting; traffic signed but not encrypted.

/** The port a helper listens on unless the person chose another (rt-app/src/net/mod.rs `DEFAULT_PORT`). */
export const NET_DEFAULT_PORT = 47870;

/** Characters of a pairing code (the launcher's alphabet leaves out 0, O, 1 and I). */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 8;

export interface NetPeer {
  id: string;
  name: string;
  /** A helper's address as it was typed (`host:port`); absent for a computer that may send work here. */
  addr?: string;
}

/** What the last shared render did (the launcher's report). */
export interface NetReport {
  /** Helpers asked. */
  helpers: number;
  /** Tiles that came back from helpers. */
  remote: number;
  /** Tiles this computer rendered. */
  local: number;
  /** Helpers dropped during the render. */
  dropped: number;
}

export interface NetStatus {
  name: string;
  /** This computer offers itself as a render helper. */
  helperOn: boolean;
  port: number;
  /** Where the other computers reach it (`192.168.1.20:47870`), when the launcher can tell. */
  address: string | null;
  /** The pairing code on offer, with the seconds it has left. */
  code: { code: string; seconds: number } | null;
  /** Renders from the queue ask the paired helpers. */
  use: boolean;
  /** Computers that may send work here. */
  clients: NetPeer[];
  /** Computers this one sends work to. */
  helpers: NetPeer[];
  last: NetReport | null;
  /** What goes over the network is signed but not encrypted (always true: there is no TLS in the engine). */
  unencrypted: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function peers(raw: unknown): NetPeer[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isObj).flatMap((p) => (str(p.id) ? [{ id: str(p.id), name: str(p.name) || str(p.id), ...(str(p.addr) ? { addr: str(p.addr) } : {}) }] : []));
}

/** The launcher's `GET /api/net/status`, read defensively (a newer launcher may add fields; a wrong one yields none). */
export function parseNetStatus(raw: unknown): NetStatus {
  const r = isObj(raw) ? raw : {};
  const helper = isObj(r.helper) ? r.helper : {};
  const code = isObj(r.code) && str(r.code.code) ? { code: str(r.code.code), seconds: Math.max(0, Math.floor(num(r.code.seconds))) } : null;
  const last = isObj(r.last) ? { helpers: num(r.last.helpers), remote: num(r.last.remote), local: num(r.last.local), dropped: num(r.last.dropped) } : null;
  return {
    name: str(r.name),
    helperOn: helper.enabled === true,
    port: num(helper.port, NET_DEFAULT_PORT),
    address: str(helper.address) || null,
    code,
    use: r.use !== false,
    clients: peers(r.clients),
    helpers: peers(r.helpers),
    last,
    // Whatever the launcher says, nothing here is encrypted: a launcher that left the field out is not trusted to mean otherwise.
    unencrypted: true,
  };
}

/** A pairing code as typed (spaces, dashes and case ignored): the eight characters, or null when it cannot be one. */
export function normaliseCode(text: string): string | null {
  const code = text.replace(/[\s-]/g, '').toUpperCase();
  return code.length === CODE_LENGTH && [...code].every((c) => CODE_ALPHABET.includes(c)) ? code : null;
}

/** A code for the eyes, `ABCD-EFGH`. */
export function showCode(code: string): string {
  return code.length === CODE_LENGTH ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/**
 * A helper's address as typed: `host:port`, `host` alone (the default port), an IPv4 or `[IPv6]:port`. Null when it is
 * not one. The launcher checks that it is on the local network when it connects; this only checks the shape.
 */
export function parseHelperAddress(text: string): { host: string; port: number } | null {
  const t = text.trim();
  if (!t || t.length > 255 || /[\s/\\@?#]/.test(t)) return null;
  const v6 = /^\[([0-9a-fA-F:.]+)\](?::(\d{1,5}))?$/.exec(t);
  const m = v6 ?? /^([A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?)(?::(\d{1,5}))?$/.exec(t);
  if (!m) return null;
  const host = m[1]!;
  const portText = v6 ? m[2] : m[3];
  const port = portText === undefined ? NET_DEFAULT_PORT : Number(portText);
  return port >= 1 && port <= 65535 ? { host, port } : null;
}

/** `host:port` as the launcher is sent it (the default port made explicit). */
export function helperAddressOf(text: string): string | null {
  const a = parseHelperAddress(text);
  if (!a) return null;
  return a.host.includes(':') ? `[${a.host}]:${a.port}` : `${a.host}:${a.port}`;
}

/** Whether a helper port is one a person may choose (not a system port). */
export function validHelperPort(n: number): boolean {
  return Number.isInteger(n) && n >= 1024 && n <= 65535;
}

/** The share of tiles that came from other computers, 0 to 1 (0 when none was shared). */
export function remoteShare(r: NetReport | null): number {
  if (!r) return 0;
  const total = r.remote + r.local;
  return total > 0 ? r.remote / total : 0;
}

/** Which sentence says what the last shared render did (strings `net.report.*`), with its numbers. */
export function reportWords(r: NetReport): { key: 'net.report.none' | 'net.report.shared' | 'net.report.dropped'; params: { remote: number; total: number; helpers: number; dropped: number } } {
  const total = r.remote + r.local;
  const params = { remote: r.remote, total, helpers: r.helpers, dropped: r.dropped };
  if (r.dropped > 0) return { key: 'net.report.dropped', params };
  return { key: r.remote > 0 ? 'net.report.shared' : 'net.report.none', params };
}

/** The page's calls to the launcher (io/native-net.ts). */
export interface NetPort {
  status(): Promise<NetStatus>;
  /** Turns *Help other computers render* on or off (the launcher opens or closes its port); `port` changes it. */
  setHelper(on: boolean, port?: number): Promise<NetStatus>;
  /** Shows a new pairing code on this helper. */
  openCode(): Promise<NetStatus>;
  /** Renders from the queue ask the paired helpers, or not. */
  setUse(on: boolean): Promise<NetStatus>;
  /** Pairs with the helper at `address` using the code shown there. Rejects with the launcher's reason. */
  pair(address: string, code: string): Promise<NetStatus>;
  forgetHelper(id: string): Promise<void>;
  forgetClient(id: string): Promise<void>;
  /** Asks a helper whether it answers (and with which key it was paired): its round trip in milliseconds. */
  check(id: string): Promise<{ ms: number; threads: number | null }>;
}
