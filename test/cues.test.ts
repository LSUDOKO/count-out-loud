import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { LINES, MAX_SPOKEN, MIN_SPOKEN, spoken } from "../src/shared/lines.ts";
import { Meter, decodeMulaw } from "../src/shared/meter.ts";
import { Cues, beat } from "../src/worker/cues.ts";

it("says numbers the way people do", () => {
  expect([55, 90, 100, 101, 110, 113, 120, 185].map(spoken)).toEqual([
    "fifty-five", "ninety", "one hundred", "one oh one", "one ten", "one thirteen", "one twenty", "one eighty-five",
  ]);
});

it("has recorded audio for every line it can say", async () => {
  const cues = await Cues.load(env.ASSETS);
  for (const name of Object.keys(LINES)) {
    const seconds = cues.clip(name).length / 8000;
    expect(seconds, name).toBeGreaterThan(0.4);
    expect(seconds, name).toBeLessThan(15);
  }
});

it("keeps odd readings within the recorded numbers", async () => {
  const cues = await Cues.load(env.ASSETS);
  expect(cues.render({ kind: "faster", rate: 12 }).text).toBe(LINES[`n${MIN_SPOKEN}`]);
  expect(cues.render({ kind: "slower", rate: 400 }).text).toBe(LINES[`n${MAX_SPOKEN}`]);
});

it("leads with a beat the meter itself reads as 110", () => {
  const m = new Meter();
  m.push(decodeMulaw(beat(14)));
  expect(Math.abs(m.read().rate! - 110)).toBeLessThan(1.5);
});
