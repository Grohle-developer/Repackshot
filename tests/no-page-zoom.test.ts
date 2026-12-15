// Y18: the interface never zooms as a web page. The page's viewport meta, the CSS and the Android settings; the
// guards' behaviour is in guards.test.ts ("Y18") and the real browser check in tools/y18-zoom-check.mjs.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import indexHtml from '../index.html?raw';
const layoutCss = readFileSync('src/ui/layout.css', 'utf8');

describe('Y18 no page zoom', () => {
  it('the viewport meta forbids user scaling', () => {
    const m = /<meta name="viewport" content="([^"]*)"/.exec(indexHtml);
    expect(m).not.toBeNull();
    const parts = m![1].split(',').map((p) => p.trim());
    for (const p of ['width=device-width', 'initial-scale=1', 'maximum-scale=1', 'user-scalable=no', 'viewport-fit=cover']) expect(parts, p).toContain(p);
  });

  it('html turns the page pinch and double-tap zoom off and keeps the text size', () => {
    const rule = /(^|\n)html \{([^}]*)\}/.exec(layoutCss);
    expect(rule).not.toBeNull();
    expect(rule![2]).toMatch(/touch-action:\s*pan-x pan-y/);
    expect(rule![2]).toMatch(/-webkit-text-size-adjust:\s*100%/);
  });

  it('the Android WebView has no zoom of its own', () => {
    const java = readFileSync('packaging/android/app/src/main/java/app/repackshot/MainActivity.java', 'utf8');
    for (const call of ['setSupportZoom(false)', 'setBuiltInZoomControls(false)', 'setDisplayZoomControls(false)', 'setTextZoom(100)', 'setLoadWithOverviewMode(false)']) expect(java, call).toContain(call);
  });

  it('the desktop window policy has page zoom and pinch zoom off', () => {
    const rs = readFileSync('engine/crates/rt-app/src/platform/policy.rs', 'utf8');
    expect(rs).toMatch(/zoom_control: false/);
    expect(rs).toMatch(/pinch_zoom: false/);
  });
});
