#!/usr/bin/env node
// M4: the reflectivity and edge tint of the catalogue's metals, fitted from public tables of n and k.
//
//   node tools/metal-fit.mjs           writes src/data/metals.ts (the numbers, their sources and how well each fits)
//   node tools/metal-fit.mjs --check   fails when src/data/metals.ts is not what the tables give
//
// The tables are the files of tools/assets/metal-nk/, copies of those of the refractiveindex.info database
// (https://github.com/polyanskiy/refractiveindex.info-database, public domain, CC0 1.0). The method is src/core/metal-fit.ts's.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TABLES = join(ROOT, 'tools/assets/metal-nk');
const OUT = join(ROOT, 'src/data/metals.ts');

/**
 * Presets that are a metal under a finish, not the bare metal: the metal's edge tint is kept (the conductor Fresnel), the reflectivity
 * is the colour the catalogue had hand-set for the finish (an oxide, an anodic layer, a passivation), which no table of n and k gives.
 * For Fable's verdict (ROADMAP M4).
 */
const COATED = [
  { preset: 'CAST_IRON', metal: 'IRON', reflectivity: [0.16, 0.16, 0.17], finish: 'Cast iron is not polished bare iron: its oxidised, graphite-flecked skin reflects far less than the metal' },
  { preset: 'ALU_ANOD', metal: 'ALUMINIUM', reflectivity: [0.52, 0.54, 0.57], finish: 'Anodised aluminium is aluminium under a dyed oxide layer, which absorbs part of what the metal reflects' },
  { preset: 'ZINC', metal: 'ZINC', reflectivity: [0.66, 0.67, 0.68], finish: 'Zinc plating is passivated: a chromate film dulls the bare metal' },
];

/** The metals, in the order of the file: the table each is fitted from, and what it is. */
const METALS = [
  { key: 'ALUMINIUM', file: 'Al-Rakic.yml', label: 'Aluminium', ref: 'A. D. Rakic, Appl. Opt. 34, 4755 (1995), doi:10.1364/AO.34.004755', path: 'main/Al/nk/Rakic.yml' },
  { key: 'STAINLESS', file: 'Steel-Karlsson.yml', label: 'Austenitic stainless steel (Avesta 832 MV, similar to SS316)', ref: 'B. Karlsson and C. G. Ribbing, J. Appl. Phys. 53, 6340 (1982), doi:10.1063/1.331503 (data extracted from a figure)', path: 'other/alloys/stainless steel/nk/Karlsson-austenitic.yml' },
  { key: 'CHROMIUM', file: 'Cr-Johnson.yml', label: 'Chromium', ref: 'P. B. Johnson and R. W. Christy, Phys. Rev. B 9, 5056 (1974), doi:10.1103/PhysRevB.9.5056', path: 'main/Cr/nk/Johnson.yml' },
  { key: 'BRASS', file: 'Brass-Querry.yml', label: 'Brass, 70 % Cu 30 % Zn', ref: 'M. R. Querry, Optical constants, Contractor Report CRDC-CR-85034 (1985)', path: 'other/alloys/Cu-Zn/nk/Querry-Cu70Zn30.yml' },
  { key: 'COPPER', file: 'Cu-Johnson.yml', label: 'Copper', ref: 'P. B. Johnson and R. W. Christy, Phys. Rev. B 6, 4370 (1972), doi:10.1103/PhysRevB.6.4370', path: 'main/Cu/nk/Johnson.yml' },
  { key: 'GOLD', file: 'Au-Johnson.yml', label: 'Gold', ref: 'P. B. Johnson and R. W. Christy, Phys. Rev. B 6, 4370 (1972), doi:10.1103/PhysRevB.6.4370', path: 'main/Au/nk/Johnson.yml' },
  { key: 'TITANIUM', file: 'Ti-Johnson.yml', label: 'Titanium', ref: 'P. B. Johnson and R. W. Christy, Phys. Rev. B 9, 5056 (1974), doi:10.1103/PhysRevB.9.5056', path: 'main/Ti/nk/Johnson.yml' },
  { key: 'IRON', file: 'Fe-Querry.yml', label: 'Iron', ref: 'M. R. Querry, Optical constants, Contractor Report CRDC-CR-85034 (1985)', path: 'main/Fe/nk/Querry.yml' },
  { key: 'ZINC', file: 'Zn-Querry.yml', label: 'Zinc', ref: 'M. R. Querry, Optical constants of minerals and other materials from the millimeter to the ultraviolet, Contractor Report CRDEC-CR-88009 (1987)', path: 'main/Zn/nk/Querry.yml' },
];

