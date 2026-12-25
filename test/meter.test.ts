import { describe, expect, it } from "vitest";
import { Meter, SAMPLE_RATE, decodeMulaw } from "../src/shared/meter.ts";
import { type Opts, count, encodeMulaw, rng } from "../eval/synth.ts";

/** Four short vowel-like buzzes. Synthetic, so tests need no recordings. */
const buzz = [140, 180, 120, 160].map((hz, k) =>
  Float32Array.from({ length: 1600 + 300 * k }, (_, i) => {
    const t = i / SAMPLE_RATE;
    const env = Math.min(1, i / 120) * Math.exp(-t * 9);
    return 0.5 * env * (Math.sin(2 * Math.PI * hz * t) + 0.6 * Math.sin(2 * Math.PI * hz * 5 * t));
  }),
);

const base: Opts = { rate: 110, seconds: 10, jitterMs: 15, snrDb: 25, dropPct: 0, seed: 7 };

function listen(audio: Float32Array) {
  const m = new Meter();
  let last: number | null = null;
  for (let t = 0; t < audio.length; t += SAMPLE_RATE / 2) {
    m.push(audio.subarray(t, t + SAMPLE_RATE / 2));
    last = m.steady().rate;
  }
  return last;
}

describe("Meter", () => {
  it.each([70, 85, 100, 110, 120])("reads %i a minute within 3", (rate) => {
    expect(Math.abs(listen(count(buzz, { ...base, rate }))! - rate)).toBeLessThan(3);
  });

  it("survives the phone codec and a missed word", () => {
    const audio = decodeMulaw(encodeMulaw(count(buzz, { ...base, rate: 104, dropPct: 8 })));
    expect(Math.abs(listen(audio)! - 104)).toBeLessThan(4);
  });

  it("says nothing about silence, noise or a dead line", () => {
    const r = rng(3);
    expect(listen(new Float32Array(SAMPLE_RATE * 8))).toBeNull();
    expect(listen(Float32Array.from({ length: SAMPLE_RATE * 8 }, () => (r() - 0.5) * 0.2))).toBeNull();
  });

  it("needs a few seconds before it speaks", () => {
    const m = new Meter();
    m.push(count(buzz, { ...base, seconds: 3 }));
    expect(m.read().rate).toBeNull();
  });

  it("follows a caller who speeds up", () => {
    const slow = count(buzz, { ...base, rate: 84 });
    const fast = count(buzz, { ...base, rate: 112 });
    const both = new Float32Array(slow.length + fast.length);
    both.set(slow);
    both.set(fast, slow.length);
    expect(Math.abs(listen(both)! - 112)).toBeLessThan(3);
  });

  it("decodes mu-law to the values in G.711", () => {
    const [negMax, posMax, zero] = decodeMulaw(Uint8Array.of(0x00, 0x80, 0xff));
    expect(negMax! * 32768).toBe(-32124);
    expect(posMax! * 32768).toBe(32124);
    expect(zero).toBeCloseTo(0);
  });
});
