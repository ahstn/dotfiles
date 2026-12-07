#!/usr/bin/env node
// Drives a web app with Playwright: runs a flow module, saves screenshots and, with --record, a screencast paced to clip or narration time.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { loadPlaywright } from "./playwright.mjs";
import { createClock, loadTimeline, now, round, sleep } from "./timing.mjs";

const usage = `Usage: node drive-web.mjs --flow FLOW.mjs --out DIR [--url URL | --cdp URL] [--viewport 1600x900] [--scale 1]
  [--scheme light|dark] [--record] [--no-cursor] [--accent #3b82f6] [--timeline timeline.json] [--clip-start SECONDS]
  [--tail 0.8] [--storage state.json] [--headed]`;

const { values: args } = parseArgs({
  options: {
    flow: { type: "string" },
    out: { type: "string" },
    url: { type: "string" },
    cdp: { type: "string" },
    viewport: { type: "string", default: "1600x900" },
    scale: { type: "string", default: "1" },
    scheme: { type: "string", default: "light" },
    record: { type: "boolean", default: false },
    "no-cursor": { type: "boolean", default: false },
    accent: { type: "string", default: "#3b82f6" },
    timeline: { type: "string" },
    "clip-start": { type: "string" },
    tail: { type: "string", default: "0.8" },
    storage: { type: "string" },
    headed: { type: "boolean", default: false },
  },
});

if (!args.flow || !args.out) {
  console.error(usage);
  process.exit(2);
}

const out = resolve(args.out);
const { cue, clipStart, end: narrationEnd } = loadTimeline(args.timeline, args["clip-start"]);

mkdirSync(out, { recursive: true });

// Screencasts have no pointer, so recordings draw one in the page with a click ripple.
const cursorScript = (accent) => {
  const install = () => {
    if (document.getElementById("__automated-control-cursor")) return;

    const cursor = document.createElement("div");

    cursor.id = "__automated-control-cursor";
    cursor.innerHTML =
      '<svg width="26" height="26" viewBox="0 0 26 26"><path d="M5 3v18.5l4.6-4.4 3.3 7.4 3.3-1.5-3.2-7.2H19z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    Object.assign(cursor.style, {
      position: "fixed",
      left: "0",
      top: "0",
      zIndex: "2147483647",
      pointerEvents: "none",
      transform: "translate(-200px,-200px)",
      filter: "drop-shadow(0 1px 2px rgb(0 0 0 / 35%))",
    });
    document.documentElement.appendChild(cursor);
    document.addEventListener("mousemove", (e) => {
      cursor.style.transform = `translate(${e.clientX - 5}px, ${e.clientY - 3}px)`;
    }, true);
    document.addEventListener("mousedown", (e) => {
      const ring = document.createElement("div");

      Object.assign(ring.style, {
        position: "fixed",
        left: `${e.clientX - 14}px`,
        top: `${e.clientY - 14}px`,
        width: "28px",
        height: "28px",
        borderRadius: "50%",
        border: `2px solid ${accent}`,
        zIndex: "2147483646",
        pointerEvents: "none",
      });
      document.documentElement.appendChild(ring);
      ring.animate([{ transform: "scale(0.4)", opacity: 1 }, { transform: "scale(1.5)", opacity: 0 }], { duration: 420, easing: "ease-out" })
        .finished.then(() => ring.remove());
    }, true);
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", install);
  else install();
};

const { chromium } = await loadPlaywright();
const [width, height] = args.viewport.split("x").map(Number);
const scale = Number(args.scale);
const showCursor = args.record && !args["no-cursor"];
let browser;
let context;
let page;

if (args.cdp) {
  browser = await chromium.connectOverCDP(args.cdp);
  context = browser.contexts()[0] ?? (await browser.newContext());
  page = context.pages()[0] ?? (await context.newPage());
} else {
  browser = await chromium.launch({ headless: !args.headed });
  context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: scale,
    colorScheme: args.scheme,
    storageState: args.storage,
  });
  page = await context.newPage();
}

if (showCursor) await context.addInitScript(cursorScript, args.accent);
if (args.url) await page.goto(args.url, { waitUntil: "load" });

await page.evaluate(() => document.fonts.ready);

if (showCursor) await page.evaluate(cursorScript, args.accent);

