import Anthropic from "@anthropic-ai/sdk";
import { DurableObject } from "cloudflare:workers";
import { Round, type Summary } from "../shared/drill.ts";
import type { LiveEvent } from "../shared/events.ts";
import { LINES } from "../shared/lines.ts";
import { Meter, SAMPLE_RATE, decodeMulaw } from "../shared/meter.ts";
import { type Actions, type Message, type Script, aboutCaller, reply, resultNote, scripted, verdict } from "./coach.ts";
import { Cues, fromBase64, toBase64 } from "./cues.ts";
import type { Memory } from "./person.ts";
import { REAL_LINE, soundsReal } from "./safety.ts";

export type Begin = {
  callSid: string;
  /** Key of the caller's memory. */
  person: string;
  /** Set only for callers on a real phone number. */
  phone: string | null;
  host: string;
  /** Screen that should show this call. */
  watch: string | null;
  refresher: boolean;
};

type Phase = "talk" | "press" | "done";
type State = Begin & { phase: Phase; startedAt: number; greeted: boolean; drops: number; offered: boolean; rounds: Omit<Summary, "samples">[]; pendingResult: Summary | null };
type Drill = {
  ws: WebSocket;
  streamSid: string;
  meter: Meter;
  round: Round;
  /** Samples of caller audio since the drill began. */
  heard: number;
  sinceRead: number;
  levels: number[];
  /** Set while the coach's voice is on the line and the caller cannot be measured. */
  speaking: { mark: string; timer: ReturnType<typeof setTimeout> } | null;
};

const MAX_CALL_MS = 10 * 60_000;
const KEEP_MS = 60 * 60_000;
const READ_EVERY = SAMPLE_RATE / 2;
const LEVEL_EVERY = SAMPLE_RATE / 20;
const QUIET_MS = 14_000;
/** Rough speaking time, used only until Twilio reports that playback ended. */
const speechMs = (text: string) => 600 + text.length * 65;

const GREETING =
  "This is Count Out Loud, a practice line for hands-only CPR. If this is a real emergency, hang up and call 911, or your local emergency number.";

/** One phone call. Talks over ConversationRelay, listens over a Media Stream. */
export class Call extends DurableObject<Env> {
  private relay: WebSocket | null = null;
  private drill: Drill | null = null;
  private turn: AbortController | null = null;
  private quiet: ReturnType<typeof setTimeout> | null = null;
  private nudges = 0;
  private leaving: { timer: ReturnType<typeof setTimeout>; run: () => void; notBefore: number } | null = null;
  private keys: string | null = null;
  private lastSaid = "";
  private cues: Promise<Cues> | null = null;

  private get state() {
    return this.ctx.storage.kv.get<State>("state");
  }

  private patch(change: Partial<State>): State {
    const next = { ...this.state!, ...change };
    this.ctx.storage.kv.put("state", next);
    return next;
  }

  private get history() {
    return this.ctx.storage.kv.get<Message[]>("history") ?? [];
  }

  // Called by the webhooks.

  async begin(info: Begin) {
    this.ctx.storage.kv.put<State>("state", { ...info, phase: "talk", startedAt: Date.now(), greeted: false, drops: 0, offered: false, rounds: [], pendingResult: null });
    await this.ctx.storage.setAlarm(Date.now() + MAX_CALL_MS);
    this.show({ type: "phase", phase: "talk" });
  }

  /** What the call should do now that one half of it has ended. */
  next(failed: boolean): Phase | "sorry" {
    const s = this.state;
    if (!s) return "sorry";
    if (failed && s.phase !== "done") {
      if (s.drops >= 2) return "sorry";
      this.patch({ drops: s.drops + 1 });
    }
    // Offered once already and still pressing means the audio never connected.
    if (s.phase === "press") this.patch(s.offered ? { phase: "talk", offered: false } : { offered: true });
    return this.state!.phase;
  }

  ended() {
    if (!this.state) return;
    this.hush();
    this.turn?.abort();
    this.patch({ phase: "done" });
    this.show({ type: "phase", phase: "done" });
  }

  override async alarm() {
    const s = this.state;
    if (s && s.phase !== "done") {
      this.patch({ phase: "done" });
      if (this.drill) this.drill.ws.close(1000, "time");
      else this.leave("We've been on for ten minutes, so I'll let you go. Good work. Goodbye.");
      await this.ctx.storage.setAlarm(Date.now() + KEEP_MS);
      return;
    }
    await this.ctx.storage.deleteAll();
  }

