/**
 * The ear. Turns phone audio of someone counting out loud into a rate per minute.
 *
 * It measures the rhythm of the caller's voice, which is what a dispatcher
 * listens to. It cannot see depth, recoil or hand position.
 *
 * Method: 10 ms loudness frames, rising edges only, then autocorrelation over
 * the last few seconds. Autocorrelation is used instead of counting peaks
 * because one missed or doubled word barely moves it.
 */

export const SAMPLE_RATE = 8000;
const HOP = 80; // 10 ms
const FRAMES_PER_MIN = (60 * SAMPLE_RATE) / HOP;
const MIN_RATE = 55;
const MAX_RATE = 185;
const WINDOW = 600; // 6 s of frames
const MIN_FRAMES = 350; // needs 3.5 s before it will say anything
const ONSET_CAP = 0.8;
/** Readings half a second apart that must agree before one is spoken. */
const AGREE = 4;
/** Multiple of the quietest fifth of the window treated as room noise. */
const FLOOR = 2;
/** Beat blur in frames. 50 ms forgives how unevenly people count. */
const SPREAD = 5;
const R = Math.ceil(2.5 * SPREAD);
/** How strong the in-between beats must be to call the tempo twice as fast. */
const HALF_BEAT = 0.25;
/** Below this the audio has no steady beat and the meter stays silent. */
export const MIN_CONFIDENCE = 0.26;

export type Reading = {
  /** Audio time in ms, counted from the first sample the meter received. */
  atMs: number;
  /** Beats per minute, or null when there is no rhythm worth reporting. */
  rate: number | null;
  /** 0 to 1. */
  confidence: number;
};

const MULAW = Float32Array.from({ length: 256 }, (_, i) => {
  const u = ~i & 0xff;
  const t = (((u & 0x0f) << 3) + 0x84) << ((u & 0x70) >> 4);
  return (u & 0x80 ? 0x84 - t : t - 0x84) / 32768;
});

