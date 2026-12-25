import "./style.css";
import type { Call } from "@twilio/voice-sdk";
import type { Summary } from "../../src/shared/drill.ts";
import { TARGET, inRange } from "../../src/shared/drill.ts";
import type { LiveEvent } from "../../src/shared/events.ts";
import { SAMPLE_RATE, decodeMulaw } from "../../src/shared/meter.ts";
import { Press } from "../../src/shared/press.ts";
import { RecordedCaller, WORD } from "./caller.ts";
import { trace } from "./chart.ts";
import { Dial } from "./dial.ts";
import { line, pretty } from "./line.ts";
import { LossDetector } from "./loss.ts";
import tapUrl from "./tap.worklet.js?url";
import { Speaker, loadCues } from "./voice.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const dial = new Dial(document.querySelector("[data-dial]")!);
const pages = ["choose", "link", "live", "result", "real"] as const;
let leave = () => {}; // Hangs up, or stops the on-page round.

type State = (typeof pages)[number] | "call" | "talk" | "press";
function go(state: State) {
  document.body.dataset.state = state;
  const page = state === "call" || state === "talk" || state === "press" ? "live" : state;
  for (const p of pages) $(p).hidden = p !== page;
}

/** Everything the screen knows arrives as these events, from a phone call or from this page. */
function show(e: LiveEvent) {
  if (e.type === "phase") {
    if (e.phase === "real") return emergency();
    if (e.phase === "done") return finish();
    // The coach talks the result over while it stays on screen.
    if (e.phase === "talk" && !$("result").hidden) return;
    go(e.phase);
    dial.set(null, e.phase === "press" ? "listening" : "talking");
  } else if (e.type === "beat") {
    if (e.rate !== null) dial.set(e.rate);
    quiet = e.rate === null ? quiet + 1 : 0;
    // The meter needs about six seconds after each cue, so keep the last number until then.
    if (quiet > 15) dial.set(null, "listening");
  } else if (e.type === "line") {
    const text = e.text.replaceAll("'", "’").replace(/(\w)-(?=\w)/g, "$1\u2011"); // Keep "eighty-four" on one line.
    if (e.who === "coach") $($("result").hidden ? "says" : "after").textContent = text;
    else $("heard").textContent = `“${text}”`;
  } else result(e.summary);
}
let quiet = 0;

function reset(says: string) {
  quiet = 0;
  $("after").textContent = "";
  $("trouble").textContent = "";
  $("says").textContent = says;
  $("heard").textContent = "";
  dial.set(null, "");
}

function finish() {
  leave();
  leave = () => {};
  delete document.body.dataset.line;
  act.again = () => go("choose");
  dial.set(null, "");
  if ($("result").hidden && $("real").hidden) go("choose");
}

/** Stays on screen after the practice has gone. */
function emergency() {
  leave();
  leave = () => {};
  delete document.body.dataset.line;
  dial.set(null, "");
  go("real");
}

function headline(s: Summary) {
  if (!inRange(s.lastRate!)) {
    if (inRange(s.firstRate!)) return "You had it, then drifted.";
    return s.lastRate! < TARGET.low ? "Too slow. Push faster next time." : "Too fast. Ease off next time.";
  }
  return s.onTarget >= 80 ? "That was a good rhythm." : "You got there. Start at that speed next time.";
}

function result(s: Summary) {
  const page = $("result");
  const h = page.querySelector("h1")!;
  const facts: [string, string][] = [];
  if (s.rate === null) h.textContent = "I couldn’t hear a steady count.";
  else {
    h.textContent = headline(s);
    facts.push(["Middle rate", `${s.rate} a minute`], ["In the target range", `${s.onTarget}% of the time`], ["Started, then finished at", `${s.firstRate}, then ${s.lastRate}`]);
    if (s.secondsToTarget !== null) facts.push(["Reached the target after", `${s.secondsToTarget} seconds`]);
  }
  page.querySelector("dl")!.replaceChildren(
    ...facts.map(([k, v]) => {
      const row = document.createElement("div");
      for (const [tag, text] of [["dt", k], ["dd", v]] as const) row.append(Object.assign(document.createElement(tag), { textContent: text }));
      return row;
    }),
  );
  $("chart").innerHTML = s.rate === null ? "" : trace(s.samples, `Your rate over the minute, between ${s.firstRate} and ${s.lastRate}.`);
  go("result");
  dial.set(s.rate, "no count");
  h.focus();
}

