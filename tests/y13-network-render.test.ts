// Y13: rendering across computers, the page's side. The launcher shares the tiles of a still (and of each frame of an
// animation) with the computers paired with it, signs every request, and gives work back when a helper drops out; its
// tests are rt-app/tests/net.rs (pairing, signatures, the closed port, two launchers rendering bit for bit as one, a
// helper that goes away). What the page owns is tested here: reading what the launcher says, the code and address a
// person types, the words of a shared render, the settings rows, the strings (both languages, and the unencrypted
// warning) and that only the queue's final renders ask for helpers.

import { describe, expect, it } from 'vitest';
import { CODE_ALPHABET, CODE_LENGTH, helperAddressOf, NET_DEFAULT_PORT, normaliseCode, parseHelperAddress, parseNetStatus, remoteShare, reportWords, showCode, validHelperPort } from '../src/core/net-render';
import { rowShownHere, SETTING_ROWS } from '../src/core/settings';
import { createInitialState } from '../src/core/store';
import { NativeEngine } from '../src/render/native';
import { FRAME_HEADER, FLAG_DONE } from '../src/render/native';
import { CUSTOM_ROW_IDS } from '../src/ui/panels/settings-window';
import { STRINGS, setLang, t, type StringKey } from '../src/ui/strings';

describe('what the launcher says', () => {
  it('is read defensively', () => {
    const s = parseNetStatus({
      api: 1,
      name: 'STUDIO-PC',
      helper: { enabled: true, port: 47871, address: '192.168.1.20:47871' },
      use: false,
      code: { code: 'ABCD-EFGH', seconds: 281.7 },
      clients: [{ id: 'c1', name: 'Laptop' }, { name: 'no id' }, 7],
      helpers: [{ id: 'h1', name: 'Mac mini', addr: '192.168.1.30:47870' }],
      last: { helpers: 1, remote: 4, local: 2, dropped: 0 },
      unencrypted: false,
    });
    expect(s).toMatchObject({ name: 'STUDIO-PC', helperOn: true, port: 47871, address: '192.168.1.20:47871', use: false });
    expect(s.code).toEqual({ code: 'ABCD-EFGH', seconds: 281 });
    expect(s.clients).toEqual([{ id: 'c1', name: 'Laptop' }]);
    expect(s.helpers).toEqual([{ id: 'h1', name: 'Mac mini', addr: '192.168.1.30:47870' }]);
    expect(s.last).toEqual({ helpers: 1, remote: 4, local: 2, dropped: 0 });
    // Whatever it says, nothing travels encrypted.
    expect(s.unencrypted).toBe(true);
  });

  it('is off, with nothing paired, for an answer that says nothing', () => {
    for (const raw of [null, undefined, 'x', {}, { helper: 3 }]) {
      expect(parseNetStatus(raw)).toMatchObject({ helperOn: false, port: NET_DEFAULT_PORT, address: null, code: null, use: true, clients: [], helpers: [], last: null, unencrypted: true });
    }
  });
});

describe('the pairing code and the address a person types', () => {
  it('reads a code as typed, and shows it as the launcher does', () => {
    expect(CODE_LENGTH).toBe(8);
    expect(normaliseCode('abcd-efgh')).toBe('ABCDEFGH');
    expect(normaliseCode(' abcd efgh ')).toBe('ABCDEFGH');
    expect(normaliseCode('ABCD-EFG')).toBeNull();
    expect(normaliseCode('ABCD-EFG0')).toBeNull();
    expect(normaliseCode('ABCDEFGHJ')).toBeNull();
    expect(showCode('ABCDEFGH')).toBe('ABCD-EFGH');
    expect(showCode('short')).toBe('short');
    for (const c of '0O1I') expect(CODE_ALPHABET).not.toContain(c);
    expect(CODE_ALPHABET).toHaveLength(32);
  });

  it('takes host:port, a host alone (the default port) and [IPv6]:port, and nothing odd', () => {
    expect(parseHelperAddress('192.168.1.20:47871')).toEqual({ host: '192.168.1.20', port: 47871 });
    expect(parseHelperAddress(' studio-pc.local ')).toEqual({ host: 'studio-pc.local', port: NET_DEFAULT_PORT });
    expect(parseHelperAddress('[fe80::1]:5000')).toEqual({ host: 'fe80::1', port: 5000 });
    for (const bad of ['', 'host:0', 'host:70000', 'host:abc', 'http://host:1', 'a b', 'host/path', 'user@host', '[::1', ':47870', 'x'.repeat(300)]) expect(parseHelperAddress(bad), bad).toBeNull();
    expect(helperAddressOf('10.0.0.5')).toBe(`10.0.0.5:${NET_DEFAULT_PORT}`);
    expect(helperAddressOf('[::1]:6000')).toBe('[::1]:6000');
    expect(helperAddressOf('nope nope')).toBeNull();
  });

  it('keeps the helper port out of the system ports', () => {
    expect(validHelperPort(NET_DEFAULT_PORT)).toBe(true);
    for (const p of [0, 80, 1023, 65536, 1.5, Number.NaN]) expect(validHelperPort(p), String(p)).toBe(false);
  });
});

