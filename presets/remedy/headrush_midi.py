"""HeadRush Core external MIDI control: the catalog, as data.

Run it to regenerate the two outputs:

    python presets/remedy/headrush_midi.py

- webapp/data/headrush_midi.json: read by the webapp's HeadRush reference page.
- presets/remedy/HEADRUSH_MIDI.md: the same list as a document.

Source: HeadRush Core User Guide v5.2.0, section 4.23 "External MIDI Control".
The CC numbers changed between Core software versions; this is the 5.2.0 map.
`tested` marks what has been confirmed on a Core (software 5.2.0) from a MIDI
Captain running Remedy; everything else is as documented.
"""

import json
from pathlib import Path

GUIDE = "HeadRush Core User Guide v5.2.0, section 4.23"
CORE_VERSION = "5.2.0"

# How the Core reads the value, and the MIDI Captain setting that matches.
SEND = {
    "trigger": ("Any value triggers it once.", "CC, Send a fixed value (127)"),
    "toggle": ("Any value flips it on or off. The Core keeps the state.",
               "CC, Self-toggling device (127): the LED follows each press"),
    "screen": ("Any value opens the screen, or closes it if it's open.",
               "CC, Self-toggling device (127)"),
    "continuous": ("The value (0-127) sets the position.", "Encoder or expression pedal binding"),
    "press_release": ("127 presses the switch, 0 releases it. 127 alone counts as a hold.",
                      "CC, Momentary (127 while held)"),
    "repeat": ("Each message is one tap; the tempo comes from the spacing.",
               "CC, Send a fixed value (127)"),
}

