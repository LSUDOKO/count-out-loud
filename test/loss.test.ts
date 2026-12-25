import { expect, it } from "vitest";
import { LossDetector } from "../web/src/loss.ts";

/** Feeds 100 ms pieces; `at` says when piece `i` arrives, or null if it was dropped. */
function run(at: (i: number) => number | null) {
  const d = new LossDetector();
  let hits = 0;
  for (let i = 0; i < 100; i++) {
    const ms = at(i);
    if (ms !== null && d.push(0.1, ms)) hits++;
  }
  return hits;
}

it("accepts steady audio and audio that only arrives late", () => {
  expect(run((i) => i * 100)).toBe(0);
  expect(run((i) => (i >= 42 && i < 47 ? 4700 : i * 100))).toBe(0); // A half-second hiccup, then it catches up.
});

it("notices audio that never arrives", () => {
  expect(run((i) => (i % 12 === 5 ? null : i * 100))).toBeGreaterThan(5); // One piece in twelve reads 110 as 120.
  expect(run((i) => (i === 50 ? null : i * 100))).toBe(1);
});
