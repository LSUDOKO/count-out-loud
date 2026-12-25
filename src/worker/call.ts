import Anthropic from "@anthropic-ai/sdk";
import { DurableObject } from "cloudflare:workers";
import { Cues } from "../shared/cues.ts";
import type { Summary } from "../shared/drill.ts";
import type { LiveEvent } from "../shared/events.ts";
import { decodeMulaw } from "../shared/meter.ts";
import { Press } from "../shared/press.ts";
import { type Actions, type Message, type Script, aboutCaller, reply, resultNote, scripted, verdict } from "./coach.ts";
import type { Memory } from "./person.ts";
import { ASK_LINE, REAL_LINE, confirmsReal, soundsReal } from "./safety.ts";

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

/** "real": an emergency. Whatever ends the current session, Twilio then speaks the warning and hangs up. */
type Phase = "talk" | "press" | "done" | "real";
type State = Begin & { phase: Phase; startedAt: number; greeted: boolean; asking: boolean; askedAt: number; drops: number; offered: boolean; rounds: Omit<Summary, "samples">[]; pendingResult: Summary | null };
type Drill = { ws: WebSocket; streamSid: string; press: Press };

const MAX_CALL_MS = 10 * 60_000;
const KEEP_MS = 60 * 60_000;
const QUIET_MS = 14_000;
/** Once a caller says it is practice, how long before a symptom makes us ask again. */
const TRUST_MS = 2 * 60_000;
/** Rough speaking time, used only until Twilio reports that playback ended. */
const speechMs = (text: string) => text.length * 65;

const GREETING =
  "This is Count Out Loud, a practice line for hands-only CPR. If this is ever a real emergency, hang up and call 911, or your local emergency number. If it becomes real while you practice, press zero.";