# (cc, action, group, send, note)
ENTRIES = [
    (1, "External expression pedal", "Expression", "continuous",
     "Controls whatever the loaded rig assigns to the external expression pedal in Hardware Assign: up to four parameters, each with its own range."),
    (12, "Global tempo −", "Tempo", "trigger", ""),
    (13, "Global tempo +", "Tempo", "trigger", ""),
    (64, "Tap tempo", "Tempo", "repeat", "Send at least two taps."),
    (14, "External pedal switch (A/B)", "Expression", "trigger", "The toe switch of an external pedal."),
    (16, "Previous rig (Rig Up)", "Rigs and banks", "trigger", ""),
    (17, "Next rig (Rig Down)", "Rigs and banks", "trigger", ""),
    (18, "Previous bank (Bank Up)", "Rigs and banks", "trigger", ""),
    (19, "Next bank (Bank Down)", "Rigs and banks", "trigger", ""),
    (20, "Footswitch bank (A/B)", "Footswitches", "trigger", "Swaps the Core's footswitch bank."),
    *[(20 + n, f"Scene {n}", "Scenes", "toggle",
       "Only does something if the loaded rig has this scene programmed. Scenes can stack.")
      for n in range(1, 11)],
    (31, "Drum machine: open/close", "Drum machine", "screen", ""),
    (32, "Drum machine: previous kit", "Drum machine", "trigger", ""),
    (33, "Drum machine: next kit", "Drum machine", "trigger", ""),
    (34, "Drum machine: previous style", "Drum machine", "trigger", ""),
    (35, "Drum machine: next style", "Drum machine", "trigger", ""),
    (36, "Drum machine: previous variation", "Drum machine", "trigger", ""),
    (37, "Drum machine: next variation", "Drum machine", "trigger", ""),
    (38, "Drum machine: volume −", "Drum machine", "trigger", ""),
    (39, "Drum machine: volume +", "Drum machine", "trigger", ""),
    (40, "Drum machine: intensity −", "Drum machine", "trigger", ""),
    (41, "Drum machine: intensity +", "Drum machine", "trigger", ""),
    (42, "Drum machine: play/stop", "Drum machine", "toggle", "Works with the drum screen closed."),
    (43, "Drum machine: fill", "Drum machine", "trigger", ""),
    (44, "Drum machine: next/bridge", "Drum machine", "trigger", ""),
    (45, "Drum machine: outro", "Drum machine", "trigger", ""),
    (46, "Drum machine: mute", "Drum machine", "toggle", ""),
    (47, "Drum machine: accent", "Drum machine", "trigger", ""),
    *[(48 + n, f"Footswitch {n}", "Footswitches", "press_release",
       "Acts like pressing the Core's own switch, including its hold action. Whether it follows the Core's On Press / On Release setting is untested.")
      for n in range(1, 6)],
    (65, "Looper: 1/2 speed", "Looper", "toggle", ""),
    (66, "Looper: 2× speed", "Looper", "toggle", ""),
    (67, "Looper: 1/2 loop", "Looper", "trigger", ""),
    (68, "Looper: 2× loop", "Looper", "trigger", ""),
    (69, "Looper: start/stop", "Looper", "toggle", ""),
    (70, "Looper: record", "Looper", "trigger", ""),
    (71, "Looper: insert", "Looper", "trigger", ""),
    (72, "Looper: peel", "Looper", "trigger", ""),
    (73, "Looper: mute", "Looper", "toggle", ""),
    (74, "Looper: reverse", "Looper", "toggle", ""),
    *[(74 + n, f"Block {n} on/off", "Blocks", "toggle",
       "The block in that position of the loaded rig's signal chain.")
      for n in range(1, 15)],
    (89, "Mic dry: on/off", "Mic", "toggle", ""),
    (90, "Hands-free: open/close", "Screens", "screen", ""),
    (91, "Looper: open/close", "Looper", "screen", ""),
    (92, "Tuner: open/close", "Screens", "screen", ""),
    (93, "Lock screen: open/close", "Screens", "screen", ""),
    (94, "Footswitch mode: Stomp", "Footswitches", "trigger", ""),
    (95, "Footswitch mode: Hybrid", "Footswitches", "trigger", ""),
    (96, "Footswitch mode: Setlist", "Footswitches", "trigger", ""),
    (97, "Footswitch mode: Rig", "Footswitches", "trigger", ""),
    (98, "Footswitch mode: 5 Rig", "Footswitches", "trigger", ""),
    (102, "Practice tool: open/close", "Practice tool", "screen", ""),
    (103, "Practice tool: play/pause", "Practice tool", "toggle", ""),
    (104, "Practice tool: stop", "Practice tool", "trigger", ""),
    (105, "Practice tool: volume −", "Practice tool", "trigger", ""),
    (106, "Practice tool: volume +", "Practice tool", "trigger", ""),
    (107, "Practice tool: loop in", "Practice tool", "trigger", ""),
    (108, "Practice tool: loop out", "Practice tool", "trigger", ""),
    (109, "Practice tool: speed −", "Practice tool", "trigger", ""),
    (110, "Practice tool: speed +", "Practice tool", "trigger", ""),
    (111, "Practice tool: pitch −", "Practice tool", "trigger", ""),
    (112, "Practice tool: pitch +", "Practice tool", "trigger", ""),
]

# Short switch labels (the MIDI Captain shows up to 12 bytes, ASCII font).
LABELS = {
    1: "EXPR", 12: "TEMPO -", 13: "TEMPO +", 14: "EXT SW", 16: "PREV RIG", 17: "NEXT RIG",
    18: "PREV BANK", 19: "NEXT BANK", 20: "FS BANK",
    **{20 + n: f"SCENE {n}" for n in range(1, 11)},
    31: "DRUMS", 32: "KIT -", 33: "KIT +", 34: "STYLE -", 35: "STYLE +", 36: "VAR -", 37: "VAR +",
    38: "DRUM VOL -", 39: "DRUM VOL +", 40: "INTENS -", 41: "INTENS +", 42: "DRUM PLAY", 43: "FILL",
    44: "BRIDGE", 45: "OUTRO", 46: "DRUM MUTE", 47: "ACCENT",
    **{48 + n: f"FS {n}" for n in range(1, 6)},
    64: "TAP", 65: "1/2 SPEED", 66: "2X SPEED", 67: "1/2 LOOP", 68: "2X LOOP", 69: "LOOP PLAY",
    70: "REC", 71: "INSERT", 72: "PEEL", 73: "LOOP MUTE", 74: "REVERSE",
    **{74 + n: f"BLOCK {n}" for n in range(1, 15)},
    89: "MIC DRY", 90: "HANDSFREE", 91: "LOOPER", 92: "TUNER", 93: "LOCK",
    94: "STOMP MODE", 95: "HYBRID MODE", 96: "SETLIST MODE", 97: "RIG MODE", 98: "5 RIG MODE",
    102: "PRACTICE", 103: "PT PLAY", 104: "PT STOP", 105: "PT VOL -", 106: "PT VOL +",
    107: "LOOP IN", 108: "LOOP OUT", 109: "PT SPEED -", 110: "PT SPEED +", 111: "PT PITCH -",
    112: "PT PITCH +",
}
LABEL_CAP = 12

