#!/usr/bin/env node
// Drives a desktop app through Cua Driver: runs a flow module, saves window screenshots and, with --record, a window-only
// recording made by polling the window's screenshots, paced to clip or narration time.
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createClock, loadTimeline, now, round, sleep } from "./timing.mjs";

const usage = `Usage: node drive-desktop.mjs --flow FLOW.mjs --out DIR (--app NAME | --pid PID | --window-id ID) [--record]
  [--timeline timeline.json] [--clip-start SECONDS] [--tail 0.8]`;

const { values: args } = parseArgs({
  options: {
    flow: { type: "string" },
    out: { type: "string" },
    app: { type: "string" },
    pid: { type: "string" },
    "window-id": { type: "string" },
    record: { type: "boolean", default: false },
    timeline: { type: "string" },
    "clip-start": { type: "string" },
    tail: { type: "string", default: "0.8" },
  },
});

if (!args.flow || !args.out || !(args.app || args.pid || args["window-id"])) {
  console.error(usage);
  process.exit(2);
}

const out = resolve(args.out);
// Cua sessions belong to the connection that made them, so each run takes a fresh name.
const session = `automated-control-${process.pid}`;
const { cue, clipStart, end: narrationEnd } = loadTimeline(args.timeline, args["clip-start"]);

mkdirSync(out, { recursive: true });

// A JSON-RPC client for `cua-driver mcp` over stdio. Tools that take a session get `sessionName`, when one is given.
const connect = async (sessionName) => {
  const child = spawn("cua-driver", ["mcp"], { stdio: ["pipe", "pipe", "inherit"] });
  const pending = new Map();
  let nextId = 0;

  createInterface({ input: child.stdout }).on("line", (line) => {
    let message;

    try {
      message = JSON.parse(line);
    } catch {
      return;
    }

    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  child.on("exit", (code) => {
    for (const settle of pending.values()) settle({ error: { message: `cua-driver mcp exited (${code})` } });
    pending.clear();
  });

  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const rpc = (method, params) =>
    new Promise((settle) => {
      const id = ++nextId;

      pending.set(id, settle);
      send({ id, method, params });
    });

  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "automated-control", version: "1" } });
  send({ method: "notifications/initialized" });

  const { result: listed } = await rpc("tools/list", {});
  const takesSession = new Set((listed?.tools ?? []).filter((tool) => tool.inputSchema?.properties?.session).map((tool) => tool.name));
  const call = async (tool, input = {}) => {
    const payload = sessionName && takesSession.has(tool) ? { session: sessionName, ...input } : input;
    const { result, error } = await rpc("tools/call", { name: tool, arguments: payload });
    const text = (result?.content ?? []).filter((part) => part.type === "text").map((part) => part.text).join("\n");

    if (error || result?.isError) throw new Error(`${tool}: ${error?.message ?? text}`);

    return result.structuredContent ?? { text };
  };

  return { call, close: () => child.kill() };
};

const driver = await connect(session);
const { call } = driver;

await call("start_session", { session });

const { windows } = await call("list_windows", args.pid ? { pid: Number(args.pid) } : {});
const window = windows
  .filter((w) => (args["window-id"] ? w.window_id === Number(args["window-id"]) : w.is_on_screen && w.on_current_space))
  .filter((w) => !args.app || w.app_name.toLowerCase() === args.app.toLowerCase())
  .sort((a, b) => (b.z_index ?? -1) - (a.z_index ?? -1))[0];

if (!window) throw new Error(`No on-screen window for ${args.app ?? args.pid ?? args["window-id"]}; launch the app first`);

const target = { pid: window.pid, window_id: window.window_id };

console.log(`target: ${window.app_name} "${window.title}" pid ${window.pid} window ${window.window_id}`);

