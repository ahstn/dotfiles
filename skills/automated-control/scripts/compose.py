#!/usr/bin/env python3
"""Composes a video from a recording: window frame, section banners, keycaps, an optional title card and narration.

Usage:
  python3 -I compose.py OUT.mp4 --recording RUN/recording.json [--cards DIR] [--narration DIR [--at-marks]] [--title]
  python3 -I compose.py OUT.mp4 --clip CLIP.mp4 [--marks MARKS.json] [--clip-start S] [--cards DIR] [--narration DIR [--at-marks]] [--title]

recording.json comes from drive-web.mjs or drive-desktop.mjs. MARKS.json holds the same "marks" and "keys" lists for any other clip.
The clip keeps its own timing: banners fade in at section marks, keycaps show at labelled key presses, and narration lines up
the way cue() planned it, or with --at-marks starts each segment just after its section mark. A title card needs a "title" in
the cards spec and a clip of 10 seconds or more. There is no outro.
Writes OUT.mp4 and OUT.json (offset, total and checkpoints for verify.py); intermediates go in OUT.work/.
"""
import argparse
import json
import subprocess
import sys
from pathlib import Path

parser = argparse.ArgumentParser(usage=__doc__.split("\n\n")[1])
parser.add_argument("out")
source_group = parser.add_mutually_exclusive_group(required=True)
source_group.add_argument("--recording")
source_group.add_argument("--clip")
parser.add_argument("--marks")
parser.add_argument("--clip-start", type=float)
parser.add_argument("--cards")
parser.add_argument("--narration")
parser.add_argument("--title", action="store_true")
parser.add_argument("--at-marks", action="store_true", help="start each narration segment at its section mark instead of following cue() timing")
parser.add_argument("--fade", type=float, default=0.4, help="title crossfade seconds")
parser.add_argument("--lead", type=float, default=0.3, help="seconds of title card before narration starts")
parser.add_argument("--tail", type=float, default=0.8, help="seconds held after the narration ends")
parser.add_argument("--key-hold", type=float, default=1.0)
parser.add_argument("--crf", type=int, default=20)
args = parser.parse_args()

out = Path(args.out).resolve()
work = out.with_suffix(".work")
work.mkdir(parents=True, exist_ok=True)

# Convert to BT.709 once, then tag the frames; ffmpeg takes colour tags from frames, not from -color_* flags.
TO_709 = "out_color_matrix=bt709:out_range=tv"
TAG_709 = "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv"
# Stills enter as one frame and repeat through the loop filter; looped image demuxers can stall ffmpeg's scheduler.
LOOP = "loop=loop=-1:size=1:start=0,setpts=N/30/TB"


def ffmpeg(*argv):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, argv)], check=True, timeout=300)


def duration_of(path):
    probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)], check=True, capture_output=True, text=True)
    return float(probe.stdout)


def frames_to_clip(recording, base):
    """Holds each screencast frame until the next one arrives, from clip time 0 to the recording's end, then resamples to 30 fps."""
    frames, t0, length = recording["frames"], recording["T0"], recording["duration"]
    before = [frame for frame in frames if frame["ts"] <= t0]
    sequence = [before[-1] if before else frames[0]] + [frame for frame in frames if t0 < frame["ts"] < t0 + length]
    quote = lambda frame: "file '" + str(base / frame["file"]).replace("'", "'\\''") + "'"
    lines = []
    for i, frame in enumerate(sequence):
        until = sequence[i + 1]["ts"] if i + 1 < len(sequence) else t0 + length
        lines += [quote(frame), f"duration {until - max(frame['ts'], t0):.6f}"]
    lines.append(quote(sequence[-1]))  # the concat demuxer needs the last file repeated to honour its duration
    listing = work / "frames.txt"
    listing.write_text("\n".join(lines) + "\n")
    clip = work / "clip.mp4"
    ffmpeg("-f", "concat", "-safe", "0", "-i", listing, "-vf", f"fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2:{TO_709},format=yuv420p,{TAG_709}",
           "-c:v", "libx264", "-preset", "medium", "-crf", "12", "-t", f"{length:.3f}", clip)
    return clip


