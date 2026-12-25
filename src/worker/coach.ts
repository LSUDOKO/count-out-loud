import Anthropic from "@anthropic-ai/sdk";
import { TARGET, type Summary } from "../shared/drill.ts";
import { spoken } from "../shared/lines.ts";
import type { Memory } from "./person.ts";

export type Message = Anthropic.Beta.BetaMessageParam;

/** What the coach may do besides talk. The call decides whether to allow it. */
export type Actions = {
  start_drill(): void;
  save_name(name: string): Promise<string>;
  schedule_refresher(amount: number, unit: "minutes" | "days"): Promise<string>;
  cancel_refresher(): Promise<string>;
  real_emergency(): void;
  end_call(): void;
};

const SYSTEM = `You are the coach on Count Out Loud, a phone line where ordinary people practise hands-only CPR on a cushion. You are talking on a phone call, and your words are read aloud.

How you talk
- One or two short sentences, then stop. Plain words, contractions, no lists, no symbols, no emoji. Write numbers as words.
- Warm, steady and direct, like a good instructor on the floor next to them. Praise only what was actually good.
- Ask one thing at a time.

What the call is for
- Before a drill, get three things: the phone on speaker and close by, a firm cushion or pillow on the floor, and the caller kneeling over it. Then call start_drill. If they say they're ready, call it straight away and say nothing.
- During the drill they press and count "one, two, three, four" out loud for a minute. A separate system listens to the rhythm and coaches the rate. You don't hear it.
- After a drill you get the measured result in a system message, and the caller has already heard the numbers. Don't repeat them. Give one useful tip or ask how it felt, then offer another go.
- After a good drill, offer once to ring them for a refresher in three months, because the skill fades. If they say yes, call schedule_refresher.

What is true
- Rate is one hundred to one hundred and twenty a minute. Depth on an adult is at least two inches, about five centimetres. Let the chest come all the way back up. Hands in the centre of the chest, arms straight, shoulders over hands. Swap with someone every two minutes if you can.
- In a real collapse: call the emergency number, send someone for a defibrillator, then push.
- The line measures the rhythm of the caller's count. It cannot tell depth, recoil or hand position, so never judge those.
- This is practice. It is not a certification and not medical advice. For a certificate, they need a class with an instructor.

Rules
- Only state a measured rate or percentage that a system message gave you.
- Never tell anyone to practise on a person.
- If the caller says someone really needs help now, call real_emergency at once and say nothing else.
- If asked about something unrelated, answer in one short sentence and come back to the drill.
- If they want to go, say a short goodbye and call end_call.`;

const none = { type: "object" as const, properties: {}, additionalProperties: false };

const TOOLS: Anthropic.Beta.BetaTool[] = [
  { name: "start_drill", description: "Begin the one-minute drill. Use as soon as the caller is ready. The drill has its own spoken introduction.", input_schema: none },
  {
    name: "save_name",
    description: "Remember the caller's first name for next time. Use when they tell you it.",
    input_schema: { type: "object", properties: { name: { type: "string" } }, required: ["name"], additionalProperties: false },
  },
  {
    name: "schedule_refresher",
    description: "Ring this caller back for another drill after a wait. Only use after they clearly agree to be called.",
    input_schema: {
      type: "object",
      properties: { amount: { type: "integer", description: "How many" }, unit: { type: "string", enum: ["minutes", "days"] } },
      required: ["amount", "unit"],
      additionalProperties: false,
    },
  },
  { name: "cancel_refresher", description: "Cancel any call booked for this caller.", input_schema: none },
  { name: "real_emergency", description: "The caller has a real emergency happening now. Tells them to hang up and call for help.", input_schema: none },
  { name: "end_call", description: "Hang up once your goodbye has been spoken.", input_schema: none },
];

/** Facts about this caller, given to the model as a system note. */
export function aboutCaller(m: Memory, canCallBack: boolean): string {
  const last = m.drills.at(-1);
  return [
    m.name ? `The caller's name is ${m.name}.` : "You don't know the caller's name.",
    last
      ? `They have done ${m.drills.length} drill${m.drills.length > 1 ? "s" : ""}. The last was ${ago(last.at)}: ${last.rate ?? "no"} a minute, ${last.onTarget} percent on target.`
      : "This is their first call.",
    canCallBack ? (m.refresherAt ? "A refresher call is already booked." : "No refresher is booked.") : "This line can't ring them back, so don't offer a refresher.",
  ].join(" ");
}

export function ago(at: number, now = Date.now()): string {
  const days = Math.floor((now - at) / 86_400_000);
  if (days < 1) return "earlier today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return `${Math.round(days / 30)} months ago`;
}

