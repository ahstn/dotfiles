#!/usr/bin/env python3
# MISE description="Set Hogwarts fan lighting to rainbow, dimmable white, or off"
# USAGE arg "<mode>" help="Lighting preset" {
# USAGE   choices "rainbow" "white" "off"
# USAGE }
# USAGE flag "-b --brightness <percent>" help="White brightness (0-100%)" default="20"

import os
import socket
import subprocess
from pathlib import Path


def aura_device():
    for uevent in Path("/sys/class/hidraw").glob("hidraw*/device/uevent"):
        if "HID_ID=0003:00000B05:000019AF" in uevent.read_text().upper().splitlines():
            node = Path("/dev") / uevent.parents[1].name
            # ACLs reset on reconnect. Keep the lighting writes unprivileged.
            if not os.access(node, os.R_OK | os.W_OK):
                subprocess.run(
                    ["sudo", "setfacl", "-m", f"u:{os.getuid()}:rw", node], check=True
                )
            return node
    raise SystemExit("ASUS Aura LED controller not found.")


def set_lighting(device, effect, level):
    def send(*payload):
        report = bytes((0xEC, *payload)).ljust(65, b"\0")
        if device.write(report) != len(report):
            raise OSError("Incomplete Aura HID write")

    # AULA3-AR32 uses zero-based effect selectors, not liquidctl's shared ARGB selector.
    # Colour reports use a bit mask and a separate RGB triplet for each header.
    for header in range(3):
        send(0x35, header, 0, 0, effect)
        send(0x36, 0, 1 << header, 0, *bytes(3 * header), level, level, level)
        send(0x3F, 0x55)


def main():
    if socket.gethostname().split(".", 1)[0] != "hogwarts":
        raise SystemExit("rgb is only configured on Hogwarts.")

    mode = os.environ["usage_mode"]
    try:
        brightness = int(os.environ["usage_brightness"])
    except ValueError:
        raise SystemExit("Brightness must be a whole number from 0 to 100.") from None
    if not 0 <= brightness <= 100:
        raise SystemExit("Brightness must be between 0 and 100.")

    effect = {"off": 0, "white": 1, "rainbow": 5}[mode]
    level = round(brightness * 255 / 100) if mode == "white" else 0
    with aura_device().open("r+b", buffering=0) as device:
        set_lighting(device, effect, level)


if __name__ == "__main__":
    main()
