import { describe, expect, it } from "vitest";
import { type Cue, Round } from "../src/shared/drill.ts";

/** Plays a round where `rateAt` says what the meter would hear, and logs cues. */
function play(rateAt: (sec: number, cues: Cue[]) => number | null, seconds = 90) {
  const round = new Round();
  const cues: Cue[] = [];
  const at: number[] = [];
  for (let t = 500; t <= seconds * 1000; t += 500) {
    const c = round.step(t, rateAt(t / 1000, cues));
    if (c) { cues.push(c); at.push(t); }
  }
  return { round, cues, at, kinds: cues.map((c) => c.kind) };
}

describe("a round", () => {
  it("tells a slow caller to speed up, then praises the fix", () => {
    const { cues, round } = play((s, cs) => (s < 5 ? null : cs.some((c) => c.kind === "faster") ? 108 : 84));
    expect(cues[0]).toEqual({ kind: "faster", rate: 84 });
    expect(cues[1]).toEqual({ kind: "good", rate: 108 });
    expect(cues.at(-1)).toEqual({ kind: "finish", why: "time" });
    const s = round.summary();
    expect(s).toMatchObject({ seconds: 60, rate: 108, firstRate: 84, lastRate: 108 });
    expect(s.onTarget).toBeGreaterThan(90);
  });

  it("tells a fast caller to slow down", () => {
    expect(play((s) => (s < 5 ? null : 134)).cues[0]).toEqual({ kind: "slower", rate: 134 });
  });

  it("leads with a beat when telling has not worked twice", () => {
    expect(play((s) => (s < 5 ? null : 84)).kinds.slice(0, 3)).toEqual(["faster", "faster", "lead"]);
  });

  it("measures time on target by the clock, from the first reading", () => {
    const { round } = play((s) => (s < 20 ? null : s < 23 ? 110 : 130));
    expect(round.summary().onTarget).toBeLessThan(10);
  });

  it("never says faster to a very low reading, which may be fast counting misheard", () => {
    expect(play((s) => (s < 5 ? null : 76)).kinds.slice(0, 2)).toEqual(["lead", "lead"]);
    expect(play((s) => (s < 5 ? null : 81)).kinds[0]).toBe("faster");
  });

  it("treats 100 and 120 as on target and 99 and 121 as off", () => {
    const first = (r: number) => play((s) => (s < 5 ? null : r)).cues[0]!.kind;
    expect([first(99), first(100), first(120), first(121)]).toEqual(["faster", "good", "good", "slower"]);
  });

  it("never gives two cues within five seconds", () => {
    const { at } = play((s) => (s < 5 ? null : 84 + (s % 60)));
    for (let i = 1; i < at.length - 1; i++) expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(5000);
  });

  it("asks for a louder count, then stops, when nothing is heard", () => {
    const { cues, round } = play(() => null);
    expect(cues).toEqual([{ kind: "louder" }, { kind: "finish", why: "unheard" }]);
    expect(round.summary()).toMatchObject({ rate: null, onTarget: 0, secondsToTarget: null });
  });

  it("notices when the caller stops, and does not count the silence", () => {
    const { cues, round } = play((s) => (s >= 5 && s <= 20 ? 110 : null));
    expect(cues.at(-1)).toEqual({ kind: "finish", why: "stopped" });
    expect(round.summary().seconds).toBe(20);
  });

  it("stays quiet after it has finished", () => {
    const { round } = play(() => 110);
    expect(round.step(99_000, 80)).toBeNull();
  });
});
