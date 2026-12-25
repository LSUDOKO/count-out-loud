/** Every line the coach can say while someone is pressing. Rendered ahead of time. */

const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split(" ");

/** 84 is "eighty-four", 108 is "one oh eight". */
export function spoken(n: number): string {
  if (n >= 100) {
    const rest = n % 100;
    if (rest === 0) return "one hundred";
    return `one ${rest < 10 ? `oh ${ONES[rest]}` : spoken(rest)}`;
  }
  if (n < 20) return ONES[n]!;
  return TENS[Math.floor(n / 10)]! + (n % 10 ? `-${ONES[n % 10]}` : "");
}

export const MIN_SPOKEN = 55;
export const MAX_SPOKEN = 185;

export const LINES: Record<string, string> = {
  go: "Hands on the cushion, arms straight. Push hard and fast, and count out loud. One, two, three, four, over and over. Start now.",
  louder: "I can't hear your count. Louder, and closer to the phone.",
  halfway: "Halfway. Keep pushing.",
  lead: "Press with me.",
  leadEnd: "Now you. Out loud.",
  time: "And stop. Rest your arms.",
  stopped: "Okay. Stopping there.",
  unheard: "I can't hear a steady count, so let's stop and sort that out.",
  real: "Stop the practice. Hang up now and call 911, or your local emergency number.",
};
for (let n = MIN_SPOKEN; n <= MAX_SPOKEN; n++) {
  LINES[`n${n}`] =
    n < 100 ? `You're at ${spoken(n)}. Faster.` : n <= 120 ? `${spoken(n)}. That's it. Keep that.` : `You're at ${spoken(n)}. Slower.`;
}
