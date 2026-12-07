#!/usr/bin/env python3
"""Checks a video file and extracts frames for review: decode, codec, colour, dimensions, duration, file size and loudness.

Usage: python3 -I verify.py VIDEO [--duration MIN-MAX] [--max-mb 10] [--at SECONDS ...] [--out DIR]

Frames come from VIDEO.json's checkpoints (written by compose.py) plus any --at times, or from the start, middle and end.
They land in DIR (default VIDEO.verify/) with contact.png. The script checks the file; open the frames to check the content.
Prints PASS or FAIL per check and exits 1 when any check fails.
"""
import argparse
import json
import math
import re
import shutil
import subprocess
import sys
from pathlib import Path

parser = argparse.ArgumentParser(usage=__doc__.split("\n\n")[1])
parser.add_argument("video")
parser.add_argument("--duration", help="allowed range in seconds, e.g. 20-45")
parser.add_argument("--max-mb", type=float, default=10.0, help="GitHub's free plan caps video attachments at 10 MB")
parser.add_argument("--at", type=float, nargs="*", default=[])
parser.add_argument("--out")
args = parser.parse_args()

video = Path(args.video).resolve()
failed = False


def report(ok, name, detail):
    global failed
    failed |= not ok
    print(f"{'PASS' if ok else 'FAIL'}  {name:<10} {detail}")


def run(*argv):
    return subprocess.run(list(map(str, argv)), capture_output=True, text=True)


decode = run("ffmpeg", "-v", "error", "-xerror", "-i", video, "-f", "null", "-")
errors = decode.stderr.strip()
report(decode.returncode == 0 and not errors, "decode", errors.splitlines()[0][:160] if errors else ("clean" if decode.returncode == 0 else f"ffmpeg exited {decode.returncode}"))

info = json.loads(run("ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", video).stdout or "{}")
streams = info.get("streams", [])
v = next((s for s in streams if s["codec_type"] == "video"), None)
a = next((s for s in streams if s["codec_type"] == "audio"), None)
if not v:
    report(False, "video", "no video stream")
    sys.exit(1)

report(v["codec_name"] == "h264" and v.get("pix_fmt") == "yuv420p", "codec",
       f"{v['codec_name']} {v.get('pix_fmt')}" + (f", {a['codec_name']} {a.get('sample_rate')} Hz" if a else ", no audio"))
colour = [v.get(field, "unset") for field in ("color_space", "color_primaries", "color_transfer", "color_range")]
report(colour == ["bt709", "bt709", "bt709", "tv"], "colour", "/".join(colour))
num, den = map(int, v.get("r_frame_rate", "0/1").split("/"))
report(v["width"] % 2 == 0 and v["height"] % 2 == 0, "dimensions", f"{v['width']}x{v['height']} at {num / den if den else 0:.2f} fps")

duration = float(info["format"]["duration"])
if args.duration:
    low, high = map(float, args.duration.split("-"))
    report(low <= duration <= high, "duration", f"{duration:.1f}s (want {low:g}-{high:g}s)")
else:
    print(f"INFO  duration   {duration:.1f}s")

megabytes = video.stat().st_size / 2**20
report(megabytes <= args.max_mb, "file size", f"{megabytes:.1f} MB (limit {args.max_mb:g} MB)")

if a:
    meter = run("ffmpeg", "-hide_banner", "-nostats", "-i", video, "-map", "0:a:0", "-af", "ebur128=framelog=quiet", "-f", "null", "-")
    found = re.findall(r"I:\s+(-?[\d.]+) LUFS", meter.stderr)
    lufs = float(found[-1]) if found else None
    report(lufs is not None and -20 <= lufs <= -12, "loudness", f"{lufs:.1f} LUFS integrated (want -20 to -12)" if lufs is not None else "could not measure")

sidecar = video.with_suffix(".json")
checkpoints = json.loads(sidecar.read_text()).get("checkpoints", []) if sidecar.exists() else []
checkpoints += [{"label": "at", "t": t} for t in args.at]
if not checkpoints:
    checkpoints = [{"label": "start", "t": min(0.5, duration / 4)}, {"label": "middle", "t": duration / 2}, {"label": "end", "t": max(0.0, duration - 0.3)}]

out = Path(args.out).resolve() if args.out else video.with_suffix(".verify")
out.mkdir(parents=True, exist_ok=True)
for old in [*out.glob("[0-9][0-9]-*.png"), out / "contact.png"]:
    old.unlink(missing_ok=True)

files = []
for i, checkpoint in enumerate(checkpoints):
    t = min(max(checkpoint["t"], 0.0), max(duration - 0.05, 0.0))
    file = out / f"{i:02d}-{re.sub(r'[^A-Za-z0-9_-]+', '-', checkpoint['label'])}-{t:.2f}s.png"
    run("ffmpeg", "-v", "error", "-y", "-ss", f"{t:.3f}", "-i", video, "-frames:v", "1", "-update", "1", file)
    files.append((file, checkpoint["label"], t))

tile_w = 640
tile_h = round(tile_w * v["height"] / v["width"] / 2) * 2
columns = min(3, len(files))
contact = out / "contact.png"
if len(files) == 1:
    shutil.copy(files[0][0], contact)
else:
    scaled = ";".join(f"[{i}:v]scale={tile_w}:{tile_h}[s{i}]" for i in range(len(files)))
    layout = "|".join(f"{(i % columns) * tile_w}_{(i // columns) * tile_h}" for i in range(len(files)))
    stack = "".join(f"[s{i}]" for i in range(len(files))) + f"xstack=inputs={len(files)}:layout={layout}:fill=black[sheet]"
    run("ffmpeg", "-v", "error", "-y", *[arg for file, _, _ in files for arg in ("-i", file)], "-filter_complex", f"{scaled};{stack}",
        "-map", "[sheet]", "-frames:v", "1", "-update", "1", contact)

rows = math.ceil(len(files) / columns)
print(f"frames     {contact} ({columns}x{rows}, row by row):")
for file, label, t in files:
    print(f"  {t:6.2f}s  {label:<16} {file.name}")
print("Open contact.png, and any frame at full size, and confirm each shows what its label claims.")
sys.exit(1 if failed else 0)
