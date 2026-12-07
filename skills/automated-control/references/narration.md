# Narration

`narrate.py` sends the whole script to OpenRouter's speech endpoint in one request, so the voice stays consistent. Word timings come back with the audio. Line the narration up with the screen in one of two ways:

| Mode | Use for | Order |
|---|---|---|
| Cues | Web flows, whose actions land within a fraction of a second | Generate the narration, then pace the flow to its cues |
| Marks | Desktop flows, whose clicks take 1–3 s each, or any take that can't be paced | Record, then write narration to fit each section and compose with `--at-marks` |

## Script

```json
[
  { "id": "title", "text": "Validating faster search." },
  { "id": "search", "text": "Typing a query streams results in as they arrive." },
  { "id": "filters", "text": "Filters narrow the list without reloading the page." }
]
```

- Use one segment per section. Ids match the flow's `section()` marks and the cards spec's `sections[].id`.
- A leading `title` segment plays over the title card, so include one only for videos of 10 s or more that use `--title`. Without a title card, compose cuts it.
- Budget about 2.5 words per second at speed 1.1, so a 30 s video holds about 70 words. Leave room for 2–3 s holds after state changes.
- Spell numbers, symbols and abbreviations as they are spoken, such as "five milliseconds" or "Command K". Alignment compares letters and digits, and fails rather than guessing.
- Say what the viewer sees and what it proves, plainly. For validation videos, name what is being checked and the evidence on screen.

## Generate

```bash
python3 -I "$S/narrate.py" narration.json "$RUN_DIR/narration"   # options: --model fish-audio/s3-pro:free --speed 1.1 --voice NAME
```

- Run it with `OPENROUTER_API_KEY` injected by the user's secret manager for this command only, for example `fnox exec -- …` or `op run -- …`. If no key is available, ask the user. Never print the key, paste it, or write it to a file.
- It writes `narration.mp3` and `timeline.json`, holding each segment's start, end and word timings.
- A mismatch error names where the spoken words diverged from the script. Rewrite that part and run again.
- Models without word timings fail with a clear error. Pick one that supports `timestamp_granularities`.
- Free models can rate-limit with HTTP 429. Wait and retry rather than switching to a paid model unasked.

## Cues: pace the flow to the narration

Pass the timeline to the driver with `--timeline "$RUN_DIR/narration/timeline.json"`, then schedule actions on cues:

```js
section("filters", cue("filters"));
await click(page.getByRole("button", { name: "Filters" }), { at: cue("filters") });
await click(page.getByRole("checkbox", { name: "Open" }), { at: cue("filters", "narrow") });
```

- `cue(id)` is the midpoint of the pause before that segment, so the screen changes as the line begins. `cue(id, word)` is when that word starts, and matches the word's first occurrence in the segment.
- The driver skips a leading `title` segment when it computes clip time, and keeps recording until the narration ends plus `--tail`.
- When the narration changes, regenerate it and record a new take, because every cue moves.
- Check `late` in `recording.json`. Late actions mean the flow does too much work between two cues.

## Marks: fit the narration to a take

1. Record the flow without `--timeline`, with a `section()` mark at the start of each section.
2. Read each section's length from `recording.json`:

   ```bash
   jq -r '.duration as $d | .marks as $m | range($m | length) as $i | "\($m[$i].id) \((($m[$i + 1].t // $d) - $m[$i].t) * 10 | round / 10) s"' "$RUN_DIR/take-1/recording.json"
   ```

3. Write one segment per section that fits its length at about 2.5 words per second, with half a second to spare. Then generate the narration.
4. Compose with `--at-marks`. Each segment starts `--lead` seconds (0.3 by default) after its section's mark. A `title` segment plays over the title card, which holds until 0.5 s after the segment ends.

If a segment runs past the next section's mark, compose starts the next segment late and prints a warning. Shorten the segment, or hold longer in that section and record again.
