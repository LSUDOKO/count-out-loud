import { ROUND_MS, TARGET, type Sample } from "../../src/shared/drill.ts";

const [W, H, L, B] = [480, 230, 34, 24];
const LOW = 60;

const x = (ms: number) => L + (Math.min(ms, ROUND_MS) / ROUND_MS) * (W - L - 4);

/** Rate over the minute. Each dot is a reading; there are none while the coach talks. */
export function trace(samples: Sample[], label: string): string {
  const HIGH = Math.max(140, ...samples.map((s) => Math.ceil(s.rate / 20) * 20));
  const y = (rate: number) => 8 + (1 - (Math.max(LOW, rate) - LOW) / (HIGH - LOW)) * (H - B - 8);
  const at = samples.map((s) => `${x(s.atMs).toFixed(1)} ${y(s.rate).toFixed(1)}`);
  const ticks = [];
  for (let r = LOW; r <= HIGH; r += 20) ticks.push(r);
  const tick = (r: number) => `<text x="${L - 8}" y="${y(r) + 4}" text-anchor="end">${r}</text>`;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${label}">
    <rect class="target" x="${L}" y="${y(TARGET.high)}" width="${W - L - 4}" height="${y(TARGET.low) - y(TARGET.high)}" rx="4"/>
    ${ticks.map(tick).join("")}
    ${[0, 15, 30, 45, 60].map((s) => `<text x="${x(s * 1000)}" y="${H - 4}" text-anchor="${s === 60 ? "end" : s ? "middle" : "start"}">${s ? s + "s" : "start"}</text>`).join("")}
    <g class="readings"><path d="M${at.join("L")}"/>${at.map((p) => `<circle cx="${p.split(" ")[0]}" cy="${p.split(" ")[1]}" r="4"/>`).join("")}</g>
  </svg>`;
}
