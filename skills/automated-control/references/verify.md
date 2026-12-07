# Verify

Check every deliverable against what was committed to, then report each claim with one status.

| Status | Meaning |
|---|---|
| `PASS` | The postcondition was observed |
| `FAIL` | The postcondition was observed to be false. This is a finding, not a problem with the run |
| `BLOCKED` | The postcondition couldn't be observed, for example because of a missing permission, a locked screen, a missing tool, or an unanswered approval. Name what blocked it and what would unblock it |

Never fold `BLOCKED` into `PASS` or `FAIL`. Evidence with `BLOCKED` steps is incomplete unless the user accepts it.

## Videos

```bash
python3 -I "$S/verify.py" "$RUN_DIR/out/demo.mp4" --duration 20-45
```

| Check | Pass condition |
|---|---|
| Decode | `ffmpeg -xerror` decodes the whole file with no errors |
| Codec | H.264 yuv420p, with AAC audio if narrated |
| Colour | BT.709 matrix, primaries and transfer, limited range |
| Dimensions | Even width and height, normally 1920×1080 at 30 fps |
| Duration | Inside the range for the video's kind, from the defaults in SKILL.md |
| File size | 10 MB or less, unless the user chose another host |
| Loudness | Narration between −20 and −12 LUFS integrated |

Then check what the file can't tell you:

- **Commitments.** Every committed element is present: a banner for each section, keycaps at labelled keys, audible narration, a title card only when the clip runs 10 s or more, and no outro.
- **Content.** Open `contact.png` and any frame that needs a closer look. Each frame must show what its label claims. Add `--at SECONDS` for proof moments that aren't checkpoints. For every claim, a frame shows the evidence, with both states on screen when it is a change.
- **Pacing.** No stretch longer than 3 s without visible activity, and the final state stays on screen long enough to read.
- **Sync.** At each section checkpoint, the screen matches what that narration segment says.

## Screenshots

- Every claim has a screenshot at its proof point. Open each one rather than trusting the file name.
- State the environment: browser or app and version, OS, viewport and scale, and colour scheme.
- Pair before and after captures at the same points with the same settings.

## When a check fails

Find the stage that caused it, whether flow, capture, cards or compose. Fix it there, rerun from that stage, and verify again. Don't report a deliverable as done while a commitment is unmet. Either fix it, or report it as `FAIL` or `BLOCKED` in plain words.

## Report

```
## Verification
- Technical: decode clean; h264 yuv420p bt709, 1920x1080 at 30 fps; 34.2 s; 6.1 MB; -16.1 LUFS
- PASS Results stream in: frame at 0:12 shows rows arriving while the spinner runs
- FAIL Filters keep the scroll position: frame at 0:21 shows the list back at the top
- BLOCKED Safari: WebKit isn't available on this machine
- Not checked: mobile viewports
```

Name the files and timestamps behind each line, and say plainly what wasn't checked.
