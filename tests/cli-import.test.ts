// `repackshot-cli import` (phase Y14): a model file to a project through the application's own importers, in Node. Every
// format it reads keeps the names of the file's bodies; names that repeat get a stable suffix; units can be told; and
// the project it writes opens and renders (the scene of its camera, and the engine when `rt` is built).

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { importModel, parseUnits, uniqueNames } from '../src/cli/import-job';
import { IMPORT_WORDS, importMessageText, SET_PIECE_NAMES } from '../src/cli/import-words';
import { tIn } from '../src/ui/strings';
import { findLibrary, libraryFolders } from '../src/cli/node-libs';
import { openProject, sceneBytes } from '../src/cli/project-job';
import { allParts } from '../src/core/scene';
import { serializeProject } from '../src/io/project';
import { buildRhinoFile } from './rhino-fixture';

const fixture = (name: string): Uint8Array => readFileSync(`tests/fixtures/${name}`);
const names = (r: Awaited<ReturnType<typeof importModel>>) => r.parts.map((p) => p.name);

/** A GLB of triangles with the names given (a node each), one triangle apiece. */
function glb(nodeNames: string[]): Uint8Array {
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const json = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: nodeNames.map((_, i) => i) }],
    nodes: nodeNames.map((name, i) => ({ mesh: 0, name, translation: [i * 2, 0, 0] })),
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36 }],
  });
  const j = new TextEncoder().encode(json + ' '.repeat((4 - (json.length % 4)) % 4));
  const total = 12 + 8 + j.length + 8 + 36;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, j.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(j, 20);
  const o = 20 + j.length;
  dv.setUint32(o, 36, true);
  dv.setUint32(o + 4, 0x004e4942, true);
  out.set(new Uint8Array(pos.buffer), o + 8);
  return out;
}

