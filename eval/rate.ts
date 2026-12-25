/** usage: bun eval/rate.ts <AudioMNIST-dir> [dev|test] [condition] */
import { Meter, decodeMulaw, encodeMulaw } from "../src/shared/meter.ts";
import { count, loadWord, speakers } from "./synth.ts";

const [dir, split = "dev", only] = process.argv.slice(2);
/** The obvious approach, for comparison: count loud moments and divide by time. */
function countPeaks(audio: Float32Array, seconds: number) {
  const level: number[] = [];
  for (let i = 0; i + 80 <= audio.length; i += 80) level.push(Math.sqrt(audio.subarray(i, i + 80).reduce((a, v) => a + v * v, 0) / 80));
  const gate = Math.max(...level) * 0.35;
  let n = 0;
  for (let i = 1, quietUntil = 0; i < level.length; i++) {
    if (level[i]! > gate && level[i - 1]! <= gate && i >= quietUntil) { n++; quietUntil = i + 20; }
  }
  return (n * 60) / seconds;
}

const all = speakers(dir!);
// Tune on even speakers, report on odd ones.
const pool = all.filter((s) => Number(s.id) % 2 === (split === "dev" ? 0 : 1));
const conditions = {
  "clean line": { jitterMs: 15, snrDb: 30, dropPct: 0 },
  "uneven counting": { jitterMs: 40, snrDb: 20, dropPct: 5 },
  "noisy room": { jitterMs: 25, snrDb: 8, dropPct: 5 },
  "talking": { jitterMs: 0, snrDb: 20, dropPct: 0, talk: true },
};
for (const [name, c] of Object.entries(conditions)) {
  if (only && !name.startsWith(only)) continue;
  const errs: number[] = [];
  let naive = 0;
  let silent = 0, octave = 0, n = 0;
  const worst: string[] = [];
  const hit: Record<number, number> = {};
  pool.forEach((s, k) => {
    const words = s.files.map(loadWord);
    if (words.some((w) => !w)) return;
    for (const rate of [70, 85, 100, 110, 120, 140, 160]) {
      n++;
      const m = new Meter();
      const audio = decodeMulaw(encodeMulaw(count(words as Float32Array[], { rate, seconds: 10, seed: k * 1000 + rate, ...c })));
      if (Math.abs(countPeaks(audio, 10) - rate) <= 5) naive++;
      let got: number | null = null;
      for (let t = 0; t < audio.length; t += 4000) {
        m.push(audio.subarray(t, t + 4000));
        got = m.steady().rate ?? got; // the last number the coach would have used
      }
      if (got === null) { silent++; continue; }
      const e = Math.abs(got - rate);
      errs.push(e);
      if (e <= 5) hit[rate] = (hit[rate] ?? 0) + 1;
      if (e > 15) { octave++; worst.push(`${rate}->${got.toFixed(0)}`); }
    }
  });
  if ("talk" in c) {
    console.log(`${split} ${pool.length / 2} speakers  ${name.padEnd(16)} n=${n} stayed silent=${((100 * silent) / n).toFixed(1)}%`);
    continue;
  }
  errs.sort((a, b) => a - b);
  const within = (x: number) => ((100 * errs.filter((e) => e <= x).length) / n).toFixed(1);
  console.log(`${split} ${pool.length / 2} speakers  ${name.padEnd(16)} n=${n} median=${errs[errs.length >> 1]?.toFixed(2)} within5=${within(5)}% within10=${within(10)}% wrong>15=${octave} silent=${silent} peak-count within5=${((100 * naive) / n).toFixed(1)}%  by rate ${Object.entries(hit).map(([r, h]) => `${r}:${Math.round((h * 700) / n)}%`).join(" ")}  ${worst.slice(0, 6).join(" ")}`);
}
