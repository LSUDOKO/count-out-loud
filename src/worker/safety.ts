/**
 * Decides, before any model sees the words, whether a practice call has become
 * a real emergency. A drill is full of phrases like "he's not breathing", so
 * this listens for the caller saying that it is real, not for symptoms.
 */
const REAL = [
  /\b(this|it|that)('s| is| isn't| is not| ain't)( actually| really| very)? (real|happening|not a (drill|practice|test)|a (drill|practice|test))\b/,
  /\bnot (a )?(drill|practice|test|joke|pretend)\b/,
  /\b(real|actual|genuine) emergency\b/,
  /\bfor real\b/,
  /\bneed (an ambulance|help now|real help|the paramedics)\b/,
  /\b(call|get|send) (me )?(an ambulance|911|the paramedics)\b/,
  /\b(just|really|actually) (collapsed|stopped breathing|passed out)\b/,
  /\bnot breathing\b.*\b(right now|help)\b/,
];

/** "This is a drill" and questions about realness are not emergencies. */
const FINE = [
  /\b(this|it|that)('s| is)( just| only)? a (drill|practice|test)\b/,
  /\bis (this|it|that) (a )?real\b/,
  /\bnot (a )?real\b/,
  /\bisn't real\b/,
  /\b(if|when|what if|suppose|would|should)\b/,
];

export function soundsReal(text: string): boolean {
  const t = text.toLowerCase().replaceAll("’", "'");
  // Judge each sentence alone, so "Is this real? He just collapsed." still counts.
  return t.split(/[.?!]+/).some((s) => REAL.some((r) => r.test(s)) && !FINE.some((r) => r.test(s)));
}

export const REAL_LINE =
  "Stop the practice. Hang up now and call 911, or your local emergency number. If someone has collapsed and isn't breathing normally, put your phone on speaker and push hard and fast in the centre of their chest until help comes. Hang up and call now.";
