# Web

`drive-web.mjs` runs a flow module you write against Chromium through Playwright. Without `--record` it's a scripted browser for screenshots. With `--record` it captures a CDP screencast and draws a cursor, paced to clip time or narration cues.

## Explore first

Open the target and learn its states before scripting: which roles and names the controls have, what each action changes, and how long it takes. Prefer `getByRole`, `getByLabel` and `getByText` locators over CSS selectors. Drive only local servers or sites the user named.

## Flow module

A flow is an ES module whose default export receives the helpers:

```js
// flow.mjs
export default async ({ page, click, press, shot, section }) => {
  section("search", 0);
  await click(page.getByRole("searchbox", { name: "Search" }), { at: 0.8 });
  await page.keyboard.type("invoice", { delay: 45 });
  await page.getByRole("listitem").first().waitFor();
  await shot("results");
  section("open", 3.5);
  await press("Enter", { at: 3.5, label: "enter" });
};
```

| Helper | Does |
|---|---|
| `page`, `context`, `browser` | Playwright objects, for anything the helpers don't cover |
| `click(target, { at, lead, fx, fy, dx, dy })` | Glides the cursor to a locator, or `{ x, y }` in viewport pixels, and clicks. With `at`, the click lands at that clip second after a `lead`-second glide (default 0.5) |
| `hover(target, { at, lead })` | Glides without clicking |
| `type(target, text, { at, delay })` | Clicks the target, then types |
| `press(key, { at, label })` | Presses a Playwright key such as `Meta+k`. `label` names the keycap to show, a key in the cards spec |
| `section(id, t)` | Marks where a section starts, at clip time `t` or now. Compose fades in that section's banner |
| `shot(name, { fullPage })` | Saves `OUT/shots/<name>.png` |
| `at(t)`, `hold(seconds)`, `sleep(ms)` | Waits until clip time `t`, or for a duration |
| `cue(segment, word)` | Clip time where a narration segment starts, or where a word in it starts. See [narration.md](narration.md) |
| `clipTime()` | Current clip time in seconds |

Clip time starts 0.3 s after the first screencast frame, or after page load when not recording. An action scheduled for a time that has passed runs at once. One that runs more than 0.1 s late is listed in `recording.json` under `late`.

## Screenshots

```bash
node "$S/drive-web.mjs" --flow shots.mjs --url http://localhost:3000/ --scale 2 --out "$RUN_DIR/shots"
```

- Use `--scale 2` for crisp pull request images, `--scheme dark` for dark mode, and `--viewport 1440x900` for other sizes.
- Wait for the state before each `shot`, for example `await page.getByRole("dialog").waitFor()`. Call `page.emulateMedia({ reducedMotion: "reduce" })` when animations get in the way.
- For before and after pairs, run the same flow against both builds with the same viewport, scale and scheme.

## Recordings

```bash
node "$S/drive-web.mjs" --flow walk.mjs --url http://localhost:3000/ --record --out "$RUN_DIR/take-1"
```

- Keep `--scale 1` and the default 1600×900 viewport, which fills the default frame's window. The screencast is at viewport size.
- `--record` writes `frames/` and `recording.json`, which holds frame timings, section marks, keys and late actions, for `compose.py`.
- The drawn cursor and its click ripple use `--accent`. Hide them with `--no-cursor`.
- After the flow, the run holds for `--tail` seconds (default 0.8), and until the narration ends when `--timeline` is set.
- Pace for a viewer with no context. Hold 2–3 s after each state change, schedule actions with `at` or `cue`, and wait on locators so the next step starts from a real state.
- If a take goes wrong, fix the flow and record a new take in a new folder. Never patch frames.

## Signed-in apps

Never type a password. Ask the user to sign in themselves in a headed window, and save the session:

```js
// save-state.mjs: the user signs in by hand; this waits for the signed-in page, then saves cookies and storage.
export default async ({ page, context, out }) => {
  await page.waitForURL("**/dashboard", { timeout: 300_000 });
  await context.storageState({ path: `${out}/state.json` });
};
```

```bash
node "$S/drive-web.mjs" --flow save-state.mjs --url https://app.example.test/login --headed --out "$RUN_DIR/login"
node "$S/drive-web.mjs" --flow walk.mjs --url https://app.example.test/ --storage "$RUN_DIR/login/state.json" --record --out "$RUN_DIR/take-1"
```

The state file holds live session cookies. Keep it in `RUN_DIR`, never commit or share it, and delete it when the run ends.

## Electron and running browsers

Start the app with `--remote-debugging-port=9222`, then pass `--cdp http://localhost:9222` instead of `--url`. The driver attaches to the first open page. Viewport, scale and scheme flags don't apply, recordings use the window's content size, and closing at the end only disconnects. Use [desktop.md](desktop.md) instead when the user wants native input or the app has no debugging port.
