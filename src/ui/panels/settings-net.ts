// Settings ▸ Render engine ▸ Render across computers (phase Y13). Two rows, both only in the desktop application:
// *Help other computers render* (this computer offers itself, shows a pairing code, lists who may send work to it)
// and *Render with paired computers* (pair with a helper by its address and code, check it, forget it, and what the
// last shared render did). Nothing is found by itself: the address is typed. The launcher says what is true; the
// page only shows it, and says that the project travels unencrypted (docs/NETWORK-RENDER.md).

import { helperAddressOf, normaliseCode, reportWords, showCode, validHelperPort, type NetPeer, type NetPort, type NetStatus } from '../../core/net-render';
import { toggle } from '../components/controls';
import { h } from '../dom';
import type { Ctx } from '../reactive';
import { t } from '../strings';
import type { SettingsHooks } from './settings-sections';
import { rowShell } from './settings-rows';

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const button = (label: string, onclick: () => void, primary = false) => h('button', { type: 'button', class: primary ? 'btn btn-primary' : 'btn', onclick }, label);

/** A list of computers with a Forget button each (and, for helpers, Check). */
function peerList(list: readonly NetPeer[], none: string, actions: (p: NetPeer) => HTMLElement[]): HTMLElement {
  if (list.length === 0) return h('p', { class: 'note', 'data-net': 'none' }, none);
  return h(
    'ul',
    { class: 'sw-net-peers' },
    ...list.map((p) => h('li', { class: 'sw-inline', 'data-peer': p.id }, h('span', { class: 'sw-value-text' }, p.addr ? `${p.name} · ${p.addr}` : p.name), ...actions(p))),
  );
}

/** *Help other computers render*: the switch, the port, the pairing code and the computers that may send work here. */
function helpRow(ctx: Ctx): HTMLElement | null {
  const net = ctx.services.net;
  if (!net) return null;
  let status: NetStatus | null = null;
  const body = h('div', { class: 'sw-net', 'data-net': 'help' });
  const message = h('p', { class: 'note', role: 'status', 'aria-live': 'polite', 'data-net': 'message' });
  const sw = toggle(false, (on) => void change(on), t('set.engine.netHelp'));
  const port = h('input', { type: 'number', class: 'sw-text-input', min: '1024', max: '65535', 'aria-label': t('net.port'), 'data-net': 'port' }) as HTMLInputElement;
  const parts = rowShell('engine.netHelp', { aux: t('set.engine.netHelp.aux'), control: sw.el, wide: true });
  parts.el.append(body, message);

  const apply = (s: NetStatus) => {
    status = s;
    sw.set(s.helperOn);
    if (document.activeElement !== port) port.value = String(s.port);
    port.disabled = s.helperOn;
    draw();
  };
  const run = async (work: (n: NetPort) => Promise<NetStatus>) => {
    message.textContent = '';
    try {
      apply(await work(net));
    } catch (err) {
      message.textContent = messageOf(err);
      try {
        apply(await net.status());
      } catch {
        /* the message above says what failed */
      }
    }
  };
  const change = async (on: boolean) => {
    const p = Number(port.value);
    if (on && !validHelperPort(p)) {
      message.textContent = t('net.port.invalid');
      sw.set(false);
      return;
    }
    await run((n) => n.setHelper(on, on ? p : undefined));
  };
  const draw = () => {
    const s = status;
    if (!s) return;
    const kids: (Node | null)[] = [h('label', { class: 'sw-inline' }, h('span', { class: 'note' }, t('net.port')), port)];
    if (s.helperOn) {
      kids.push(h('p', { class: 'sw-value-text', 'data-net': 'listening' }, s.address ? t('net.listening', { address: s.address }) : t('net.listeningPort', { port: s.port })));
      kids.push(h('p', { class: 'note', 'data-net': 'unencrypted' }, t('net.unencrypted')));
      kids.push(h('div', { class: 'sw-inline' }, button(t('net.code.show'), () => void run((n) => n.openCode()))));
      if (s.code) kids.push(h('p', { class: 'sw-net-code', 'data-net': 'code' }, h('code', { translate: 'no' }, showCode(s.code.code)), h('span', { class: 'note' }, ` ${t('net.code.valid', { s: s.code.seconds })} · ${t('net.code.hint')}`)));
    } else {
      kids.push(h('p', { class: 'note', 'data-net': 'off' }, t('net.helperOff')));
    }
    kids.push(h('h5', { class: 'sw-sc-title aux' }, t('net.clients')));
    kids.push(peerList(s.clients, t('net.clients.none'), (p) => [button(t('net.forget'), () => void net.forgetClient(p.id).then(() => run((n) => n.status())).catch((e) => (message.textContent = messageOf(e))))]));
    body.replaceChildren(...kids.filter((k): k is Node => k !== null));
  };
  void net.status().then(apply, (e) => (message.textContent = messageOf(e)));
  return parts.el;
}

