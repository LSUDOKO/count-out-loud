/** Drives the built site in a real Chrome. Run with `pnpm e2e`. */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, type Page, chromium } from "playwright-core";
import { type PreviewServer, preview } from "vite";
import { afterAll, beforeAll, test } from "vitest";
import { SAMPLE_RATE, decodeMulaw } from "../src/shared/meter.ts";
import { RecordedCaller } from "../web/src/caller.ts";

const PORT = Number(process.env.E2E_PORT ?? 4801);
const site = `http://localhost:${PORT}`;
let server: PreviewServer;
let browser: Browser;

/** Someone counting at a steady 110 a minute, as a WAV for Chrome's fake microphone. */
function countingWav() {
  const caller = new RecordedCaller(decodeMulaw(new Uint8Array(readFileSync(new URL("../public/voice/count.ulaw", import.meta.url)))));
  caller.listen({ type: "line", who: "coach", text: "Press with me." });
  for (let i = 0; i < 200; i++) caller.read(SAMPLE_RATE / 10); // Let the tempo settle.
  const x = Array.from({ length: 900 }, () => caller.read(SAMPLE_RATE / 10));
  const n = x.length * (SAMPLE_RATE / 10);
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SAMPLE_RATE, 24); b.writeUInt32LE(SAMPLE_RATE * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  let at = 44;
  for (const part of x) for (const v of part) at = b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), at);
  const file = join(mkdtempSync(join(tmpdir(), "count-")), "count.wav");
  writeFileSync(file, b);
  return file;
}

beforeAll(async () => {
  server = await preview({ preview: { port: PORT, strictPort: true } });
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome-stable",
    args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${countingWav()}`],
  });
});
afterAll(async () => {
  await browser?.close();
  await server?.close();
});

async function open(path: string, options = {}) {
  // The pool is decoration, and drawing it without a graphics card starves the audio clock.
  const context = await browser.newContext({ reducedMotion: "reduce", ...options });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/api/line", (r) => r.fulfill({ json: { number: null, browser: false } }));
  await page.goto(site + path);
  return { page, errors };
}
const state = (page: Page, name: string, timeout = 30_000) => page.waitForSelector(`body[data-state="${name}"]`, { timeout });

test.concurrent("a recorded voice is coached from too slow to on target", async () => {
  const { page, errors } = await open("/practice.html");
  await page.click("#example");
  await page.waitForFunction(() => document.getElementById("says")!.textContent!.endsWith("Faster."), null, { timeout: 40_000 });
  await state(page, "result", 100_000);
  assert.match(await page.innerText("#result h1"), /You got there/);
  assert.match(await page.innerText("#result dl"), /84, then 1[01]\d/);
  assert.deepEqual(errors, []);
});
test.concurrent("the microphone hears someone counting at 110", async () => {
  const { page, errors } = await open("/practice.html");
  await page.click("#here");
  await page.waitForFunction(() => Number(document.querySelector(".rate")!.textContent) > 0, null, { timeout: 40_000 });
  const rate = Number(await page.innerText(".rate"));
  assert.ok(Math.abs(rate - 110) <= 4, `heard ${rate}`);
  await page.click('[data-act="stop"]');
  await state(page, "result");
  assert.deepEqual(errors, []);
});
test.concurrent("a real emergency stops the practice", async () => {
  const { page } = await open("/practice.html");
  await page.click("#example");
  await state(page, "press");
  await page.click('[data-act="real"]');
  await state(page, "real");
  assert.match(await page.innerText("#real h1"), /Call 911 now/);
  await page.waitForTimeout(16_000); // The spoken warning ends, and the advice must stay.
  assert.equal(await page.isVisible("#real"), true);
});
test.concurrent("without a microphone it says what to do", async () => {
  const { page } = await open("/practice.html");
  await page.evaluate(() => (navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("no", "NotAllowedError"))));
  await page.click("#here");
  await page.waitForFunction(() => document.getElementById("trouble")!.textContent!.includes("microphone"));
  assert.equal(await page.isVisible("#example"), true);
});
test.concurrent("the front page fits a small phone and has no errors", async () => {
  const { page, errors } = await open("/", { viewport: { width: 320, height: 640 } });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.equal(await page.innerText(".rate"), "110");
  assert.equal(await page.isVisible(".hero .button"), true);
  assert.deepEqual(errors, []);
});
