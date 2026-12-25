import type { Cue } from "../shared/drill.ts";
import { TARGET } from "../shared/drill.ts";
import { LINES, MAX_SPOKEN, MIN_SPOKEN } from "../shared/lines.ts";
import { SAMPLE_RATE, encodeMulaw } from "../shared/meter.ts";

/** The pressing-phase voice: clips rendered ahead of time, so a cue starts at once. */
export class Cues {
  private constructor(private audio: Uint8Array, private index: Record<string, [number, number]>) {}

  static async load(assets: Fetcher): Promise<Cues> {
    const [audio, index] = await Promise.all(
      ["cues.ulaw", "cues.json"].map(async (f) => {
        const res = await assets.fetch(`https://assets.local/voice/${f}`);
        if (!res.ok) throw new Error(`missing ${f}`);
        return res;
      }),
    );
    return new Cues(new Uint8Array(await audio!.arrayBuffer()), await index!.json());
  }

  clip(name: string): Uint8Array {
    const [start, length] = this.index[name]!;
    return this.audio.subarray(start, start + length);
  }

  /** The audio for a cue, and the words, for the screen. */
  render(cue: Cue): { audio: Uint8Array; text: string } {
    if (cue.kind === "lead") {
      return { audio: join([this.clip("lead"), beat(10), this.clip("leadEnd")]), text: `${LINES.lead} ${LINES.leadEnd}` };
    }
    const name =
      cue.kind === "finish" ? cue.why
      : "rate" in cue ? `n${Math.max(MIN_SPOKEN, Math.min(MAX_SPOKEN, cue.rate))}`
      : cue.kind;
    return { audio: this.clip(name), text: LINES[name]! };
  }
}

/** A click track at the middle of the target range. */
export function beat(count: number, rate = TARGET.beat): Uint8Array {
  const step = Math.round((60 / rate) * SAMPLE_RATE);
  const x = new Float32Array(step * count);
  for (let n = 0; n < count; n++)
    for (let i = 0; i < 640; i++) x[n * step + i] = 0.6 * Math.exp(-i / 130) * Math.sin((2 * Math.PI * 1000 * i) / SAMPLE_RATE);
  return encodeMulaw(x);
}

function join(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function toBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