/** *Render with paired computers*: use them, pair, check, forget, and what the last shared render did. */
function useRow(ctx: Ctx): HTMLElement | null {
  const net = ctx.services.net;
  if (!net) return null;
  let status: NetStatus | null = null;
  const body = h('div', { class: 'sw-net', 'data-net': 'use' });
  const message = h('p', { class: 'note', role: 'status', 'aria-live': 'polite', 'data-net': 'message' });
  const sw = toggle(true, (on) => void run((n) => n.setUse(on)), t('set.engine.netUse'));
  const address = h('input', { type: 'text', class: 'sw-text-input', placeholder: '192.168.1.20:47870', 'aria-label': t('net.pair.address'), autocomplete: 'off', spellcheck: 'false', 'data-net': 'address' }) as HTMLInputElement;
  const code = h('input', { type: 'text', class: 'sw-text-input', placeholder: 'ABCD-EFGH', 'aria-label': t('net.pair.code'), autocomplete: 'off', spellcheck: 'false', maxlength: '16', 'data-net': 'pair-code' }) as HTMLInputElement;
  const parts = rowShell('engine.netUse', { aux: t('set.engine.netUse.aux'), control: sw.el, wide: true });
  parts.el.append(body, message);

  const apply = (s: NetStatus) => {
    status = s;
    sw.set(s.use);
    draw();
  };
  const run = async (work: (n: NetPort) => Promise<NetStatus>) => {
    message.textContent = '';
    try {
      apply(await work(net));
    } catch (err) {
      message.textContent = messageOf(err);
      try {
        apply(await net.status());
      } catch {
        /* the message above says what failed */
      }
    }
  };
  const pair = async () => {
    const addr = helperAddressOf(address.value);
    const normal = normaliseCode(code.value);
    if (!addr) {
      message.textContent = t('net.pair.badAddress');
      return;
    }
    if (!normal) {
      message.textContent = t('net.pair.badCode');
      return;
    }
    try {
      const before = new Set((status?.helpers ?? []).map((p) => p.id));
      const s = await net.pair(addr, normal);
      const added = s.helpers.find((p) => !before.has(p.id));
      apply(s);
      code.value = '';
      message.textContent = t('net.pair.done', { name: added?.name ?? addr });
    } catch (err) {
      message.textContent = t('net.pair.failed', { reason: messageOf(err) });
    }
  };
  const check = async (p: NetPeer) => {
    message.textContent = t('net.check.running', { name: p.name });
    try {
      const r = await net.check(p.id);
      message.textContent = r.threads === null ? t('net.check.ok', { name: p.name, ms: r.ms }) : t('net.check.okThreads', { name: p.name, ms: r.ms, threads: r.threads });
    } catch (err) {
      message.textContent = t('net.check.failed', { name: p.name, reason: messageOf(err) });
    }
  };
  const draw = () => {
    const s = status;
    if (!s) return;
    const kids: Node[] = [];
    kids.push(
      peerList(s.helpers, t('net.helpers.none'), (p) => [
        button(t('net.check'), () => void check(p)),
        button(t('net.forget'), () => void net.forgetHelper(p.id).then(() => run((n) => n.status())).catch((e) => (message.textContent = messageOf(e)))),
      ]),
    );
    kids.push(h('h5', { class: 'sw-sc-title aux' }, t('net.pair.title')));
    kids.push(h('p', { class: 'note' }, t('net.pair.how')));
    kids.push(h('div', { class: 'sw-inline' }, address, code, button(t('net.pair.button'), () => void pair(), true)));
    kids.push(h('p', { class: 'note', 'data-net': 'unencrypted' }, t('net.unencrypted')));
    if (s.last) {
      const w = reportWords(s.last);
      kids.push(h('p', { class: 'note tabular', 'data-net': 'report' }, t(w.key, w.params)));
    }
    body.replaceChildren(...kids);
  };
  void net.status().then(apply, (e) => (message.textContent = messageOf(e)));
  return parts.el;
}

export const NET_HOOKS: SettingsHooks = {
  rows: {
    'engine.netHelp': helpRow,
    'engine.netUse': useRow,
  },
};