await sleep(500);

let mouse = { x: Math.round((page.viewportSize()?.width ?? width) * 0.7), y: Math.round((page.viewportSize()?.height ?? height) * 0.55) };

await page.mouse.move(mouse.x, mouse.y);

const frames = [];
let cdp;

if (args.record) {
  rmSync(join(out, "frames"), { recursive: true, force: true });
  mkdirSync(join(out, "frames"), { recursive: true });
  cdp = await context.newCDPSession(page);
  cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    const file = `frames/f${String(frames.length).padStart(5, "0")}.jpg`;

    writeFileSync(join(out, file), Buffer.from(data, "base64"));
    frames.push({ file, ts: metadata.timestamp ?? now() });
    cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 95, everyNthFrame: 1 });

  while (frames.length === 0) await sleep(20);
}

const clock = createClock();
const { at, clipTime, section } = clock;

const ease = (p) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2);
const moveTo = async ({ x, y }, ms) => {
  const from = { ...mouse };
  const steps = ms > 0 ? Math.max(6, Math.round(ms / 16)) : 1;
  const started = Date.now();

  for (let i = 1; i <= steps; i++) {
    const e = ease(i / steps);

    await page.mouse.move(from.x + (x - from.x) * e, from.y + (y - from.y) * e);

    const due = started + (ms * i) / steps - Date.now();

    if (due > 0) await sleep(due);
  }

  mouse = { x, y };
};
const pointOf = async (target, { fx = 0.5, fy = 0.5, dx = 0, dy = 0 } = {}) => {
  if (typeof target.boundingBox !== "function") return { x: target.x + dx, y: target.y + dy };

  await target.waitFor({ state: "visible", timeout: 10_000 });

  const box = await target.boundingBox();

  return { x: box.x + box.width * fx + dx, y: box.y + box.height * fy + dy };
};
const glide = async (target, place, lead) => {
  await moveTo(await pointOf(target, place), args.record ? Math.max(0, lead - 0.06) * 1000 : 0);
};

const click = async (target, { at: t, lead = 0.5, ...place } = {}) => {
  if (t !== undefined) await at(t - lead);

  await glide(target, place, lead);
  await at(t);
  await page.mouse.down();
  await sleep(60);
  await page.mouse.up();
};
const hover = async (target, { at: t, lead = 0.45, ...place } = {}) => {
  if (t !== undefined) await at(t - lead);

  await glide(target, place, lead);
};
const type = async (target, text, { at: t, delay = 45, ...place } = {}) => {
  await click(target, { at: t, ...place });
  await page.keyboard.type(text, { delay });
};
const press = async (key, { at: t, label } = {}) => {
  await at(t);

  if (label) clock.key(label);

  await page.keyboard.press(key);
};
const shot = async (name, { fullPage = false } = {}) => {
  mkdirSync(join(out, "shots"), { recursive: true });

  const file = join(out, "shots", `${name}.png`);

  await page.screenshot({ path: file, fullPage });
  console.log(file);

  return file;
};
const hold = (seconds) => sleep(seconds * 1000);

const flow = (await import(pathToFileURL(resolve(args.flow)).href)).default;
let complete = false;

try {
  await flow({ page, context, browser, out, at, click, hover, type, press, shot, section, hold, cue, clipTime, sleep });

  if (args.record) await at(Math.max(clipTime() + Number(args.tail), narrationEnd + Number(args.tail)));

  complete = true;
} finally {
  const duration = round(clipTime());

  if (cdp) await cdp.send("Page.stopScreencast").catch(() => {});

  await sleep(200);

  if (args.record) {
    const viewport = page.viewportSize() ?? { width, height };

    writeFileSync(join(out, "recording.json"), JSON.stringify({
      complete,
      source: "web",
      viewport: { ...viewport, scale },
      clipStart: round(clipStart),
      duration,
      T0: clock.T0,
      marks: clock.marks,
      keys: clock.keys,
      late: clock.late,
      frames,
    }, null, 1));
    console.log(`recording ${complete ? "complete" : "INCOMPLETE"}: ${frames.length} frames, ${duration}s -> ${join(out, "recording.json")}`);

    if (clock.late.length) console.log(`late actions: ${JSON.stringify(clock.late)}`);
  }

  await browser.close();
}
