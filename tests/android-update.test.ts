// Updating the Android tablet app from inside it: the package of a release for the app is its APK, the request names
// only the feed's own downloads, the app's bridge answers JSON texts that become the interface's update status (or a
// refusal, with its code), the interface follows the app as it follows the desktop launcher, and says in Android's
// terms what happens. The app is a script of answers; its Java (packaging/android/.../Updater.java) is read as text
// for what must agree with the page: the feed's address, the package's name and the manifest's permissions.

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installRequest, NO_INSTALL, packageFor, packageName, parseRelease, pickAsset, SUMS_NAME, type InstallStatus, type ReleaseInfo, type UpdateTarget } from '../src/core/updates';
import { createInitialState, createStore } from '../src/core/store';
import { UPDATE_FEED } from '../src/data/update-feed';
import { AndroidInstaller, androidUpdater, type AndroidUpdateBridge } from '../src/io/android-update';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { setLang, STRINGS } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { cancelInstall, INSTALL_POLL_MS, installFaultText, installRequestFor, installsOnAndroid, installText, installUpdate, updateTarget } from '../src/ui/updates';

beforeEach(() => {
  setLang('en');
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  setLang('en');
});

const BASE = `https://github.com/${UPDATE_FEED.owner}/${UPDATE_FEED.repo}/releases/download/v0.2.0`;
const APK = 'Repackshot-0.2.0-android-tablet.apk';
const SETUP = 'Repackshot-0.2.0-windows-x64-setup.exe';
const asset = (name: string, size: number, base = BASE) => ({ name, size, browser_download_url: `${base}/${name}` });
const releaseOf = (assets: unknown[]): ReleaseInfo => parseRelease({ tag_name: 'v0.2.0', html_url: `https://github.com/${UPDATE_FEED.owner}/${UPDATE_FEED.repo}/releases/tag/v0.2.0`, published_at: '2026-12-03T09:30:00Z', assets })!;
const RELEASE = releaseOf([asset(SETUP, 11_000_000), asset(APK, 20_500_000), asset(SUMS_NAME, 500)]);
const ANDROID: UpdateTarget = { desktop: false, android: true };
const status = (patch: Partial<InstallStatus>): InstallStatus => ({ ...NO_INSTALL, tag: '0.2.0', ...patch });

/** The app as a script: each `updateStatus` gives the next answer (the last one repeats). */
interface FakeApp {
  script: (InstallStatus | string)[];
  onInstall: string;
  cancels: number;
  calls: unknown[][];
  bridge: AndroidUpdateBridge;
}

function fakeApp(): FakeApp {
  const app: FakeApp = {
    script: [],
    onInstall: JSON.stringify(status({ state: 'DOWNLOADING', total: 20_500_000 })),
    cancels: 0,
    calls: [],
    bridge: {
      updateStatus: () => {
        const next: InstallStatus | string | undefined = app.script.length > 1 ? app.script.shift() : app.script[0];
        return typeof next === 'string' ? next : JSON.stringify(next ?? NO_INSTALL);
      },
      updateInstall: (tag, assetUrl, sumsUrl, size) => {
        app.calls.push([tag, assetUrl, sumsUrl, size]);
        return app.onInstall;
      },
      updateCancel: () => {
        app.cancels++;
        return JSON.stringify(NO_INSTALL);
      },
    },
  };
  return app;
}

function harness() {
  const app = fakeApp();
  const opened: string[] = [];
  const services = {
    updates: { latest: async () => ({ ok: true, release: RELEASE }), installer: new AndroidInstaller(app.bridge), target: ANDROID },
    openExternal: async (url: string) => void opened.push(url),
    project: { serialize: () => new Blob(['{}']) },
  } as unknown as AppServices;
  // The Android app is the browser's page: no desktop launcher.
  const ctx: Ctx = { store: createStore(createInitialState()), ui: createUiStore({ desktop: null }), services };
  return { ctx, app, opened };
}
const flush = async () => void (await vi.advanceTimersByTimeAsync(0));
const tick = async () => void (await vi.advanceTimersByTimeAsync(INSTALL_POLL_MS));
const state = (ctx: Ctx) => ctx.ui.get().updates.install.status;

