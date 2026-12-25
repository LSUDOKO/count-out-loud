# Count Out Loud

**A phone line for practicing CPR. You press a cushion and count out loud. The coach hears your rhythm in your voice and tells you when it is wrong.**

**[Open the site](https://count-out-loud.adoranto737.workers.dev)**

![The practice screen while someone counts at 110 a minute](docs/practice.jpg)

More than 350,000 people in the US have a cardiac arrest outside a hospital each year, and most are at home. [CPR given right away can double or triple the chance of living](https://cpr.heart.org/en/resources/cpr-facts-and-stats). But a [review of 34 studies](https://pubmed.ncbi.nlm.nih.gov/30928504/) found that CPR skills fade within three months of a class. It recommends feedback during practice and a refresher every three to six months.

This line does both, for anyone with a phone and a cushion.

```text
Coach   Put me on speaker, put a firm cushion on the floor, and say ready. Or ask me anything first.
You     Is a pillow okay?
Coach   A firm one is. Put it on the floor and kneel over it.
You     Ready.
Coach   Hands on the cushion, arms straight. Push hard and fast, and count out loud.
You     one… two… three… four… one… two…
Coach   You're at eighty-four. Faster.
You     one, two, three, four, one, two
Coach   One ten. That's it. Keep that.
```

*The words while pressing are the real recorded cues. The setup talk is an example: Claude words it differently each time.*

## Try it

| | |
|---|---|
| **With no phone, account or microphone** | Open the [practice page](https://count-out-loud.adoranto737.workers.dev/practice) and choose **Hear an example**. A recorded voice counts too slowly and gets coached. |
| **With a microphone** | Same page, **Practice on this page**. It runs the same ear and cues as the phone line. |
| **On the phone** | Not connected yet. When it is, the site shows the number: call it. Press `#` and the code on screen to watch your rate live. |

Phone keys: `1` start, `0` this is a real emergency, `9` forget me and cancel my calls.

## Why the call changes halfway through

Speech recognition gives you words and throws away when they were said. CPR rhythm is only timing. So one call uses Twilio in two ways:

![One call moves from ConversationRelay to Media Streams and back](docs/call.svg)

1. **Talk.** `<Connect><ConversationRelay>` carries the conversation. Claude answers questions and starts the drill when you are ready.
2. **Press.** The relay session ends, and the `action` webhook returns `<Connect><Stream>`. Raw 8 kHz audio reaches a rhythm meter, which finds the beat twice a second. Cues are recorded ahead of time, so there is no model or speech synthesis to wait for.
3. **Talk again.** Closing the stream triggers the same webhook, and ConversationRelay returns with the result.

**Code decides the numbers. Claude decides the words around them.** No rate, score or cue comes from the model. If it is slow, down or has no key, fixed lines take over and the drill still runs.

| Twilio product | What it does here |
|---|---|
| ConversationRelay | Setup and result: speech both ways, interruptions, keypad |
| Media Streams, two-way | Caller audio in for measuring, recorded cues out, `mark` to know when a cue has finished |
| Programmable Voice | The number, the webhooks that switch phases, and the refresher call you asked for |
| Voice JavaScript SDK | The same call from a browser |

## How well does it hear?

Tested on 30 people it was not tuned on, at 70 to 160 counts a minute, through phone-quality sound:

| | Within 5 a minute | Counting loud peaks instead |
|---|---:|---:|
| Clean line | **96.9%** | 50.1% |
| Uneven counting, 5% of words missed | **93.0%** | 40.6% |
| Noisy room | **90.2%** | 38.7% |

The voices are real, but a computer placed them at each tempo. They are not recordings of people doing CPR. [Method, misses and how to rerun it](docs/accuracy.md).

## What it can't do

- It hears your **count**. It cannot tell how deep you press or where your hands are.
- It does not certify you or replace a class with a manikin.
- It is **not an emergency service**. Saying "this is real", or pressing `0`, ends the practice at once and tells you to call 911, before any model sees the words. While you are pressing it can only hear rhythm, so press `0` or hang up.
- Counting faster than about 140 can be heard as half the speed.
- Never practice on a person.
- **Not yet tested on a live Twilio call.** The tests use a stand-in that follows Twilio's documented messages.

## For judges

| Claim | Where to check |
|---|---|
| One call moves between two kinds of listening | [`src/worker/index.ts`](src/worker/index.ts) (`/twilio/next`), [`src/worker/call.ts`](src/worker/call.ts), [`test/call.test.ts`](test/call.test.ts) |
| Rhythm is measured from voice | [`src/shared/meter.ts`](src/shared/meter.ts), [`docs/accuracy.md`](docs/accuracy.md) |
| The page and the phone run the same coach | [`src/shared/press.ts`](src/shared/press.ts), used by `call.ts` and [`web/src/practice.ts`](web/src/practice.ts) |
| Real emergencies never reach the model | [`src/worker/safety.ts`](src/worker/safety.ts), [`test/coach.test.ts`](test/coach.test.ts) |
| It works without the model | "falls back to fixed lines when the model fails" in [`test/coach.test.ts`](test/coach.test.ts) |
| The microphone path works in a browser | [`e2e/site.test.ts`](e2e/site.test.ts), run on every pull request |

## Privacy

Audio is measured as it arrives and never saved. For each caller the line keeps a first name if you give one, and your past rates, under a scrambled version of your number. Your number is kept only if you ask for a refresher call. `9` deletes all of it except the dates of recent bookings, which stop the call-back feature being misused.

The working notes of a call, which include your number and what was said, are deleted within an hour or so of it ending. A linked screen's transcript is deleted after a day. While you talk, Twilio turns your speech into text and Anthropic's Claude reads that text.

## Run it

```sh
pnpm install
pnpm run dev     # http://localhost:8787, no keys needed for the practice page
pnpm test        # the phone line, against a stand-in for Twilio
pnpm e2e         # the site, in Chrome
```

To connect a phone number, follow [docs/setup.md](docs/setup.md).

Built with TypeScript, Cloudflare Workers and Durable Objects, Twilio, Claude and GSAP. MIT licensed.

Counting voices: [AudioMNIST](https://github.com/soerenab/AudioMNIST) (MIT). Coach cues: Deepgram Aura 2 on Workers AI. The cushion photo is AI-generated.
