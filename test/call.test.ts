import { env, exports } from "cloudflare:workers";
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LiveEvent } from "../src/shared/events.ts";
import { counting } from "./voice.ts";
import { FakeCall, post, until } from "./fake-twilio.ts";

afterEach(() => vi.restoreAllMocks());

describe("the door", () => {
  it("turns away anything Twilio did not sign", async () => {
    const p = { CallSid: "CA123456789", From: "+15551234567" };
    expect((await post("/twilio/voice", p, "forged")).status).toBe(403);
    expect((await post("/twilio/next", p, "forged")).status).toBe(403);
    const ws = await exports.default.fetch("https://line.test/twilio/relay/CA123456789", { headers: { Upgrade: "websocket" } });
    expect(ws.status).toBe(403);
  });

  it("answers with ConversationRelay", async () => {
    const c = await new FakeCall().dial();
    expect(c.xml).toContain("<ConversationRelay");
    expect(c.xml).toContain(`wss://line.test/twilio/relay/${c.sid}`);
  });
});

describe("a whole call, with no language model", () => {
  it("greets, drills, coaches a slow caller, reports, and says goodbye", async () => {
    const c = await new FakeCall().dial();
    const talk = await c.relay();
    await until(() => talk.said().includes("anything first."));
    expect(talk.said()).toMatch(/^This is Count Out Loud, a practice line.*real emergency, hang up/);
    expect(talk.got.find((m) => m.type === "text")!.interruptible).toBe(false);

    talk.hear("Okay, I'm ready.");
    await talk.ended();
    expect(await c.next({ SessionStatus: "ended" })).toContain("<Stream url=");

    const press = await c.stream();
    await press.speak(counting({ rate: 84, seconds: 9 }));
    await press.speak(counting({ rate: 108, seconds: 56 }));
    await until(press.closed);
    expect(press.played.length).toBeGreaterThan(4);

    expect(await c.next()).toContain("<ConversationRelay");
    const after = await c.relay();
    await until(() => after.said().includes("Want another go?"));
    expect(after.said()).toMatch(/Your middle rate was one (oh|ten)[a-z -]* a minute/);
    expect(after.said()).toMatch(/You started at eighty-[a-z]+ and finished at one/);

    after.hear("No, goodbye.");
    await until(() => after.said().includes("Goodbye."));
    after.send({ type: "info", name: "agentSpeaking", value: "off" }); // Too early: must not cut the goodbye off.
    expect(after.got.some((m) => m.type === "end")).toBe(false);
    await vi.waitFor(() => { if (!after.got.some((m) => m.type === "end")) throw 0; }, { timeout: 9000 });
    expect(await c.next({ SessionStatus: "ended" })).toContain("<Hangup/>");
  }, 20_000);

  it("remembers the last drill on the next call", async () => {
    const from = "+15557654321";
    const one = await new FakeCall(from).dial();
    const t = await one.relay();
    t.key("1");
    await t.ended();
    await one.next();
    const press = await one.stream();
    await press.speak(counting({ rate: 110, seconds: 14 }));
    press.key("5");
    await until(press.closed);

    const two = await (await new FakeCall(from).dial()).relay();
    await until(() => two.said().includes("Welcome back."));
    two.key("9");
    await until(() => two.said().includes("I've forgotten your drills"));
    const three = await (await new FakeCall(from).dial()).relay();
    await until(() => three.said().includes("Hi, I'm your coach."));
  }, 20_000);
});

