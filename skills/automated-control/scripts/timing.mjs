// Clip timing shared by the drivers: a clock that flows schedule actions on, and narration cues from narrate.py's timeline.json.
import { readFileSync } from "node:fs";

const FADE_HALF = 0.2; // half of compose.py's default title crossfade

export const now = () => Date.now() / 1000;
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
export const round = (n) => Math.round(n * 1000) / 1000;

// timeline.json is in narration seconds and flows work in clip seconds; clipStart maps one to the other.
export function loadTimeline(path, clipStartArg) {
  const timeline = path ? JSON.parse(readFileSync(path, "utf8")) : undefined;
  const segments = timeline?.segments ?? [];
  const indexOf = (id) => {
    const index = segments.findIndex((segment) => segment.id === id);

    if (index < 0) throw new Error(`No narration segment "${id}"`);

    return index;
  };
  // A segment's cue is the midpoint of the pause before it, so the screen changes as the line begins.
  const boundary = (id) => {
    const i = indexOf(id);

    return i === 0 ? segments[0].start : (segments[i - 1].end + segments[i].start) / 2;
  };

  // A leading "title" segment plays over the title card, so the clip starts just before the next segment.
  let clipStart = 0;

  if (clipStartArg !== undefined) clipStart = Number(clipStartArg);
  else if (segments[0]?.id === "title" && segments.length > 1) clipStart = boundary(segments[1].id) - FADE_HALF;

  const normalise = (text) => text.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
  const cue = (id, word) => {
    if (!timeline) throw new Error("cue() needs --timeline");
    if (word === undefined) return boundary(id) - clipStart;

    const match = segments[indexOf(id)].words.find((w) => normalise(w.text) === normalise(word));

    if (!match) throw new Error(`No word "${word}" in narration segment "${id}"`);

    return match.start - clipStart;
  };

  return { timeline, clipStart, cue, end: timeline ? timeline.duration - clipStart : 0 };
}

// Clip time starts startDelay seconds after the clock is created. Actions scheduled with at() land on it; late ones are reported.
export function createClock(startDelay = 0.3) {
  const T0 = now() + startDelay;
  const clipTime = () => now() - T0;
  const late = [];
  const marks = [];
  const keys = [];
  const at = async (t) => {
    if (t === undefined) return;

    const wait = T0 + t - now();

    if (wait > 0) await sleep(wait * 1000);
    else if (wait < -0.1) late.push({ t: round(t), late: round(-wait) });
  };
  const section = (id, t) => {
    marks.push({ id, t: round(Math.max(0, t ?? clipTime())) });
  };
  const key = (label) => {
    keys.push({ label, t: round(clipTime()) });
  };

  return { T0, clipTime, at, section, key, late, marks, keys };
}
