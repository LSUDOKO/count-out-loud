import { DurableObject } from "cloudflare:workers";
import type { Summary } from "../shared/drill.ts";
import { placeCall } from "./twilio.ts";

export type Drill = { at: number } & Omit<Summary, "samples">;
export type Memory = { name: string | null; drills: Drill[]; refresherAt: number | null };

type Refresher = { to: string; host: string; at: number };

const KEEP_DRILLS = 20;
const MINUTE = 60_000;
const MAX_WAIT = 180 * 24 * 60 * MINUTE;
const MAX_REFRESHERS_A_MONTH = 4;
const MAX_REFRESHERS_A_DAY = 50; // Across everyone.
/** +1 numbers outside the US and Canada, and premium numbers. All cost far more to ring. */
const COSTLY = /^\+1(242|246|264|268|284|345|441|473|649|658|664|721|758|767|784|809|829|849|868|869|876|900)/;

/** What the line remembers about one caller. */
export class Person extends DurableObject<Env> {
  private get<T>(key: string) {
    return this.ctx.storage.kv.get<T>(key);
  }

  recall(): Memory {
    return {
      name: this.get<string>("name") ?? null,
      drills: this.get<Drill[]>("drills") ?? [],
      refresherAt: this.get<Refresher>("refresher")?.at ?? null,
    };
  }

  rename(name: string) {
    this.ctx.storage.kv.put("name", name.replace(/[^\p{L}\p{M}' -]/gu, "").trim().slice(0, 40));
  }

  record({ samples: _, ...summary }: Summary) {
    const drills = [...(this.get<Drill[]>("drills") ?? []), { at: Date.now(), ...summary }];
    this.ctx.storage.kv.put("drills", drills.slice(-KEEP_DRILLS));
  }

  /** The only place a phone number outlives its call, and only after the caller asks for a call. */
  async schedule(to: string, host: string, waitMs: number): Promise<{ ok: true; at: number } | { ok: false; why: string }> {
    if (!this.env.CALLBACK_PREFIXES.split(",").some((p) => to.startsWith(p)) || COSTLY.test(to)) return { ok: false, why: "I can't call numbers in that country yet." };
    if (!(waitMs >= MINUTE && waitMs <= MAX_WAIT)) return { ok: false, why: "I can only call back between one minute and six months from now." };
    const month = Date.now() - 30 * 24 * 60 * MINUTE;
    const booked = (this.get<number[]>("booked") ?? []).filter((t) => t > month);
    if (booked.length >= MAX_REFRESHERS_A_MONTH) return { ok: false, why: "That's as many calls as I can book for you this month." };
    const at = Date.now() + waitMs;
    this.ctx.storage.kv.put("booked", [...booked, Date.now()]);
    this.ctx.storage.kv.put<Refresher>("refresher", { to, host, at });
    await this.ctx.storage.setAlarm(at);
    return { ok: true, at };
  }

  async cancel() {
    this.ctx.storage.kv.delete("refresher");
    await this.ctx.storage.deleteAlarm();
  }

  /** Wipes everything but the dates of recent bookings, or the monthly limit could be reset at will. */
  async forget() {
    const booked = this.get<number[]>("booked");
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    if (booked) this.ctx.storage.kv.put("booked", booked);
  }

  override async alarm() {
    const r = this.get<Refresher>("refresher");
    // Cleared first: a retry after a half-failed call must not ring twice.
    this.ctx.storage.kv.delete("refresher");
    const { TWILIO_ACCOUNT_SID: accountSid, TWILIO_AUTH_TOKEN: authToken, TWILIO_NUMBER: from } = this.env;
    if (!r || !accountSid || !authToken || !from) return;
    try {
      if (!(await this.env.DESK.getByName("desk").claim("refreshers", MAX_REFRESHERS_A_DAY, 24 * 60 * MINUTE))) throw new Error("daily limit reached");
      await placeCall({ accountSid, authToken, from }, r.to, `https://${r.host}/twilio/voice?refresher=1`, `https://${r.host}/twilio/status`);
    } catch (e) {
      console.error(JSON.stringify({ at: "refresher", error: String(e) }));
    }
  }
}