describe("when it might be real", () => {
  const WARNING = /<Say[^>]*>Stop the practice. Hang up now and call 911.*<Hangup\/>/s;

  it("ends the practice at once and has Twilio say to call for help", async () => {
    const c = await new FakeCall().dial();
    const talk = await c.relay();
    await until(() => talk.said().includes("Count Out Loud"));
    talk.hearOver("Wait, this isn't a drill. My dad just collapsed."); // During the greeting.
    await talk.ended();
    expect(await c.next({ SessionStatus: "ended" })).toMatch(WARNING);
  });

  it("does the same for zero while pressing, however often it is pressed", async () => {
    const c = await new FakeCall().dial();
    const talk = await c.relay();
    talk.key("1");
    await talk.ended();
    await c.next();
    const press = await c.stream();
    for (const k of ["5", "0", "0", "5"]) press.key(k);
    await until(press.closed);
    expect(await c.next()).toMatch(WARNING);
  });

  it("hears it during a goodbye, and inside a screen code", async () => {
    const bye = await new FakeCall().dial();
    const talk = await bye.relay();
    talk.hear("Goodbye.");
    await until(() => talk.said().includes("Goodbye."));
    talk.hearOver("Wait, this is real");
    await talk.ended();
    expect(await bye.next({ SessionStatus: "ended" })).toMatch(WARNING);

    const code = await new FakeCall().dial();
    const keys = await code.relay();
    for (const k of "#10") keys.key(k);
    await keys.ended();
    expect(await code.next({ SessionStatus: "ended" })).toMatch(WARNING);
  });

  it.each(["Yes", "Yes, he's not breathing", "She collapsed"])("takes %j as real after asking", async (reply) => {
    const c = await new FakeCall().dial();
    const talk = await c.relay();
    await until(() => talk.said().includes("anything first."));
    talk.hear("My dad collapsed");
    await until(() => talk.said().includes("If that is happening right now"));
    talk.hear(reply);
    await talk.ended();
    expect(await c.next({ SessionStatus: "ended" })).toMatch(WARNING);
  });

  it.each(["Ready", "Yes, I'm ready"])("goes on with the drill when the answer is %j", async (reply) => {
    const c = await new FakeCall().dial();
    const talk = await c.relay();
    await until(() => talk.said().includes("anything first."));
    talk.hear("My dad collapsed");
    await until(() => talk.said().includes("If that is happening right now"));
    talk.hear(reply);
    await talk.ended();
    expect(await c.next({ SessionStatus: "ended" })).toContain("<Stream");
  });

  it("tells callers about zero before they start pressing", async () => {
    const talk = await (await new FakeCall().dial()).relay();
    await until(() => talk.said().includes("anything first."));
    expect(talk.said()).toMatch(/press zero/i);
  });

  it("asks once when it cannot tell, and does not start or stop anything", async () => {
    const talk = await (await new FakeCall().dial()).relay();
    await until(() => talk.said().includes("anything first."));
    talk.hear("My dad collapsed");
    await until(() => talk.said().includes("If that is happening right now"));
    expect(talk.got.some((m) => m.type === "end")).toBe(false);
  });
});

describe("when things break", () => {
  it("returns to talking if the audio never connects", async () => {
    const c = await new FakeCall().dial();
    const talk = await c.relay();
    talk.key("1");
    await talk.ended();
    expect(await c.next()).toContain("<Stream");
    expect(await c.next()).toContain("<ConversationRelay");
  });

  it("reconnects a dropped conversation twice, then apologises", async () => {
    const c = await new FakeCall().dial();
    for (let i = 0; i < 2; i++) expect(await c.next({ SessionStatus: "failed" })).toContain("<ConversationRelay");
    expect(await c.next({ SessionStatus: "failed" })).toContain("having trouble");
  });

  it("does not greet twice after losing its memory mid-call", async () => {
    const c = await new FakeCall().dial();
    const first = await c.relay();
    await until(() => first.said().includes("anything first."));
    first.ws.close();
    await evictDurableObject(env.CALL.getByName(c.sid));
    const again = await c.relay();
    await until(() => again.said().includes("I lost you for a second"));
  });

  it("asks again to end the session if the socket dropped first", async () => {
    const c = await new FakeCall().dial();
    const talk = await c.relay();
    talk.key("1");
    await talk.ended();
    const again = await c.relay("reconnect");
    await again.ended();
  });

  it("ignores broken messages", async () => {
    const talk = await (await new FakeCall().dial()).relay();
    talk.ws.send("not json");
    talk.send({ type: "prompt" });
    talk.send({ type: "nonsense" });
    talk.key("1");
    await talk.ended();
  });

  it("ends a call that has run for ten minutes", async () => {
    const c = await new FakeCall().dial();
    const talk = await c.relay();
    await runDurableObjectAlarm(env.CALL.getByName(c.sid));
    await until(() => talk.said().includes("ten minutes"));
    expect(await c.next({ SessionStatus: "ended" })).toContain("<Hangup/>");
  });
});

