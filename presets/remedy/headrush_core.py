#!/usr/bin/env python3
"""Build the HeadRush Core starter config for the Remedy firmware.

    python presets/remedy/headrush_core.py        # writes headrush-core.json

Load it with the webapp (Import, then it syncs) or the CLI:
    python firmware/scripts/cdc_config_client.py COM5 set presets/remedy/headrush-core.json

CC numbers are from the HeadRush Core User Guide v5.2.0, section 4.23
"External MIDI Control". Most of them fire on any value, so buttons send a
fixed 127. The Core must receive on the MIDI Captain's channel (Omni works).
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent.parent / "firmware" / "scripts"))
import cdc_config_client as ref  # noqa: E402  (encodes to check size/validity)

# HeadRush Core v5.2.0 CC map (subset used here).
CC = dict(
    expression=1, rig_prev=16, rig_next=17, scene1=21,
    drums_screen=31, style_prev=34, style_next=35, intensity_down=40, intensity_up=41,
    drums_play=42, drums_fill=43, drums_bridge=44, drums_outro=45, drums_mute=46, drums_accent=47,
    tap=64, loop_half_speed=65, loop_double_speed=66, loop_half_len=67, loop_double_len=68,
    loop_play=69, loop_rec=70, loop_insert=71, loop_peel=72, loop_mute=73, loop_reverse=74,
    looper_screen=91, tuner=92, stomp_mode=94, rig_mode=97,
)
BLOCK1 = 75  # "Block n on/off" is CC 74 + n


def block(slot: int) -> int:
    return BLOCK1 + slot - 1

L = 48  # firmware palette level (config::color); brightness setting scales it
RED, GREEN, BLUE = [L, 0, 0], [0, L, 0], [0, 0, L]
AMBER, PURPLE, CYAN = [L, L // 2, 0], [L // 2, 0, L], [0, L, L]
WHITE, PINK, YELLOW = [L, L, L], [L, 0, L // 2], [L, L, 0]

NONE = {"type": "none"}


def cc(n: int) -> dict:
    return {"type": "cc", "cc": n, "value": 127}


def btn(label, color, press=NONE, hold=NONE, group=0) -> dict:
    return {"label": label, "color": color, "on_press": press, "on_long_press": hold, "group": group}


# A block's on/off CC flips the block on any value from 64 up and ignores
# lower values (checked on a Core running 5.2.0). So a latching switch sends
# 127 on every press ("trigger": the MIDI Captain flips its own LED), and a
# momentary switch sends 127 on the press and 127 again on the release. The
# firmware's own momentary mode sends 0 on release, which the Core ignores.
def latch(label, color, slot) -> dict:
    return btn(label, color, {"type": "cc", "cc": block(slot), "value": {"trigger": 127}})


def momentary(label, color, slot) -> dict:
    flip = cc(block(slot))
    return {**btn(label, color, flip), "press_edge": "down",
            "on_release": flip, "on_long_release": flip}


# UP/DOWN are the same on every page: rig next/previous on a press, so you can
# change rigs from any screen (drums or looper running), and MIDI Captain page
# change on a hold.
UP = btn("NEXT RIG", WHITE, cc(CC["rig_next"]), {"type": "page_next"})
DOWN = btn("PREV RIG", WHITE, cc(CC["rig_prev"]), {"type": "page_prev"})


def page(name, sw1, sw2, sw3, sw4, a, b, c, d) -> dict:
    # Config button order is SW1..SW4, A..D, UP, DOWN (see config::SLOT order).
    return {
        "name": name,
        "buttons": [sw1, sw2, sw3, sw4, a, b, c, d, UP, DOWN],
        "encoder": {"bind": "cc", "cc": CC["expression"]},
        "expr": [{"bind": "cc", "cc": CC["expression"]}, {"bind": "none"}],
    }


LIVE = page(
    "HR LIVE",
    btn("DRUMS", AMBER, cc(CC["drums_screen"]), cc(CC["drums_play"])),
    btn("LOOPER", PURPLE, cc(CC["looper_screen"]), cc(CC["loop_play"])),
    btn("RIG VIEW", CYAN, cc(CC["rig_mode"]), cc(CC["stomp_mode"])),
    btn("TUNER", WHITE, cc(CC["tuner"])),
    # Core scenes toggle on each CC and can stack, so no radio group here: a
    # one-lit-at-a-time LED would misreport them.
    *[btn(f"SCENE {i + 1}", GREEN, cc(CC["scene1"] + i)) for i in range(4)],
)

DRUMS = page(
    "HR DRUMS",
    btn("PLAY/STOP", GREEN, cc(CC["drums_play"])),
    btn("FILL", AMBER, cc(CC["drums_fill"])),
    btn("BRIDGE", YELLOW, cc(CC["drums_bridge"])),
    btn("OUTRO", RED, cc(CC["drums_outro"])),
    btn("MUTE", RED, cc(CC["drums_mute"])),
    btn("ACCENT", PINK, cc(CC["drums_accent"])),
    btn("STYLE +", BLUE, cc(CC["style_next"]), cc(CC["style_prev"])),
    btn("TAP", WHITE, cc(CC["tap"]), cc(CC["drums_screen"])),
)

LOOPER = page(
    "HR LOOPER",
    btn("REC", RED, cc(CC["loop_rec"])),
    btn("PLAY/STOP", GREEN, cc(CC["loop_play"])),
    btn("PEEL", AMBER, cc(CC["loop_peel"])),
    btn("INSERT", YELLOW, cc(CC["loop_insert"])),
    btn("MUTE", RED, cc(CC["loop_mute"])),
    btn("REVERSE", PURPLE, cc(CC["loop_reverse"])),
    btn("1/2 SPEED", BLUE, cc(CC["loop_half_speed"]), cc(CC["loop_double_speed"])),
    btn("1/2 LOOP", CYAN, cc(CC["loop_half_len"]), cc(CC["loop_double_len"])),
)

# Direct rig recall: Program Change N loads the rig whose MIDI PROG is N+1.
# Set MIDI PROG 1-8 on your favourite rigs on the Core first (Hardware Assign).
RIGS = page(
    "HR RIGS",
    *[btn(f"RIG {i + 1}", CYAN, {"type": "pc", "program": i}, group=1) for i in range(8)],
)

# Block switches for the rig packs in headrush_rigs/, which share a slot
# layout. LEDs track the MIDI Captain's presses, not the Core: if a block is
# switched on the Core, or a rig loads with it on, the LED can read inverted
# until the next press.
STOMPS = page(
    "HR STOMPS",
    latch("GATE/SWELL", WHITE, 1), latch("COMP", BLUE, 2), latch("DRIVE", AMBER, 3), latch("AMP", RED, 4),
    latch("CAB/IR", RED, 5), latch("MOD", PURPLE, 6), latch("DELAY", GREEN, 7), latch("REVERB", CYAN, 8),
)

# Hold-to-play effects in slots 9-14 of the drone and fx rigs. The fx rigs'
# FREEZE (a Hold block) is on the Core's switch 9 only: the Hold captures on
# its "Switch" action, which nothing over MIDI reaches.
MOMENT = page(
    "HR MOMENT",
    momentary("STUTTER", PINK, 9), momentary("BLOOM", PINK, 10), momentary("CHOP", AMBER, 11),
    momentary("OCTAVE", PURPLE, 12), momentary("CRUSH", RED, 13), momentary("REVERSE", BLUE, 14),
    btn("TAP", WHITE, cc(CC["tap"])), latch("CHOP LCH", AMBER, 11),
)

# The drone rigs, split in two: slots 1-3 feed both paths, path A (4-7) is the
# drone (swell, two Holds, its reverb or delay), path B (8-11) is your playing.
# The Holds capture on the Core's switches 6 and 7 only (see MOMENT).
DRONE = page(
    "HR DRONE",
    latch("DRIVE", AMBER, 1), latch("MOD", PURPLE, 3), latch("SWELL", WHITE, 4), latch("DRONE FX", CYAN, 7),
    latch("SOLO FX", GREEN, 8), momentary("STUTTER", PINK, 9), momentary("BLOOM", PINK, 10),
    momentary("CHOP", AMBER, 11),
)

CONFIG = {
    "pages": [LIVE, DRUMS, LOOPER, RIGS, STOMPS, MOMENT, DRONE],
    "midi_thru": {f: False for f in ref.THRU_FIELDS},
    "cycles": [],
}


def main() -> int:
    blob = ref.encode_config(CONFIG)
    assert ref.decode_config(blob) == ref.decode_config(ref.encode_config(ref.decode_config(blob)))
    for p in CONFIG["pages"]:
        for b in p["buttons"]:
            assert len(b["label"].encode()) <= 12, b["label"]
        assert len(p["name"].encode()) <= 16, p["name"]
    out = HERE / "headrush-core.json"
    out.write_text(json.dumps(CONFIG, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {out.name}: {len(CONFIG['pages'])} pages, {len(blob)} bytes on the wire")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
