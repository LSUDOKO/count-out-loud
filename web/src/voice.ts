import { Cues } from "../../src/shared/cues.ts";
import { SAMPLE_RATE, decodeMulaw } from "../../src/shared/meter.ts";

let cues: Promise<Cues> | null = null;
/** The coach's recorded lines, fetched once when first needed. */
export const loadCues = () => (cues ??= Cues.load((f) => fetch(`/voice/${f}`)).catch((e) => ((cues = null), Promise.reject(e))));

/** Plays raw phone audio and says when it has finished. */
export class Speaker {
  private now: AudioBufferSourceNode | null = null;
  constructor(readonly ctx = new AudioContext()) {}

  play(audio: Uint8Array | Float32Array, done?: () => void) {
    this.clear();
    const x = audio instanceof Uint8Array ? decodeMulaw(audio) : audio;
    const buffer = this.ctx.createBuffer(1, x.length, SAMPLE_RATE);
    buffer.getChannelData(0).set(x);
    const node = (this.now = this.ctx.createBufferSource());
    node.buffer = buffer;
    node.connect(this.ctx.destination);
    node.onended = () => {
      if (this.now !== node) return;
      this.now = null;
      done?.();
    };
    node.start();
  }

  clear() {
    const node = this.now;
    this.now = null;
    node?.stop();
  }
}