describe('the package of a release for the Android app', () => {
  it('is its APK, by the name packaging gives it', () => {
    expect(packageFor(ANDROID)).toBe('ANDROID_APK');
    expect(packageName('0.2.0', 'ANDROID_APK')).toBe(APK);
    expect(pickAsset(RELEASE, ANDROID)?.name).toBe(APK);
    // The browser still has none, and the desktop keeps its own.
    expect(packageFor({ desktop: false })).toBeNull();
    expect(pickAsset(RELEASE, { desktop: true, os: 'windows', arch: 'x86_64', portable: false })?.name).toBe(SETUP);
  });

  it('is asked for with the release’s checksums, and only from the feed’s own downloads', () => {
    expect(installRequest(RELEASE, ANDROID)).toEqual({ tag: '0.2.0', assetUrl: `${BASE}/${APK}`, sumsUrl: `${BASE}/${SUMS_NAME}`, size: 20_500_000 });
    // No APK in the release, no checksums, or an APK from somewhere else: nothing to install (then Download).
    expect(installRequest(releaseOf([asset(SETUP, 1), asset(SUMS_NAME, 1)]), ANDROID)).toBeNull();
    expect(installRequest(releaseOf([asset(APK, 1)]), ANDROID)).toBeNull();
    expect(installRequest(releaseOf([asset(APK, 1, 'https://example.com/x/y/releases/download/v0.2.0'), asset(SUMS_NAME, 1)]), ANDROID)).toBeNull();
  });
});

describe('the app’s bridge', () => {
  it('is there only when the app has the update methods', () => {
    expect(androidUpdater({})).toBeNull();
    expect(androidUpdater(null)).toBeNull();
    // An app from before them (it only saves).
    expect(androidUpdater({ RepackshotAndroid: { begin() {}, append() {}, finish() {} } })).toBeNull();
    const { bridge } = fakeApp();
    expect(androidUpdater({ RepackshotAndroid: bridge })).toBe(bridge);
  });

  it('answers become update statuses; a refusal throws with the app’s code; anything else is a bad answer', async () => {
    const app = fakeApp();
    const installer = new AndroidInstaller(app.bridge);
    app.script = [status({ state: 'DOWNLOADING', received: 5, total: 10 })];
    expect(await installer.status()).toMatchObject({ state: 'DOWNLOADING', received: 5, total: 10, ready: false });
    expect(await installer.install({ tag: '0.2.0', assetUrl: 'a', sumsUrl: 's' })).toMatchObject({ state: 'DOWNLOADING' });
    // No size known: 0, which the app takes as unknown.
    expect(app.calls[0]).toEqual(['0.2.0', 'a', 's', 0]);
    app.onInstall = JSON.stringify({ refused: 'busy', message: 'an update is already under way' });
    await expect(installer.install({ tag: '0.2.0', assetUrl: 'a', sumsUrl: 's', size: 3 })).rejects.toMatchObject({ code: 'busy', message: 'an update is already under way' });
    app.script = ['not json'];
    await expect(installer.status()).rejects.toMatchObject({ code: 'bad-answer' });
    app.script = ['{"state":"FLYING"}'];
    await expect(installer.status()).rejects.toMatchObject({ code: 'bad-answer' });
    // The app's own failure code is one the interface knows.
    app.script = [status({ state: 'FAILED', error: 'signature', message: 'INSTALL_FAILED_UPDATE_INCOMPATIBLE' })];
    expect((await installer.status()).error).toBe('signature');
  });
});

