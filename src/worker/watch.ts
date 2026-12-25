import { DurableObject } from "cloudflare:workers";
import type { LiveEvent } from "../shared/events.ts";

const KEEP_MS = 24 * 3600_000;

/** One screen watching one call. Late or reconnecting screens get a replay. */
export class Watch extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, json TEXT)");
  }

  async push(event: LiveEvent) {
    const json = JSON.stringify(event);
    this.ctx.storage.sql.exec("INSERT INTO events (json) VALUES (?)", json);
    for (const ws of this.ctx.getWebSockets()) ws.send(json);
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + KEEP_MS);
  }

  override async fetch(): Promise<Response> {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    for (const { json } of this.ctx.storage.sql.exec<{ json: string }>("SELECT json FROM events ORDER BY id")) server.send(json);
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage() {} // Screens only listen.

  override async alarm() {
    for (const ws of this.ctx.getWebSockets()) ws.close(1000, "expired");
    await this.ctx.storage.deleteAll();
  }
}
