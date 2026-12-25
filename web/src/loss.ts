/**
 * Notices when a struggling device drops microphone audio. Missing sound makes
 * counting look faster than it is, so the reading has to start again.
 *
 * Late audio is fine: it catches up. So this compares the smallest lag in each
 * second with the second before, which only grows when audio is really gone.
 */
export class LossDetector {
  private heard = 0;
  private start: number | null = null;
  private second = 0;
  private lag = Infinity;
  private before = Infinity;

  /** Call with each piece of audio. True when some was lost in the last second. */
  push(seconds: number, nowMs: number): boolean {
    this.start ??= nowMs - seconds * 1000;
    this.heard += seconds;
    const elapsed = (nowMs - this.start) / 1000;
    this.lag = Math.min(this.lag, elapsed - this.heard);
    if (elapsed < this.second + 1) return false;
    this.second = Math.floor(elapsed);
    const lost = this.lag - this.before > 0.06;
    this.before = this.lag;
    this.lag = Infinity;
    return lost;
  }
}
