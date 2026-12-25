/** Everything that speaks Twilio's formats: TwiML, signatures, tokens, REST. */

const enc = new TextEncoder();

async function hmac(hash: "SHA-1" | "SHA-256", secret: string, data: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

const base64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const base64url = (b: Uint8Array) => base64(b).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

export async function signature(authToken: string, url: string, params: Record<string, string> = {}) {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  return base64(await hmac("SHA-1", authToken, data));
}

/** True only when Twilio signed this request with our auth token. */
export async function fromTwilio(request: Request, authToken: string, params: Record<string, string> = {}) {
  const given = enc.encode(request.headers.get("X-Twilio-Signature") ?? "");
  const url = new URL(request.url);
  const tail = url.host + url.pathname + url.search;
  // WebSocket handshakes arrive as https here but are signed as wss.
  const schemes = request.headers.get("Upgrade") ? ["wss://", "https://"] : ["https://"];
  let ok = false;
  for (const scheme of schemes) {
    const want = enc.encode(await signature(authToken, scheme + tail, params));
    if (want.length === given.length && crypto.subtle.timingSafeEqual(want, given)) ok = true;
  }
  return ok;
}

const esc = (s: string) =>
  s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);

const attrs = (a: Record<string, string>) => Object.entries(a).map(([k, v]) => ` ${k}="${esc(v)}"`).join("");

export const twiml = (body: string) =>
  new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`, {
    headers: { "Content-Type": "text/xml" },
  });

/** Talking: Twilio does speech to text and text to speech, we exchange words. */
export const talk = (host: string, callSid: string, voice: string) =>
  `<Connect action="https://${host}/twilio/next"><ConversationRelay${attrs({
    url: `wss://${host}/twilio/relay/${callSid}`,
    language: "en-US",
    ttsProvider: "ElevenLabs",
    voice,
    transcriptionProvider: "Deepgram",
    speechModel: "nova-3-general",
    hints: "ready,compressions,cushion,speakerphone,CPR,count out loud",
    interruptible: "any",
    ignoreBackchannel: "true",
    echoPromptFiltering: "true",
    dtmfDetection: "true",
    // Without speech here, "this is real" said over the greeting would never reach us.
    reportInputDuringAgentSpeech: "any",
    events: "speaker-events",
    applicationReconnect: "true",
  })} /></Connect>`;

/** Pressing: raw audio both ways, so we can hear rhythm and answer on the beat. */
export const listen = (host: string, callSid: string) =>
  `<Connect action="https://${host}/twilio/next"><Stream url="wss://${host}/twilio/stream/${esc(callSid)}" /></Connect>`;

export const say = (text: string) => `<Say>${esc(text)}</Say>`;
export const hangup = "<Hangup/>";

/** Short-lived permission for one browser to call the line, and nothing else. */
export async function browserToken(
  t: { accountSid: string; keySid: string; keySecret: string; appSid: string },
  identity: string,
  ttlSeconds = 900,
  now = Math.floor(Date.now() / 1000),
) {
  const part = (o: object) => base64url(enc.encode(JSON.stringify(o)));
  const body = `${part({ cty: "twilio-fpa;v=1", typ: "JWT", alg: "HS256" })}.${part({
    jti: `${t.keySid}-${crypto.randomUUID()}`,
    iss: t.keySid,
    sub: t.accountSid,
    iat: now,
    exp: now + ttlSeconds,
    grants: { identity, voice: { outgoing: { application_sid: t.appSid } } },
  })}`;
  return `${body}.${base64url(await hmac("SHA-256", t.keySecret, body))}`;
}

export async function placeCall(
  t: { accountSid: string; authToken: string; from: string },
  to: string,
  url: string,
  statusUrl: string,
) {
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${t.accountSid}/Calls.json`, {
    method: "POST",
    headers: { Authorization: `Basic ${btoa(`${t.accountSid}:${t.authToken}`)}` },
    body: new URLSearchParams({ To: to, From: t.from, Url: url, StatusCallback: statusUrl, TimeLimit: "600" }),
  });
  if (!res.ok) throw new Error(`Twilio refused the call: ${res.status}`);
}