const server = await createServer({ root: ROOT, server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
try {
  const { parseNkYaml, fitMetal, LAMBDA_FROM_NM, LAMBDA_TO_NM, LAMBDA_STEP_NM, FIT_ANGLES_DEG } = await server.ssrLoadModule('/src/core/metal-fit.ts');
  const round = (v) => Math.round(v * 10000) / 10000;
  const triple = (v) => `[${v.map((x) => round(x).toFixed(4)).join(', ')}]`;
  const rows = METALS.map((m) => {
    const table = parseNkYaml(readFileSync(join(TABLES, m.file), 'utf8'));
    const fit = fitMetal(table);
    return { ...m, rows: table.wavelengthUm.length, from: table.wavelengthUm[0], to: table.wavelengthUm[table.wavelengthUm.length - 1], fit };
  });
  const body = rows
    .map(
      (r) => `  ${r.key}: {
    label: ${JSON.stringify(r.label)},
    reflectivity: ${triple(r.fit.reflectivity)},
    edgeTint: ${triple(r.fit.edgeTint)},
    // RMS distance of this pair's curve to the spectral one over the fitted angles, per channel.
    rms: ${triple(r.fit.rms)},
    source: { table: ${JSON.stringify(r.file)}, database: ${JSON.stringify(r.path)}, reference: ${JSON.stringify(r.ref)}, rows: ${r.rows}, fromUm: ${r.from}, toUm: ${r.to} },
  },`,
    )
    .join('\n');
  const text = `// GENERATED by tools/metal-fit.mjs: do not edit by hand (node tools/metal-fit.mjs rewrites it; tests/m4-metals.test.ts checks it).
//
// M4: the metals of the catalogue as Gulbrandsen's artist-friendly pair (core/conductor.ts), fitted from public tables of the
// optical constants n and k. The tables are copies, in tools/assets/metal-nk/, of the files of the refractiveindex.info
// database (https://github.com/polyanskiy/refractiveindex.info-database, public domain, CC0 1.0); \`source\` names each, its
// reference and the range it covers. How a table becomes a pair (src/core/metal-fit.ts):
//   - n and k are interpolated linearly in wavelength and sampled from ${LAMBDA_FROM_NM} to ${LAMBDA_TO_NM} nm every ${LAMBDA_STEP_NM} nm;
//   - the spectral reflectance at each angle is the unpolarised Fresnel equations for a conductor;
//   - a spectrum is turned into linear sRGB with the CIE 1931 2 degree colour matching functions (the analytic fit of Wyman,
//     Sloan and Shirley, JCGT 2(2), 2013) under an equal-energy light, the sRGB matrix of IEC 61966-2-1, and a per-channel
//     white balance (a spectrum of 1 everywhere is (1, 1, 1));
//   - \`reflectivity\` is that colour at normal incidence; \`edgeTint\` the value per channel whose curve is nearest, in least
//     squares over ${FIT_ANGLES_DEG[0]} to ${FIT_ANGLES_DEG[FIT_ANGLES_DEG.length - 1]} degrees every degree, to that colour of the spectral reflectance at each angle.

export type MetalKey = ${rows.map((r) => `'${r.key}'`).join(' | ')};

export interface MetalFitEntry {
  label: string;
  /** Linear RGB reflectance at normal incidence (it is the material's base colour). */
  reflectivity: readonly [number, number, number];
  /** Linear RGB edge tint, 0 (darkest edge) to 1 (brightest). */
  edgeTint: readonly [number, number, number];
  rms: readonly [number, number, number];
  source: { table: string; database: string; reference: string; rows: number; fromUm: number; toUm: number };
}

export const METALS: Readonly<Record<MetalKey, MetalFitEntry>> = {
${body}
};

/** Presets that are a metal under a finish: their reflectivity is the hand-set colour of the finish, the edge tint the bare metal's (a verdict for Fable). */
export const COATED_PRESETS: Readonly<Record<string, { reflectivity: readonly [number, number, number]; finish: string }>> = {
${COATED.map((c) => `  ${c.preset}: { reflectivity: ${triple(c.reflectivity)}, finish: ${JSON.stringify(c.finish)} },`).join('\n')}
};

/** The metal each catalogue preset (data/materials.ts) takes its reflectivity and edge tint from. */
export const METAL_OF_PRESET: Readonly<Record<string, MetalKey>> = {
  ALU_ANOD: 'ALUMINIUM',
  ALU_BRUSH: 'ALUMINIUM',
  ALU_POLISH: 'ALUMINIUM',
  INOX: 'STAINLESS',
  STEEL_BRUSH: 'STAINLESS',
  CHROME: 'CHROMIUM',
  BRASS: 'BRASS',
  COPPER: 'COPPER',
  GOLD: 'GOLD',
  TITANIUM: 'TITANIUM',
  CAST_IRON: 'IRON',
  ZINC: 'ZINC',
};
`;
  if (process.argv.includes('--check')) {
    if (readFileSync(OUT, 'utf8') !== text) {
      console.error('src/data/metals.ts is not what the tables give: run node tools/metal-fit.mjs');
      process.exitCode = 1;
    } else console.log('src/data/metals.ts matches the tables');
  } else {
    writeFileSync(OUT, text);
    for (const r of rows) console.log(r.key.padEnd(10), 'r', triple(r.fit.reflectivity), 'g', triple(r.fit.edgeTint), 'rms', triple(r.fit.rms), `${r.from}-${r.to} um, ${r.rows} rows`);
  }
} finally {
  await server.close();
}
