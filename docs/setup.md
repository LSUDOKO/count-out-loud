# Connect the phone line

You need a Twilio account that is **not** on a free trial, because trials cannot use ConversationRelay, and an Anthropic API key. The key is optional: without it the coach uses fixed lines.

## 1. Deploy once

```sh
pnpm install
pnpm run deploy
```

Note the address it prints, such as `https://count-out-loud.<you>.workers.dev`. It is `HOST` below.

## 2. In the Twilio Console

1. **Voice > Settings > General:** turn on the *Predictive and Generative AI/ML Features Addendum*. ConversationRelay fails without it.
2. **Buy a US number** with Voice.
3. On that number, under *Voice Configuration*:
   - A call comes in: Webhook, `HOST/twilio/voice`, HTTP POST
   - Call status changes: `HOST/twilio/status`, HTTP POST
4. For browser calls, create a **TwiML App** with Voice Request URL `HOST/twilio/voice` (POST), and a **Standard API key**.

## 3. Add the secrets

Each command asks for the value, so nothing lands in your shell history.

```sh
pnpm exec wrangler secret put TWILIO_ACCOUNT_SID      # AC…
pnpm exec wrangler secret put TWILIO_AUTH_TOKEN       # checks that requests really come from Twilio
pnpm exec wrangler secret put TWILIO_NUMBER           # +15551234567
pnpm exec wrangler secret put TWILIO_API_KEY_SID      # SK…, browser calls
pnpm exec wrangler secret put TWILIO_API_KEY_SECRET   # browser calls
pnpm exec wrangler secret put TWILIO_APP_SID          # AP…, browser calls
pnpm exec wrangler secret put ANTHROPIC_API_KEY       # optional
```

Claude Opus 5.6 needs 30-day data retention on the Anthropic account. To use another model, change `MODEL` in `wrangler.jsonc`.

For local calls, put the same names in `.dev.vars`, which git ignores, and point Twilio at a tunnel.

## 4. Check it

1. Call the number. You should hear the greeting, which mentions 911 first.
2. Ask a question, and interrupt the answer.
3. Say "ready", press a cushion and count. Count slowly on purpose.
4. Hear your numbers. Ask for a call back in one minute, and hang up.
5. Open the practice page, link your phone with `#` and the code, and watch a round.

If something fails, `pnpm exec wrangler tail` shows it, and so does Twilio's *Monitor > Logs > Errors*.

## Limits you may want to change

| Setting | Where | Default |
|---|---|---|
| Countries it may call back | `CALLBACK_PREFIXES` in `wrangler.jsonc` | `+1` |
| Calls a day | `CALLS_A_DAY` in `src/worker/index.ts` | 300 |
| Longest call | `MAX_CALL_MS` in `src/worker/call.ts` | 10 minutes |
| Coach's talking voice | `VOICE` in `wrangler.jsonc` | Twilio's default ElevenLabs voice |
