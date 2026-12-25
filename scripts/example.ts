/**
 * usage: bun scripts/example.ts <AudioMNIST-dir> [speaker]
 *
 * Makes the recorded counting voice, then runs one minute of it through the
 * real coach and saves what happened for the landing page.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadWord } from "../eval/synth.ts";
import type { Summary } from "../src/shared/drill.ts";
import { Cues } from "../src/shared/cues.ts";
import { SAMPLE_RATE, decodeMulaw, encodeMulaw } from "../src/shared/meter.ts";
import { Press } from "../src/shared/press.ts";
import { RecordedCaller, WORD } from "../web/src/caller.ts";

const [dir, speaker = "12"] = process.argv.slice(2);
const root = join(import.meta.dirname, "..");
const words = new Float32Array(WORD * 4);
for (let i = 0; i < 4; i++) {
  const w = loadWord(join(dir!, `${i + 1}_${speaker}_0.wav`))!.slice(0, WORD);
  for (let k = 0; k < 160; k++) w[w.length - 1 - k]! *= k / 160; // No click at the cut.
  words.set(w, i * WORD);
}
const recording = encodeMulaw(words);
writeFileSync(join(root, "public/voice/count.ulaw"), recording);

const cues = await Cues.load(async (f) => new Response(readFileSync(join(root, "public/voice", f))));
const caller = new RecordedCaller(decodeMulaw(recording));
const lines: { atMs: number; text: string }[] = [];
let playing: { mark: string; left: number } | null = null;
let atMs = 0;
let summary: Summary | null = null;
const press = new Press({
  play: (audio, mark) => (playing = { mark, left: audio.length }),
  clear: () => (playing = null),
  show(e) {
    caller.listen(e);
    if (e.type === "beat") atMs = e.atMs;
    if (e.type === "line") lines.push({ atMs, text: e.text });
  },
  end: () => (summary = press.summary()),
});
press.start(cues);
for (let n = 0; !summary && n < 1200; n++) {
  press.hear(caller.read(SAMPLE_RATE / 10));
  if (playing && (playing.left -= SAMPLE_RATE / 10) <= 0) {
    const { mark } = playing;
    playing = null;
    press.played(mark);
  }
}
press.close();
if (!summary) throw new Error("the minute never ended");
const s = summary as Summary;
s.samples = s.samples.map((x) => ({ atMs: x.atMs, rate: Math.round(x.rate * 10) / 10 }));
writeFileSync(join(root, "web/src/example.json"), JSON.stringify({ lines, summary: s }) + "\n");
console.log(speaker, { ...s, samples: s.samples.length }, lines.map((l) => `${Math.round(l.atMs / 1000)}s ${l.text}`).slice(1).join(" | "));
process.exit(0);
