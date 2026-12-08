"""Flash the MIDI Captain over USB, no debug probe needed.

    python scripts/flash_usb.py <firmware.elf | firmware.uf2> [--port COM5]

Also the cargo runner (see .cargo/config.toml), so from firmware/:

    cargo run --release

Steps:
1. If the MC is running Remedy, ask it to restart into the RP2040's ROM USB
   bootloader: the REBOOT command first, then the 1200-baud touch for firmware
   that predates REBOOT.
2. Wait for the bootloader's RPI-RP2 drive. If the MC isn't running Remedy (or
   isn't plugged in), hold Switch 1 while powering it on to get there by hand.
3. Convert the ELF to UF2 with elf2uf2-rs (skipped for a .uf2) and copy it to
   the drive. The bootloader flashes it and restarts the MC.
4. Wait for the MC's serial port to come back.

A UF2 only covers the firmware image, so the saved config and settings at the
top of flash are left alone.
"""

import argparse
import os
import shutil
import string
import subprocess
import sys
import time
from pathlib import Path

import serial
from serial.tools import list_ports

sys.path.insert(0, str(Path(__file__).resolve().parent))
import cdc_config_client as cdc  # noqa: E402

REMEDY_VID, REMEDY_PID = 0x2E8A, 0x102D
DRIVE_WAIT_S = 60
RETURN_WAIT_S = 15


def find_port(explicit=None):
    """The MC's serial port, if it is enumerated (an explicit name must be too)."""
    for p in list_ports.comports():
        if explicit and p.device != explicit:
            continue
        if (p.vid, p.pid) == (REMEDY_VID, REMEDY_PID):
            return p.device
    if explicit and any(p.device == explicit for p in list_ports.comports()):
        return explicit  # a port whose USB ids the OS doesn't report
    return None


def find_drive():
    """The mounted RPI-RP2 drive, recognised by its INFO_UF2.TXT."""
    if os.name == "nt":
        roots = [Path(f"{d}:/") for d in string.ascii_uppercase]
    else:
        roots = [Path("/Volumes/RPI-RP2")]
        for base in (Path("/media"), Path("/run/media")):
            if base.is_dir():
                roots += [u / "RPI-RP2" for u in base.iterdir() if u.is_dir()]
    for r in roots:
        try:
            if (r / "INFO_UF2.TXT").is_file():
                return r
        except OSError:
            continue  # empty card reader slots and the like
    return None


def touch_1200(port):
    """Open at 1200 baud and close: the bootloader convention.

    The host sets the rate before raising DTR, so the MC usually restarts while
    the port is still opening and the OS reports the vanished device as an
    error. That's expected; the drive appearing is the real check.
    """
    try:
        with serial.Serial(port, 1200):
            time.sleep(0.1)
    except serial.SerialException:
        pass


def enter_bootloader(port):
    try:
        with serial.Serial(port, 115200, timeout=2) as ser:
            cdc.reboot(ser, cdc.REBOOT_BOOTLOADER)
        print(f"  {port}: asked the MC to restart into the bootloader")
        return
    except (Exception, SystemExit) as e:  # old firmware answers BadCommand
        print(f"  {port}: REBOOT not available ({e}); trying the 1200-baud touch")
    touch_1200(port)


def wait_for(fn, timeout_s, what):
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        found = fn()
        if found:
            return found
        time.sleep(0.25)
    sys.exit(f"Timed out after {timeout_s} s waiting for {what}.")


def to_uf2(image: Path) -> Path:
    if image.suffix.lower() == ".uf2":
        return image
    uf2 = image.with_suffix(".uf2")
    tool = shutil.which("elf2uf2-rs")
    if not tool:
        sys.exit("elf2uf2-rs not found. Install it with: cargo install elf2uf2-rs")
    subprocess.run([tool, str(image), str(uf2)], check=True)
    return uf2


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("image", help="firmware ELF (as cargo passes it) or a .uf2")
    ap.add_argument("--port", help="the MC's serial port (default: find it by USB id)")
    args, _ = ap.parse_known_args()  # cargo may pass extra args after the ELF

    uf2 = to_uf2(Path(args.image))

    drive = find_drive()
    if not drive:
        port = find_port(args.port)
        if port:
            enter_bootloader(port)
        else:
            print("No MC running Remedy found. Hold Switch 1 while powering it on "
                  "to start the USB bootloader.")
        print("Waiting for the RPI-RP2 drive...")
        drive = wait_for(find_drive, DRIVE_WAIT_S, "the RPI-RP2 drive")

    print(f"Copying {uf2.name} ({uf2.stat().st_size // 1024} KB) to {drive}")
    try:
        shutil.copyfile(uf2, drive / uf2.name)
    except OSError as e:
        # The bootloader can restart the MC before the OS finishes closing the
        # file, which some OSes report as an error even though the flash is
        # complete. The MC coming back below is the real check.
        print(f"  copy ended with: {e}")

    print("Waiting for the MC to restart...")
    port = wait_for(lambda: find_port(args.port), RETURN_WAIT_S, "the MC's serial port")
    print(f"Done: the MC is back on {port}.")


if __name__ == "__main__":
    main()
