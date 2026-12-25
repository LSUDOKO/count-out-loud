import { SAMPLE_RATE } from "../src/shared/meter.ts";
import { type Opts, count } from "../eval/synth.ts";

/** Four short vowel-like buzzes. Synthetic, so tests need no recordings. */
export const buzz = [140, 180, 120, 160].map((hz, k) =>
  Float32Array.from({ length: 1600 + 300 * k }, (_, i) => {
    const t = i / SAMPLE_RATE;
    const env = Math.min(1, i / 120) * Math.exp(-t * 9);
    return 0.5 * env * (Math.sin(2 * Math.PI * hz * t) + 0.6 * Math.sin(2 * Math.PI * hz * 5 * t));
  }),
);
export const counting = (o: Partial<Opts>) => count(buzz, { rate: 110, seconds: 10, jitterMs: 15, snrDb: 25, dropPct: 0, seed: 7, ...o });
