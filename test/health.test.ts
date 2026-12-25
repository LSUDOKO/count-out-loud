import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";

it("answers health checks", async () => {
  const res = await exports.default.fetch("https://line.test/health");
  expect(await res.json()).toEqual({ ok: true });
});
