/** Builds counting audio at a known tempo from real single-word recordings. */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { SAMPLE_RATE } from "../src/shared/meter.ts";

export const WORDS = ["one", "two", "three", "four"] as const;

export function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
export const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());

/** Mono 16-bit WAV to 8 kHz, trimmed to the spoken word. */
export function loadWord(path: string): Float32Array | null {
  const b = readFileSync(path);
  const step = b.readUInt32LE(24) / SAMPLE_RATE;
  const data = b.indexOf("data") + 8;
  const x = new Float32Array(Math.floor((b.length - data) / 2 / step));
  for (let i = 0; i < x.length; i++) {
    for (let k = 0; k < step; k++) x[i]! += b.readInt16LE(data + 2 * (i * step + k)) / 32768 / step;
  }
  const env: number[] = [];
  for (let i = 0; i + 80 <= x.length; i += 80) env.push(x.subarray(i, i + 80).reduce((a, v) => a + v * v, 0));
  const top = Math.max(...env);
  if (top < 1e-3) return null;
  const from = env.findIndex((e) => e > top * 0.03);
  const to = env.findLastIndex((e) => e > top * 0.03) + 1;
  if (to - from < 8) return null;
  const w = x.slice(from * 80, to * 80);
  const peak = w.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
  return w.map((v) => (v / peak) * 0.5);
}

/** AudioMNIST names files <digit>_<speaker>_<take>.wav */
export function speakers(dir: string) {
  const ids = [...new Set(readdirSync(dir).map((f) => f.split("_")[1]!))].sort();
  return ids.flatMap((id) => [0, 1].map((take) => ({ id, files: WORDS.map((_, i) => join(dir, `${i + 1}_${id}_${take}.wav`)) })));
}

export type Opts = { rate: number; seconds: number; jitterMs: number; snrDb: number; dropPct: number; seed: number; /** Words at random gaps and in random order, like talking. */ talk?: boolean };

export function count(words: Float32Array[], o: Opts): Float32Array {
  const r = rng(o.seed);
  const out = new Float32Array(o.seconds * SAMPLE_RATE);
  const period = (60 / o.rate) * SAMPLE_RATE;
  const start = r() * period;
  let clock = start;
  for (let n = 0; ; n++) {
    clock += o.talk ? period * (0.45 + 1.6 * r() ** 2) : 0;
    const at = Math.round((o.talk ? clock : start + n * period) + (gauss(r) * o.jitterMs * SAMPLE_RATE) / 1000);
    if (at >= out.length) break;
    const skip = r() < o.dropPct / 100;
    const gain = 0.6 + 0.8 * r();
    if (skip) continue;
    const w = words[o.talk ? Math.floor(r() * 4) : n % 4]!;
    const len = Math.min(w.length, Math.floor(period * 0.92)); // people clip words to keep pace
    for (let i = 0; i < len; i++) {
      const fade = Math.min(1, (len - i) / 160);
      if (at + i >= 0 && at + i < out.length) out[at + i]! += w[i]! * gain * fade;
    }
  }
  const p = out.reduce((a, v) => a + v * v, 0) / out.length;
  const noise = Math.sqrt(p / 10 ** (o.snrDb / 10));
  for (let i = 0; i < out.length; i++) out[i] = Math.max(-1, Math.min(1, out[i]! + gauss(r) * noise));
  return out;
}

export function encodeMulaw(x: Float32Array): Uint8Array {
  const out = new Uint8Array(x.length);
  for (let i = 0; i < x.length; i++) {
    let s = Math.max(-32635, Math.min(32635, Math.round(x[i]! * 32768)));
    const sign = s < 0 ? 0x80 : 0;
    s = Math.abs(s) + 0x84;
    const e = Math.max(0, 31 - Math.clz32(s) - 7);
    out[i] = ~(sign | (e << 4) | ((s >> (e + 3)) & 0x0f)) & 0xff;
  }
  return out;
}
