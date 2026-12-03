// The command line (phase P8): a project opened with no browser, its cameras, the engine's scene of each as Export
// scene writes it, the arguments `rt` gets, the PNG reader that keeps alpha for the textures, and the MCP server's
// protocol (src/cli/mcp.ts) from the messages a client sends.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createMcpServer, MCP_PROTOCOL, objectSchema, type Tool } from '../src/cli/mcp';
import { adjustmentsWarning, cameraOutput, freeOutput, nodeDecoder, openProject, parseSize, projectInfo, resolveCameras, resolveLook, resolveVariants, rtArguments, sceneBytes } from '../src/cli/project-job';
import { encodePng } from '../src/io/image';
import { decodePngRgb, decodePngRgba } from '../src/io/png-rgb';
import { projectScene, writeRsb } from '../src/io/rsb';
import { allParts } from '../src/core/scene';
import { reduce } from '../src/core/store';

const box = () => openProject(readFileSync('tests/fixtures/project-v2.json'), 'project-v2.json');

describe('a project on the command line', () => {
  it('opens with no browser and says what it holds', async () => {
    const { state, warnings } = await box();
    // E5b-2a: the fixture has image adjustments on, and `rt` does not make them: the one thing it is told.
    expect(warnings).toEqual([adjustmentsWarning(state)]);
    expect(warnings[0]).toMatch(/image adjustments/);
    expect(projectInfo(state)).toMatchObject({
      name: 'Box project',
      cameras: [
        { id: 'cam1', name: 'Camera 1', active: false },
        { id: 'cam2', name: 'Detail', active: true },
      ],
      parts: 3,
      // A material without a name of its own shows its catalogue key.
      materials: ['Brass', 'GOLD', 'Steel'],
      render: { width: 1080, height: 1350 },
    });
  });

  it('names cameras by name or id, case aside, "all" for every one, the active one by default', async () => {
    const { state } = await box();
    expect(resolveCameras(state).map((c) => c.id)).toEqual(['cam2']);
    expect(resolveCameras(state, 'detail').map((c) => c.id)).toEqual(['cam2']);
    expect(resolveCameras(state, 'CAM1').map((c) => c.id)).toEqual(['cam1']);
    expect(resolveCameras(state, 'all').map((c) => c.id)).toEqual(['cam1', 'cam2']);
    expect(() => resolveCameras(state, 'Top')).toThrow('no camera "Top"; the project has: Camera 1, Detail');
  });

  it('writes the scene Export scene writes, for the camera and size asked', async () => {
    const { state } = await box();
    const bytes = sceneBytes(state, { camera: 'cam1', width: 320, height: 400, samples: 16 });
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe('RSB1');
    const { scene } = projectScene(state, { width: 320, height: 400, maxSamples: 16, maxSeconds: state.render.maxSeconds, transparent: false, camera: 'cam1', textures: true, programs: true, ies: true, drops: true, glassLayout: true, wetParts: true, wetFlight: true, wetShapes: true, nested: true });
    expect(bytes).toEqual(writeRsb(scene));
    // Another camera is another scene; no request is the project's own settings and active camera.
    expect(sceneBytes(state, { camera: 'cam2', width: 320, height: 400, samples: 16 })).not.toEqual(bytes);
    expect(sceneBytes(state)).toEqual(sceneBytes(state, { camera: 'cam2' }));
  });

  it('gives rt only what was asked; the scene carries the rest', () => {
    expect(rtArguments('/t/0.rsb', { output: 'out.png' })).toEqual(['/t/0.rsb', '-o', 'out.png']);
    expect(rtArguments('s.rsb', { output: 'o.tif', samples: 64, seconds: 30, width: 800, height: 600, threads: 2, denoise: true })).toEqual(['s.rsb', '-o', 'o.tif', '--samples', '64', '--max-seconds', '30', '--size', '800x600', '--threads', '2', '--denoise']);
  });

  it('reads sizes and names the image of each camera', () => {
    expect(parseSize('1920x1080')).toEqual({ width: 1920, height: 1080 });
    expect(parseSize('800×600')).toEqual({ width: 800, height: 600 });
    expect(() => parseSize('1920')).toThrow('WIDTHxHEIGHT');
    expect(() => parseSize('0x10')).toThrow();
    expect(cameraOutput('out/bottle.png', 'Camera 1')).toBe('out/bottle-Camera-1.png');
    expect(cameraOutput('out/bottle.tif', 'Detalle / 2')).toBe('out/bottle-Detalle-2.tif');
    expect(cameraOutput('out/bottle', 'Top')).toBe('out/bottle-Top.png');
  });
});

describe('the image adjustments on the command line (E5b-2a)', () => {
  it('are not applied by rt, and a project that has any on is told so', async () => {
    const { state } = await box();
    const none = { ...state, image: { ...state.image, bloom: 0, sharpen: 0, saturation: 0, contrast: 0, vignette: 0 } };
    expect(adjustmentsWarning(none)).toBeNull();
    const withVignette = { ...none, image: { ...none.image, vignette: 0.4 } };
    expect(adjustmentsWarning(withVignette)).toMatch(/image adjustments .* are not applied on the command line yet/);
    // The exposure and the curve are the engine's own: no warning for them.
    expect(adjustmentsWarning({ ...none, image: { ...none.image, exposureEv: 1.5, viewTransform: 'AGX' } })).toBeNull();
  });
});

