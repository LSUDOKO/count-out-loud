/**
 * A stand-in for Twilio. It signs requests, opens both kinds of socket, plays
 * audio in and reports playback, following the message formats in Twilio's docs.
 */
import { exports } from "cloudflare:workers";
import { vi } from "vitest";
import { encodeMulaw } from "../src/shared/meter.ts";
import { signature } from "../src/worker/twilio.ts";

const toBase64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

export const TOKEN = "test-auth-token";
const ORIGIN = "https://line.test";

export const until = <T>(f: () => T | undefined | null | false) =>
  vi.waitFor(() => {
    const v = f();
    if (!v) throw new Error("still waiting");
    return v;
  }, { timeout: 4000, interval: 5 });

export async function post(path: string, params: Record<string, string>, sig?: string) {
  return exports.default.fetch(ORIGIN + path, {
    method: "POST",
    headers: { "X-Twilio-Signature": sig ?? (await signature(TOKEN, ORIGIN + path, params)) },
    body: new URLSearchParams(params),
  });
}

async function open(path: string) {
  const res = await exports.default.fetch(ORIGIN + path, {
    headers: { Upgrade: "websocket", "X-Twilio-Signature": await signature(TOKEN, `wss://line.test${path}`) },
  });
  const ws = res.webSocket;
  if (!ws) throw new Error(`no socket: ${res.status}`);
  ws.accept();
  return ws;
}

type Msg = Record<string, any>;

export class FakeCall {
  readonly sid = `CA${crypto.randomUUID().replaceAll("-", "")}`;
  xml = "";
  constructor(readonly from = `+1555${Math.floor(1e6 + Math.random() * 9e6)}`) {}

  private get params() {
    return { CallSid: this.sid, From: this.from, To: "+15550001111", CallStatus: "in-progress" };
  }

  async dial(extra: Record<string, string> = {}, path = "/twilio/voice") {
    this.xml = await (await post(path, { ...this.params, ...extra })).text();
    return this;
  }

  async next(extra: Record<string, string> = {}) {
    this.xml = await (await post("/twilio/next", { ...this.params, ...extra })).text();
    return this.xml;
  }

  /** Connects the talking half. */
  async relay(connectionType = "initial") {
    const ws = await open(`/twilio/relay/${this.sid}`);
    const got: Msg[] = [];
    ws.addEventListener("message", (e) => void got.push(JSON.parse(String(e.data))));
    const send = (m: Msg) => ws.send(JSON.stringify(m));
    send({ type: "setup", sessionId: "VX1", callSid: this.sid, from: this.from, connectionType });
    /** Whether Twilio passes on `kind` of input while the coach is speaking. */
    const passes = (attr: string, kind: "speech" | "dtmf") => [kind, "any"].includes(new RegExp(`${attr}="(\\w+)"`).exec(this.xml)?.[1] ?? "none");
    return {
      ws, got, send,
      said: () => got.filter((m) => m.type === "text").map((m) => m.token).join(""),
      /** The caller lets the coach finish, then speaks. */
      hear: (voicePrompt: string) => {
        send({ type: "info", name: "agentSpeaking", value: "off" });
        send({ type: "prompt", voicePrompt, lang: "en-US", last: true });
      },
      /** The caller speaks while the coach is speaking. Twilio only passes it on if the TwiML asks for it. */
      hearOver: (voicePrompt: string) => {
        if (!passes("reportInputDuringAgentSpeech", "speech")) return;
        if (got.findLast((m) => m.type === "text")?.interruptible !== false && passes("interruptible", "speech")) send({ type: "interrupt", utteranceUntilInterrupt: "", durationUntilInterruptMs: 1 });
        send({ type: "prompt", voicePrompt, lang: "en-US", last: true });
      },
      key: (digit: string) => send({ type: "dtmf", digit }),
      ended: () => until(() => got.find((m) => m.type === "end")),
    };
  }

  /** Connects the pressing half. */
  async stream() {
    const ws = await open(`/twilio/stream/${this.sid}`);
    const played: { mark: string; seconds: number }[] = [];
    let closed = false;
    let pending = 0;
    const send = (m: Msg) => !closed && ws.send(JSON.stringify({ streamSid: "MZ1", ...m }));
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data));
      if (m.event === "media") pending = atob(m.media.payload).length / 8000;
      if (m.event === "mark") {
        played.push({ mark: m.mark.name, seconds: pending });
        send({ event: "mark", mark: m.mark }); // Playback is instant here.
      }
    });
    ws.addEventListener("close", () => {
      closed = true;
    });
    ws.send(JSON.stringify({ event: "connected", protocol: "Call" }));
    ws.send(JSON.stringify({ event: "start", streamSid: "MZ1", start: { streamSid: "MZ1", callSid: this.sid, tracks: ["inbound"], customParameters: {} } }));
    await until(() => played.some((p) => p.mark.startsWith("go")));
    return {
      played, ws,
      closed: () => closed,
      key: (digit: string) => send({ event: "dtmf", dtmf: { track: "inbound", digit } }),
      /** Sends caller audio in 20 ms packets, as Twilio does. */
      async speak(audio: Float32Array) {
        const bytes = encodeMulaw(audio);
        for (let i = 0; i < bytes.length && !closed; i += 160) {
          send({ event: "media", media: { track: "inbound", payload: toBase64(bytes.subarray(i, i + 160)) } });
          if (i % 4000 === 0) await new Promise((r) => setTimeout(r));
        }
      },
    };
  }
}
