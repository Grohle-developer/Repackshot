// Finish by noise on the command line (phase Y15): E10's adaptive sampling, the application's own criterion. The engine
// decides (rounds of samples go to the noisiest 8 x 8 blocks until every block's relative error of the mean is under the
// target); the command only tells it the target the way the application does (`RNDR.adaptive` and `RNDR.noise_threshold`
// in the scene, core/render.ts `adaptiveOf`) and reads back what `rt` says it reached. `--samples` and `--max-seconds` stay
// the caps. No Node, no DOM.

import { NOISE_THRESHOLD_MAX, NOISE_THRESHOLD_MIN, noiseFraction } from '../core/render';

/** The words of `--noise`: a percentage as the application's *Finish by Noise* field takes it, `1`, `0.8` or `1%`. */
export function parseNoise(text: string): number {
  const m = /^\s*(\d+(?:\.\d+)?)\s*%?\s*$/.exec(text);
  if (!m || Number(m[1]) <= 0) throw new Error(`--noise expects a percentage like 1 (the relative error of a pixel's mean; ${NOISE_THRESHOLD_MIN} to ${NOISE_THRESHOLD_MAX}), got "${text}"`);
  return Number(m[1]);
}

/** What the engine is told for a threshold in percent (a fraction, as the application writes it) and the percent that means. */
export function noiseTarget(percent: number): { noiseThreshold: number; percent: number; clamped: boolean } {
  const noiseThreshold = noiseFraction(percent);
  const effective = Math.round(noiseThreshold * 1000) / 10;
  return { noiseThreshold, percent: effective, clamped: effective !== percent };
}

/** What `rt` says about the samples of a render. */
export interface SampleReport {
  /** The fewest and the most samples any pixel got (equal when every pixel got the same). */
  min: number;
  max: number;
  /** Adaptive sampling only: how many rounds, whether every block reached the target, and the noise of the noisiest block, percent. */
  adaptive?: { rounds: number; converged: boolean; noisiestPercent: number | null };
  /** Seconds the render took. */
  seconds: number | null;
}

/**
 * Reads the lines `rt` prints (`rendered 212 spp, 1234 rays in 3.2 s (...)`, and with adaptive sampling `adaptive: 16 to 212 spp
 * in 5 rounds, converged, the noisiest block at 0.97 %`) as they come. Feed every line; `report()` is what was seen so far.
 */
export function sampleReader(): { line(text: string): void; report(): SampleReport | null } {
  let spp: number | null = null;
  let seconds: number | null = null;
  let adaptive: { min: number; max: number; rounds: number; converged: boolean; noisiestPercent: number | null } | null = null;
  return {
    line(text) {
      const done = /\brendered (\d+) spp, \d+ rays in ([\d.]+) s/.exec(text);
      if (done) {
        spp = Number(done[1]);
        seconds = Number(done[2]);
      }
      const a = /\badaptive: (\d+) to (\d+) spp in (\d+) rounds?, (converged|stopped)(?:, the noisiest block at ([\d.]+) %)?/.exec(text);
      if (a) adaptive = { min: Number(a[1]), max: Number(a[2]), rounds: Number(a[3]), converged: a[4] === 'converged', noisiestPercent: a[5] === undefined ? null : Number(a[5]) };
    },
    report() {
      if (adaptive) return { min: adaptive.min, max: adaptive.max, adaptive: { rounds: adaptive.rounds, converged: adaptive.converged, noisiestPercent: adaptive.noisiestPercent }, seconds };
      return spp === null ? null : { min: spp, max: spp, seconds };
    },
  };
}

/**
 * Whether an adaptive render got every block under its target (percent). The engine's own word "converged" only says no block
 * is left to sample, which is also so when every block reached the sample cap: the noisiest block's noise decides.
 * Null for a render that was not finished by noise.
 */
export function targetMet(r: SampleReport | null, target: number | null): boolean | null {
  if (!r?.adaptive || target === null) return null;
  return r.adaptive.noisiestPercent === null ? r.adaptive.converged : r.adaptive.noisiestPercent <= target;
}

/** One line for a person: where a render ended, and why. `cap` is the samples it was allowed, `target` the noise asked, percent. */
export function sampleSummary(r: SampleReport, cap: number | null, target?: number): string {
  if (!r.adaptive) return `${r.max} samples per pixel${r.seconds === null ? '' : ` in ${r.seconds.toFixed(1)} s`}`;
  const a = r.adaptive;
  const met = target !== undefined ? targetMet(r, target) : a.converged;
  const why = met ? `every block under ${target ?? '?'} % noise` : cap !== null && r.max >= cap ? `stopped at the cap of ${cap} samples with the noise still over ${target ?? '?'} % somewhere` : `stopped by time with the noise still over ${target ?? '?'} % somewhere`;
  return `${r.min} to ${r.max} samples per pixel in ${a.rounds} rounds, ${why}${a.noisiestPercent === null ? '' : ` (the noisiest block ended at ${a.noisiestPercent.toFixed(2)} %)`}`;
}