const snapshot = (query) => call("get_window_state", { ...target, include_screenshot: false, timeout_ms: 3000, ...(query ? { query } : {}) });
// Finds an element by exact label (or a predicate), preferring window content over menu items. A busy app can return a
// partial tree right after an action, so this re-reads the tree until the element appears, like Playwright's auto-wait.
const find = async (match, { timeout = 5000 } = {}) => {
  const wanted = typeof match === "string" ? match.toLowerCase() : undefined;
  const test = wanted ? (e) => [e.label, e.title, e.value].some((v) => typeof v === "string" && v.toLowerCase() === wanted) : match;
  const deadline = Date.now() + timeout;

  for (;;) {
    const { elements = [] } = await snapshot(wanted && match);
    const matches = elements.filter(test);
    const element = matches.find((e) => !e.role?.startsWith("AXMenu")) ?? matches[0];

    if (element) return element;
    if (Date.now() > deadline) throw new Error(`No element matches ${wanted ?? match}`);

    await sleep(250);
  }
};
const resolveTarget = (what) => (typeof what === "string" || typeof what === "function" ? find(what) : what);
const addressOf = (element) => (element.element_token ? { element_token: element.element_token } : { x: element.x, y: element.y });

// Recording polls window-only screenshots on a second connection, so captures continue while an action is in flight.
// Nothing else on the display is captured, and the window can stay where it is.
const frames = [];
let capturing = false;
let capture;

if (args.record) {
  const camera = await connect();

  rmSync(join(out, "frames"), { recursive: true, force: true });
  mkdirSync(join(out, "frames"), { recursive: true });
  capturing = true;
  capture = (async () => {
    try {
      while (capturing) {
        const file = `frames/f${String(frames.length).padStart(5, "0")}.png`;
        const started = now();

        await camera.call("get_window_state", { ...target, include_accessibility_tree: false, screenshot_out_file: join(out, file), max_image_dimension: 0 });
        frames.push({ file, ts: (started + now()) / 2 });
      }
    } finally {
      capturing = false;
      camera.close();
    }
  })();

  while (frames.length === 0 && capturing) await sleep(20);

  if (frames.length === 0) await capture;
}

const clock = createClock();
const { at, clipTime, section } = clock;

const click = async (what, { at: t, ...extra } = {}) => {
  const element = await resolveTarget(what);

  await at(t);

  return call("click", { ...target, ...addressOf(element), ...extra });
};
const type = async (text, { at: t, into, ...extra } = {}) => {
  const element = into === undefined ? undefined : await resolveTarget(into);

  await at(t);

  return call("type_text", { ...target, text, ...(element ? addressOf(element) : {}), ...extra });
};
const press = async (keys, { at: t, label, ...extra } = {}) => {
  const parts = keys.split("+");

  await at(t);

  if (label) clock.key(label);

  return parts.length > 1 ? call("hotkey", { ...target, keys: parts, ...extra }) : call("press_key", { ...target, key: parts[0], ...extra });
};
const shot = async (name) => {
  mkdirSync(join(out, "shots"), { recursive: true });

  const file = join(out, "shots", `${name}.png`);

  await call("get_window_state", { ...target, include_accessibility_tree: false, screenshot_out_file: file, max_image_dimension: 0 });
  console.log(file);

  return file;
};
const hold = (seconds) => sleep(seconds * 1000);

const flow = (await import(pathToFileURL(resolve(args.flow)).href)).default;
let complete = false;

try {
  await flow({ call, target, window, snapshot, find, click, type, press, shot, section, at, hold, cue, clipTime, sleep, out });

  if (args.record) await at(Math.max(clipTime() + Number(args.tail), narrationEnd + Number(args.tail)));

  complete = true;
} finally {
  const duration = round(clipTime());

  if (capture) {
    capturing = false;
    await capture.catch((error) => console.warn(`capture stopped early: ${error.message}`));

    writeFileSync(join(out, "recording.json"), JSON.stringify({
      complete,
      source: "desktop",
      window: { app: window.app_name, title: window.title, bounds: window.bounds },
      clipStart: round(clipStart),
      duration,
      T0: clock.T0,
      marks: clock.marks,
      keys: clock.keys,
      late: clock.late,
      frames,
    }, null, 1));
    console.log(`recording ${complete ? "complete" : "INCOMPLETE"}: ${frames.length} frames (${round(frames.length / Math.max(duration, 0.1))} fps), ${duration}s -> ${join(out, "recording.json")}`);

    if (clock.late.length) console.log(`late actions: ${JSON.stringify(clock.late)}`);
  }

  await call("end_session", { session }).catch(() => {});
  driver.close();
}
