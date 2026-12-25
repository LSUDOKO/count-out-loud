/**
 * Decides, before any model sees the words, whether a practice call has become
 * a real emergency.
 *
 * A drill is full of phrases like "he's not breathing", so symptoms alone only
 * earn a "maybe": the coach asks at once. A caller who says it is real, or asks
 * for help, is believed.
 */
const SAYS_REAL = [
  /\b(this|it|that)('s| is)( actually| really| very)? (real|happening|not a (drill|practice|test)|an emergency)\b/,
  /\b(this|it|that) (isn't|is not|ain't) (a (drill|practice|test)|pretend)\b/,
  /\bnot (a )?(drill|joke|pretend)\b/,
  /\b(real|actual|genuine) emergency\b/,
  /\bfor real\b/,
  /\b(just|actually) (collapsed|stopped breathing|passed out)\b/,
  /\b(need|want) (an ambulance|help now|help right now|real help|the paramedics)\b/,
  /\bneed to call (an ambulance|911)\b/,
  /^\W*(please |can you |could you |someone |somebody |quick |help )*(call|get|send) (me |us )?(an ambulance|911|the paramedics)\b/,
  /\b(collapsed|not breathing|stopped breathing|passed out|won't wake up)\b.*\b(right now|help me|call 911|ambulance)\b/,
];
const SYMPTOM = /\b(collapsed|not breathing|isn't breathing|stopped breathing|passed out|won't wake up|not waking up|no pulse|unconscious|unresponsive)\b/;

/** Someone imagining it, remembering it, or asking whether this is practice. */
const IMAGINED = /\b(what if|if|suppose|imagine|pretend|let's say|in case|whenever)\b/;
const PAST = /\b(ago|last (night|week|month|year|summer|winter|spring|fall)|years? back|when i was|used to)\b/;
const ASKS_IF_REAL = /^\W*(so |okay |wait |and )*(is|was|would|does|how|when) (this|it|that|would|do|does|i)\b(?!.*\b(just|actually) (collapsed|stopped breathing|passed out)\b)/;

export function soundsReal(text: string): "yes" | "maybe" | "no" {
  const t = text.toLowerCase().replaceAll("’", "'");
  let answer: "maybe" | "no" = "no";
  // Judge each sentence alone, so "Is this real? He just collapsed." still counts.
  for (const s of t.split(/[.?!]+/)) {
    if (IMAGINED.test(s) || PAST.test(s)) continue;
    if (!ASKS_IF_REAL.test(s) && SAYS_REAL.some((r) => r.test(s))) return "yes";
    if (SYMPTOM.test(s)) answer = "maybe";
  }
  return answer;
}

export const REAL_LINE =
  "Stop the practice. Hang up now and call 911, or your local emergency number. If someone has collapsed and isn't breathing normally, put your phone on speaker and push hard and fast in the center of their chest until help comes. Hang up and call now.";

export const ASK_LINE = "If that is happening right now, hang up and call 911. If this is practice, say ready.";