describe("the screen", () => {
  it("links to a phone by code and replays what it missed", async () => {
    const watch = crypto.randomUUID();
    const api = (path: string, body: object) =>
      exports.default.fetch(`https://line.test${path}`, { method: "POST", headers: { Origin: "https://line.test" }, body: JSON.stringify(body) });
    const { code } = await (await api("/api/code", { watch })).json<{ code: string }>();
    expect(code).toMatch(/^\d{4}$/);

    const c = await new FakeCall().dial();
    const talk = await c.relay();
    for (const d of `#${code}`) talk.key(d);
    await until(() => talk.said().includes("Your screen is linked"));
    talk.key("1");
    await talk.ended();
    await c.next();
    const press = await c.stream();
    await press.speak(counting({ rate: 112, seconds: 12 }));

    const res = await exports.default.fetch(`https://line.test/api/watch/${watch}`, { headers: { Upgrade: "websocket" } });
    const events: LiveEvent[] = [];
    res.webSocket!.addEventListener("message", (e) => void events.push(JSON.parse(String(e.data))));
    res.webSocket!.accept();
    await until(() => events.some((e) => e.type === "beat" && e.rate !== null));
    const beat = events.find((e) => e.type === "beat" && e.rate !== null) as Extract<LiveEvent, { type: "beat" }>;
    expect(Math.abs(beat.rate! - 112)).toBeLessThan(4);
    expect(beat.levels).toHaveLength(10);
    // A phone number must never reach a screen.
    expect(JSON.stringify(events)).not.toContain(c.from);

    // The code is spent.
    const other = await (await new FakeCall().dial()).relay();
    for (const d of `#${code}`) other.key(d);
    await until(() => other.said().includes("That code didn't work"));
  }, 15_000);

  it("refuses other sites and malformed ids", async () => {
    const res = await exports.default.fetch("https://line.test/api/code", { method: "POST", headers: { Origin: "https://evil.test" }, body: "{}" });
    expect(res.status).toBe(403);
    const bad = await exports.default.fetch("https://line.test/api/watch/1234", { headers: { Upgrade: "websocket" } });
    expect(bad.status).toBe(404);
  });
});

describe("who is calling", () => {
  it("never shares one memory between withheld numbers", async () => {
    const one = await (await new FakeCall("anonymous").dial()).relay();
    await until(() => one.said().includes("anything first."));
    const c = await new FakeCall("anonymous").dial();
    const s = await runInDurableObject(env.CALL.getByName(c.sid), (_, ctx) => ctx.storage.kv.get<{ person: string }>("state")!.person);
    const d = await new FakeCall("anonymous").dial();
    const t = await runInDurableObject(env.CALL.getByName(d.sid), (_, ctx) => ctx.storage.kv.get<{ person: string }>("state")!.person);
    expect(s).not.toBe(t);
  });

  it("limits one caller without using up the line for everyone", async () => {
    const from = "+15550123456";
    for (let i = 0; i < 20; i++) expect((await new FakeCall(from).dial()).xml).toContain("<ConversationRelay");
    expect((await new FakeCall(from).dial()).xml).toContain("very busy");
    expect((await new FakeCall().dial()).xml).toContain("<ConversationRelay");
  });
});

describe("refreshers", () => {
  it("does not ring costly numbers, or let forgetting reset the limit", async () => {
    const p = env.PERSON.getByName("limits");
    expect(await p.schedule("+18765551234", "line.test", 86_400_000)).toMatchObject({ ok: false });
    for (let i = 0; i < 4; i++) expect(await p.schedule("+15551234567", "line.test", 86_400_000)).toMatchObject({ ok: true });
    await p.forget();
    expect(await p.schedule("+15551234567", "line.test", 86_400_000)).toMatchObject({ ok: false });
  });

  it("rings back once, only allowed countries, and only within reason", async () => {
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      calls.push(`${url} ${(init!.body as URLSearchParams).get("To")}`);
      return new Response("{}", { status: 201 });
    });
    const p = env.PERSON.getByName("refresher-test");
    expect(await p.schedule("+447700900000", "line.test", 86_400_000)).toMatchObject({ ok: false });
    expect(await p.schedule("+15551234567", "line.test", 5)).toMatchObject({ ok: false });
    expect(await p.schedule("+15551234567", "line.test", 90 * 86_400_000)).toMatchObject({ ok: true });
    expect(await runDurableObjectAlarm(p)).toBe(true);
    expect(calls).toEqual(["https://api.twilio.com/2010-04-01/Accounts/AC1/Calls.json +15551234567"]);
    expect(await runDurableObjectAlarm(p)).toBe(false);
    expect((await p.recall()).refresherAt).toBeNull();
  });
});
