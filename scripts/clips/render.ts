/**
 * Renders every line in src/shared/lines.ts into one file the Worker can load.
 *   pnpm exec wrangler dev -c scripts/clips/wrangler.jsonc --port 8799
 *   bun scripts/clips/render.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { decodeMulaw } from "../../src/shared/meter.ts";
import { LINES } from "../../src/shared/lines.ts";

const names = Object.keys(LINES);
const audio = new Map<string, Uint8Array>();

function trim(b: Uint8Array) {
  const x = decodeMulaw(b);
  const loud = (v: number) => Math.abs(v) > 0.01;
  return b.slice(Math.max(0, x.findIndex(loud) - 160), x.findLastIndex(loud) + 400);
}

const queue = [...names];
await Promise.all(
  Array.from({ length: 8 }, async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const res = await fetch("http://localhost:8799", { method: "POST", body: LINES[name]! });
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!res.ok || bytes.length < 2000) throw new Error(`${name}: ${res.status} ${new TextDecoder().decode(bytes.slice(0, 300))}`);
      audio.set(name, trim(bytes));
    }
  }),
);

const index: Record<string, [start: number, length: number]> = {};
const parts: Uint8Array[] = [];
let at = 0;
for (const name of names) {
  const b = audio.get(name)!;
  index[name] = [at, b.length];
  parts.push(b);
  at += b.length;
}
mkdirSync("public/voice", { recursive: true });
writeFileSync("public/voice/cues.ulaw", Buffer.concat(parts));
writeFileSync("public/voice/cues.json", JSON.stringify(index));
console.log(`${names.length} lines, ${(at / 8000).toFixed(0)} s of speech, ${(at / 1024).toFixed(0)} KB`);