# Confirmed from the MIDI Captain on a Core running 5.2.0 (2026-12-08).
TESTED = {16, 17, 31}

# Program Change, which isn't a CC but belongs in the same list.
PROGRAM_CHANGE = (
    "Program Change N loads the rig whose MIDI PROG number (set in its Hardware "
    "Assign screen) is N + 1. Needs Global Settings > MIDI > Prog Change: Recv on. "
    "Rigs without a number can't be reached this way; use previous/next rig."
)


def catalog():
    rows = []
    for cc, action, group, send, note in sorted(ENTRIES):
        how, mc = SEND[send]
        label = LABELS[cc]
        assert len(label.encode()) <= LABEL_CAP, label
        rows.append({
            "cc": cc, "action": action, "label": label, "group": group, "send": send,
            "value": how, "midicaptain": mc, "note": note, "tested": cc in TESTED,
        })
    return {
        "device": "HeadRush Core", "core_version": CORE_VERSION, "source": GUIDE,
        "program_change": PROGRAM_CHANGE, "send_kinds": {k: {"value": v[0], "midicaptain": v[1]} for k, v in SEND.items()},
        "entries": rows,
    }


def markdown(c):
    out = [
        "# HeadRush Core MIDI control",
        "",
        f"Everything a HeadRush Core (software {c['core_version']}) does on incoming MIDI, "
        f"from the {c['source']}. Generated by `headrush_midi.py`; the webapp's HeadRush page "
        "shows the same list with search and sorting.",
        "",
        "**Tested** means confirmed from a MIDI Captain running Remedy. The rest is as documented.",
        "",
        "## Program Change",
        "",
        c["program_change"],
        "",
        "## What value to send",
        "",
        "The guide says any value triggers an action, except CC1 (a position), CC49-53 "
        "(press 127, release 0) and CC64 (repeated taps). The split of the rest into "
        "trigger, toggle and screen is read from what each action does, and only changes "
        "which MIDI Captain mode gives sensible LEDs.",
        "",
        "| Kind | The Core reads it as | MIDI Captain setting |",
        "|---|---|---|",
    ]
    for k, v in c["send_kinds"].items():
        out.append(f"| {k} | {v['value']} | {v['midicaptain']} |")
    groups = []
    for e in c["entries"]:
        if e["group"] not in groups:
            groups.append(e["group"])
    for g in groups:
        out += ["", f"## {g}", "", "| CC | Action | Kind | Tested | Notes |", "|---|---|---|---|---|"]
        for e in c["entries"]:
            if e["group"] == g:
                out.append(f"| {e['cc']} | {e['action']} | {e['send']} | {'yes' if e['tested'] else ''} | {e['note']} |")
    out.append("")
    return "\n".join(out)


def main():
    root = Path(__file__).resolve().parents[2]
    c = catalog()
    data = root / "webapp" / "data" / "headrush_midi.json"
    data.parent.mkdir(parents=True, exist_ok=True)
    data.write_text(json.dumps(c, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    (root / "presets" / "remedy" / "HEADRUSH_MIDI.md").write_text(markdown(c), encoding="utf-8")
    print(f"{len(c['entries'])} CCs -> {data.relative_to(root)} and presets/remedy/HEADRUSH_MIDI.md")


if __name__ == "__main__":
    main()
