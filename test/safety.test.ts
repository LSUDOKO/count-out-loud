import { expect, it } from "vitest";
import { soundsReal } from "../src/worker/safety.ts";

it.each([
  "This is real.",
  "This is real, what should I do?",
  "This is an emergency",
  "Wait, this isn't a drill!",
  "It's not a drill, my dad collapsed",
  "no this is a real emergency",
  "He just collapsed.",
  "He just collapsed, should I call 911?",
  "I need an ambulance",
  "Please call 911",
  "it's really happening",
  "Is this real? She just stopped breathing.",
  "is this real he just collapsed",
  "She's not breathing, help me",
  "He just collapsed a minute ago",
  "He collapsed two minutes ago",
  "This is real, I don't know if he's breathing",
  "This isn't pretend",
  "How do I do this, it's not a drill",
  "This is real, he had a heart attack last year and now he's on the floor",
])("believes %j", (s) => expect(soundsReal(s)).toBe("yes"));

it.each(["My dad collapsed", "She stopped breathing", "He's not breathing, what do I do first?", "She won't wake up", "He collapsed an hour ago", "I don't know if this is real", "Let's pretend this is real"])("asks about %j", (s) =>
  expect(soundsReal(s)).toBe("maybe"),
);

it.each([
  "This is a drill, right?",
  "Is this real or practice?",
  "What if someone just collapsed in front of me?",
  "What do I do if he's not breathing?",
  "When would I call 911?",
  "Would this be a real emergency?",
  "My husband had a heart attack last year.",
  "My dad collapsed two years ago and I didn't know what to do.",
  "I'm ready.",
  "It's real soft, is that okay?",
  "Let's pretend he just collapsed",
  "He collapsed a few days ago",
  // The coach's own words, picked up by a phone on speaker.
  "call 911, or your local emergency number",
  "If this is ever a real emergency, hang up and call 911",
  "If that is happening right now, hang up and call 911. If this is practice, say ready.",
  "It's a pillow, is that firm enough?",
])("carries on after %j", (s) => expect(soundsReal(s)).toBe("no"));