export function decodeMulaw(bytes: Uint8Array): Float32Array {
  const out = new Float32Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = MULAW[bytes[i]!]!;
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

export class Meter {
  private energies: number[] = [];
  private recent: Reading[] = [];
  private energy = 0;
  private filled = 0;
  private prevSample = 0;
  private frames = 0;

  reset() {
    this.energies = [];
    this.recent = [];
    this.energy = this.filled = this.prevSample = 0;
  }

  push(samples: Float32Array) {
    for (const x of samples) {
      // Pre-emphasis lifts consonants over line hum and room rumble.
      const y = x - 0.9 * this.prevSample;
      this.prevSample = x;
      this.energy += y * y;
      if (++this.filled === HOP) this.closeFrame();
    }
  }

  private closeFrame() {
    this.energies.push(this.energy / HOP);
    if (this.energies.length > WINDOW) this.energies.shift();
    this.energy = this.filled = 0;
    this.frames++;
  }

  /**
   * The reading the coach is allowed to speak. Call it twice a second: it only
   * answers when the last few readings agree, so chatter does not get a number.
   */
  steady(): Reading {
    this.recent.push(this.read());
    if (this.recent.length > AGREE) this.recent.shift();
    const last = this.recent.at(-1)!;
    const rates = this.recent.flatMap((r) => r.rate ?? []).sort((a, b) => a - b);
    if (rates.length < AGREE || rates.at(-1)! / rates[0]! > 1.08) return { ...last, rate: null };
    return { ...last, rate: rates[rates.length >> 1]! };
  }

  read(): Reading {
    const atMs = (this.frames * HOP * 1000) / SAMPLE_RATE;
    const none: Reading = { atMs, rate: null, confidence: 0 };
    if (this.energies.length < MIN_FRAMES) return none;

    const x = smooth(onsets(this.energies));
    const mean = x.reduce((a, b) => a + b, 0) / x.length;
    for (let i = 0; i < x.length; i++) x[i]! -= mean;
    const power = x.reduce((a, b) => a + b * b, 0) / x.length;
    if (power < 1e-5) return none;

    const lo = Math.floor(FRAMES_PER_MIN / MAX_RATE);
    const hi = Math.ceil(FRAMES_PER_MIN / MIN_RATE);
    const ac = new Float32Array(hi * 4 + 6);
    for (let lag = lo - 1; lag < ac.length && lag < x.length - 50; lag++) {
      let s = 0;
      for (let i = lag; i < x.length; i++) s += x[i]! * x[i - lag]!;
      ac[lag] = s / (x.length - lag) / power;
    }

    // A true beat repeats at one, two, three and four periods.
    const comb = (lag: number) => {
      let sum = 0;
      for (let k = 1; k <= 4; k++) sum += near(ac, k * lag, k);
      return sum / 4;
    };
    let best = lo;
    let bestScore = -Infinity;
    for (let lag = lo; lag <= hi; lag++) {
      const score = comb(lag) - 0.12 * Math.abs(Math.log2(FRAMES_PER_MIN / lag / 110));
      if (score > bestScore) [bestScore, best] = [score, lag];
    }
    // Every second word also repeats, so double the true period scores well
    // too. If there are beats halfway between, they are the real ones.
    const half = Math.round(best / 2);
    if (half >= lo) {
      let odd = 0;
      for (const k of [1, 3, 5]) odd += near(ac, (k * best) / 2, 2) / 3;
      if (odd > HALF_BEAT * comb(best)) best = half;
    }
    const confidence = Math.max(0, Math.min(1, comb(best)));
    if (confidence < MIN_CONFIDENCE) return { atMs, rate: null, confidence };

    // Refine step by step: a timing error is four times smaller four periods out.
    let period = best;
    for (let k = 1; k <= 4; k++) period = peak(ac, Math.round(k * period), 2 + k) / k;
    const rate = FRAMES_PER_MIN / period;
    if (rate < MIN_RATE || rate > MAX_RATE) return { atMs, rate: null, confidence };
    return { atMs, rate, confidence };
  }
}

/** How sharply loudness rises at each frame, relative to the room's own noise. */
function onsets(energies: number[]): number[] {
  const floor = [...energies].sort((a, b) => a - b)[Math.floor(energies.length * 0.2)]! * FLOOR + 1e-7;
  const level = energies.map((_, i) => {
    const e = ((energies[i - 1] ?? 0) + energies[i]! + (energies[i + 1] ?? 0)) / 3;
    return Math.log10(1 + e / floor);
  });
  // Compared with 30 ms ago, long enough to span a word attack. The cap stops
  // one loud word from outweighing the rest.
  return level.map((l, i) => Math.min(ONSET_CAP, Math.max(0, l - (level[i - 3] ?? l))));
}

function smooth(v: number[]): Float32Array {
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) {
    let s = 0;
    let w = 0;
    for (let k = -R; k <= R; k++) {
      const u = v[i + k];
      if (u === undefined) continue;
      const g = Math.exp((-k * k) / (2 * SPREAD * SPREAD));
      s += u * g;
      w += g;
    }
    out[i] = s / w;
  }
  return out;
}

function near(ac: Float32Array, at: number, r: number) {
  let m = -1;
  for (let i = Math.round(at) - r; i <= at + r; i++) m = Math.max(m, ac[i] ?? -1);
  return m;
}

function peak(ac: Float32Array, at: number, r: number) {
  let p = at;
  for (let i = at - r; i <= at + r; i++) if ((ac[i] ?? -1) > ac[p]!) p = i;
  const [a, b, c] = [ac[p - 1] ?? 0, ac[p]!, ac[p + 1] ?? 0];
  const d = a - 2 * b + c;
  // Only a real local maximum can be refined; on a slope the parabola runs away.
  return d < 0 && b >= a && b >= c ? p + (0.5 * (a - c)) / d : p;
}
