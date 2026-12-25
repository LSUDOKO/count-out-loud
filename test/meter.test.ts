import { describe, expect, it } from "vitest";
import { Meter, SAMPLE_RATE, decodeMulaw, encodeMulaw } from "../src/shared/meter.ts";
import { rng } from "../eval/synth.ts";
import { counting } from "./voice.ts";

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
    expect(Math.abs(listen(counting({ rate }))! - rate)).toBeLessThan(3);
  });

  it("survives the phone codec and a missed word", () => {
    const audio = decodeMulaw(encodeMulaw(counting({ rate: 104, dropPct: 8 })));
    expect(Math.abs(listen(audio)! - 104)).toBeLessThan(4);
  });

  it("says nothing about silence, noise or a dead line", () => {
    const r = rng(3);
    expect(listen(new Float32Array(SAMPLE_RATE * 8))).toBeNull();
    expect(listen(Float32Array.from({ length: SAMPLE_RATE * 8 }, () => (r() - 0.5) * 0.2))).toBeNull();
  });

  it("needs a few seconds before it speaks", () => {
    const m = new Meter();
    m.push(counting({ seconds: 3 }));
    expect(m.read().rate).toBeNull();
  });

  it("follows a caller who speeds up", () => {
    const slow = counting({ rate: 84 });
    const fast = counting({ rate: 112 });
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
