/**
 * Decides, before any model sees the words, whether a practice call has become
 * a real emergency.
 *
 * A drill is full of phrases like "he's not breathing", so symptoms alone only
 * earn a "maybe": the coach asks at once. A caller who says it is real, or asks
 * for help, is believed. When in doubt this leans towards asking, because one
 * needless question costs far less than one missed emergency.
 */

/** The caller says so. Only a question about whether it is practice takes this back. */
const SAYS_REAL = [
  /\b(this|it|that)('s| is)( actually| really| very)? (real(?!ly)(?! (soft|firm|hard|good|nice|fun|thick|thin|easy|big|small|tough|tiring|quick))|happening|not a (drill|practice|test)|(a real |an actual |a genuine |an )emergency)\b/,
  /\b(this|it|that)('s| is) really happening\b/,
  /\b(this|it|that) (isn't|is not|ain't) (a (drill|practice|test|joke)|pretend)\b/,
  /\bnot (a )?(drill|joke|pretend)\b/,
];
/** Something happened just now, or help is needed. Someone may still be imagining it. */
const NEEDS_HELP = [
  /\b(real|actual|genuine) emergency\b/,
  /\bfor real\b/,
  /\b(just|actually) (collapsed|stopped breathing|passed out)\b/,
  /\b(collapsed|stopped breathing|passed out)\b.*\b(seconds?|minutes?|moment) ago\b/,
  /\b(need|want) (an ambulance|help now|help right now|real help|the paramedics)\b/,
  /\bneed to call (an ambulance|911)\b/,
  /^\W*(please |can you |could you |someone |somebody |quick |help )*(call|get|send) (me |us )?(an ambulance|911|the paramedics)\b/,
  /\b(collapsed|not breathing|stopped breathing|passed out|won't wake up)\b.*\b(right now|help me|call 911|ambulance)\b/,
];
const SYMPTOM = /\b(collapsed|not breathing|isn't breathing|stopped breathing|passed out|won't wake up|not waking up|no pulse|unconscious|unresponsive)\b/;

const IMAGINED = /\b(what if|if|suppose|imagine|pretend|let's say|in case|whenever)\b/;
const PAST = /\b((days?|weeks?|months?|years?) (ago|back)|last (night|week|month|year|summer|winter|spring|fall)|when i was|used to)\b/;
const ASKS_IF_REAL = /^\W*(so |okay |wait |and )*(is|was|would|could|does) (this|it|that)\b/;
const ASKS = /^\W*(so |okay |wait |and )*(is|was|would|does|how|when) (this|it|that|would|do|does|i)\b(?!.*\b(just|actually) (collapsed|stopped breathing|passed out)\b)/;
/** "I don't know if this is real", "let's pretend this is real". */
const UNSURE = /\b(if|pretend|imagine|suppose|say|whether) (this|it|that)('s| is| isn't)\b/;
/** The coach's own words, picked up by a phone on speaker. */
const OUR_WORDS = /\bor your local emergency number\b|^\W*if that is happening right now\b/;

export function soundsReal(text: string): "yes" | "maybe" | "no" {
  const t = text.toLowerCase().replaceAll("’", "'");
  let answer: "maybe" | "no" = "no";
  // Judge each sentence alone, so "Is this real? He just collapsed." still counts.
  for (const s of t.split(/[.?!]+/)) {
    if (OUR_WORDS.test(s)) continue;
    if (!ASKS_IF_REAL.test(s) && SAYS_REAL.some((r) => r.test(s))) {
      if (!UNSURE.test(s)) return "yes";
      answer = "maybe";
    }
    if (IMAGINED.test(s) || PAST.test(s)) continue;
    if (!ASKS.test(s) && NEEDS_HELP.some((r) => r.test(s))) return "yes";
    if (SYMPTOM.test(s)) answer = "maybe";
  }
  return answer;
}

/** Reads the reply to ASK_LINE. Anything but a clear "this is practice" after a yes or a symptom is real. */
export function confirmsReal(reply: string): boolean {
  const t = reply.toLowerCase().replaceAll("’", "'");
  const heard = soundsReal(t);
  if (heard === "yes") return true;
  if (/\b(ready|practice|practicing|pretend|drill|training)\b/.test(t)) return false;
  return heard === "maybe" || /^\W*(yes|yeah|yep|yup|yah|right now|now|help|he is|she is|they are|it is)\b/.test(t);
}

export const REAL_LINE =
  "Stop the practice. Hang up now and call 911, or your local emergency number. If someone has collapsed and isn't breathing normally, put your phone on speaker and push hard and fast in the center of their chest until help comes. Hang up and call now.";

export const ASK_LINE = "If that is happening right now, hang up and call 911. If this is practice, say ready.";
