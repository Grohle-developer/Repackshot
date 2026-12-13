// Phase K7, "interiors in CI": the procedural example room (K2) in the scene type Interior is the interiors test scene
// of the CI. It must not depend on a download, its RSB is pinned by hash (tests/fixtures/interiors-pins.json, which
// tools/interiors-sheet.mjs also checks against the native `rt`'s render statistics and PNG), and the engine workflow
// runs that sheet. Fast: no render here, only the scene and its file.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { roomOf } from '../src/core/room-ops';
import { sha256Hex } from '../src/core/sha256';
import { interiorsEye, interiorsRsb, interiorsState } from './interiors-scene';
import { readRsb } from './rsb-reader';

const pins = JSON.parse(readFileSync('tests/fixtures/interiors-pins.json', 'utf8')) as { width: number; height: number; spp: number; rsbSha256: string; rays: number; pngSha256: string };

describe('K7 · the interiors scene of the CI', () => {
  it('is the example room in the Interior scene type, with its sofa and its lamp', () => {
    const s = interiorsState();
    expect(s.scene.type).toBe('INTERIOR');
    const names = Object.values(s.scene.nodes).map((n) => n.name);
    expect(names).toContain('Sofa');
    expect(names).toContain('Lamp');
    expect(roomOf(s, s.selection.ids[0])).toBeTruthy();
  });

  it('puts the camera inside the room, at eye height', () => {
    const [x, y, z] = interiorsEye();
    expect(Math.abs(x)).toBeLessThan(2500);
    expect(Math.abs(y)).toBeLessThan(2000);
    expect(z).toBeGreaterThan(800);
    expect(z).toBeLessThan(1700);
  });

  it('needs no download: every mesh is procedural and no image is read from anywhere', () => {
    const rsb = readRsb(interiorsRsb(pins.width, pins.height, pins.spp));
    const names = rsb.tags;
    expect(names).not.toContain('IMGS');
    expect(Object.values(interiorsState().scene.nodes).every((n) => !('assetKey' in n))).toBe(true);
  });

  it('writes the same RSB every time: the pinned sha-256', () => {
    const a = interiorsRsb(pins.width, pins.height, pins.spp);
    const b = interiorsRsb(pins.width, pins.height, pins.spp);
    expect(sha256Hex(a)).toBe(sha256Hex(b));
    // If this fails after a change of the room, the scene type or the file format that is meant: run
    // `node tools/interiors-sheet.mjs --update` (it renders with rt and rewrites the pins) and say so in the PR.
    expect(sha256Hex(a)).toBe(pins.rsbSha256);
  });

  it('is rendered by the engine workflow, offline, with its pins', () => {
    const yml = readFileSync('.github/workflows/engine.yml', 'utf8');
    expect(yml).toContain('tools/interiors-sheet.mjs');
    expect(pins.rays).toBeGreaterThan(0);
    expect(pins.pngSha256).toMatch(/^[0-9a-f]{64}$/);
    const tool = readFileSync('tools/interiors-sheet.mjs', 'utf8');
    expect(tool).not.toMatch(/polyhaven|ambientcg|fetch\(/i);
  });
});
