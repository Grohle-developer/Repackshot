// G17: the shader's source for one set of features (render/gpu/specialise.ts).

import { describe, expect, it } from 'vitest';
import { specialise } from '../src/render/gpu/specialise';
import { WGSL, WGSL_PLAIN } from '../src/render/gpu/wgsl';

const HEAD = 'override A: bool = false;\noverride B: bool = false;\n';
/** A body's statements for the features of `on`, on one line. */
const body = (code: string, ...on: string[]): string => /fn f\(\) \{([\s\S]*)\}$/.exec(specialise(`${HEAD}fn f() {${code}}`, on))![1]!.replace(/\s+/g, ' ').trim();
const FEATURES = [...WGSL.matchAll(/override (\w+): bool = false;/g)].map((m) => m[1]!);

describe('G17: the shader written for its features', () => {
  it('has no override left: each feature is a constant', () => {
    const code = specialise(WGSL, ['GLASS']);
    expect(code).not.toMatch(/\boverride\b/);
    expect(code).toContain('const GLASS: bool = true;');
    for (const f of FEATURES) if (f !== 'GLASS') expect(code).toContain(`const ${f}: bool = false;`);
  });

  it('refuses a feature the shader does not have', () => {
    expect(() => specialise(WGSL, ['GLAS'])).toThrow('GLAS');
  });

  it('takes out what is off, and keeps what is on as a block', () => {
    expect(body('if (A) { x = 1; } y = 2;')).toBe('y = 2;');
    expect(body('if (A) { x = 1; } y = 2;', 'A')).toBe('{ x = 1; } y = 2;');
    expect(body('if (!A) { x = 1; }')).toBe('{ x = 1; }');
  });

  it('keeps the part of a condition that depends on the scene', () => {
    expect(body('if (A && q > 0.0) { x = 1; }', 'A')).toBe('if (q > 0.0) { x = 1; }');
    expect(body('if (A || q > 0.0) { x = 1; }')).toBe('if (q > 0.0) { x = 1; }');
    expect(body('if (q > 0.0 && (A || B)) { x = 1; }')).toBe('');
    expect(body('if ((A && p) || (B && q)) { x = 1; }', 'B')).toBe('if ((q)) { x = 1; }');
    expect(body('if (!(A && q)) { x = 1; }', 'A')).toBe('if (!(A && q)) { x = 1; }');
  });

  it('chooses the arm of a chain', () => {
    const chain = 'if (A) { x = 1; } else if (q) { x = 2; } else if (B) { x = 3; } else { x = 4; }';
    expect(body(chain)).toBe('if (q) { x = 2; } else { x = 4; }');
    expect(body(chain, 'B')).toBe('if (q) { x = 2; } else { x = 3; }');
    expect(body(chain, 'A', 'B')).toBe('{ x = 1; }');
  });

  it('drops what an arm that always leaves makes unreachable, in its own block only', () => {
    expect(body('for (;;) { if (!A) { break; } y = 1; } z = 2;')).toBe('for (;;) { { break; }} z = 2;');
    expect(body('if (A) { if (q) { return; } } y = 1;', 'A')).toBe('{ if (q) { return; } } y = 1;');
    expect(body('if (A) { return vec2f(1.0); } y = 1;', 'A')).toBe('{ return vec2f(1.0); }');
  });

  it('changes nothing of a shader with everything on but the features themselves', () => {
    const all = specialise(WGSL, FEATURES);
    // A line without a feature in it is there as it was.
    const lines = new Set(all.split('\n').map((l) => l.trim()));
    const own = WGSL.split('\n').map((l) => l.trim()).filter((l) => l && !/\bif\b|\belse\b/.test(l) && !FEATURES.some((f) => new RegExp(`\\b${f}\\b`).test(l)));
    const lost = own.filter((l) => !lines.has(l));
    // Only the sky's ramp, which is what follows the `return` of the environment's image in the functions that sample it.
    expect(lost).toHaveLength(5);
    for (const l of lost) expect(l).toMatch(/ramp|\bz\b/);
  });

  it('leaves the other features out of a plain scene and of a glass one', () => {
    const plain = specialise(WGSL_PLAIN, []);
    expect(plain.length).toBeLessThan(0.93 * WGSL_PLAIN.length);
    const radiance = (code: string) => code.slice(code.indexOf('fn radiance('), code.indexOf('fn pixel('));
    expect(radiance(plain)).not.toMatch(/runProgram|patterned|walkMedium|volFlight|strandShade|gatherPhotons|textured/);
    expect(radiance(specialise(WGSL_PLAIN, ['TEXTURES']))).toContain('textured(');
  });
});