/** The result, in words chosen by code so that the numbers are always the measured ones. */
export function verdict(s: Summary, previous?: { rate: number | null; onTarget: number }): string {
  if (s.rate === null) return "I couldn't hear a steady count that time, so I've no rate to give you.";
  const parts = [`Your middle rate was ${spoken(s.rate)} a minute.`];
  if (s.firstRate !== null && s.lastRate !== null && Math.abs(s.lastRate - s.firstRate) >= 8 && s.lastRate >= TARGET.low && s.lastRate <= TARGET.high)
    parts.push(`You started at ${spoken(s.firstRate)} and finished at ${spoken(s.lastRate)}.`);
  parts.push(s.onTarget === 0 ? "None of it was in the target range yet." : `You were in the target range ${spoken(s.onTarget)} percent of the time.`);
  if (previous?.rate && s.onTarget > previous.onTarget) parts.push(`That's up from ${previous.onTarget ? spoken(previous.onTarget) : "zero"} percent last time.`);
  return parts.join(" ");
}

export const resultNote = (s: Summary) =>
  `The drill has ended after ${s.seconds} seconds. Measured: median ${s.rate ?? "unknown"} a minute, ${s.onTarget} percent on target, first reading ${s.firstRate ?? "none"}, last ${s.lastRate ?? "none"}, ${s.secondsToTarget === null ? "never reached the target range" : `reached the target range after ${s.secondsToTarget} seconds`}. The caller has just been told the rate and percentage.`;

const FIRST_WORD_MS = 6_000;

/**
 * One reply from the model. Streams words to `onText` as they arrive and
 * appends to `history`, which is only ever added to.
 */
export async function reply(
  client: Anthropic,
  model: string,
  history: Message[],
  actions: Actions,
  onText: (t: string) => void,
  signal: AbortSignal,
): Promise<void> {
  for (let round = 0; round < 3; round++) {
    const slow = new AbortController();
    const timer = setTimeout(() => slow.abort(new Error("model too slow")), FIRST_WORD_MS);
    const stream = client.beta.messages.stream(
      {
        model,
        max_tokens: 2000,
        output_config: { effort: "low" },
        cache_control: { type: "ephemeral" },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: SYSTEM,
        tools: TOOLS,
        messages: history,
      },
      { signal: AbortSignal.any([signal, slow.signal]), maxRetries: 1 },
    );
    let heard = "";
    try {
      for await (const e of stream) {
        if (e.type === "content_block_start" && e.content_block.type !== "thinking") clearTimeout(timer);
        if (e.type === "content_block_delta" && e.delta.type === "text_delta") {
          heard += e.delta.text;
          onText(e.delta.text);
        }
      }
    } catch (e) {
      if (heard) history.push({ role: "assistant", content: heard });
      throw slow.signal.aborted ? slow.signal.reason : e;
    } finally {
      clearTimeout(timer);
    }
    const message = await stream.finalMessage();
    if (message.stop_reason === "refusal") {
      if (heard) history.push({ role: "assistant", content: heard });
      throw new Error("model declined");
    }
    history.push({ role: "assistant", content: message.content });
    if (message.stop_reason !== "tool_use") return;

    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    let finished = false;
    for (const block of message.content) {
      if (block.type !== "tool_use") continue;
      const out = await act(block.name, block.input, actions);
      finished ||= out === null;
      results.push({ type: "tool_result", tool_use_id: block.id, content: out ?? "Done." });
    }
    history.push({ role: "user", content: results });
    if (finished) return;
  }
}

/** Runs one tool. Returns null when the coach has nothing more to say this turn. */
async function act(name: string, input: unknown, a: Actions): Promise<string | null> {
  const i = (input ?? {}) as Record<string, unknown>;
  switch (name) {
    case "start_drill":
      return a.start_drill(), null;
    case "real_emergency":
      return a.real_emergency(), null;
    case "end_call":
      return a.end_call(), null;
    case "cancel_refresher":
      return a.cancel_refresher();
    case "save_name":
      return typeof i.name === "string" && i.name.trim() ? a.save_name(i.name) : "Not saved: no name given.";
    case "schedule_refresher":
      return Number.isInteger(i.amount) && (i.unit === "minutes" || i.unit === "days")
        ? a.schedule_refresher(i.amount as number, i.unit)
        : "Not booked: ask how long to wait.";
    default:
      return "Unknown tool.";
  }
}

export type Script = { say: string; do?: "start" | "end" };

/** Keeps the line useful with no model: enough to run a drill and leave. */
export function scripted(text: string, hasDrilled: boolean): Script {
  const t = text.toLowerCase();
  if (/\b(bye|goodbye|hang up|that's all|that's it)\b/.test(t) || (hasDrilled && /^\W*(no|nope|nah)\b|\b(i'm|all) done\b/.test(t)))
    return { say: "Good work today. Call back any time to keep it fresh. Goodbye.", do: "end" };
  if (/\b(not|don't|wait|hold on|hang on|one (second|sec|moment)|no|nope)\b/.test(t)) return { say: "Take your time. Say ready when you are, or press one." };
  if (/\b(ready|yes|yeah|yep|start|let's go|go ahead|okay|ok|sure|again|another)\b/.test(t)) return { say: "", do: "start" };
  return {
    say: hasDrilled ? "Want another go? Say ready, or say goodbye." : "Put me on speaker, kneel over a firm cushion, and say ready. Or press one.",
  };
}
