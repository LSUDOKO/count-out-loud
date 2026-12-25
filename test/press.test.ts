import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { LINES, MAX_SPOKEN, MIN_SPOKEN, spoken } from "../src/shared/lines.ts";
import { Meter, decodeMulaw } from "../src/shared/meter.ts";
import { Cues, beat } from "../src/shared/cues.ts";
import type { LiveEvent } from "../src/shared/events.ts";
import { Press } from "../src/shared/press.ts";
import { RecordedCaller } from "../web/src/caller.ts";

const load = () => Cues.load((f) => env.ASSETS.fetch(`https://assets.local/voice/${f}`));

it("says numbers the way people do", () => {
  expect([55, 90, 100, 101, 110, 113, 120, 185].map(spoken)).toEqual([
    "fifty-five", "ninety", "one hundred", "one oh one", "one ten", "one thirteen", "one twenty", "one eighty-five",
  ]);
});

it("has recorded audio for every line it can say", async () => {
  const cues = await load();
  for (const name of Object.keys(LINES)) {
    const seconds = cues.clip(name).length / 8000;
    expect(seconds, name).toBeGreaterThan(0.4);
    expect(seconds, name).toBeLessThan(15);
  }
});

it("keeps odd readings within the recorded numbers", async () => {
  const cues = await load();
  expect(cues.render({ kind: "faster", rate: 12 }).text).toBe(LINES[`n${MIN_SPOKEN}`]);
  expect(cues.render({ kind: "slower", rate: 400 }).text).toBe(LINES[`n${MAX_SPOKEN}`]);
});

it("leads with a beat the meter itself reads as 110", () => {
  const m = new Meter();
  m.push(decodeMulaw(beat(14)));
  expect(Math.abs(m.read().rate! - 110)).toBeLessThan(1.5);
});

/** Runs a whole round faster than real time, with playback simulated. */
async function round(speaker: { read(n: number): Float32Array; listen(e: LiveEvent): void }) {
  const said: string[] = [];
  let playing: { mark: string; left: number } | null = null;
  let ended = false;
  const press = new Press({
    play: (audio, mark) => void (playing = { mark, left: audio.length }),
    clear: () => void (playing = null),
    show(e) {
      speaker.listen(e);
      if (e.type === "line") said.push(e.text);
    },
    end: () => void (ended = true),
  });
  press.start(await load());
  for (let n = 0; !ended && n < 900; n++) {
    press.hear(speaker.read(800));
    const p = playing as { mark: string; left: number } | null;
    if (p && (p.left -= 800) <= 0) {
      playing = null;
      press.played(p.mark);
    }
  }
  press.close();
  return { said, ended, summary: press.summary() };
}

it("coaches a slow recorded voice up to the target", async () => {
  const words = await env.ASSETS.fetch("https://assets.local/voice/count.ulaw");
  const { said, ended, summary } = await round(new RecordedCaller(decodeMulaw(new Uint8Array(await words.arrayBuffer()))));
  expect(ended).toBe(true);
  expect(said[1]).toBe("You're at eighty-four. Faster.");
  expect(said.at(-1)).toBe("And stop. Rest your arms.");
  expect(summary.firstRate).toBe(84);
  expect(summary.lastRate).toBeGreaterThanOrEqual(108);
  expect(summary.secondsToTarget).toBeLessThan(25);
  // The slow first third must count against them.
  expect(summary.onTarget).toBeGreaterThan(55);
  expect(summary.onTarget).toBeLessThan(75);
});

it("asks for a louder count, then gives up kindly on silence", async () => {
  const { said, summary } = await round({ read: (n) => new Float32Array(n), listen() {} });
  expect(said.slice(1)).toEqual([LINES.louder, LINES.unheard]);
  expect(summary.rate).toBeNull();
});
