# Composed video

A composed video can open with an optional title card that crossfades into the clip. The clip sits inside a window frame on a dark backdrop, a banner above the window names the current section, keycaps show labelled key presses, and narration plays underneath. There is never an outro card.

## Cards

Write a spec, then render it:

```json
{
  "theme": { "accent": "#3fb950" },
  "logo": "/abs/path/logo.svg",
  "title": { "eyebrow": "Pull request 123", "text": "Faster search", "subtitle": "Validation run", "chips": ["Chromium", "macOS"], "footer": "owner/repo" },
  "sections": [
    { "id": "search", "eyebrow": "Step 1", "title": "Search", "checks": ["Results stream in"] },
    { "id": "filters", "eyebrow": "Step 2", "title": "Filters", "checks": ["No reload"] }
  ],
  "keys": { "cmdk": ["⌘", "K"], "enter": ["↵"] }
}
```

```bash
node "$S/cards.mjs" cards.json "$RUN_DIR/cards"
```

| Field | Meaning |
|---|---|
| `theme` | `background`, `glow`, `foreground`, `muted`, `accent`, `chip`, `hairline`, `font` and `mono` override the dark default. `fontFile` and `monoFile` embed font files |
| `canvas`, `window` | The output size (1920×1080) and the window's place in it (`x` 160, `y` 130, `width` 1600, `height` 900, `radius` 14) |
| `logo` | Optional image shown in banners and on the title card |
| `title` | Optional title card: `text`, plus optional `eyebrow`, `subtitle`, `chips` and `footer` |
| `sections` | One banner per section. `id` matches the flow's `section(id)` marks, and `checks` become chips in the accent colour |
| `keys` | Keycap name mapped to the labels shown. The name matches `press(..., { label })` |

The default window is 16:9, matching a 1600×900 web recording. For other clips, set `window` to the clip's aspect and centre it. A 230×408 desktop window, for example, keeps the height of 900 and becomes `{ "x": 706, "y": 130, "width": 508, "height": 900 }`. Otherwise the clip is letterboxed with the backdrop colour.

## Compose

```bash
python3 -I "$S/compose.py" "$RUN_DIR/out/demo.mp4" --recording "$RUN_DIR/take-1/recording.json" \
  --cards "$RUN_DIR/cards" --narration "$RUN_DIR/narration" --title
```

- `--recording` takes `recording.json` from either driver. For any other clip, pass `--clip clip.mp4` with `--marks marks.json`, holding `{"marks": [{"id", "t"}], "keys": [{"label", "t"}]}`, and `--clip-start` when narration should line up.
- `--narration` places the narration the way the flow's `cue()` calls planned it. Add `--at-marks` for a take recorded before its narration, as desktop takes are: each segment then starts `--lead` after its section's mark. See [narration.md](narration.md).
- Without `--cards`, the output is the bare clip, with narration if given.
- The title card needs `--title`, a `title` in the spec, and a clip of 10 s or more. Shorter clips skip it with a note. The card shows for at least 2 s and covers the narration's `title` segment, then crossfades over 0.4 s.
- Banners fade in over 0.3 s at their section marks. A mark at 0 shows from the first frame.
- A keycap appears over 0.1 s and holds for up to `--key-hold` seconds (default 1). It always clears just before the next key.
- When narration runs past the end of the clip, the last frame holds until the narration ends plus `--tail`.
- Output is H.264 yuv420p BT.709 at 30 fps, with AAC narration normalised to −16 LUFS and faststart. It also writes `OUT.json`, holding the timeline and checkpoints for `verify.py`. Intermediates go in `OUT.work/`.
- The default is `--crf 20`. Raise it to 23–26 if the file is over 10 MB.

## Timeline

Clip time 0 plays at `offset`, which is 0 without a title card. Narration time `t` plays at `t − clipStart + offset`. With a title card, the narration starts `--lead` (0.3 s) into the video, or later if the card needs time to reach its 2 s minimum. The crossfade into the clip is centred on the pause after the title segment.

With `--at-marks`, a section's segment plays at `offset + mark + lead`. The title segment starts `--lead` into the video, and the card holds until 0.5 s after it ends, for at least 2 s, before the crossfade.

## ffmpeg notes for editing the scripts

- Stills enter as a single frame and repeat through the `loop` filter. Looped image demuxers (`-loop 1`) stalled ffmpeg 9's scheduler in graphs with many inputs.
- Give still inputs `-framerate 30`, because `xfade` needs matching frame rates.
- Tag colour on frames with `setparams`. ffmpeg 9 takes colour tags from frames and ignores `-color_primaries` and `-color_trc`.
- The concat demuxer only honours the last file's duration when that file is listed twice.
- Overlays run in RGB (`overlay=format=gbrp`) and convert to BT.709 once at the end, so banner colours match the clip.
- Narration pieces enter as separate trimmed inputs, with `-ss` and `-to` before each `-i`. Splitting one stream with `asplit` into trimmed branches that rejoin in `amix` livelocked ffmpeg 9's scheduler.
- Each ffmpeg step stops after 300 s, so a stalled graph fails instead of hanging.