describe('the variants of the product on the command line (V1b)', () => {
  const two = async () => {
    const { state } = await box();
    const part = allParts(state)[0];
    let s = reduce(state, { type: 'variant/add', name: 'As it is' });
    s = reduce(s, { type: 'scene/setVisible', ids: [part], visible: false });
    return { part, s: reduce(s, { type: 'variant/add', name: 'Without' }) };
  };

  it('are named by name or id, case aside, "all" for every one, the saved look by default', async () => {
    const { s, part } = await two();
    expect(resolveVariants(s)).toEqual([{ name: null, state: s }]);
    const all = resolveVariants(s, 'ALL');
    expect(all.map((v) => [v.name, v.state.scene.nodes[part].visible])).toEqual([['As it is', true], ['Without', false]]);
    expect(resolveVariants(s, 'as IT is')[0].state.scene.nodes[part].visible).toBe(true);
    expect(resolveVariants(s, 'V2')[0].name).toBe('Without');
    expect(() => resolveVariants(s, 'Red')).toThrow('no variant "Red"; the project has: As it is, Without');
    const { state } = await box();
    expect(() => resolveVariants(state, 'all')).toThrow('the project has no variants');
    expect(projectInfo(s).variants).toEqual([
      { id: 'v1', name: 'As it is', shown: false },
      { id: 'v2', name: 'Without', shown: true },
    ]);
  });

  it('give each its own scene; a scene file is of one look', async () => {
    const { s } = await two();
    const [a, b] = resolveVariants(s, 'all').map((v) => sceneBytes(v.state, { samples: 1 }));
    expect(a).not.toEqual(b);
    expect(sceneBytes(s, { samples: 1 })).toEqual(b);
    expect(sceneBytes(resolveLook(s, 'as it is'), { samples: 1 })).toEqual(a);
    expect(() => resolveLook(s, 'all')).toThrow('a scene is of one variant');
  });

  it('never write one image over another', () => {
    expect(freeOutput('o/a-Red.png', ['o/a-Blue.png'])).toBe('o/a-Red.png');
    expect(freeOutput('o/a-Red.png', ['o/A-red.png', 'o/a-Red-2.png'])).toBe('o/a-Red-3.png');
  });
});

describe('images on the command line', () => {
  it('decodes a PNG with its alpha (a label), and RGB as before', async () => {
    const data = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 10, 20, 30, 255]);
    const png = await encodePng({ width: 2, height: 2, data });
    expect(await decodePngRgba(png, 100)).toEqual({ width: 2, height: 2, rgba: data });
    expect((await decodePngRgb(png, 100)).rgb).toEqual(new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30]));
    // An opaque PNG (written as RGB) comes back with alpha 255.
    const opaque = await encodePng({ width: 1, height: 1, data: new Uint8Array([1, 2, 3, 255]) });
    expect((await nodeDecoder(opaque, 'PNG')).rgba).toEqual(new Uint8Array([1, 2, 3, 255]));
  });

  it('refuses JPEG with a reason (no decoder outside the browser yet)', async () => {
    await expect(nodeDecoder(new Uint8Array([0xff, 0xd8, 0xff]), 'JPEG')).rejects.toThrow('JPEG images are not decoded by the command line yet');
  });
});

describe('the MCP server', () => {
  const echo: Tool = {
    name: 'echo',
    title: 'Echo',
    description: 'Says it back',
    inputSchema: objectSchema({ text: { type: 'string', description: 'What to say' } }, ['text']),
    async call(a) {
      if (a.text === 'fail') throw new Error('it failed');
      return { content: [{ type: 'text', text: String(a.text) }] };
    },
  };
  const server = () => createMcpServer({ name: 'repackshot', version: '9.9.9' }, [echo]);
  const send = async (s: ReturnType<typeof server>, msg: unknown) => {
    const line = await s.handle(JSON.stringify(msg));
    return line === null ? null : JSON.parse(line);
  };

  it('initializes in the version the client asks for when it knows it, else its own', async () => {
    const s = server();
    const r = await send(s, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'c', version: '1' } } });
    expect(r.result).toMatchObject({ protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'repackshot', version: '9.9.9' } });
    expect((await send(s, { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01' } })).result.protocolVersion).toBe(MCP_PROTOCOL);
  });

  it('lists the tools with their schemas, and never answers a notification', async () => {
    const s = server();
    expect(await send(s, { jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    const r = await send(s, { jsonrpc: '2.0', id: 'a', method: 'tools/list' });
    expect(r).toEqual({ jsonrpc: '2.0', id: 'a', result: { tools: [{ name: 'echo', title: 'Echo', description: 'Says it back', inputSchema: echo.inputSchema }] } });
    expect((await send(s, { jsonrpc: '2.0', id: 3, method: 'ping' })).result).toEqual({});
  });

  it('calls a tool; a tool that fails is a result with isError, not a protocol error', async () => {
    const s = server();
    expect((await send(s, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo', arguments: { text: 'hi' } } })).result).toEqual({ content: [{ type: 'text', text: 'hi' }] });
    expect((await send(s, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: { text: 'fail' } } })).result).toEqual({ content: [{ type: 'text', text: 'it failed' }], isError: true });
  });

  it('answers the protocol errors: unknown tool or arguments, unknown method, not JSON, not JSON-RPC', async () => {
    const s = server();
    expect((await send(s, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'nope' } })).error.code).toBe(-32602);
    expect((await send(s, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: {} } })).error).toEqual({ code: -32602, message: 'missing arguments: text' });
    expect((await send(s, { jsonrpc: '2.0', id: 3, method: 'resources/list' })).error.code).toBe(-32601);
    expect(JSON.parse((await s.handle('{nope'))!).error.code).toBe(-32700);
    expect((await send(s, { id: 4, method: 'ping' })).error.code).toBe(-32600);
    expect(await s.handle('   ')).toBeNull();
  });

  it('answers a batch in one array, leaving out its notifications', async () => {
    const s = server();
    const r = await send(s, [
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: { text: 'b' } } },
    ]);
    expect(r.map((m: { id: number }) => m.id)).toEqual([1, 2]);
  });
});
