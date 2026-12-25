import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ago, scripted, verdict } from "../src/worker/coach.ts";
import type { Summary } from "../src/shared/drill.ts";
import { FakeCall, until } from "./fake-twilio.ts";

type Block = { text: string } | { tool: string; input?: object };

/** A streamed Claude reply, in the event format of the Messages API. */
function claude(blocks: Block[], stop = blocks.some((b) => "tool" in b) ? "tool_use" : "end_turn") {
  const events: object[] = [
    { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
  ];
  blocks.forEach((b, index) => {
    events.push({ type: "content_block_start", index, content_block: "text" in b ? { type: "text", text: "" } : { type: "tool_use", id: `toolu_${index}`, name: b.tool, input: {} } });
    if ("text" in b) for (const t of b.text.match(/\S+\s*/g)!) events.push({ type: "content_block_delta", index, delta: { type: "text_delta", text: t } });
    else events.push({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input ?? {}) } });
    events.push({ type: "content_block_stop", index });
  });
  events.push({ type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 9 } }, { type: "message_stop" });
  return new Response(events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });
}

let asked: { system: string; messages: { role: string; content: unknown }[] }[] = [];
let answers: ((signal: AbortSignal) => Response | Promise<Response>)[] = [];

beforeEach(() => {
  asked = [];
  answers = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    asked.push(JSON.parse(String(init!.body)));
    return (answers.shift() ?? (() => new Response("{}", { status: 400 })))(init!.signal!);
  });
});
afterEach(() => vi.restoreAllMocks());

/** Dials with a model key set on just this call. */
async function dial(from?: string) {
  const c = await new FakeCall(from).dial();
  await runInDurableObject(env.CALL.getByName(c.sid), (call) => {
    const self = call as unknown as { env: Env };
    self.env = { ...self.env, ANTHROPIC_API_KEY: "test" };
  });
  const talk = await c.relay();
  await until(() => talk.said().includes("anything first.") || talk.said().includes("cushion ready?"));
  return { c, talk };
}