if args.recording:
    recording_path = Path(args.recording).resolve()
    source = json.loads(recording_path.read_text())
    if not source.get("complete", True):
        print("warning: the flow did not complete, so the video ends where it stopped")
    late = [entry for entry in source.get("late", []) if entry["late"] > 0.25]
    if late:
        print(f"warning: actions ran late {late}; narration may run ahead of the screen")
    clip = frames_to_clip(source, recording_path.parent) if "frames" in source else recording_path.parent / source["clip"]
else:
    source = json.loads(Path(args.marks).read_text()) if args.marks else {}
    clip = Path(args.clip).resolve()

timeline = audio = None
if args.narration:
    narration_dir = Path(args.narration).resolve()
    timeline = json.loads((narration_dir / "timeline.json").read_text())
    audio = narration_dir / timeline.get("audio", "narration.mp3")

cards_dir = Path(args.cards).resolve() if args.cards else None
cards = json.loads((cards_dir / "cards.json").read_text()) if cards_dir else None

marks = sorted(source.get("marks", []), key=lambda mark: mark["t"])
keys = sorted(source.get("keys", []), key=lambda key: key["t"])

# Timing. Clip time 0 plays at `offset` in the video. Narration is cut into pieces placed on that timeline.
clip_start = args.clip_start if args.clip_start is not None else source.get("clipStart", 0.0)
clip_length = duration_of(clip)
segments = timeline["segments"] if timeline else []
title_segment = segments[0] if segments and segments[0]["id"] == "title" else None

# With --at-marks, each segment starts `lead` after its section mark, in clip time; a segment without a mark follows the one before.
placed = {}
if timeline and args.at_marks:
    mark_at = {mark["id"]: mark["t"] for mark in marks}
    previous = None
    for segment in segments:
        if segment is title_segment:
            continue
        if segment["id"] in mark_at:
            start = mark_at[segment["id"]] + args.lead
        else:
            start = placed[previous["id"]][1] + segment["start"] - previous["end"] if previous else args.lead
        if previous and start < placed[previous["id"]][1] + 0.15:
            print(f"warning: narration for '{previous['id']}' runs past where '{segment['id']}' starts; shorten it or give that section more time")
            start = placed[previous["id"]][1] + 0.15
        placed[segment["id"]] = (start, start + segment["end"] - segment["start"])
        previous = segment
    spoken_end = max((end for _, end in placed.values()), default=0.0)
else:
    spoken_end = timeline["duration"] - clip_start if timeline else 0.0
content = max(clip_length, spoken_end + args.tail) if timeline else clip_length

title = None
if args.title:
    if not (cards and cards.get("title")):
        sys.exit('--title needs a title card: add "title" to the cards spec and render it with cards.mjs.')
    if content < 10:
        print(f"title card skipped: the clip runs {content:.1f}s, and videos under 10 seconds have no title card")
    else:
        title = cards_dir / cards["title"]
title_speech = title_segment["end"] - title_segment["start"] if title_segment else 0.0
offset = (max(2.0, args.lead + title_speech + 0.5) if args.at_marks else max(2.0, clip_start + args.lead)) if title else 0.0
total = offset + content

# Narration pieces as (cut start, cut end, video time). Cuts fall in the middle of the pauses between segments.
pieces, spoken = [], []
if timeline:
    if args.at_marks:
        cuts = [0.0] + [(a["end"] + b["start"]) / 2 for a, b in zip(segments, segments[1:])] + [timeline["duration"]]
        for i, segment in enumerate(segments):
            if segment is title_segment and not title:
                continue
            first_word = args.lead if segment is title_segment else offset + placed[segment["id"]][0]
            pieces.append((cuts[i], cuts[i + 1], first_word - (segment["start"] - cuts[i])))
            spoken.append({"id": segment["id"], "t": round(first_word, 2)})
    else:
        shift = offset - clip_start
        pieces.append((0.0, timeline["duration"], shift))
        spoken = [{"id": segment["id"], "t": round(segment["start"] + shift, 2)} for segment in segments if segment["start"] + shift >= 0]
    # A piece that would start before the video does loses its head instead.
    pieces = [(a - min(0.0, v), b, max(0.0, v)) for a, b, v in pieces]
    if title_segment and not title and (args.at_marks or clip_start > 0):
        print("warning: there is no title card, so the narration's title segment is cut; drop it from the script")

