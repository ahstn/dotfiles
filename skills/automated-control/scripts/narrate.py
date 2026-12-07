#!/usr/bin/env python3
"""Generates one narration track with word timings through OpenRouter's speech API.

Usage: python3 -I narrate.py SCRIPT.json OUT_DIR [--model fish-audio/s3-pro:free] [--speed 1.1] [--voice NAME]

SCRIPT.json is a list of {"id", "text"} segments. They are spoken as one request so the voice stays consistent.
Writes OUT_DIR/narration.<ext> and OUT_DIR/timeline.json: {model, speed, voice, audio, duration, segments: [{id, text, start, end, words}]}.
Reads OPENROUTER_API_KEY from the environment; load it from a secret manager for this one command.
"""
import argparse
import base64
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

parser = argparse.ArgumentParser(usage=__doc__.split("\n\n")[1])
parser.add_argument("script")
parser.add_argument("out")
parser.add_argument("--model", default="fish-audio/s3-pro:free")
parser.add_argument("--speed", type=float, default=1.1)
parser.add_argument("--voice")
args = parser.parse_args()

key = os.environ.get("OPENROUTER_API_KEY")
if not key:
    sys.exit("OPENROUTER_API_KEY is not set. Load it from your secret manager for this command; never paste it into chat or files.")

segments = json.loads(Path(args.script).read_text())
out = Path(args.out)
out.mkdir(parents=True, exist_ok=True)


def norm(text):
    return "".join(ch for ch in text.lower() if ch.isalnum())


for segment in segments:
    if not norm(segment.get("text", "")):
        sys.exit(f"Segment {segment.get('id')!r} has no spoken words.")

body = {
    "model": args.model,
    "input": " ".join(segment["text"].strip() for segment in segments),
    "response_format": "mp3",
    "speed": args.speed,
    "timestamp_granularities": ["word"],
}
if args.voice:
    body["voice"] = args.voice

request = urllib.request.Request(
    "https://openrouter.ai/api/v1/audio/speech",
    data=json.dumps(body).encode(),
    method="POST",
    headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json", "X-Title": "automated-control"},
)
try:
    with urllib.request.urlopen(request, timeout=180) as response:
        kind = response.headers.get("Content-Type", "")
        payload = response.read()
except urllib.error.HTTPError as error:
    sys.exit(f"OpenRouter returned HTTP {error.code}: {error.read().decode(errors='replace')[:500]}")

if "json" not in kind:
    (out / "narration.mp3").write_bytes(payload)
    sys.exit(f"{args.model} returned {kind or 'audio'} without word timings, so segments cannot be timed. Saved {out / 'narration.mp3'}; use a model that supports timestamp_granularities.")

data = json.loads(payload)
words = [word for word in data.get("words") or [] if norm(word["text"])]
if not words:
    sys.exit(f"{args.model} returned no word timings, so segments cannot be timed. Use a model that supports timestamp_granularities.")

extension = {"audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/ogg": "ogg", "audio/opus": "opus", "audio/flac": "flac"}
audio = out / f"narration.{extension.get(data.get('media_type', 'audio/mpeg'), 'mp3')}"
audio.write_bytes(base64.b64decode(data["audio"]))

# Align spoken words to script segments by their letters and digits, so punctuation and tokenisation differences don't matter.
script_chars = "".join(norm(segment["text"]) for segment in segments)
spoken_chars = "".join(norm(word["text"]) for word in words)
if script_chars != spoken_chars:
    at = next((i for i, (a, b) in enumerate(zip(script_chars, spoken_chars)) if a != b), min(len(script_chars), len(spoken_chars)))
    sys.exit(
        f"The spoken words don't match the script near '{script_chars[max(0, at - 24):at + 24]}' (spoken '{spoken_chars[max(0, at - 24):at + 24]}'). "
        "Spell numbers, symbols and abbreviations the way they are spoken, then run again."
    )

ends, total = [], 0
for segment in segments:
    total += len(norm(segment["text"]))
    ends.append(total)

timed = [{"id": segment["id"], "text": segment["text"], "words": []} for segment in segments]
position, index = 0, 0
for word in words:
    while position >= ends[index]:
        index += 1
    timed[index]["words"].append({"text": word["text"], "start": round(word["start"], 3), "end": round(word["end"], 3)})
    position += len(norm(word["text"]))

for segment in timed:
    segment["start"], segment["end"] = segment["words"][0]["start"], segment["words"][-1]["end"]

probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(audio)], check=True, capture_output=True, text=True)
duration = round(float(probe.stdout), 3)
timeline = {"model": args.model, "speed": args.speed, "voice": args.voice, "audio": audio.name, "duration": duration, "segments": timed}
(out / "timeline.json").write_text(json.dumps(timeline, indent=1) + "\n")

print(f"narration: {duration:.1f}s, {len(words)} words ({len(words) / duration:.1f}/s) -> {out / 'timeline.json'}")
for segment in timed:
    print(f"  {segment['id']:<16} {segment['start']:6.2f} - {segment['end']:6.2f}")
