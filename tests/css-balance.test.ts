// Every stylesheet closes what it opens. A missing `}` does not make the browser complain: it nests every rule after it
// inside the unclosed one and ignores them, which is how N4's `.moves-grid` (and Y10's rules after it) went unstyled
// on main until Y10 found it. Comments and strings are skipped; at-rules nest like any other block.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function cssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...cssFiles(p));
    else if (name.endsWith('.css')) out.push(p);
  }
  return out;
}

/** The first place the braces go wrong, or null: a `}` with nothing open, or a `{` still open at the end. */
export function braceProblem(css: string): string | null {
  let depth = 0;
  let line = 1;
  const opened: number[] = [];
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '\n') line++;
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      const stop = end < 0 ? css.length : end + 2;
      for (let k = i; k < stop; k++) if (css[k] === '\n') line++;
      i = stop - 1;
      continue;
    }
    if (c === '"' || c === "'") {
      let k = i + 1;
      while (k < css.length && css[k] !== c) {
        if (css[k] === '\\') k++;
        k++;
      }
      i = k;
      continue;
    }
    if (c === '{') {
      depth++;
      opened.push(line);
    } else if (c === '}') {
      if (depth === 0) return `a "}" with nothing open at line ${line}`;
      depth--;
      opened.pop();
    }
  }
  return depth === 0 ? null : `a "{" opened at line ${opened[opened.length - 1]} is never closed`;
}

describe('stylesheets', () => {
  it('close every block they open', () => {
    const files = cssFiles('src');
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) expect([f, braceProblem(readFileSync(f, 'utf8'))]).toEqual([f, null]);
  });

  it('the check catches the missing brace that hid N4 rules, and ignores braces in comments and strings', () => {
    expect(braceProblem('.a { color: red;\n.b { color: blue; }')).toMatch(/opened at line 1 is never closed/);
    expect(braceProblem('.a { }\n}')).toMatch(/nothing open at line 2/);
    expect(braceProblem('/* { */ .a { content: "}"; }')).toBeNull();
    expect(braceProblem('@media (min-width: 1px) { .a { b: c; } }')).toBeNull();
  });
});