# Stage A: the clip inside the window frame, with banners and keycaps. Overlays run in RGB and convert to BT.709 once.
composite = clip
if cards:
    canvas, win = cards["canvas"], cards["window"]
    stills = []

    def still(name):
        stills.append(cards_dir / name)
        return len(stills)  # input index; the clip is input 0

    background = cards.get("background", "#000000").replace("#", "0x")
    graph = [
        f"[0:v]fps=30,scale=w={win['width']}:h={win['height']}:force_original_aspect_ratio=decrease,format=gbrp,"
        f"pad=w={canvas['width']}:h={canvas['height']}:x={win['x']}+({win['width']}-iw)/2:y={win['y']}+({win['height']}-ih)/2:color={background},setsar=1[v0]",
        f"[{still(cards['frame'])}:v]{LOOP},format=rgba[frame]",
        "[v0][frame]overlay=0:0:format=gbrp[v1]",
    ]
    last = "v1"

    for missing in sorted({mark["id"] for mark in marks} - set(cards["banners"])):
        print(f"warning: no banner for section '{missing}'")
    banners = [mark for mark in marks if mark["id"] in cards["banners"]]
    for i, mark in enumerate(banners):
        start = mark["t"] if mark["t"] > 0.05 else 0.0
        fade = f",fade=t=in:st={start:.3f}:d=0.3:alpha=1" if start else ""
        # The next banner covers this one once it has faded in, so stop drawing it then.
        until = f"{banners[i + 1]['t'] + 0.4:.3f}" if i + 1 < len(banners) else "1e9"
        graph += [f"[{still(cards['banners'][mark['id']])}:v]{LOOP},format=rgba{fade}[b{i}]",
                  f"[{last}][b{i}]overlay=0:0:format=gbrp:enable='between(t,{start:.3f},{until})'[vb{i}]"]
        last = f"vb{i}"

    bottom = win["y"] + win["height"] - 40
    for i, key in enumerate(keys):
        if key["label"] not in cards["keys"]:
            print(f"warning: no keycap for '{key['label']}'")
            continue
        t = key["t"]
        # Hold until just before the next key so keycaps never overlap.
        hold = key["hold"] = max(0.25, min(args.key_hold, keys[i + 1]["t"] - t - 0.17)) if i + 1 < len(keys) else args.key_hold
        graph += [f"[{still(cards['keys'][key['label']])}:v]{LOOP},format=rgba,fade=t=in:st={t:.3f}:d=0.1:alpha=1,fade=t=out:st={t + hold:.3f}:d=0.15:alpha=1[k{i}]",
                  f"[{last}][k{i}]overlay=x=(W-w)/2:y={bottom}-h:format=gbrp:enable='between(t,{t:.3f},{t + hold + 0.15:.3f})'[vk{i}]"]
        last = f"vk{i}"

    graph.append(f"[{last}]scale={TO_709},format=yuv420p,{TAG_709}[out]")
    composite = work / "composite.mp4"
    ffmpeg("-i", clip, *[arg for path in stills for arg in ("-framerate", "30", "-i", path)], "-filter_complex", ";".join(graph), "-map", "[out]",
           "-t", f"{clip_length:.3f}", "-c:v", "libx264", "-preset", "medium", "-crf", "12", composite)

