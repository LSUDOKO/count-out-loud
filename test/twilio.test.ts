import { describe, expect, it } from "vitest";
import { browserToken, fromTwilio, listen, say, signature, talk } from "../src/worker/twilio.ts";

// Expected values were produced with Twilio's own Node library.
const TOKEN = "12345";
const params = { CallSid: "CA1234567890ABCDE", From: "+12349013030", Digits: "1234", To: "+18005551212" };
const POST_SIG = "ZCuKzG3KAL6bIOaJmF2pnmo3E38=";
const WS_SIG = "fYOX2N1iT8nplQjXktepNdLOjeE=";

const post = (sig?: string) =>
  new Request("https://line.test/twilio/voice?refresher=1", { method: "POST", headers: sig ? { "X-Twilio-Signature": sig } : {} });

describe("signatures", () => {
  it("matches Twilio's library", async () => {
    expect(await signature(TOKEN, "https://line.test/twilio/voice?refresher=1", params)).toBe(POST_SIG);
  });

  it("accepts a real webhook and rejects a changed, forged or unsigned one", async () => {
    expect(await fromTwilio(post(POST_SIG), TOKEN, params)).toBe(true);
    expect(await fromTwilio(post(POST_SIG), TOKEN, { ...params, From: "+19995550000" })).toBe(false);
    expect(await fromTwilio(post(POST_SIG), "other", params)).toBe(false);
    expect(await fromTwilio(post("nope"), TOKEN, params)).toBe(false);
    expect(await fromTwilio(post(), TOKEN, params)).toBe(false);
  });

  it("accepts a WebSocket handshake signed as wss", async () => {
    const req = (sig: string) =>
      new Request("https://line.test/twilio/relay/CA1234567890ABCDE", { headers: { Upgrade: "websocket", "X-Twilio-Signature": sig } });
    expect(await fromTwilio(req(WS_SIG), TOKEN)).toBe(true);
    expect(await fromTwilio(req(POST_SIG), TOKEN)).toBe(false);
  });
});

describe("TwiML", () => {
  it("escapes text", () => {
    expect(say(`<Dial>"1" & 'x'</Dial>`)).toBe("<Say>&lt;Dial&gt;&quot;1&quot; &amp; &apos;x&apos;&lt;/Dial&gt;</Say>");
  });

  it("returns to /twilio/next after either half of the call", () => {
    for (const xml of [talk("line.test", "CA1", "v"), listen("line.test", "CA1")])
      expect(xml).toContain('<Connect action="https://line.test/twilio/next">');
    expect(talk("line.test", "CA1", "v")).toContain('url="wss://line.test/twilio/relay/CA1"');
    expect(listen("line.test", "CA1")).toContain('<Stream url="wss://line.test/twilio/stream/CA1" />');
  });
});

it("signs a browser token that can only call our app", async () => {
  const jwt = await browserToken({ accountSid: "AC1", keySid: "SK1", keySecret: "secret", appSid: "AP1" }, "web-abc", 600, 1000);
  const [head, body, sig] = jwt.split(".");
  const read = (s: string) => JSON.parse(atob(s.replaceAll("-", "+").replaceAll("_", "/")));
  expect(read(head!)).toEqual({ cty: "twilio-fpa;v=1", typ: "JWT", alg: "HS256" });
  expect(read(body!)).toMatchObject({
    iss: "SK1", sub: "AC1", iat: 1000, exp: 1600,
    grants: { identity: "web-abc", voice: { outgoing: { application_sid: "AP1" } } },
  });
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("secret"), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const raw = Uint8Array.from(atob(sig!.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
  expect(await crypto.subtle.verify("HMAC", key, raw, new TextEncoder().encode(`${head}.${body}`))).toBe(true);
});