/** One phone call. Talks over ConversationRelay, listens over a Media Stream. */
export class Call extends DurableObject<Env> {
  private relay: WebSocket | null = null;
  private drill: Drill | null = null;
  private turn: AbortController | null = null;
  private quiet: ReturnType<typeof setTimeout> | null = null;
  private nudges = 0;
  private leaving: { timer: ReturnType<typeof setTimeout>; run: () => void; notBefore: number } | null = null;
  private keys: string | null = null;
  /** When everything sent so far should have been heard. */
  private busyUntil = 0;
  private answering: Promise<void> = Promise.resolve();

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
    this.ctx.storage.kv.put<State>("state", { ...info, phase: "talk", startedAt: Date.now(), greeted: false, asking: false, askedAt: 0, drops: 0, offered: false, rounds: [], pendingResult: null });
    await this.ctx.storage.setAlarm(Date.now() + MAX_CALL_MS);
    this.show({ type: "phase", phase: "talk" });
  }

  /** What the call should do now that one half of it has ended. */
  next(failed: boolean): Phase | "sorry" {
    const s = this.state;
    if (!s) return "sorry";
    if (s.phase === "real") return "real";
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
    if (s && s.phase !== "done" && s.phase !== "real") {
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
        return this.open(m.connectionType === "reconnect");
      case "prompt":
        if (m.last === false || typeof m.voicePrompt !== "string" || !m.voicePrompt.trim()) return;
        return this.onSpeech(m.voicePrompt.trim());
      case "interrupt":
        this.turn?.abort();
        this.busyUntil = 0;
        return;
      case "dtmf":
        return this.onKey(String(m.digit));
      case "info":
        if (m.name !== "agentSpeaking" || m.value !== "off") return;
        if (!this.leaving) this.busyUntil = 0;
        else if (Date.now() >= this.leaving.notBefore) this.leaving.run();
        return;
      case "error":
        this.log("relay", m.description);
    }
  }

  /** The first words of each talking half: a greeting, or the result of a drill. */
  private async open(again = false) {
    const s = this.state!;
    // The socket dropped after we asked to end the session, so ask again.
    if (s.phase !== "talk") return this.end();
    if (again && s.greeted && !s.pendingResult) return this.listenForQuiet();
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
        : "Put me on speaker, put a firm cushion on the floor, and say ready. Or ask me anything first.";
    this.say(GREETING, false);
    this.say(` ${hello} ${ask}`);
    this.remember({ role: "user", content: "(The call connects.)" }, { role: "system", content: aboutCaller(m, this.canCallBack) }, { role: "assistant", content: `${GREETING} ${hello} ${ask}` });
  }

  private async onSpeech(text: string) {
    this.hush();
    this.nudges = 0;
    this.show({ type: "line", who: "caller", text });
    const { asking, askedAt } = this.state!;
    const real = soundsReal(text);
    if (real === "yes" || (asking && confirmsReal(text))) return this.emergency();
    if (this.state!.phase !== "talk" || this.leaving) return;
    if (asking) this.patch({ asking: false });
    if (real === "maybe" && Date.now() - askedAt > TRUST_MS) {
      this.turn?.abort();
      this.patch({ asking: true, askedAt: Date.now() });
      this.remember({ role: "user", content: text }, { role: "assistant", content: ASK_LINE });
      return this.say(ASK_LINE);
    }
    return this.answer(text);
  }

  private async onKey(digit: string) {
    if (digit === "0") return this.emergency(); // Never a code digit.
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
    else if (digit === "1") this.startDrill();
    else if (digit === "9") {
      await this.person.forget();
      this.say("Done. I've forgotten your drills and canceled any calls.");
    }
  }

  /** Replies to one thing the caller said. A newer one cuts off an older one, in order. */
  private answer(text: string, note?: string, alreadySaid?: string) {
    this.turn?.abort();
    const turn = (this.turn = new AbortController());
    const before = this.answering;
    return (this.answering = before.then(() => this.takeTurn(turn, text, note, alreadySaid)).catch((e) => this.log("answer", e)));
  }

  private async takeTurn(turn: AbortController, text: string, note?: string, alreadySaid?: string) {
    const key = this.env.ANTHROPIC_API_KEY;
    if (key) {
      const history = this.history;
      history.push({ role: "user", content: text });
      if (note) history.push({ role: "system", content: note });
      let said = "";
      try {
        await reply(new Anthropic({ apiKey: key }), this.env.MODEL, history, this.actions, (t) => {
          said += t;
          this.queue(t);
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
    if (!turn.signal.aborted) this.fallBack(text, alreadySaid);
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
        return "Canceled. No calls are booked.";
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
    if (this.state!.phase !== "talk" || this.leaving) return;
    this.finish("press");
  }

  /** Ends the session now. /twilio/next then has Twilio say REAL_LINE and hang up. */
  private emergency() {
    if (this.state!.phase === "real") return;
    this.turn?.abort();
    this.show({ type: "line", who: "coach", text: REAL_LINE });
    this.finish("real");
    this.drill?.ws.close(1000, "real");
  }

  /** Leaves the talking half for whatever `phase` needs. */
  private finish(phase: Phase) {
    if (this.state!.phase === "real") return; // Nothing may replace the warning.
    this.hush();
    if (this.leaving) clearTimeout(this.leaving.timer);
    this.leaving = null;
    this.patch({ phase });
    this.show({ type: "phase", phase });
    this.end();
  }

  private end() {
    this.send({ type: "end", handoffData: JSON.stringify({ reason: this.state!.phase }) });
  }

  /** Says the last words, waits for them to be heard, then ends the call. */
  private leave(words: string) {
    if (this.leaving) return;
    if (words) this.say(words, false);
    this.hush();
    const run = () => this.leaving && this.finish("done");
    const ms = Math.max(0, this.busyUntil - Date.now()) + 600;
    // A late "stopped speaking" from the previous line must not cut this one off.
    this.leaving = { run, timer: setTimeout(run, ms), notBefore: Date.now() + ms * 0.6 };
  }

  private say(text: string, interruptible = true) {
    this.queue(text);
    this.send({ type: "text", token: text, last: true, interruptible });
    this.spoke(text.trim(), false);
  }

  private queue(text: string) {
    this.busyUntil = Math.max(this.busyUntil, Date.now()) + speechMs(text);
  }

  private spoke(text: string, close = true) {
    if (close) this.send({ type: "text", token: "", last: true });
    this.show({ type: "line", who: "coach", text });
    this.listenForQuiet();
  }

  private listenForQuiet() {
    this.hush();
    if (this.state!.phase !== "talk" || this.leaving) return;
    this.quiet = setTimeout(() => {
      if (++this.nudges > 2) return this.leave("I'll let you go. Call back any time. Goodbye.");
      this.say("Still there? Say ready, or press one, and we'll start.");
    }, Math.max(0, this.busyUntil - Date.now()) + QUIET_MS);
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
    const press = new Press({
      play: (audio, mark) => {
        this.stream({ event: "media", media: { payload: toBase64(audio) } });
        this.stream({ event: "mark", mark: { name: mark } });
      },
      clear: () => this.stream({ event: "clear" }),
      show: (e) => this.show(e),
      end: () => this.ctx.waitUntil(this.endDrill()),
    });
    this.drill = { ws, streamSid, press };
    const cues = await loadCues(this.env.ASSETS).catch((e) => (this.log("cues", e), null));
    if (this.drill?.press === press) press.start(cues);
  }

  private onStream(m: { event: string; media?: { payload: string }; mark?: { name: string }; dtmf?: { digit: string } }) {
    const { press } = this.drill!;
    if (m.event === "media" && m.media) press.hear(decodeMulaw(fromBase64(m.media.payload)));
    else if (m.event === "mark" && m.mark) press.played(m.mark.name);
    else if (m.event === "dtmf") {
      if (m.dtmf?.digit === "0") this.emergency();
      else press.stop();
    } else if (m.event === "stop") this.ctx.waitUntil(this.endDrill());
  }

  /** Stores the result and hands the call back. Safe to reach twice. */
  private async endDrill() {
    const d = this.drill;
    if (!d) return;
    this.drill = null;
    d.press.close();
    const summary = d.press.summary();
    if (summary.samples.length) await this.person.record(summary).catch((e) => this.log("record", e));
    const s = this.state!; // Read after waiting: the caller may have hung up meanwhile.
    const { samples: _, ...kept } = summary;
    this.patch({ offered: false, pendingResult: summary, rounds: [...s.rounds, kept], ...(s.phase === "press" ? { phase: "talk" as const } : {}) });
    if (s.phase === "press") {
      this.show({ type: "result", summary });
      this.show({ type: "phase", phase: "talk" });
    }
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

const loadCues = (assets: Fetcher) => Cues.load((f) => assets.fetch(`https://assets.local/voice/${f}`));

function toBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
