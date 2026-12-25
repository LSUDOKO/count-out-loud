export { Desk } from "./desk.ts";
export { Person } from "./person.ts";
export { Watch } from "./watch.ts";

export default {
  async fetch(request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/health") return Response.json({ ok: true });
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
