// The Android app's page reaches its native engine (P11). On the owner's tablet the engine started and gave its
// address, and the page's request to it failed with nothing but "TypeError: Failed to fetch". The page is served over
// https (the app's own origin) and the engine listens on the device's loopback over plain http, so the WebView must let
// that one kind of mixed content through, and must still refuse plain http anywhere else. When the request still
// fails, the WebView's console (where it says why) and the engine's state reach the page through the bridge.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const activity = readFileSync('packaging/android/app/src/main/java/app/repackshot/MainActivity.java', 'utf8');
const engine = readFileSync('packaging/android/app/src/main/java/app/repackshot/Engine.java', 'utf8');
const network = readFileSync('packaging/android/app/src/main/res/xml/network_security_config.xml', 'utf8');

describe('the Android app’s WebView and its engine on the loopback', () => {
  it('lets the https page call the engine over plain http on 127.0.0.1, and refuses plain http anywhere else', () => {
    expect(activity).toMatch(/setMixedContentMode\(WebSettings\.MIXED_CONTENT_ALWAYS_ALLOW\)/);
    expect(activity).toMatch(/"http"\.equals\(u\.getScheme\(\)\) && !"127\.0\.0\.1"\.equals\(u\.getHost\(\)\)\) return notFound\(\)/);
    // Cleartext is allowed for that address only.
    expect(network).toMatch(/cleartextTrafficPermitted="true"[\s\S]*<domain[^>]*>127\.0\.0\.1<\/domain>/);
    expect(network).not.toMatch(/<base-config[^>]*cleartextTrafficPermitted="true"/);
  });

  it('tells the page whether the engine still runs and what the WebView logged of a refused request', () => {
    expect(activity).toMatch(/public String engineState\(\)/);
    expect(activity).toMatch(/public String console\(String needle\)/);
    expect(activity).toMatch(/consoleTail\.addLast\(m\.message\(\)\)/);
    expect(engine).toMatch(/String state\(\) \{/);
    expect(engine).toMatch(/process\.isAlive\(\)/);
  });

  it('opens the page to inspection and takes the bench’s engine only in a debug build (tools/android-bench)', () => {
    // The published APK is not debuggable: its page cannot be inspected, and it never reads an address from a file.
    expect(activity).toMatch(/FLAG_DEBUGGABLE\) != 0\) WebView\.setWebContentsDebuggingEnabled\(true\)/);
    // Once, and only behind that test.
    expect(activity.match(/setWebContentsDebuggingEnabled\(true\)/g)).toHaveLength(1);
    const bench = engine.indexOf('bench-engine.json');
    expect(bench).toBeGreaterThan(0);
    expect(engine.slice(bench, bench + 400)).toMatch(/FLAG_DEBUGGABLE\) != 0 && bench\.isFile\(\)/);
  });
});