describe('installing from the interface', () => {
  it('offers Install on Android without a desktop launcher, and asks the app for the APK', async () => {
    const { ctx, app, opened } = harness();
    expect(updateTarget(ctx)).toEqual(ANDROID);
    expect(installsOnAndroid(ctx)).toBe(true);
    expect(installRequestFor(ctx, RELEASE)?.assetUrl).toBe(`${BASE}/${APK}`);
    installUpdate(ctx, RELEASE);
    await flush();
    expect(app.calls).toEqual([['0.2.0', `${BASE}/${APK}`, `${BASE}/${SUMS_NAME}`, 20_500_000]]);
    expect(opened).toEqual([]);
    expect(state(ctx).state).toBe('DOWNLOADING');
  });

  it('follows the app: downloading, verifying, Android’s confirmation; then the app is gone and nothing closes', async () => {
    const { ctx, app } = harness();
    app.script = [status({ state: 'DOWNLOADING', received: 10_250_000, total: 20_500_000 }), status({ state: 'VERIFYING', received: 20_500_000, total: 20_500_000 }), status({ state: 'INSTALLING' })];
    installUpdate(ctx, RELEASE);
    await flush();
    await tick();
    expect(installText(state(ctx), true)).toBe('Downloading… 50% · 10 of 21 MB');
    await tick();
    expect(state(ctx).state).toBe('VERIFYING');
    await tick();
    expect(state(ctx)).toMatchObject({ state: 'INSTALLING', ready: false });
    // Android's words, not the desktop's "will restart".
    expect(installText(state(ctx), installsOnAndroid(ctx))).toBe(STRINGS.en['up.installingAndroid']);
    expect(installText(state(ctx))).toBe(STRINGS.en['up.installing']);
    expect(ctx.ui.get().updates.install.deferred).toBe(false);
  });

  it('a refusal in Android’s dialog is no failure: the offer comes back', async () => {
    const { ctx, app } = harness();
    app.script = [status({ state: 'INSTALLING' }), NO_INSTALL];
    installUpdate(ctx, RELEASE);
    await flush();
    await tick();
    expect(state(ctx).state).toBe('INSTALLING');
    await tick();
    expect(state(ctx)).toMatchObject({ state: 'IDLE', error: null });
  });

  it('a copy signed with another key says how to get past it; cancelling asks the app', async () => {
    const { ctx, app } = harness();
    app.script = [status({ state: 'FAILED', error: 'signature', message: 'INSTALL_FAILED_UPDATE_INCOMPATIBLE' })];
    installUpdate(ctx, RELEASE);
    await flush();
    await tick();
    expect(state(ctx)).toMatchObject({ state: 'FAILED', error: 'signature' });
    expect(installFaultText('signature')).toMatch(/Uninstall Repackshot and install the new version once/);
    setLang('es');
    expect(installFaultText('signature')).toMatch(/Desinstala Repackshot/);
    await cancelInstall(ctx);
    expect(app.cancels).toBe(1);
    expect(state(ctx).state).toBe('IDLE');
  });

  it('the browser, with no app and no launcher, still only downloads', () => {
    const services = { updates: { latest: async () => ({ ok: true, release: RELEASE }) }, openExternal: async () => undefined } as unknown as AppServices;
    const ctx: Ctx = { store: createStore(createInitialState()), ui: createUiStore({ desktop: null }), services };
    expect(installsOnAndroid(ctx)).toBe(false);
    expect(installRequestFor(ctx, RELEASE)).toBeNull();
  });
});

describe('the app’s side agrees with the page', () => {
  const java = readFileSync('packaging/android/app/src/main/java/app/repackshot/Updater.java', 'utf8');
  const main = readFileSync('packaging/android/app/src/main/java/app/repackshot/MainActivity.java', 'utf8');
  const manifest = readFileSync('packaging/android/app/src/main/AndroidManifest.xml', 'utf8');

  it('downloads only from the feed’s releases, the package by the name the page asks for', () => {
    expect(java).toContain(`FEED_PREFIX = "https://github.com/${UPDATE_FEED.owner}/${UPDATE_FEED.repo}/releases/download/"`);
    expect(java).toContain(`SUMS_NAME = "${SUMS_NAME}"`);
    const suffix = /APK_SUFFIX = "([^"]+)"/.exec(java)![1];
    expect(`Repackshot-0.2.0${suffix}`).toBe(packageName('0.2.0', 'ANDROID_APK'));
  });

  it('gives the page the three methods, and may use the network and Android’s installer', () => {
    for (const method of ['updateStatus()', 'updateInstall(String tag, String assetUrl, String sumsUrl, double size)', 'updateCancel()']) expect(main).toContain(`public String ${method}`);
    for (const permission of ['INTERNET', 'REQUEST_INSTALL_PACKAGES']) expect(manifest).toContain(`<uses-permission android:name="android.permission.${permission}" />`);
    // The installer's answer comes to a receiver nothing else can reach.
    expect(manifest).toMatch(/<receiver android:name="\.Updater\$Receiver" android:exported="false" \/>/);
  });

  it('every state and failure the app reports is one the interface knows', () => {
    for (const s of [...java.matchAll(/state = "([A-Z]+)"/g)].map((m) => m[1])) expect(['IDLE', 'DOWNLOADING', 'VERIFYING', 'INSTALLING', 'FAILED']).toContain(s);
    const codes = new Set([...java.matchAll(/(?:new Failure|fail|refused)\("([a-z-]+)"/g)].map((m) => m[1]));
    codes.delete('cancelled');
    expect(codes.size).toBeGreaterThan(6);
    for (const code of codes) expect(installFaultText(code as never), code).not.toBe('');
    for (const code of ['download', 'disk-full', 'sums', 'checksum', 'extract', 'install', 'busy', 'bad-url', 'bad-asset', 'bad-tag']) expect(codes.has(code), code).toBe(true);
  });
});
