import type { LiveEvent } from "../../src/shared/events.ts";
import { SAMPLE_RATE } from "../../src/shared/meter.ts";

/** Four recorded words, back to back in one file, each this long. */
export const WORD = 3600;

/**
 * A stand-in for a person with a cushion: a recorded voice that counts too
 * slowly at first and speeds up when the coach tells it to.
 */
export class RecordedCaller {
  private rate = 84;
  private goal = 84;
  private queue = new Float32Array(SAMPLE_RATE * 4);
  private at = 0; // Samples made so far.
  private next = 0; // Where the next word starts.
  private word = 0;

  constructor(private words: Float32Array) {}

  listen(e: LiveEvent) {
    if (e.type !== "line") return;
    if (e.text.endsWith("Faster.")) this.goal += 13;
    if (e.text.endsWith("Slower.")) this.goal -= 13;
    if (e.text.startsWith("Press with me")) this.goal = 110;
  }

  /** The next `n` samples of counting. */
  read(n: number): Float32Array {
    while (this.next < this.at + n) {
      const from = (this.word++ % 4) * WORD;
      const off = Math.round(this.next - this.at);
      for (let i = 0; i < WORD; i++) this.queue[off + i]! += this.words[from + i]!;
      this.rate += Math.max(-3, Math.min(3, this.goal - this.rate));
      this.next += (60 / this.rate) * SAMPLE_RATE * (1 + 0.03 * Math.sin(this.word * 2.4));
    }
    const out = this.queue.slice(0, n);
    this.queue.copyWithin(0, n);
    this.queue.fill(0, this.queue.length - n);
    this.at += n;
    return out;
  }
}