function trouble(text: string) {
  finish();
  go("choose");
  $("trouble").textContent = text;
}

// On this page: the same coach the phone line uses, fed by the microphone or a recording.

type Source = { read: (hear: (x: Float32Array) => void, lost: () => void) => () => void; event?: (e: LiveEvent) => void };

async function onPage(open: (ctx: AudioContext) => Promise<Source>) {
  const ctx = new AudioContext(); // Must start inside the click.
  let shut = () => {};
  leave = () => {
    shut();
    void ctx.close().catch(() => {});
  };
  reset("One moment.");
  go("call");
  try {
    const [cues, source] = await Promise.all([loadCues(), open(ctx)]);
    const speaker = new Speaker(ctx);
    const tell = (e: LiveEvent) => (show(e), source.event?.(e));
    const press = new Press({
      play: (audio, mark) => speaker.play(audio, () => press.played(mark)),
      clear: () => speaker.clear(),
      show: tell,
      end: () => {
        shut();
        if ($("real").hidden) result(press.summary());
        leave();
      },
    });
    act.stop = () => press.stop();
    act.real = () => {
      go("real"); // Shown while the coach says it.
      press.real();
    };
    tell({ type: "phase", phase: "press" });
    const stop = source.read((x) => press.hear(x), () => press.lost());
    shut = () => {
      stop();
      press.close();
      speaker.clear();
      shut = () => {};
    };
    press.start(cues);
  } catch (e) {
    const denied = e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "NotFoundError");
    trouble(denied ? "I need the microphone to hear you count. Allow it in your browser and try again, or hear an example." : "Something went wrong loading the coach. Please try again.");
  }
}

const microphone = async (ctx: AudioContext): Promise<Source> => {
  const media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: true } });
  await ctx.audioWorklet.addModule(tapUrl);
  return {
    read(hear, lost) {
      const gaps = new LossDetector();
      const input = ctx.createMediaStreamSource(media);
      const tap = new AudioWorkletNode(ctx, "tap", { numberOfOutputs: 0 });
      tap.port.onmessage = (m) => {
        if (gaps.push(m.data.length / SAMPLE_RATE, performance.now())) lost();
        hear(m.data);
      };
      input.connect(tap);
      return () => {
        tap.port.onmessage = null;
        input.disconnect();
        media.getTracks().forEach((t) => t.stop());
      };
    },
  };
};

const recording = async (ctx: AudioContext): Promise<Source> => {
  const res = await fetch("/voice/count.ulaw");
  if (!res.ok) throw new Error("no recording");
  const words = decodeMulaw(new Uint8Array(await res.arrayBuffer()));
  if (words.length !== WORD * 4) throw new Error("bad recording");
  const caller = new RecordedCaller(words);
  let counting = false;
  return {
    // The recorded person starts once the coach has finished the instructions.
    event: (e) => {
      caller.listen(e);
      if (e.type === "line" && e.text.endsWith("Start now.")) counting = true;
    },
    read(hear) {
      const start = ctx.currentTime;
      const chunk = SAMPLE_RATE / 10;
      let made = 0;
      const timer = setInterval(() => {
        // Follow the audio clock, so a busy page does not change the tempo.
        while (made < ctx.currentTime - start) {
          const x = counting ? caller.read(chunk) : new Float32Array(chunk);
          made += chunk / SAMPLE_RATE;
          const buffer = ctx.createBuffer(1, chunk, SAMPLE_RATE);
          buffer.getChannelData(0).set(x);
          const node = ctx.createBufferSource();
          const gain = ctx.createGain();
          gain.gain.value = 0.35;
          node.buffer = buffer;
          node.connect(gain).connect(ctx.destination);
          node.start(start + made + 0.2);
          hear(x);
        }
      }, 50);
      return () => clearInterval(timer);
    },
  };
};

