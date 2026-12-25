import { expect, it } from "vitest";
import { soundsReal } from "../src/worker/safety.ts";

it.each([
  "This is real.",
  "Wait, this isn't a drill!",
  "It's not a drill, my dad collapsed",
  "no this is a real emergency",
  "He just collapsed.",
  "I need an ambulance",
  "Please call 911",
  "it's really happening",
  "Is this real? She just stopped breathing.",
])("treats %j as real", (s) => expect(soundsReal(s)).toBe(true));

it.each([
  "Okay so he's not breathing, what do I do first?",
  "This is a drill, right?",
  "Is this real or practice?",
  "What if someone just collapsed in front of me?",
  "When would I call 911?",
  "My husband had a heart attack last year.",
  "I'm ready.",
  "It's a pillow, is that firm enough?",
])("treats %j as practice", (s) => expect(soundsReal(s)).toBe(false));
