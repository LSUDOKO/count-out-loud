/**
 * The drill, as plain data. Code decides when to speak and what the number is;
 * the language model never does either while someone is pressing.
 */

/** Guideline rate for adult compressions, per minute. */
export const TARGET = { low: 100, high: 120, beat: 110 };

export const ROUND_MS = 60_000;
/** Leave this long between cues so the caller can act on one before the next. */
const CUE_GAP_MS = 5_000;
const PRAISE_GAP_MS = 14_000;
/** Off target by more than this twice running: stop telling, start leading. */
const LEAD_AFTER = 2;
/**
 * Very fast counting is sometimes heard at half its speed, 160 as 80. At or
 * below this, playing the beat is right for both; saying "faster" is not.
 */
const LEAD_BELOW = 80;
const FIRST_HEARING_MS = 12_000;
/** After hearing counting, this much without it means they stopped. */
export const STOPPED_MS = 9_000;

export type Cue =
  | { kind: "faster" | "slower" | "good"; rate: number }
  | { kind: "lead"; rate: number }
  | { kind: "louder" }
  | { kind: "halfway" }
  | { kind: "finish"; why: "time" | "stopped" | "unheard" };

export type Sample = { atMs: number; rate: number };

export type Summary = {
  seconds: number;
  /** Median rate, or null when no steady count was ever heard. */
  rate: number | null;
  /** Share of the time, from the first reading on, spent at 100 to 120, as a whole percent. */
  onTarget: number;
  firstRate: number | null;
  lastRate: number | null;
  /** Seconds until the first reading on target, or null if never. */
  secondsToTarget: number | null;
  cues: number;
  samples: Sample[];
};

export const inRange = (rate: number) => Math.round(rate) >= TARGET.low && Math.round(rate) <= TARGET.high;

const median = (v: number[]) => (v.length ? [...v].sort((a, b) => a - b)[v.length >> 1]! : null);

/**
 * How long each reading stood. Few readings arrive while the coach is
 * correcting someone, so counting readings would flatter a poor start.
 */
function held(samples: Sample[], endMs: number) {
  return samples.map((s, i) => ({ rate: s.rate, ms: (samples[i + 1]?.atMs ?? Math.max(endMs, s.atMs + 500)) - s.atMs }));
}

function typical(spans: { rate: number; ms: number }[], total: number) {
  let sum = 0;
  for (const s of [...spans].sort((a, b) => a.rate - b.rate)) if ((sum += s.ms) >= total / 2) return s.rate;
  return null;
}

export class Round {
  readonly samples: Sample[] = [];
  private lastHeard: number | null = null;
  private lastCue = 0;
  private lastPraise = -Infinity;
  private misses = 0;
  private cues = 0;
  private saidLouder = false;
  private saidHalfway = false;
  private endedAt: number | null = null;

  /**
   * Call twice a second with time since the round began.
   * `rate` is null when no steady count is heard.
   */
  step(atMs: number, rate: number | null): Cue | null {
    if (this.endedAt !== null) return null;
    if (rate !== null) {
      this.samples.push({ atMs, rate });
      this.lastHeard = atMs;
    }
    if (atMs >= ROUND_MS) return this.finish(atMs, "time");
    if (this.lastHeard === null) {
      if (atMs >= FIRST_HEARING_MS * 2) return this.finish(atMs, "unheard");
      if (atMs >= FIRST_HEARING_MS && !this.saidLouder) {
        this.saidLouder = true;
        return this.cue(atMs, { kind: "louder" });
      }
      return null;
    }
    // The coach's own voice hides the count, so time spent talking is not silence.
    if (atMs - Math.max(this.lastHeard, this.lastCue) >= STOPPED_MS) return this.finish(atMs, "stopped");
    if (rate === null || atMs - this.lastCue < CUE_GAP_MS) return null;

    const n = Math.round(rate);
    if (!inRange(rate)) {
      this.lastPraise = -Infinity;
      if (++this.misses > LEAD_AFTER || n <= LEAD_BELOW) {
        this.misses = 0;
        return this.cue(atMs, { kind: "lead", rate: n });
      }
      return this.cue(atMs, { kind: n < TARGET.low ? "faster" : "slower", rate: n });
    }
    this.misses = 0;
    if (atMs >= ROUND_MS / 2 && !this.saidHalfway) {
      this.saidHalfway = true;
      return this.cue(atMs, { kind: "halfway" });
    }
    if (atMs - this.lastPraise >= PRAISE_GAP_MS) {
      this.lastPraise = atMs;
      return this.cue(atMs, { kind: "good", rate: n });
    }
    return null;
  }

  /** Tell the round when a spoken cue has finished playing. */
  spoke(atMs: number) {
    this.lastCue = atMs;
  }

  private cue(atMs: number, c: Cue) {
    this.lastCue = atMs;
    this.cues++;
    return c;
  }

  finish(atMs: number, why: "time" | "stopped" | "unheard"): Cue {
    this.endedAt = why === "stopped" ? this.lastHeard! : atMs;
    return { kind: "finish", why };
  }

  summary(nowMs = 0): Summary {
    const rates = this.samples.map((s) => s.rate);
    const spans = held(this.samples, this.endedAt ?? nowMs);
    const total = spans.reduce((n, s) => n + s.ms, 0);
    const hit = this.samples.find((s) => inRange(s.rate));
    const round = (r: number | null | undefined) => (r == null ? null : Math.round(r));
    return {
      seconds: Math.round((this.endedAt ?? nowMs) / 1000),
      rate: round(typical(spans, total)),
      onTarget: total ? Math.round((100 * spans.reduce((n, s) => n + (inRange(s.rate) ? s.ms : 0), 0)) / total) : 0,
      firstRate: round(rates[0]),
      lastRate: round(median(rates.slice(-6))),
      secondsToTarget: hit ? Math.round(hit.atMs / 1000) : null,
      cues: this.cues,
      samples: this.samples,
    };
  }
}