// On the phone line: this screen watches the call.

function watch(id: string) {
  let open = true;
  let ws: WebSocket;
  const join = () => {
    ws = new WebSocket(`${location.origin.replace("http", "ws")}/api/watch/${id}`);
    ws.onmessage = (m) => show(JSON.parse(m.data));
    ws.onclose = () => open && setTimeout(join, 1500); // The server replays what we missed.
  };
  join();
  return () => {
    open = false;
    ws.close();
  };
}

function me() {
  try {
    return (localStorage.me ??= crypto.randomUUID()) as string;
  } catch {
    return crypto.randomUUID(); // Storage is blocked, so the coach will not remember them.
  }
}

async function post<T>(path: string, body: object): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? "The line did not answer. Please try again.");
  return data;
}

async function fromBrowser() {
  reset("Calling the coach.");
  go("call");
  const id = crypto.randomUUID();
  let call: Call | null = null;
  const unwatch = watch(id);
  let gone = false;
  leave = () => {
    gone = true;
    unwatch();
    call?.disconnect();
  };
  try {
    const [{ token }, { Device }] = await Promise.all([post<{ token: string }>("/api/token", { me: me() }), import("@twilio/voice-sdk")]);
    if (gone) return;
    const device = new Device(token, { logLevel: "error" });
    device.on("error", (e: Error) => !gone && trouble(`The call failed: ${e.message}`));
    call = await device.connect({ params: { watch: id } });
    if (gone) return call.disconnect();
    document.body.dataset.line = "browser";
    act.ready = act.again = () => call!.sendDigits("1");
    act.real = () => call!.sendDigits("0");
    act.stop = () => (document.body.dataset.state === "press" ? call!.sendDigits("2") : finish());
    call.on("disconnect", () => {
      device.destroy();
      if (!gone) finish();
    });
  } catch (e) {
    if (!gone) trouble((e as Error).message);
  }
}

async function fromPhone() {
  reset("The coach is on your phone.");
  $("code").textContent = "";
  go("link");
  const id = crypto.randomUUID();
  leave = watch(id);
  act.ready = act.stop = act.real = () => {};
  document.body.dataset.line = "phone";
  try {
    $("code").textContent = (await post<{ code: string }>("/api/code", { watch: id })).code;
  } catch (e) {
    trouble((e as Error).message);
  }
}

const act: Record<string, () => void> = {
  ready() {},
  stop() {},
  real() {},
  back: () => (finish(), go("choose")),
  again: () => go("choose"),
  hangup: () => finish(),
};
for (const b of document.querySelectorAll<HTMLElement>("[data-act]")) b.addEventListener("click", () => act[b.dataset.act!]!());
const start = (id: string, run: () => unknown) =>
  $(id).addEventListener("click", () => {
    finish();
    void run();
  });
start("browser", fromBrowser);
start("phone", fromPhone);
start("here", () => onPage(microphone));
start("example", () => onPage(recording));

void line.then(({ number, browser }) => {
  $("browser").hidden = !browser;
  $("phone").hidden = !number;
  $("offline").hidden = browser || Boolean(number);
  if (number) Object.assign($<HTMLAnchorElement>("number"), { href: `tel:${number}`, textContent: pretty(number) });
});
dial.set(null, "");

if (new URLSearchParams(location.search).has("example")) {
  // Arriving from the front page's button, most browsers still allow sound.
  const probe = new AudioContext();
  setTimeout(() => {
    if (probe.state === "running") $("example").click();
    else $("example").focus();
    void probe.close();
  }, 150);
}