const tmp: string[] = [];
afterAll(() => tmp.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('the names a model keeps', () => {
  it('STEP: the product names of an assembly, with their triangles and where they stand (millimetres, centred, on the floor)', async () => {
    const r = await importModel({ name: 'bottle.step', bytes: fixture('assembly.step') });
    expect(r.format).toBe('STEP');
    expect(names(r)).toEqual(['Body', 'Cap']);
    const body = r.parts[0];
    expect(body.triangles).toBe(12);
    expect(body.bounds).toEqual({ min: [-20, -20, 0], max: [20, 20, 60] });
    // The Cap stands on the Body, as the file places it.
    expect(r.parts[1].bounds.min[2]).toBeCloseTo(60, 3);
    expect(r.state.meta.name).toBe('bottle');
    expect(allParts(r.state).length).toBeGreaterThanOrEqual(2);
  });

  it('IGES: the name property of the surface', async () => {
    const r = await importModel({ name: 'shell.igs', bytes: fixture('quarter.igs') });
    expect(r.format).toBe('IGES');
    expect(names(r)).toEqual(['Quarter shell']);
  });

  it('OBJ: the groups of the file', async () => {
    const r = await importModel({ name: 'cube.obj', bytes: fixture('cube-two-groups.obj') });
    expect(r.format).toBe('OBJ');
    expect(names(r).sort()).toEqual(['Body', 'Caps']);
  });

  it('GLB: the node names (the glTF loader already numbers nodes that share one: Lens, Lens_1)', async () => {
    const r = await importModel({ name: 'lens.glb', bytes: glb(['Lens', 'Body', 'Lens']) });
    expect(r.format).toBe('GLTF');
    expect(names(r)).toEqual(['Lens', 'Body', 'Lens_1']);
    expect(names(await importModel({ name: 'lens.glb', bytes: glb(['Lens', 'Body', 'Lens']) }))).toEqual(names(r));
  });

  it('STEP: two products of one name are told apart in the file order, and what the file called them is kept', async () => {
    // The assembly's Cap renamed Body: two bodies of the same name (an OBJ, by contrast, merges objects of one name itself).
    const text = new TextDecoder('latin1').decode(fixture('assembly.step')).replace(/'Cap'/g, "'Body'");
    const bytes = new TextEncoder().encode(text);
    const r = await importModel({ name: 'twins.step', bytes });
    expect(names(r)).toEqual(['Body', 'Body (2)']);
    expect(r.parts.map((p) => p.fileName)).toEqual([undefined, 'Body']);
    expect(names(await importModel({ name: 'twins.step', bytes }))).toEqual(names(r));
  });

  it('3DM: the layers and the objects of the file (the hidden layer is left out, as the sheet does by default)', async () => {
    const r = await importModel({ name: 'bottle.3dm', bytes: new Uint8Array(await buildRhinoFile()) });
    expect(r.format).toBe('3DM');
    expect(names(r).sort()).toEqual(['Body', 'Cap']);
  }, 60_000);
});

describe('names that repeat', () => {
  it('the first keeps its name; the rest get (2), (3), skipping a name the file already uses', () => {
    expect(uniqueNames(['A', 'B', 'A', 'A', 'B'])).toEqual(['A', 'B', 'A (2)', 'A (3)', 'B (2)']);
    expect(uniqueNames(['A', 'A', 'A (2)'])).toEqual(['A', 'A (3)', 'A (2)']);
    expect(uniqueNames([])).toEqual([]);
  });
});

describe('units', () => {
  it('take the file\'s own (an inch STEP is 2 x 1.5 x 1 inch = 50.8 mm), or the one the command says', async () => {
    const own = await importModel({ name: 'box.step', bytes: fixture('box-inch.step') });
    expect(own.units).toBe('in');
    const [a, b] = [own.parts[0].bounds.min, own.parts[0].bounds.max];
    expect(b[0] - a[0]).toBeCloseTo(50.8, 2);
    // --units says what the numbers of the file are in: an OBJ of 20 units as centimetres is 200 mm.
    const obj = await importModel({ name: 'cube.obj', bytes: fixture('cube-two-groups.obj'), units: 'cm' });
    const size = (r: typeof obj) => {
      const lo = Math.min(...r.parts.map((p) => p.bounds.min[0]));
      const hi = Math.max(...r.parts.map((p) => p.bounds.max[0]));
      return hi - lo;
    };
    expect(size(obj)).toBeCloseTo(200, 2);
    expect(size(await importModel({ name: 'cube.obj', bytes: fixture('cube-two-groups.obj'), units: 'mm' }))).toBeCloseTo(20, 2);
    expect(parseUnits('IN')).toBe('in');
    expect(() => parseUnits('ft')).toThrow('a unit is mm, cm, m, in (got "ft")');
  });
});

describe('the project it writes', () => {
  it('is a project the renderer opens: the part names survive the file, and the scene of its camera is written', async () => {
    const r = await importModel({ name: 'bottle.step', bytes: fixture('assembly.step') });
    const bytes = new Uint8Array(await serializeProject(r.state).arrayBuffer());
    const { state, warnings } = await openProject(bytes, 'bottle.repack.json');
    expect(warnings).toEqual([]);
    expect(allParts(state).map((id) => state.scene.nodes[id].name)).toEqual(expect.arrayContaining(['Body', 'Cap']));
    expect(new TextDecoder().decode(sceneBytes(state, { width: 64, height: 48, samples: 1 }).subarray(0, 4))).toBe('RSB1');
  });

  it('keeps the studio, cameras and render settings of a template, and replaces its product', async () => {
    const template = (await openProject(readFileSync('tests/fixtures/project-v2.json'), 'project-v2.json')).state;
    const r = await importModel({ name: 'bottle.step', bytes: fixture('assembly.step'), template });
    expect(r.state.render.width).toBe(template.render.width);
    expect(Object.keys(r.state.camera.cameras)).toEqual(expect.arrayContaining(Object.keys(template.camera.cameras)));
    expect(r.state.meta.name).toBe(template.meta.name);
    expect(names(r)).toEqual(['Body', 'Cap']);
  });

  it('says what it cannot read', async () => {
    await expect(importModel({ name: 'x.step', bytes: new TextEncoder().encode('not a model') })).rejects.toThrow(/x\.step/);
    await expect(importModel({ name: 'mystery.dat', bytes: new Uint8Array(8) })).rejects.toThrow('unknown file format');
  });
});

describe('the words of the command', () => {
  it('are the interface\'s own sentences', () => {
    for (const code of Object.keys(IMPORT_WORDS) as (keyof typeof IMPORT_WORDS)[]) expect(IMPORT_WORDS[code], code).toBe(tIn('en', `import.msg.${code}`));
    expect(importMessageText({ code: 'degenerate', params: { count: 3, part: 'Cap' } })).toBe(tIn('en', 'import.msg.degenerate', { count: 3, part: 'Cap' }));
    expect(SET_PIECE_NAMES).toEqual({
      cards: { CARD_WHITE: tIn('en', 'set.card.CARD_WHITE'), CARD_BLACK: tIn('en', 'set.card.CARD_BLACK'), ALU_BRUSH: tIn('en', 'set.card.ALU_BRUSH') },
      backdrop: tIn('en', 'set.backdrop'),
      floor: tIn('en', 'set.floor'),
      pool: tIn('en', 'set.pool'),
    });
  });
});

describe('the libraries stay separate files (ARCHITECTURE §1)', () => {
  it('are found beside the program or by REPACKSHOT_VENDOR, never bundled', () => {
    expect(findLibrary('occt-import-js', ['occt-import-js.js', 'occt-import-js.wasm'])).toMatch(/occt-import-js/);
    expect(libraryFolders('occt-import-js', ['occt-import-js.js'], { REPACKSHOT_VENDOR: 'tests/fixtures' }, 'tests/cli')).not.toContain('tests/fixtures/occt-import-js');
    expect(() => findLibrary('rhino3dm', ['no-such-file'])).toThrow('REPACKSHOT_VENDOR');
    const bundled = existsSync('dist-cli/repackshot-cli.mjs') ? readFileSync('dist-cli/repackshot-cli.mjs', 'utf8') : '';
    // The library's own code (its emscripten module and its wasm) is not inside the command line.
    expect(bundled).not.toMatch(/emscripten/i);
  });
});

// The built command, end to end: the same path a person runs. Only where `npm run cli:build` has run.
const cli = 'dist-cli/repackshot-cli.mjs';
describe.skipIf(!existsSync(cli))('repackshot-cli import', () => {
  const run = (args: string[]) => spawnSync(process.execPath, [cli, ...args.slice(0, 1), '--no-update-check', ...args.slice(1)], { encoding: 'utf8' });

  it('writes the project beside the model by default and lists the parts with --json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'y14-'));
    tmp.push(dir);
    const model = join(dir, 'bottle.step');
    spawnSync(process.execPath, ['-e', `require('node:fs').copyFileSync(${JSON.stringify('tests/fixtures/assembly.step')}, ${JSON.stringify(model)})`]);
    const r = run(['import', model, '--json']);
    expect(r.status, r.stderr).toBe(0);
    expect(readdirSync(dir).sort()).toEqual(['bottle.repack.json', 'bottle.step']);
    const out = JSON.parse(r.stdout) as { parts: { name: string; triangles: number; bounds: { min: number[]; max: number[] } }[]; format: string };
    expect(out.format).toBe('STEP');
    expect(out.parts.map((p) => p.name)).toEqual(['Body', 'Cap']);
    expect(out.parts[0]).toMatchObject({ triangles: 12, bounds: { min: [-20, -20, 0], max: [20, 20, 60] } });
    // `info` reads it back, and `scene` writes its scene.
    expect(run(['info', join(dir, 'bottle.repack.json')]).stdout).toMatch(/2 parts|parts/);
    const scene = join(dir, 'b.rsb');
    expect(run(['scene', join(dir, 'bottle.repack.json'), '-o', scene]).status).toBe(0);
    expect(readFileSync(scene).subarray(0, 4).toString()).toBe('RSB1');
  }, 120_000);

  it('refuses what it cannot take', () => {
    expect(run(['import']).status).toBe(2);
    expect(run(['import', 'tests/fixtures/assembly.step', '--units', 'furlongs']).stderr).toMatch(/a unit is mm, cm, m, in/);
    const bad = run(['import', 'tests/fixtures/project-v1.json']);
    expect(bad.status).toBe(1);
  });
});

// With the engine: the imported project renders. Only where rt is built (cargo build --release -p rt-cli).
const rt = [process.env.REPACKSHOT_RT, 'engine/target/release/rt.exe', 'engine/target/release/rt'].find((p) => p && existsSync(p));
describe.skipIf(!rt || !existsSync(cli))('an imported project renders', () => {
  it('through repackshot-cli render', () => {
    const dir = mkdtempSync(join(tmpdir(), 'y14r-'));
    tmp.push(dir);
    const project = join(dir, 'bottle.repack.json');
    const made = spawnSync(process.execPath, [cli, 'import', '--no-update-check', 'tests/fixtures/assembly.step', '-o', project], { encoding: 'utf8' });
    expect(made.status, made.stderr).toBe(0);
    const png = join(dir, 'out.png');
    const r = spawnSync(process.execPath, [cli, 'render', '--no-update-check', project, '-o', png, '--size', '64x48', '--samples', '2', '--rt', rt!], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(png).subarray(1, 4).toString()).toBe('PNG');
  }, 120_000);
});
