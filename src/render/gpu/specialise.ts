// G17: the shader's source for one set of features. The features are `override`s in wgsl.ts, and a pipeline can set them when it is made; but then
// the compiler of the graphics card's driver is given the code of every feature, on or off, and on Windows (Direct3D's DXC) the plain shader took
// minutes to compile. Here the source is written for the set: each feature is a `const`, and what an `if` that is off holds is not in it. The code that
// is left is the same, line by line, so the picture is too.
//
// This is not a WGSL parser: it reads tokens, and only what it understands whole (an `if` with braces, whose condition is made of `&&`, `||`, `!`,
// parentheses and names) is changed; a condition it cannot decide stays as it is, for the compiler.

type Truth = boolean | null;

/** What a token is, for the reader: a comment and blanks are one of their own, so that joining the tokens gives the source back. */
const TOKEN = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|\s+|[A-Za-z_]\w*|\d[\w.]*|&&|\|\||[^\s\w]/g;
const blank = (t: string): boolean => /^(?:\s|\/\/|\/\*)/.test(t);

/** The token that closes the bracket at `i`. */
function closing(t: readonly string[], i: number, end: number): number {
  const [open, close] = t[i] === '(' ? ['(', ')'] : ['{', '}'];
  let depth = 0;
  for (let k = i; k < end; k++) {
    if (t[k] === open) depth++;
    else if (t[k] === close && --depth === 0) return k;
  }
  throw new Error(`the shader has a ${open} that nothing closes`);
}

/** The next token that is not blank, from `i`. */
function next(t: readonly string[], i: number): number {
  while (i < t.length && blank(t[i]!)) i++;
  return i;
}

/** The parts of a condition between `op` at its own level (one: the whole of it). */
function split(t: readonly string[], op: string): string[][] {
  const out: string[][] = [[]];
  let depth = 0;
  for (const k of t) {
    if (k === '(' || k === '[') depth++;
    else if (k === ')' || k === ']') depth--;
    if (depth === 0 && k === op) out.push([]);
    else out[out.length - 1]!.push(k);
  }
  return out;
}

/** What a condition is worth with the features known, or null when it depends on the scene; and the condition without what is decided. */
function decide(tokens: readonly string[], on: ReadonlyMap<string, boolean>): { value: Truth; text: string } {
  const t = tokens.filter((k) => !blank(k));
  const text = tokens.join('').trim();
  for (const [op, stops] of [['||', true], ['&&', false]] as const) {
    const parts = split(t, op);
    if (parts.length < 2) continue;
    // (The text of what is left keeps the source's own blanks.)
    const whole = split(tokens, op).map((p) => decide(p, on));
    // One part that stops the evaluation decides it, wherever it is: no condition of the shader that has a feature in it does anything else (a random number drawn).
    if (whole.some((p) => p.value === stops)) return { value: stops, text: String(stops) };
    const left = whole.filter((p) => p.value === null);
    if (left.length === 0) return { value: !stops, text: String(!stops) };
    return { value: null, text: left.map((p) => p.text).join(` ${op} `) };
  }
  if (t[0] === '!' && (t.length === 2 || (t[1] === '(' && closing(t, 1, t.length) === t.length - 1))) {
    const inner = decide(t.slice(1), on);
    return inner.value === null ? { value: null, text } : { value: !inner.value, text: String(!inner.value) };
  }
  if (t[0] === '(' && closing(t, 0, t.length) === t.length - 1) {
    const inner = decide(tokens.slice(tokens.indexOf('(') + 1, tokens.lastIndexOf(')')), on);
    return inner.value === null ? { value: null, text: `(${inner.text})` } : inner;
  }
  if (t.length === 1 && on.has(t[0]!)) return { value: on.get(t[0]!)!, text: String(on.get(t[0]!)) };
  return { value: null, text };
}

/** Whether the last statement of the block from `from` to `to` (its braces) leaves it: return, break or continue. */
function leaves(t: readonly string[], from: number, to: number): boolean {
  let depth = 0;
  let start = true;
  let last = '';
  for (let k = from + 1; k < to; k++) {
    if (blank(t[k]!)) continue;
    if (start && depth === 0) last = t[k]!;
    start = false;
    if (t[k] === '{') depth++;
    else if (t[k] === '}') depth--;
    if (depth === 0 && (t[k] === ';' || t[k] === '}')) start = true;
  }
  return last === 'return' || last === 'break' || last === 'continue';
}

/** The tokens from `from` to `to`, without the branches that are off. */
function prune(t: readonly string[], from: number, to: number, on: ReadonlyMap<string, boolean>, out: string[]): void {
  for (let i = from; i < to; i++) {
    if (t[i] !== 'if') {
      out.push(t[i]!);
      continue;
    }
    // The chain: if (..) {..} else if (..) {..} else {..}.
    const arms: { cond: { value: Truth; text: string } | null; from: number; to: number }[] = [];
    let k = i;
    for (;;) {
      const open = next(t, k + 1);
      const close = closing(t, open, to);
      const body = next(t, close + 1);
      const end = closing(t, body, to);
      arms.push({ cond: decide(t.slice(open + 1, close), on), from: body, to: end });
      k = end;
      const other = next(t, end + 1);
      if (other >= to || t[other] !== 'else') break;
      const after = next(t, other + 1);
      if (t[after] === 'if') {
        k = after;
        continue;
      }
      const last = closing(t, after, to);
      arms.push({ cond: null, from: after, to: last });
      k = last;
      break;
    }
    // What is left of it: the arms that may be taken, up to the first that always is.
    const left: typeof arms = [];
    for (const a of arms) {
      if (a.cond?.value === false) continue;
      left.push(a);
      if (!a.cond || a.cond.value === true) break;
    }
    left.forEach((a, n) => {
      const always = !a.cond || a.cond.value === true;
      out.push(n > 0 ? ' else ' : '', always ? '' : `if (${a.cond!.text}) `);
      prune(t, a.from, a.to + 1, on, out);
    });
    i = k;
    // An arm that is always taken and leaves (return, break, continue): what follows it in its block is never reached.
    const always = left[0] && (!left[0].cond || left[0].cond.value === true) ? left[0] : null;
    if (always && leaves(t, always.from, always.to)) {
      let depth = 0;
      while (i + 1 < to && !(depth === 0 && t[i + 1] === '}')) {
        i++;
        if (t[i] === '{') depth++;
        else if (t[i] === '}') depth--;
      }
    }
  }
}

/** The source of the shader for the features of `on`; every other feature the source declares is off. */
export function specialise(source: string, on: readonly string[]): string {
  const values = new Map<string, boolean>();
  const text = source.replace(/override (\w+): bool = false;/g, (_, name: string) => {
    values.set(name, on.includes(name));
    return `const ${name}: bool = ${on.includes(name)};`;
  });
  const unknown = on.filter((f) => !values.has(f));
  if (unknown.length > 0) throw new Error(`the shader has no feature ${unknown.join(', ')}`);
  const t = text.match(TOKEN) ?? [];
  const out: string[] = [];
  prune(t, 0, t.length, values, out);
  return out.join('');
}
