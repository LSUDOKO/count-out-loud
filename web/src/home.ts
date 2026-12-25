import "./style.css";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { SplitText } from "gsap/SplitText";
import { trace } from "./chart.ts";
import { Dial } from "./dial.ts";
import example from "./example.json";
import { showNumber } from "./line.ts";
import { Speaker, loadCues } from "./voice.ts";

gsap.registerPlugin(ScrollTrigger, SplitText);
const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s)!;

const dial = new Dial($("[data-dial]"));
$("#trace").innerHTML = trace(example.summary.samples, `Rate over one minute. Starts near ${example.summary.firstRate}, reaches the 100 to 120 target after ${example.summary.secondsToTarget} seconds and ends near ${example.summary.lastRate}.`);
scores();
void showNumber(".phone");

// The hero replays the example minute in fast forward: slow, corrected, on target.
const samples = example.summary.samples;
gsap.matchMedia().add(
  { move: "(prefers-reduced-motion: no-preference)", still: "(prefers-reduced-motion: reduce)" },
  ({ conditions }) => {
    if (conditions!.still) return dial.set(example.summary.lastRate);
    const play = { i: 0 };
    let shown = -1;
    gsap.to(play, {
      i: samples.length - 1,
      duration: 16,
      delay: 0.9,
      ease: "none",
      repeat: -1,
      repeatDelay: 3,
      onUpdate() {
        const i = Math.round(play.i);
        if (i !== shown) dial.set(samples[(shown = i)]!.rate);
      },
    });

    gsap.from(".pitch > *", { y: 28, autoAlpha: 0, duration: 1, stagger: 0.1, ease: "power3.out" });
    gsap.from(".hero .dial svg", { rotate: -40, autoAlpha: 0, duration: 1.6, ease: "power3.out", transformOrigin: "50% 50%" });

    // Reading pace: the statement darkens word by word as you scroll into it.
    SplitText.create(".statement", {
      type: "words",
      autoSplit: true,
      onSplit: ({ words }) => gsap.fromTo(words, { opacity: 0.16 }, { opacity: 1, stagger: 0.1, ease: "none", scrollTrigger: { trigger: ".statement", start: "top 82%", end: "bottom 48%", scrub: true } }),
    });

    gsap.from(".need img", { clipPath: "inset(12% 14% round 28px)", scale: 1.08, ease: "none", scrollTrigger: { trigger: ".need", start: "top 90%", end: "top 20%", scrub: true } });

    // The minute draws itself as you read through its four moments.
    const line = $<SVGGElement>("#trace .readings");
    const clip = document.createElementNS("http://www.w3.org/2000/svg", "clipPath");
    clip.id = "upto";
    clip.innerHTML = '<rect x="0" y="0" width="480" height="260"/>';
    line.before(clip);
    line.setAttribute("clip-path", "url(#upto)");
    gsap.from(clip.firstElementChild, { attr: { width: 34 }, ease: "none", scrollTrigger: { trigger: ".moments", start: "top 70%", end: "bottom 65%", scrub: true } });
    for (const li of gsap.utils.toArray<HTMLElement>(".moments li"))
      gsap.fromTo(li, { opacity: 0.35 }, { opacity: 1, scrollTrigger: { trigger: li, start: "top 72%", end: "top 48%", scrub: true } });

    gsap.from(".band > div", { yPercent: 14, autoAlpha: 0, duration: 0.9, stagger: 0.14, ease: "power3.out", scrollTrigger: { trigger: ".band", start: "top 80%" } });
    gsap.from("#scores .ours", { attr: { cx: (_i, el: Element) => el.getAttribute("data-from")! }, duration: 1.2, stagger: 0.12, ease: "power3.inOut", scrollTrigger: { trigger: "#scores", start: "top 78%" } });
  },
);

// Every quote can be played in the coach's real voice.
let speaker: Speaker | null = null;
for (const b of document.querySelectorAll<HTMLButtonElement>(".hear"))
  b.addEventListener("click", async () => {
    speaker ??= new Speaker();
    const was = b.toggleAttribute("data-on");
    document.querySelectorAll(".hear[data-on]").forEach((o) => o !== b && o.removeAttribute("data-on"));
    if (!was) return speaker.clear();
    try {
      const cues = await loadCues();
      const name = b.dataset.clip!;
      speaker.play(name === "lead" ? cues.render({ kind: "lead", rate: 84 }).audio : cues.clip(name), () => b.removeAttribute("data-on"));
    } catch {
      b.removeAttribute("data-on");
    }
  });

function scores() {
  const rows = [
    ["Clean line", 96.9, 50.1],
    ["Uneven counting", 93.0, 40.6],
    ["Noisy room", 90.2, 38.7],
  ] as const;
  const x = (v: number) => 8 + v * 4.6;
  $("#scores").innerHTML = `<svg class="chart" viewBox="0 0 480 236" role="img" aria-label="${rows.map(([n, a, b]) => `${n}: this meter ${a}%, counting loud peaks ${b}%`).join(". ")}">
    ${rows
      .map(([name, ours, theirs], i) => {
        const y = 52 + i * 72;
        return `<text class="name" x="8" y="${y - 20}">${name}</text>
          <line x1="${x(theirs)}" x2="${x(ours)}" y1="${y}" y2="${y}"/>
          <circle class="theirs" cx="${x(theirs)}" cy="${y}" r="7"/><text x="${x(theirs)}" y="${y + 24}" text-anchor="middle">${theirs}%</text>
          <circle class="ours" cx="${x(ours)}" data-from="${x(theirs)}" cy="${y}" r="9"/><text class="strong" x="${x(ours)}" y="${y + 24}" text-anchor="middle">${ours}%</text>`;
      })
      .join("")}
    <text x="${x(rows[0][2])}" y="32" text-anchor="middle">counting loud peaks</text><text class="strong" x="472" y="32" text-anchor="end">this meter</text>
  </svg>`;
}
