// The notices that go with every package (packaging/lib/notices.mjs), made from this very tree: the release is built only on GitHub, so what
// it needs of the documents is asked for here. (v0.2.16's first build stopped: engine/README.md had been saved with Windows line endings.)

import { describe, expect, it } from 'vitest';
import { thirdPartyNotices } from '../packaging/lib/notices.mjs';

describe('the notices of the packages', () => {
  it('are found, with the one of the engine’s Sobol numbers', () => {
    const text = thirdPartyNotices('.', '0.0.0');
    expect(text).toContain('Copyright (c) 2008, Frances Y. Kuo and Stephen Joe');
    expect(text).toContain('new-joe-kuo-6.21201');
    expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });
});