  override async fetch(request: Request): Promise<Response> {
    if (!this.state) return new Response("No such call", { status: 404 });
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    const relay = new URL(request.url).pathname.startsWith("/twilio/relay/");
    if (relay) this.openRelay(server);
    else this.openStream(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  // Talking.

  private openRelay(ws: WebSocket) {
    this.relay = ws;
    ws.addEventListener("message", (e) => {
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      this.ctx.waitUntil(this.onRelay(m).catch((err) => this.log("relay", err)));
    });
    ws.addEventListener("close", () => {
      if (this.relay !== ws) return;
      this.relay = null;
      this.hush();
      this.turn?.abort();
    });
  }

  private async onRelay(m: Record<string, unknown>) {
    switch (m.type) {
      case "setup":
        return m.connectionType === "reconnect" ? this.listenForQuiet("") : this.open();
      case "prompt":
        if (m.last === false || typeof m.voicePrompt !== "string" || !m.voicePrompt.trim()) return;
        return this.onSpeech(m.voicePrompt.trim());
      case "interrupt":
        this.turn?.abort();
        return;
      case "dtmf":
        return this.onKey(String(m.digit));
      case "info":
        if (m.name === "agentSpeaking" && m.value === "off" && Date.now() >= (this.leaving?.notBefore ?? Infinity)) this.leaving!.run();
        return;
      case "error":
        this.log("relay", m.description);
    }
  }

  /** The first words of each talking half: a greeting, or the result of a drill. */
  private async open() {
    const s = this.state!;
    if (s.pendingResult) {
      const summary = s.pendingResult;
      const previous = s.rounds.at(-2) ?? (await this.memory()).drills.at(-2);
      this.patch({ pendingResult: null });
      const said = verdict(summary, previous);
      this.say(said, false);
      return this.answer("(The drill just ended.)", resultNote(summary), said);
    }
    if (s.greeted) return this.say("Sorry, I lost you for a second. Where were we?");
    this.patch({ greeted: true });
    const m = await this.memory();
    const last = m.drills.at(-1);
    const hello = m.name ? `Hi ${m.name}, good to hear you again.` : last ? "Welcome back." : "Hi, I'm your coach.";
    const ask = s.refresher
      ? "You asked me to ring for a refresher. Got a cushion and one minute?"
      : last
        ? "Got your cushion ready?"
        : "Put me on speaker and grab a firm cushion. Have you done this before?";
    this.say(GREETING, false);
    this.say(` ${hello} ${ask}`);
    this.remember({ role: "user", content: "(The call connects.)" }, { role: "system", content: aboutCaller(m, this.canCallBack) }, { role: "assistant", content: `${GREETING} ${hello} ${ask}` });
  }

  private async onSpeech(text: string) {
    this.hush();
    this.nudges = 0;
    this.show({ type: "line", who: "caller", text });
    if (soundsReal(text)) return this.emergency();
    if (this.state!.phase !== "talk" || this.leaving) return;
    return this.answer(text);
  }

  private async onKey(digit: string) {
    this.hush();
    if (this.keys !== null) {
      this.keys += digit;
      if (this.keys.length < 4) return;
      const code = this.keys;
      this.keys = null;
      const allowed = await this.desk.claim(`redeem:${this.state!.callSid}`, 5, 600_000);
      const watch = allowed ? await this.desk.redeem(code) : null;
      if (!watch) return this.say("That code didn't work. Check the screen and press hash to try again.");
      this.patch({ watch });
      this.show({ type: "phase", phase: "talk" });
      return this.say("Your screen is linked. Say ready when you are.");
    }
    if (digit === "#") this.keys = "";
    else if (digit === "0") this.emergency();
    else if (digit === "1") this.startDrill();
    else if (digit === "9") {
      await this.person.forget();
      this.say("Done. I've forgotten your drills and cancelled any calls.");
    }
  }

  private async answer(text: string, note?: string, alreadySaid?: string) {
    this.turn?.abort();
    const turn = (this.turn = new AbortController());
    const key = this.env.ANTHROPIC_API_KEY;
    if (key) {
      const history = this.history;
      history.push({ role: "user", content: text });
      if (note) history.push({ role: "system", content: note });
      let said = "";
      try {
        await reply(new Anthropic({ apiKey: key }), this.env.MODEL, history, this.actions, (t) => {
          said += t;
          this.send({ type: "text", token: t, last: false });
        }, turn.signal);
        if (said) this.spoke(said);
      } catch (e) {
        const cutOff = turn.signal.aborted;
        if (!cutOff) this.log("coach", e);
        if (said) return cutOff ? undefined : this.spoke(said);
        const instead = cutOff ? "" : this.fallBack(text, alreadySaid);
        // Every note to the model must be followed by a reply, even one it did not write.
        history.push({ role: "assistant", content: instead || "(No reply was spoken.)" });
      } finally {
        this.ctx.storage.kv.put("history", history);
      }
      return;
    }
    this.fallBack(text, alreadySaid);
  }

  /** No model, or it failed: keep going on fixed lines. */
  private fallBack(text: string, alreadySaid?: string): string {
    const s: Script = alreadySaid ? { say: " Want another go? Say ready, or say goodbye." } : scripted(text, this.state!.rounds.length > 0);
    if (s.do === "start") this.startDrill();
    else if (s.do === "end") this.leave(s.say);
    else this.say(s.say);
    return s.say;
  }

  private get actions(): Actions {
    return {
      start_drill: () => this.startDrill(),
      real_emergency: () => this.emergency(),
      end_call: () => this.leave(""),
      save_name: async (name) => {
        await this.person.rename(name);
        return "Saved.";
      },
      cancel_refresher: async () => {
        await this.person.cancel();
        return "Cancelled. No calls are booked.";
      },
      schedule_refresher: async (amount, unit) => {
        const { phone, host } = this.state!;
        if (!phone || !this.canCallBack) return "Not possible: this caller has no number to ring.";
        const r = await this.person.schedule(phone, host, amount * (unit === "days" ? 86_400_000 : 60_000));
        return r.ok ? `Booked for ${amount} ${unit} from now. They can press nine on any call to cancel.` : `Not booked: ${r.why}`;
      },
    };
  }

  private startDrill() {
    if (this.state!.phase !== "talk") return;
    this.hush();
    this.patch({ phase: "press" });
    this.show({ type: "phase", phase: "press" });
    this.send({ type: "end", handoffData: '{"reason":"press"}' });
  }

  private emergency() {
    if (this.leaving) return;
    this.turn?.abort();
    this.leave(REAL_LINE);
  }

  /** Says the last words, waits for them to be heard, then ends the call. */
  private leave(words: string) {
    this.hush();
    if (words) this.say(words, false);
    const run = () => {
      if (!this.leaving) return;
      clearTimeout(this.leaving.timer);
      this.leaving = null;
      this.patch({ phase: "done" });
      this.send({ type: "end", handoffData: '{"reason":"done"}' });
      this.show({ type: "phase", phase: "done" });
    };
    const ms = speechMs(words || this.lastSaid);
    // A late "stopped speaking" from the previous line must not cut this one off.
    this.leaving = { run, timer: setTimeout(run, ms), notBefore: Date.now() + ms * 0.4 };
    this.hush();
  }

  private say(text: string, interruptible = true) {
    this.send({ type: "text", token: text, last: true, interruptible });
    this.spoke(text.trim(), false);
  }

  private spoke(text: string, close = true) {
    if (close) this.send({ type: "text", token: "", last: true });
    this.lastSaid = text;
    this.show({ type: "line", who: "coach", text });
    this.listenForQuiet(text);
  }

  private listenForQuiet(after: string) {
    this.hush();
    if (this.state!.phase !== "talk") return;
    this.quiet = setTimeout(() => {
      if (++this.nudges > 2) return this.leave("I'll let you go. Call back any time. Goodbye.");
      this.say("Still there? Say ready, or press one, and we'll start.");
    }, speechMs(after) + QUIET_MS);
  }

  private hush() {
    if (this.quiet) clearTimeout(this.quiet);
    this.quiet = null;
  }

  // Pressing.

  private openStream(ws: WebSocket) {
    ws.addEventListener("message", (e) => {
      try {
        const m = JSON.parse(String(e.data));
        if (m.event === "start") this.ctx.waitUntil(this.beginDrill(ws, m.start.streamSid));
        else if (this.drill?.ws === ws) this.onStream(m);
      } catch (err) {
        this.log("stream", err);
      }
    });
    ws.addEventListener("close", () => {
      if (this.drill?.ws === ws) this.ctx.waitUntil(this.endDrill());
    });
  }

  private async beginDrill(ws: WebSocket, streamSid: string) {
    const drill: Drill = { ws, streamSid, meter: new Meter(), round: new Round(), heard: 0, sinceRead: 0, levels: [], speaking: null };
    this.drill = drill;
    this.cues ??= Cues.load(this.env.ASSETS);
    try {
      this.play((await this.cues).clip("go"), LINES.go!, "go");
    } catch (e) {
      this.cues = null;
      this.log("cues", e); // Still worth measuring in silence.
    }
  }

  private onStream(m: { event: string; media?: { payload: string; track?: string }; mark?: { name: string }; dtmf?: { digit: string } }) {
    const d = this.drill!;
    if (m.event === "media" && m.media) this.hear(d, decodeMulaw(fromBase64(m.media.payload)));
    else if (m.event === "mark" && m.mark?.name === d.speaking?.mark) this.doneSpeaking();
    else if (m.event === "dtmf") {
      if (m.dtmf?.digit === "0") {
        this.patch({ phase: "done" });
        void this.cues?.then((c) => this.play(c.clip("real"), LINES.real!, "end"));
      } else this.act(d.round.finish(this.drillMs(d), "stopped"));
    } else if (m.event === "stop") this.ctx.waitUntil(this.endDrill());
  }

  private drillMs = (d: Drill) => (d.heard * 1000) / SAMPLE_RATE;

  private hear(d: Drill, audio: Float32Array) {
    if (d.speaking?.mark === "go") return; // The clock starts after the instructions.
    d.heard += audio.length;
    d.levels.push(Math.min(1, 4 * Math.sqrt(audio.reduce((a, v) => a + v * v, 0) / audio.length)));
    // While the coach talks, its own voice can echo back, so none of this is measured.
    if (!d.speaking) d.meter.push(audio);
    d.sinceRead += audio.length;
    if (d.sinceRead < READ_EVERY) return;
    d.sinceRead -= READ_EVERY;
    const rate = d.speaking ? null : d.meter.steady().rate;
    const levels = d.levels;
    d.levels = [];
    this.show({ type: "beat", atMs: Math.round(this.drillMs(d)), rate, levels: thin(levels, READ_EVERY / LEVEL_EVERY) });
    if (d.speaking) return;
    const cue = d.round.step(this.drillMs(d), rate);
    if (cue) this.act(cue);
  }

  private act(cue: Parameters<Cues["render"]>[0]) {
    void this.cues
      ?.then((c) => {
        const { audio, text } = c.render(cue);
        this.play(audio, text, cue.kind === "finish" ? "end" : crypto.randomUUID());
      })
      .catch((e) => this.log("cues", e));
  }

  private play(audio: Uint8Array, text: string, mark: string) {
    const d = this.drill;
    if (!d) return;
    if (d.speaking) {
      clearTimeout(d.speaking.timer);
      this.stream({ event: "clear" });
    }
    this.stream({ event: "media", media: { payload: toBase64(audio) } });
    this.stream({ event: "mark", mark: { name: mark } });
    // If Twilio never reports the end of playback, carry on anyway.
    d.speaking = { mark, timer: setTimeout(() => this.doneSpeaking(), (audio.length * 1000) / SAMPLE_RATE + 2_000) };
    this.show({ type: "line", who: "coach", text });
  }

  private doneSpeaking() {
    const d = this.drill;
    if (!d?.speaking) return;
    clearTimeout(d.speaking.timer);
    const { mark } = d.speaking;
    d.speaking = null;
    if (mark === "end") return void this.ctx.waitUntil(this.endDrill());
    d.meter.reset();
    d.round.spoke(this.drillMs(d));
  }

  /** Stores the result and hands the call back. Safe to reach twice. */
  private async endDrill() {
    const d = this.drill;
    if (!d) return;
    this.drill = null;
    if (d.speaking) clearTimeout(d.speaking.timer);
    const summary = d.round.summary(this.drillMs(d));
    const s = this.state!;
    if (summary.samples.length) await this.person.record(summary);
    const { samples: _, ...kept } = summary;
    this.patch({ offered: false, pendingResult: summary, rounds: [...s.rounds, kept], ...(s.phase === "press" ? { phase: "talk" as const } : {}) });
    this.show({ type: "result", summary });
    this.show({ type: "phase", phase: this.state!.phase });
    // Closing this socket is what makes Twilio ask us what comes next.
    d.ws.close(1000, "drill over");
  }

  // Plumbing.

  private send(m: object) {
    this.relay?.send(JSON.stringify(m));
  }

  private stream(m: object) {
    this.drill?.ws.send(JSON.stringify({ streamSid: this.drill.streamSid, ...m }));
  }

  private remember(...m: Message[]) {
    this.ctx.storage.kv.put("history", [...this.history, ...m]);
  }

  private show(event: LiveEvent) {
    const watch = this.state?.watch;
    if (watch) this.ctx.waitUntil(this.env.WATCH.getByName(watch).push(event));
  }

  private get person() {
    return this.env.PERSON.getByName(this.state!.person);
  }

  private get desk() {
    return this.env.DESK.getByName("desk");
  }

  private get canCallBack() {
    return Boolean(this.state!.phone && this.env.TWILIO_NUMBER);
  }

  private async memory(): Promise<Memory> {
    return this.person.recall();
  }

  private log(at: string, error: unknown) {
    console.error(JSON.stringify({ at, call: this.state?.callSid, error: String(error) }));
  }
}

/** Loudest value in each of `n` equal slices. */
function thin(v: number[], n: number) {
  return Array.from({ length: n }, (_, i) =>
    Number(Math.max(0, ...v.slice(Math.floor((i * v.length) / n), Math.floor(((i + 1) * v.length) / n))).toFixed(3)),
  );
}