describe("with the language model", () => {
  it("streams its words to the caller as they arrive", async () => {
    answers = [() => claude([{ text: "A firm pillow is fine. Put it on the floor." }])];
    const { talk } = await dial();
    const before = talk.got.length;
    talk.hear("Is a pillow okay?");
    await until(() => talk.said().includes("on the floor."));
    expect(talk.got.length - before).toBeGreaterThan(5);
    expect(asked[0]!.messages.at(-1)).toEqual({ role: "user", content: "Is a pillow okay?" });
    expect(asked[0]!.messages[1]).toMatchObject({ role: "system", content: expect.stringContaining("first call") });
  });

  it("starts the drill when the model decides the caller is ready", async () => {
    answers = [() => claude([{ tool: "start_drill" }])];
    const { c, talk } = await dial();
    talk.hear("I'm on my knees with a sofa cushion");
    await talk.ended();
    expect(await c.next()).toContain("<Stream");
  });

  it("saves a name, tells the model, and uses it next time", async () => {
    const from = "+15553334444";
    answers = [() => claude([{ tool: "save_name", input: { name: "Priya" } }]), () => claude([{ text: "Nice to meet you, Priya." }])];
    const { talk } = await dial(from);
    talk.hear("I'm Priya");
    await until(() => talk.said().includes("Nice to meet you"));
    expect(asked[1]!.messages.at(-1)).toMatchObject({ role: "user", content: [{ type: "tool_result", content: "Saved." }] });
    const again = await (await new FakeCall(from).dial()).relay();
    await until(() => again.said().includes("Hi Priya, good to hear you again."));
  });

  it("books a refresher only for a caller with a number", async () => {
    const book = () => claude([{ tool: "schedule_refresher", input: { amount: 90, unit: "days" } }]);
    answers = [book, () => claude([{ text: "Booked." }]), book, () => claude([{ text: "I can't ring a browser." }])];
    const phone = await dial();
    phone.talk.hear("Yes, call me in three months");
    await until(() => phone.talk.said().includes("Booked."));
    expect(JSON.stringify(asked[1]!.messages.at(-1))).toContain("Booked for 90 days");
    const web = await dial("client:web_abc");
    web.talk.hear("Yes, call me in three months");
    await until(() => web.talk.said().includes("ring a browser"));
    expect(JSON.stringify(asked[3]!.messages.at(-1))).toContain("Not possible");
  });

  it("falls back to fixed lines when the model fails", async () => {
    answers = [() => new Response("{}", { status: 400 })];
    const { c, talk } = await dial();
    talk.hear("Hmm, let me find something");
    await until(() => talk.said().includes("say ready. Or press one."));
    talk.hear("ready");
    await talk.ended();
    expect(await c.next()).toContain("<Stream");
  });

  it("keeps the warning even if the model also says goodbye", async () => {
    answers = [() => claude([{ tool: "real_emergency" }, { tool: "end_call" }])];
    const { c, talk } = await dial();
    talk.hear("Something is wrong with grandpa");
    await talk.ended();
    await new Promise((r) => setTimeout(r, 900)); // Longer than a goodbye with nothing left to say.
    expect(await c.next({ SessionStatus: "ended" })).toContain("Stop the practice");
  });

  it("never sends a real emergency to the model", async () => {
    const { talk } = await dial();
    talk.hear("This is real, she just collapsed");
    await talk.ended();
    await new Promise((r) => setTimeout(r, 50));
    expect(asked).toHaveLength(0);
  });

  it("answers two quick questions in order, losing neither", async () => {
    answers = [() => claude([{ text: "First." }]), () => claude([{ text: "Second." }])];
    const { talk } = await dial();
    talk.hear("Question one?");
    talk.hear("Question two?");
    await until(() => asked.length > 0 && talk.said().match(/First\.|Second\./));
    await until(() => JSON.stringify(asked.at(-1)!.messages).includes("Question two?"));
    expect(JSON.stringify(asked.at(-1)!.messages)).toContain("Question one?");
  });

  it("keeps the conversation valid after being cut off", async () => {
    const stuck = (signal: AbortSignal) => new Promise<Response>((_, no) => signal.addEventListener("abort", () => no(signal.reason)));
    answers = [stuck, () => claude([{ text: "Sure." }])];
    const { talk } = await dial();
    talk.hear("So first I");
    await until(() => asked.length === 1);
    talk.send({ type: "interrupt", utteranceUntilInterrupt: "", durationUntilInterruptMs: 0 });
    talk.hear("Actually, can I use a chair?");
    await until(() => talk.said().includes("Sure."));
    // The API requires a system note to be followed by an assistant turn.
    const roles = asked[1]!.messages.map((m) => m.role);
    roles.forEach((r, i) => r === "system" && i < roles.length - 1 && expect(roles[i + 1]).toBe("assistant"));
  });
});

const summary: Summary = { seconds: 60, rate: 108, onTarget: 81, firstRate: 84, lastRate: 110, secondsToTarget: 12, cues: 4, samples: [] };

it("reports only measured numbers", () => {
  expect(verdict(summary, { rate: 90, onTarget: 40 })).toBe(
    "Your middle rate was one oh eight a minute. You started at eighty-four and finished at one ten. You were in the target range eighty-one percent of the time. That's up from forty percent last time.",
  );
  expect(verdict({ ...summary, rate: null })).toContain("no rate to give you");
});

it("understands ready, goodbye and neither without a model", () => {
  expect(scripted("yep, go ahead", false).do).toBe("start");
  expect(scripted("no thanks, goodbye", true).do).toBe("end");
  expect(scripted("No.", true).do).toBe("end");
  // A first-time caller saying no, or "I've done this before", is not leaving.
  for (const t of ["No.", "I've done this before", "I'm not ready yet", "hang on"]) expect(scripted(t, false).do).toBeUndefined();
});

it("describes when the last drill was", () => {
  const day = 86_400_000;
  expect([0, 1, 5, 21, 95].map((d) => ago(0, d * day + 1))).toEqual(["earlier today", "yesterday", "5 days ago", "3 weeks ago", "3 months ago"]);
});
