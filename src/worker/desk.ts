import { DurableObject } from "cloudflare:workers";

const CODE_LIFE_MS = 10 * 60_000;

/** The front desk: usage limits, and short codes that link a phone to a screen. */
export class Desk extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS uses (bucket TEXT, at INTEGER);
      CREATE INDEX IF NOT EXISTS uses_by ON uses (bucket, at);
      CREATE TABLE IF NOT EXISTS codes (code TEXT PRIMARY KEY, watch TEXT, expires INTEGER);
    `);
  }

  /** Counts one use and says whether it was within the limit. */
  claim(bucket: string, limit: number, windowMs: number): boolean {
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    sql.exec("DELETE FROM uses WHERE at < ?", now - 86_400_000);
    const used = sql.exec<{ n: number }>("SELECT count(*) n FROM uses WHERE bucket = ? AND at > ?", bucket, now - windowMs).one().n;
    if (used >= limit) return false;
    sql.exec("INSERT INTO uses VALUES (?, ?)", bucket, now);
    return true;
  }

  /** A four-digit code the caller types on their phone to light up this screen. */
  code(watch: string): string {
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM codes WHERE expires < ? OR watch = ?", Date.now(), watch);
    for (let i = 0; i < 50; i++) {
      // No zeros: that key always means a real emergency.
      const code = [...crypto.getRandomValues(new Uint8Array(4))].map((n) => 1 + (n % 9)).join("");
      const taken = sql.exec("SELECT 1 FROM codes WHERE code = ?", code).toArray().length;
      if (taken) continue;
      sql.exec("INSERT INTO codes VALUES (?, ?, ?)", code, watch, Date.now() + CODE_LIFE_MS);
      return code;
    }
    throw new Error("no free codes");
  }

  /** Each code works once. */
  redeem(code: string): string | null {
    const sql = this.ctx.storage.sql;
    const row = sql.exec<{ watch: string }>("SELECT watch FROM codes WHERE code = ? AND expires > ?", code, Date.now()).toArray()[0];
    sql.exec("DELETE FROM codes WHERE code = ?", code);
    return row?.watch ?? null;
  }
}
