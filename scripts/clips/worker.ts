/** Local helper: speaks one line as raw 8 kHz mu-law. Used by render.ts only. */
export default {
  async fetch(request: Request, env: { AI: Ai }): Promise<Response> {
    const text = await request.text();
    return env.AI.run(
      "@cf/deepgram/aura-2-en",
      { text, speaker: "orion", encoding: "mulaw", container: "none", sample_rate: 8000 },
      { returnRawResponse: true },
    );
  },
};
