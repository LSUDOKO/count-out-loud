import type { Summary } from "./drill.ts";

/** What a paired screen receives while a call is running. */
export type LiveEvent =
  | { type: "phase"; phase: "talk" | "press" | "done" }
  /** Twice a second while pressing. `levels` is loudness every 50 ms, 0 to 1. */
  | { type: "beat"; atMs: number; rate: number | null; levels: number[] }
  | { type: "line"; who: "coach" | "caller"; text: string }
  | { type: "result"; summary: Summary };
