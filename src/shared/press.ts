import { Round, type Cue, type Summary } from "./drill.ts";
import type { LiveEvent } from "./events.ts";
import { Cues } from "./cues.ts";
import { LINES } from "./lines.ts";
import { Meter, SAMPLE_RATE } from "./meter.ts";

const READ_EVERY = SAMPLE_RATE / 2;
const LEVELS = 10;

/** Where the coach's voice goes: a Twilio stream on the phone, speakers in the browser. */
export type Out = {
  /** Play raw 8 kHz phone audio, then call `played(mark)`. */
  play(audio: Uint8Array, mark: string): void;
  /** Drop anything still playing. */
  clear(): void;
  show(event: LiveEvent): void;
  end(): void;
};

/** "end" lines are the last thing said. */
type Kind = "go" | "cue" | "end";

/**
 * One round of pressing: audio in, spoken cues out. The phone line and the
 * practice page both run this, so what you hear on the page is the real coach.
 */
export class Press {
  private meter = new Meter();
  private round = new Round();
  private heard = 0;
  private sinceRead = 0;
  private levels: number[] = [];
  private speaking: { kind: Kind; mark: string; timer: ReturnType<typeof setTimeout> } | null = null;
  private marks = 0;

  private started = false;
  private cues: Cues | null = null;

  constructor(private out: Out) {}

  /** `cues` may be null: measuring in silence beats dropping the caller. */
  start(cues: Cues | null) {
    this.cues = cues;
    this.started = true;
    this.line("go", "go");
  }

  private get now() {
    return (this.heard * 1000) / SAMPLE_RATE;
  }

  hear(audio: Float32Array) {
    if (!this.started || this.speaking?.kind === "go") return; // The clock starts after the instructions.
    this.heard += audio.length;
    this.levels.push(Math.min(1, 4 * Math.sqrt(audio.reduce((a, v) => a + v * v, 0) / audio.length)));
    // While the coach talks, its own voice can echo back, so none of this is measured.
    if (!this.speaking) this.meter.push(audio);
    this.sinceRead += audio.length;
    if (this.sinceRead < READ_EVERY) return;
    this.sinceRead -= READ_EVERY;
    const rate = this.speaking ? null : this.meter.steady().rate;
    this.out.show({ type: "beat", atMs: Math.round(this.now), rate, levels: thin(this.levels, LEVELS) });
    this.levels = [];
    if (this.speaking) return;
    const cue = this.round.step(this.now, rate);
    if (cue) this.act(cue);
  }

  /** Some audio went missing, so any rhythm heard so far cannot be trusted. */
  lost() {
    this.meter.reset();
  }

  /** The caller asked to stop. */
  stop() {
    if (this.speaking?.kind === "end") return; // Already stopping.
    this.act(this.round.finish(this.now, "stopped"));
  }

  /** The caller said this is a real emergency. */
  real() {
    this.round.finish(this.now, "stopped");
    this.line("real", "end");
  }

  /** The other side says this piece of speech has finished playing. */
  played(mark: string) {
    // Clearing playback also reports the cleared line, which must not count.
    if (this.speaking?.mark !== mark) return;
    const { kind, timer } = this.speaking;
    clearTimeout(timer);
    this.speaking = null;
    if (kind === "end") return this.out.end();
    this.meter.reset();
    this.round.spoke(this.now);
  }

  summary(): Summary {
    return this.round.summary(this.now);
  }

  /** Stop all timers. Nothing is heard or said after this. */
  close() {
    if (this.speaking) clearTimeout(this.speaking.timer);
    this.speaking = null;
  }

  private act(cue: Cue) {
    const kind = cue.kind === "finish" ? "end" : "cue";
    if (!this.cues) return kind === "end" ? this.out.end() : undefined;
    const { audio, text } = this.cues.render(cue);
    this.say(audio, text, kind);
  }

  private line(name: string, kind: Kind) {
    if (this.cues) this.say(this.cues.clip(name), LINES[name]!, kind);
    else if (kind === "end") this.out.end();
  }

  private say(audio: Uint8Array, text: string, kind: Kind) {
    const mark = `${kind}-${++this.marks}`;
    const was = this.speaking;
    // If the end of playback is never reported, carry on anyway.
    this.speaking = { kind, mark, timer: setTimeout(() => this.played(mark), (audio.length * 1000) / SAMPLE_RATE + 2_000) };
    if (was) {
      clearTimeout(was.timer);
      this.out.clear();
    }
    this.out.show({ type: "line", who: "coach", text });
    this.out.play(audio, mark);
  }
}

/** Shrinks to at most `n` values, keeping the peaks. */
function thin(v: number[], n: number): number[] {
  if (v.length <= n) return v.map(round2);
  return Array.from({ length: n }, (_, i) =>
    round2(Math.max(...v.slice(Math.floor((i * v.length) / n), Math.floor(((i + 1) * v.length) / n)))),
  );
}
const round2 = (v: number) => Math.round(v * 100) / 100;
