import { TARGET, inRange } from "../../src/shared/drill.ts";
import { Liquid } from "./liquid.ts";

const LOW = 60;
const HIGH = 160;
const SWEEP = 250; // degrees
const R = 47;

const angle = (rate: number) => ((Math.max(LOW, Math.min(HIGH, rate)) - LOW) / (HIGH - LOW)) * SWEEP - SWEEP / 2;
const point = (rate: number, r = R) => {
  const a = (angle(rate) * Math.PI) / 180;
  return [50 + r * Math.sin(a), 50 - r * Math.cos(a)].map((v) => v.toFixed(2)).join(" ");
};
const arc = (from: number, to: number) => `M${point(from)}A${R} ${R} 0 ${angle(to) - angle(from) > 180 ? 1 : 0} 1 ${point(to)}`;

/** The rate in the middle, a scale around it, and a pool that ripples in time. */
export class Dial {
  readonly liquid: Liquid;
  private number: HTMLElement;
  private word: HTMLElement;
  private hand: SVGElement;
  private rate: number | null = null;
  private timer = 0;

  constructor(root: HTMLElement) {
    const at = (r: number, x: number) => `<text x="${point(r, x).split(" ")[0]}" y="${point(r, x).split(" ")[1]}">${r}</text>`;
    root.querySelector(".dial")!.innerHTML = `
      <svg viewBox="-7 -7 114 114" aria-hidden="true">
        <path class="scale" d="${arc(LOW, HIGH)}"/>
        <path class="target" d="${arc(TARGET.low, TARGET.high)}"/>
        ${at(LOW, 53)}${at(TARGET.low, 53)}${at(TARGET.high, 53)}${at(HIGH, 53)}
        <g class="hand"><circle cx="50" cy="${50 - R}" r="2.3"/></g>
      </svg>
      <div class="lens"><p class="rate"></p><p class="word"></p></div>`;
    this.number = root.querySelector(".rate")!;
    this.word = root.querySelector(".word")!;
    this.hand = root.querySelector(".hand")!;
    this.liquid = new Liquid(root.querySelector("canvas")!, root.querySelector(".lens")!);
    this.set(null);
  }

  /** `word` is what to say when there is no number. */
  set(rate: number | null, word = "") {
    const was = this.rate;
    this.rate = rate;
    const on = rate !== null && inRange(rate);
    this.number.textContent = rate === null ? "" : String(Math.round(rate));
    this.word.textContent = rate === null ? word : on ? "on target" : rate < TARGET.low ? "too slow" : "too fast";
    this.hand.style.transform = `rotate(${angle(rate ?? LOW)}deg)`;
    this.hand.toggleAttribute("data-on", on);
    this.hand.style.opacity = rate === null ? "0" : "1";
    this.liquid.warmth = on ? 1 : 0;
    if (was === null && rate !== null) this.beat();
    if (rate === null) clearTimeout(this.timer);
  }

  private beat = () => {
    clearTimeout(this.timer);
    if (this.rate === null) return;
    this.liquid.drop();
    this.timer = window.setTimeout(this.beat, 60_000 / this.rate);
  };
}