describe('what a shared render says it did', () => {
  it('counts the share that came from other computers', () => {
    expect(remoteShare(null)).toBe(0);
    expect(remoteShare({ helpers: 1, remote: 0, local: 0, dropped: 0 })).toBe(0);
    expect(remoteShare({ helpers: 2, remote: 3, local: 1, dropped: 0 })).toBe(0.75);
  });

  it('says it in the right sentence, and a dropped helper is said', () => {
    expect(reportWords({ helpers: 1, remote: 4, local: 2, dropped: 0 })).toEqual({ key: 'net.report.shared', params: { remote: 4, total: 6, helpers: 1, dropped: 0 } });
    expect(reportWords({ helpers: 1, remote: 0, local: 6, dropped: 0 }).key).toBe('net.report.none');
    expect(reportWords({ helpers: 1, remote: 2, local: 4, dropped: 1 }).key).toBe('net.report.dropped');
    expect(reportWords({ helpers: 1, remote: 0, local: 6, dropped: 1 }).key).toBe('net.report.dropped');
    setLang('es');
    expect(t('net.report.shared', { remote: 4, total: 6, helpers: 1 })).toBe('El último render: 4 de 6 teselas vinieron de 1 otro(s) ordenador(es)');
    setLang('en');
  });
});

describe('the settings', () => {
  const rows = SETTING_ROWS.filter((r) => r.block === 'network');

  it('are two rows of Render engine, only in the desktop application, drawn by their own code', () => {
    expect(rows.map((r) => r.id)).toEqual(['engine.netHelp', 'engine.netUse']);
    for (const r of rows) {
      expect(r.section).toBe('engine');
      expect(rowShownHere(r, true), r.id).toBe(true);
      expect(rowShownHere(r, false), r.id).toBe(false);
      expect(CUSTOM_ROW_IDS, r.id).toContain(r.id);
    }
  });

  it('turn nothing on by themselves: sharing is the launcher\'s switch, off until the person flips it', () => {
    // There is no setting key for it: the choice lives in the launcher (rt-app/src/net), which keeps it and opens the port.
    expect(SETTING_ROWS.filter((r) => r.kind === 'setting' && r.id.startsWith('engine.net'))).toEqual([]);
    expect(parseNetStatus({}).helperOn).toBe(false);
  });
});

describe('the strings', () => {
  const keys = (Object.keys(STRINGS.en) as StringKey[]).filter((k) => k.startsWith('net.') || k.startsWith('set.engine.net'));

  it('exist in English and Spanish, with the same {placeholders}', () => {
    expect(keys.length).toBeGreaterThan(30);
    const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    for (const k of keys) {
      expect(STRINGS.en[k], k).toBeTruthy();
      expect(STRINGS.es[k], k).toBeTruthy();
      expect(holes(STRINGS.es[k]), k).toBe(holes(STRINGS.en[k]));
    }
  });

  it('say that the project travels unencrypted, in both languages', () => {
    expect(STRINGS.en['net.unencrypted']).toMatch(/unencrypted/i);
    expect(STRINGS.es['net.unencrypted']).toMatch(/sin cifrar/i);
    expect(STRINGS.en['set.engine.netHelp.aux']).toMatch(/off until you turn it on/i);
  });

  it('name the block and both rows', () => {
    for (const k of ['set.block.network', 'set.engine.netHelp', 'set.engine.netUse'] as const) {
      expect(STRINGS.en[k], k).toBeTruthy();
      expect(STRINGS.es[k], k).toBeTruthy();
    }
  });
});

describe('which renders ask the launcher for helpers', () => {
  function frame(flags: number): ArrayBuffer {
    const buf = new ArrayBuffer(FRAME_HEADER);
    const v = new DataView(buf);
    'RPX1'.split('').forEach((c, i) => v.setUint8(i, c.charCodeAt(0)));
    [FRAME_HEADER, 1, 1, 1, 1].forEach((x, i) => v.setUint32(4 + i * 4, x, true));
    v.setUint32(28, flags, true);
    return buf;
  }

  async function render(network: boolean | undefined): Promise<string[]> {
    const posts: string[] = [];
    const sums = new Float32Array([1, 1, 1, 1]);
    const transport = {
      async request(path: string, init: RequestInit = {}) {
        if (init.method === 'POST') {
          posts.push(path);
          return new Response(JSON.stringify({ id: 9 }));
        }
        if (init.method === 'DELETE') return new Response(null, { status: 204 });
        if (path.includes('data=0')) return new Response(frame(FLAG_DONE));
        const buf = new ArrayBuffer(FRAME_HEADER + 16);
        new Uint8Array(buf).set(new Uint8Array(frame(FLAG_DONE | 16)), 0);
        new Float32Array(buf, FRAME_HEADER).set(sums);
        return new Response(buf);
      },
    };
    const source = { build: () => ({ meshKey: 'm', bytes: () => new Uint8Array([1]) }), tone: () => ({ exposureEv: 0, tonemap: 1 }) };
    const engine = new NativeEngine(transport, source, { threads: 4, isa: 'avx2' });
    engine.sync(createInitialState({ lang: 'en', theme: 'dark' }), null);
    await engine.renderPixels({ width: 1, height: 1, maxSamples: 1, maxSeconds: 0, transparent: false, ...(network === undefined ? {} : { network }) });
    return posts.filter((p) => p.includes('kind=final'));
  }

  it('the queue\'s final renders do, once they ask', async () => {
    const [post] = await render(true);
    expect(post).toContain('kind=final');
    expect(post).toContain('&network=1');
  });

  it('a render that did not ask never does', async () => {
    for (const asked of [undefined, false]) {
      const [post] = await render(asked);
      expect(post).toContain('kind=final');
      expect(post).not.toContain('network');
    }
  });
});
