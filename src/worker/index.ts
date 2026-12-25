import { REAL_LINE } from "./safety.ts";
import { hangup, browserToken, fromTwilio, listen, say, talk, twiml } from "./twilio.ts";

export { Call } from "./call.ts";
export { Desk } from "./desk.ts";
export { Person } from "./person.ts";
export { Watch } from "./watch.ts";

const HOUR = 3600_000;
const CALLS_A_DAY = 300;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SID = /^CA[0-9a-zA-Z]{8,40}$/;
const SORRY = "Sorry, the practice line is having trouble. Please try again in a few minutes. If this is a real emergency, call 911 or your local emergency number.";

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/health") return Response.json({ ok: true });
    if (path.startsWith("/twilio/")) return twilio(request, env, url);
    if (path === "/api/line") {
      return Response.json({ number: env.TWILIO_NUMBER ?? null, browser: Boolean(keys(env)) });
    }
    if (path === "/api/token" && request.method === "POST") return token(request, env, url);
    if (path === "/api/code" && request.method === "POST") return code(request, env, url);
    if (path.startsWith("/api/watch/")) {
      const id = path.slice("/api/watch/".length);
      if (!UUID.test(id)) return new Response("Not found", { status: 404 });
      if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
      return env.WATCH.getByName(id).fetch(request);
    }
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;

async function twilio(request: Request, env: Env, url: URL): Promise<Response> {
  const auth = env.TWILIO_AUTH_TOKEN;
  if (!auth) return new Response("The line is not set up yet", { status: 503 });
  const socket = /^\/twilio\/(relay|stream)\/(\w+)$/.exec(url.pathname);
  if (socket) {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
    if (!(await fromTwilio(request, auth))) return new Response("Bad signature", { status: 403 });
    return env.CALL.getByName(socket[2]!).fetch(request);
  }
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const p = Object.fromEntries([...(await request.formData())].map(([k, v]) => [k, String(v)]));
  if (!(await fromTwilio(request, auth, p))) return new Response("Bad signature", { status: 403 });
  const sid = p.CallSid ?? "";
  if (!SID.test(sid)) return new Response("Bad call", { status: 400 });
  const call = env.CALL.getByName(sid);

  switch (url.pathname) {
    case "/twilio/voice": {
      const desk = env.DESK.getByName("desk");
      const refresher = url.searchParams.has("refresher");
      // On a call we placed, the person is at the other end.
      const caller = (refresher ? p.To : p.From) ?? "";
      const phone = /^\+[1-9]\d{6,14}$/.test(caller) ? caller : null;
      // Withheld numbers all look alike, so those callers are only known for this call.
      const person = await personKey(phone ?? (/^client:web_[0-9a-f]{32}$/.test(caller) ? caller : sid), auth);
      const free =
        (await desk.claim(`from:${person}`, 20, HOUR)) &&
        (await desk.claim(`day:${person}`, 40, 24 * HOUR)) &&
        (await desk.claim("calls", CALLS_A_DAY, 24 * HOUR));
      if (!free)
        return twiml(say("The practice line is very busy today. Please try again tomorrow. If this is a real emergency, call 911 or your local emergency number.") + hangup);
      const watch = p.watch && UUID.test(p.watch) ? p.watch : null;
      await call.begin({ callSid: sid, person, phone, host: url.host, watch, refresher });
      return twiml(talk(url.host, sid, env.VOICE));
    }
    case "/twilio/next": {
      if (p.CallStatus === "completed") {
        await call.ended();
        return twiml("");
      }
      const next = await call.next(p.SessionStatus === "failed");
      if (next === "talk") return twiml(talk(url.host, sid, env.VOICE));
      if (next === "real") return twiml(say(REAL_LINE) + say(REAL_LINE) + hangup);
      if (next === "press") return twiml(listen(url.host, sid));
      return twiml(next === "sorry" ? say(SORRY) + hangup : hangup);
    }
    case "/twilio/status":
      if (["completed", "busy", "failed", "no-answer", "canceled"].includes(p.CallStatus ?? "")) await call.ended();
      return new Response(null, { status: 204 });
    default:
      return new Response("Not found", { status: 404 });
  }
}

/** A stable name for a caller that does not reveal their number. */
async function personKey(caller: string, secret: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${secret}:${caller}`));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function keys(env: Env) {
  const { TWILIO_ACCOUNT_SID: accountSid, TWILIO_API_KEY_SID: keySid, TWILIO_API_KEY_SECRET: keySecret, TWILIO_APP_SID: appSid } = env;
  return accountSid && keySid && keySecret && appSid ? { accountSid, keySid, keySecret, appSid } : null;
}

const limited = () => Response.json({ error: "Too many tries. Please wait a while." }, { status: 429 });

function sameSite(request: Request, url: URL) {
  return request.headers.get("Origin") === url.origin;
}

async function token(request: Request, env: Env, url: URL) {
  if (!sameSite(request, url)) return new Response("Forbidden", { status: 403 });
  const k = keys(env);
  if (!k) return Response.json({ error: "Browser calls are not set up yet." }, { status: 503 });
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  if (!(await env.DESK.getByName("desk").claim(`token:${ip}`, 12, HOUR))) return limited();
  const { me } = await request.json<{ me?: string }>().catch(() => ({ me: undefined }));
  if (!me || !UUID.test(me)) return Response.json({ error: "Bad request" }, { status: 400 });
  return Response.json({ token: await browserToken(k, `web_${me.replaceAll("-", "")}`) });
}

async function code(request: Request, env: Env, url: URL) {
  if (!sameSite(request, url)) return new Response("Forbidden", { status: 403 });
  const { watch } = await request.json<{ watch?: string }>().catch(() => ({ watch: undefined }));
  if (!watch || !UUID.test(watch)) return Response.json({ error: "Bad request" }, { status: 400 });
  const desk = env.DESK.getByName("desk");
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  if (!(await desk.claim(`code:${ip}`, 20, HOUR))) return limited();
  return Response.json({ code: await desk.code(watch) });
}
