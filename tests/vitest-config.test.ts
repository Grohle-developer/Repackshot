// The suites' hooks close a Chromium and a Vite server (the browser tests' afterAll). Closing Chromium took 25 s on a
// machine with its CPU saturated and 0.1 s on a free one, and the default hook timeout (10 s) made fabric-fast-browser
// and wood-fast-browser fail by turns. A hook may take at least as long as a test.

import { describe, expect, it } from 'vitest';
import config from '../vite.config';

describe('the test runner configuration', () => {
  it('lets a hook take at least as long as a test, so a busy machine does not fail a teardown', () => {
    const { testTimeout, hookTimeout } = config.test ?? {};
    expect(testTimeout).toBeGreaterThanOrEqual(30000);
    expect(hookTimeout, 'hookTimeout is set').toBeDefined();
    expect(hookTimeout!).toBeGreaterThanOrEqual(testTimeout!);
  });
});
