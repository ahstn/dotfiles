# Desktop

Cua Driver operates native apps. The [computer-use-cua-driver skill](../../computer-use-cua-driver/SKILL.md) owns input, safety and setup: read it first and follow its destructive-action boundary. This reference covers capture: window screenshots, scripted flows and recordings.

## Preflight

```bash
cua-driver status                  # a running daemon may serve other clients: never stop or restart it
cua-driver permissions status      # Accessibility and Screen Recording
ioreg -n Root -d1 | grep -q '"CGSSessionScreenIsLocked"=Yes' && echo "screen locked"
```

- A locked screen or missing permission blocks capture and input. Report the step `BLOCKED` and ask the user to unlock or to run `cua-driver permissions grant`. Never change security settings yourself.
- Note which apps were already running. At the end, quit only the apps you launched.

## Screenshots

`get_window_state` captures one window, even in the background, and nothing else on the display. Find the ids with `list_windows`, then:

```bash
cua-driver call get_window_state "$(jq -nc --argjson pid "$PID" --argjson wid "$WID" --arg out "$RUN_DIR/shots/start.png" \
  '{pid: $pid, window_id: $wid, include_accessibility_tree: false, screenshot_out_file: $out, max_image_dimension: 0}')"
```

Inside a flow, `shot(name)` does the same.

## Flows

Explore interactively first, with observe-act-observe through the Cua skill, to learn element labels and states. Then script the run. `drive-desktop.mjs` holds one MCP connection to `cua-driver mcp` for the whole flow, so steps run without agent pauses between them:

```bash
node "$S/drive-desktop.mjs" --flow flow.mjs --app Calculator --out "$RUN_DIR/desktop"
```

```js
// flow.mjs
export default async ({ click, press, shot }) => {
  await press("escape");
  for (const label of ["1", "2", "Multiply", "3", "Equals"]) await click(label);
  await shot("result");
};
```

| Helper | Does |
|---|---|
| `click(target, { at, ...args })` | Clicks an exact accessibility label, a predicate, an element from `find`, or `{ x, y }` in window-screenshot pixels. Other args, such as `delivery_mode`, pass through to Cua |
| `type(text, { at, into })` | Types into the focused field, or into `into` (a label, predicate or element) |
| `press(keys, { at, label })` | Sends `return` through `press_key` and `cmd+k` through `hotkey`. `label` names the keycap to show |
| `find(match, { timeout })` | Matches a label, title or value exactly, ignoring case, with window content before menu items. It re-reads the tree until a match appears (5 s default), because a busy app can return a partial tree |
| `snapshot(query)` | The window's `get_window_state` result without a screenshot |
| `shot(name)` | Saves `OUT/shots/<name>.png` of the window only |
| `call(tool, args)` | Any Cua tool. The run's session is added where the tool takes one |
| `target`, `window` | `{ pid, window_id }` and the window record from `list_windows` |
| `section`, `at`, `hold`, `cue`, `clipTime`, `sleep` | As in [web.md](web.md). `section(id)` without a time marks the current clip time |

- Select the window with `--app NAME` (the frontmost on-screen window of that app), `--pid` or `--window-id`. Launch the app first, for example with Cua's `launch_app`.
- Input reaches the window in the background through accessibility actions by default. Pass `delivery_mode: "foreground"` only when the user has agreed to visible control.
- Match labels exactly, or pass a predicate such as `(e) => e.role === "AXButton" && e.label?.startsWith("Save")`. Never substring-match: menu items often contain the same words and digits.
- Labels can change with state. Calculator's "All Clear" becomes "Clear" once a digit is entered, for example, so learn them while exploring, or use a key that works in every state.
- Each click takes 1–3 s to return, while reading the tree takes about 0.1 s. Chain steps one after another and add `hold(seconds)` where a viewer needs time to read, rather than scheduling tight `at` times.
- Each run gets its own Cua session, which ends with the run.

## Recordings

```bash
node "$S/drive-desktop.mjs" --flow flow.mjs --app Calculator --record --out "$RUN_DIR/take-1"
```

```js
// flow.mjs: clear with Escape, enter 12 × 3, then hold on the result.
export default async ({ click, press, section, hold }) => {
  section("clear");
  await hold(0.8);
  await press("escape", { label: "esc" });
  await hold(1.2);
  section("multiply");
  for (const label of ["1", "2", "Multiply", "3"]) await click(label);
  await hold(0.6);
  section("result");
  await click("Equals");
  await hold(2.5);
};
```

- `--record` polls screenshots of the target window alone, on a second Cua connection. Nothing else on the display is captured, and the window isn't raised or focused.
- It writes `frames/` and `recording.json`, which holds frame timings, section marks, keys and late actions, for `compose.py`. After the flow, the run holds for `--tail` seconds (default 0.8).
- A small window records at about 10 fps, and the run prints the rate it reached. That shows clicks and text changes well, but animations and scrolling look choppy. If they matter to a claim, say so in the report rather than switching to a display capture unasked.
- Keep the window's size fixed while recording, because every frame must be the same size.
- Narrate after recording: write segments that fit each section's length, then compose with `--at-marks`. See [narration.md](narration.md).
- Don't use Cua's `start_recording` for evidence. It records a whole display, which isn't always the one the window is on, along with notifications and other windows.

## Cleanup

Quit apps you launched, for example `osascript -e 'tell application id "com.apple.calculator" to quit'`. Leave apps the user had open, and the Cua daemon, running.