# Stage B: narration pieces placed on the video timeline, padded to its length and normalised.
# Each piece is its own trimmed input; splitting one stream into trimmed branches livelocked ffmpeg 9's scheduler.
if timeline:
    n = len(pieces)
    inputs = [arg for a, b, _ in pieces for arg in ("-ss", f"{a:.3f}", "-to", f"{b:.3f}", "-i", audio)]
    graph = [f"[{i}:a]asetpts=PTS-STARTPTS,adelay={round(v * 1000)}:all=1[p{i}]" for i, (_, _, v) in enumerate(pieces)]
    graph.append("".join(f"[p{i}]" for i in range(n)) + f"amix=inputs={n}:normalize=0:duration=longest,apad,atrim=0:{total:.3f},loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[a]")
    narration_wav = work / "narration.wav"
    ffmpeg(*inputs, "-filter_complex", ";".join(graph), "-map", "[a]", "-c:a", "pcm_s16le", narration_wav)

# Stage C: optional title crossfade, the clip held on its last frame to cover the narration, and the final encode.
pad = content - clip_length
video = f"fps=30,scale=w=trunc(iw/2)*2:h=trunc(ih/2)*2:{TO_709}" + (f",tpad=stop_mode=clone:stop_duration={pad:.3f}" if pad > 0.01 else "") + ",format=yuv420p,settb=AVTB"
inputs, graph = [], []
if title:
    inputs += ["-framerate", "30", "-i", title]
    graph.append(f"[0:v]{LOOP},trim=duration={offset + args.fade:.3f},scale={TO_709},format=yuv420p,settb=AVTB[t]")
inputs += ["-i", composite]
graph.append(f"[{1 if title else 0}:v]{video}[c]")
graph.append(f"[t][c]xfade=transition=fade:duration={args.fade}:offset={offset:.3f},{TAG_709}[v]" if title else f"[c]{TAG_709}[v]")
audio_args = []
if timeline:
    inputs += ["-i", narration_wav]
    audio_args = ["-map", f"{2 if title else 1}:a", "-c:a", "aac", "-b:a", "160k"]
ffmpeg(*inputs, "-filter_complex", ";".join(graph), "-map", "[v]", *audio_args, "-c:v", "libx264", "-preset", "slow", "-crf", args.crf,
       "-pix_fmt", "yuv420p", "-r", "30", "-movflags", "+faststart", "-t", f"{total:.3f}", out)

# Checkpoints for verify.py: the title, the middle of each section, each keycap, and the end.
checkpoints = [{"label": "title", "t": offset / 2}] if title else []
ends = [mark["t"] for mark in marks[1:]] + [content]
checkpoints += [{"label": mark["id"], "t": offset + (mark["t"] + end) / 2} for mark, end in zip(marks, ends)]
# Keycap frames land after a banner that started with the key has faded in.
checkpoints += [{"label": f"key-{key['label']}", "t": offset + key["t"] + min(0.4, key.get("hold", 0.4))} for key in keys]
if not marks:
    checkpoints += [{"label": "start", "t": offset + min(1.0, content / 4)}, {"label": "middle", "t": offset + content / 2}]
checkpoints.append({"label": "end", "t": total - 0.3})
checkpoints = sorted(({"label": c["label"], "t": round(c["t"], 2)} for c in checkpoints), key=lambda c: c["t"])

sidecar = {
    "video": out.name,
    "complete": source.get("complete", True),
    "clipStart": round(clip_start, 3),
    "offset": round(offset, 3),
    "content": round(content, 3),
    "total": round(total, 3),
    "title": bool(title),
    "narration": ("marks" if args.at_marks else "cues") if timeline else None,
    "segments": spoken,
    "checkpoints": checkpoints,
}
out.with_suffix(".json").write_text(json.dumps(sidecar, indent=1) + "\n")
details = [f"{total:.1f}s", "title card" if title else None, f"{len(marks)} sections", f"{len(keys)} keys", "narrated" if timeline else None, f"{out.stat().st_size / 2**20:.1f} MB"]
print(f"{out}: " + ", ".join(part for part in details if part))
