"""Build HeadRush Core rigs from files, and save rigs to files.

    python presets/remedy/headrush_rig_build.py dump "My Rig" -o my_rig.json
    python presets/remedy/headrush_rig_build.py check my_rig.json
    python presets/remedy/headrush_rig_build.py build my_rig.json
    python presets/remedy/headrush_rig_build.py footswitches my_rig.json
    python presets/remedy/headrush_rig_build.py blocks [Reverb]

A rig file lists the signal chain in order, one entry per slot (up to 14);
null leaves a slot empty. The position matters: the Core's "Block n on/off"
CC (74 + n) switches the block in slot n.

    {
      "name": "Remedy Clean",
      "blocks": [
        {"block": "Amp", "set": {"Type": "65 Black SR", "GainA": 30}},
        {"block": "Cab"},
        null,
        {"block": "Eleven Reverb", "on": false, "set": {"Mix": 25}}
      ]
    }

"set" takes parameter names and values as `dump` writes them; anything left out
keeps the Core's default. "on" switches the block on or off (default: as the
Core places it). Values are checked against the Core's own limits before
anything changes on it.

A NAM block can name a Tone3000 model instead of a file:
"tone3000": {"tone": 88775, "model": "<model name>"}. `build` has the Core
download it (the Core must be signed in to Tone3000) if it isn't there yet.
See headrush_rigs/README.md.

"routing" picks a split signal path, "mix" sets its Mix block, and "pedal"
assigns the expression pedal (see check_routing).

"footswitches" assigns the Core's own switches (see check_footswitches).
`footswitches` sets them on a rig that's already on the Core, from its file,
and saves it; switches the file leaves out are left as they are.

`build` creates a new rig and saves it under the file's name, then leaves it
loaded. It won't overwrite an existing rig, and it refuses to start if the
loaded rig has unsaved changes. If anything fails, it drops the half-built rig
and reloads the one you were on.

Global Settings > HeadRush Remote must be on. Blocks with Double Mode on are
built single: the second side's settings aren't captured yet.
"""

import argparse
import difflib
import json
import sys
from pathlib import Path

import headrush_api as hr

MAX_NAME = 32  # rig names longer than this get cut off on the Core's screen


def fail(msg):
    raise SystemExit(msg)


# --- checking a rig file ---------------------------------------------------

def one_of(where, value, choices):
    if value in choices:
        return None
    near = difflib.get_close_matches(str(value), choices, n=3, cutoff=0.4)
    hint = f" Did you mean {' or '.join(map(repr, near))}?" if near else ""
    return f"{where}: {value!r} isn't one of the choices.{hint}"


def check_value(block, param, schema, value):
    """Problems with one parameter value against the Core's schema, as text."""
    where = f"{block} {param}"
    prop = schema[param]
    # A boolean can carry labels for its two states ("Stereo"/"Switch"); the
    # value is still true or false.
    if prop.get("type") == "boolean":
        return None if isinstance(value, bool) else f"{where}: expected true or false, got {value!r}"
    strings = prop.get("x-options", {}).get("strings")
    if strings:
        return one_of(where, value, strings)
    # A time with Sync on holds a note value ("1/4") from <param>_Synced.
    synced = schema.get(f"{param}_Synced", {}).get("x-options", {}).get("strings")
    if synced and isinstance(value, str):
        return one_of(where, value, synced)
    if prop.get("type") in ("number", "integer"):
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return f"{where}: expected a number, got {value!r}"
        lo, hi = prop.get("minimum"), prop.get("maximum")
        if (lo is not None and value < lo) or (hi is not None and value > hi):
            return f"{where}: {value} is outside {lo:g} to {hi:g}"
    return None


def check(core, rig):
    """Every problem with a rig file, as a list of messages. Reads from the Core
    but changes nothing."""
    errs = []
    if not isinstance(rig, dict):
        return ["The file should hold one JSON object with \"name\" and \"blocks\"."]
    name, blocks = rig.get("name"), rig.get("blocks")
    if not isinstance(name, str) or not name.strip():
        errs.append("\"name\" is missing or empty.")
    elif len(name) > MAX_NAME:
        errs.append(f"\"name\" is {len(name)} characters; keep it to {MAX_NAME}.")
    if not isinstance(blocks, list) or not blocks:
        return errs + ["\"blocks\" should be a list of slots."]
    if len(blocks) > hr.SLOTS:
        errs.append(f"{len(blocks)} slots listed; the Core has {hr.SLOTS}.")
    unknown_keys = {k for k in rig if k not in ("name", "blocks", "note", "routing", "mix", "pedal",
                                                "footswitches")}
    if unknown_keys:
        errs.append(f"Unknown keys: {', '.join(sorted(unknown_keys))}.")

    types = hr.module_types(core)
    seen = set()
    for slot, b in enumerate(blocks, start=1):
        if b is None:
            continue
        if not isinstance(b, dict) or not isinstance(b.get("block"), str):
            errs.append(f"Slot {slot}: expected null or {{\"block\": ...}}.")
            continue
        block = b["block"]
        extra = set(b) - {"block", "on", "set", "tone3000"}
        if extra:
            errs.append(f"Slot {slot}: unknown keys {', '.join(sorted(extra))}.")
        if block not in types[1:]:
            near = difflib.get_close_matches(block, types[1:], n=3)
            errs.append(f"Slot {slot}: no block named {block!r}."
                        + (f" Did you mean {' or '.join(map(repr, near))}?" if near else ""))
            continue
        if block in seen:
            errs.append(f"Slot {slot}: {block!r} is already in the chain. "
                        f"Use {block + ' 2'!r} for a second one, if the Core has it.")
        seen.add(block)
        if "on" in b and not isinstance(b["on"], bool):
            errs.append(f"Slot {slot}: \"on\" should be true or false.")
        params = b.get("set", {})
        if not isinstance(params, dict):
            errs.append(f"Slot {slot}: \"set\" should be an object of parameter: value.")
            continue
        if not params and "on" not in b and "tone3000" not in b:
            continue
        schema = core.meta(hr.block_path(block))
        if schema is None:
            errs.append(f"Slot {slot}: the Core has no settings for {block!r}, so it can only be placed as is.")
            continue
        # The parameters the Core saves with a rig: what serializing gives.
        saved = hr.params(hr.serialize(core, block))
        for param, value in params.items():
            if param not in saved or param not in schema:
                near = difflib.get_close_matches(param, list(saved), n=3)
                errs.append(f"{block}: no parameter {param!r}."
                            + (f" Did you mean {' or '.join(map(repr, near))}?" if near else ""))
                continue
            msg = check_value(block, param, schema, value)
            if msg:
                errs.append(msg)
            elif hr.file_type(schema[param]) is not None:
                errs += check_file(core, block, param, value, hr.file_type(schema[param]))
        if "tone3000" in b:
            errs += check_tone3000(core, block, b["tone3000"], schema, params)
    errs += check_routing(core, rig, seen)
    errs += check_footswitches(rig.get("footswitches", {}), seen)
    return errs


# --- footswitches ------------------------------------------------------------
#
# What the Core's own ten footswitches do in Stomp and Hybrid mode (two banks
# of five: 1-5, then 6-10), saved with the rig. In a rig file:
#
#     "footswitches": {
#       "1": {"block": "Greener", "label": "DRIVE", "color": "Orange"},
#       "8": {"block": "Splicer", "mode": "momentary", "label": "STUTTER"}
#     }
#
# "param" defaults to "On"; "mode" is "latch" (the default) or "momentary".
# Switches left out keep a new rig's default: unassigned, except 10, which is
# Tap Tempo. A momentary switch gives up its hold function on the Core (hold
# 1 = bank A/B, 2 = footswitch mode, 4 = looper, 5 = tuner).

FS_SWITCHES = range(1, 11)
FS_MODES = ("latch", "momentary")  # the Core's ModeNew 0 and 1; 2 is a scene
FS_COLOURS = ["Off", "Green", "Dark Green", "Yellow", "Orange", "Red", "Pink", "Purple",
              "Blue", "Light Blue", "White", "Grey", "Turquoise", "Black"]
FS_FEATURES = {"Looper", "Practice Tool", "Drum Machine", "Tempo", "Metronome", "Signal Chain",
               "Mic Dry Out", "Ext Amp", "Hold Functions", "MIDI Out"}
FS_LABEL = 12  # characters; the Core takes more, but its switch display is narrow


def check_footswitches(fs, blocks):
    if not isinstance(fs, dict):
        return ['"footswitches" should map a switch number ("1" to "10") to an assignment.']
    errs = []
    for key, a in fs.items():
        where = f"Footswitch {key}"
        if key not in {str(n) for n in FS_SWITCHES}:
            errs.append(f"{where}: switches are numbered 1 to 10.")
            continue
        if not isinstance(a, dict) or not isinstance(a.get("block"), str):
            errs.append(f'{where}: expected {{"block": ...}}.')
            continue
        extra = set(a) - {"block", "param", "mode", "label", "color"}
        if extra:
            errs.append(f"{where}: unknown keys {', '.join(sorted(extra))}.")
        if a["block"] not in blocks | FS_FEATURES:
            errs.append(f"{where}: {a['block']!r} isn't in the rig's chain.")
        if a.get("mode", "latch") not in FS_MODES:
            errs.append(f'{where}: mode is "latch" or "momentary", not {a["mode"]!r}.')
        if "color" in a:
            msg = one_of(f"{where} color", a["color"], FS_COLOURS)
            if msg:
                errs.append(msg)
        label = a.get("label", "")
        if not isinstance(label, str) or len(label) > FS_LABEL:
            errs.append(f"{where}: label should be text of up to {FS_LABEL} characters.")
    return errs


def read_footswitch(values, n):
    """Switch n's assignment, from the FootSwitch object's values."""
    a = {"block": values[f"Module{n}"], "param": values[f"Operation{n}"],
         "mode": {0: "latch", 1: "momentary"}.get(values[f"ModeNew{n}"], "scene"),
         "label": values[f"FootSwitchText{n}"]}
    if 0 <= values[f"FootSwitchColour{n}"] < len(FS_COLOURS):
        a["color"] = FS_COLOURS[values[f"FootSwitchColour{n}"]]
    return a


def assign_footswitches(core, fs):
    """Set the loaded rig's footswitches and read them back. Returns mismatches."""
    problems = []
    for key, a in sorted(fs.items(), key=lambda kv: int(kv[0])):
        n, param, mode = int(key), a.get("param", "On"), a.get("mode", "latch")
        ops = [str(o) for o in core.call(hr.FOOTSWITCH, "operationList", n - 1, a["block"])]
        if param not in ops:
            problems.append(one_of(f"Footswitch {n} param", param, ops))
            continue
        # Assigning a block resets the switch's operation and label, so it
        # goes first, the same order the Core's web editor uses.
        core.put(hr.FOOTSWITCH, {f"Module{n}": a["block"]})
        hr.wait(lambda: core.get(hr.FOOTSWITCH)[f"Module{n}"] == a["block"], f"assign footswitch {n}")
        props = {f"Operation{n}": param, f"ModeNew{n}": FS_MODES.index(mode)}
        if "color" in a:
            props[f"FootSwitchColour{n}"] = FS_COLOURS.index(a["color"])
        core.put(hr.FOOTSWITCH, props)
        want = {"block": a["block"], "param": param, "mode": mode}
        if "color" in a:
            want["color"] = a["color"]
        if a.get("label"):
            want["label"] = a["label"].upper()
            core.put(hr.FOOTSWITCH, {f"UserFootSwitchText{n}": want["label"]})
            # The shown label follows the user label about half a second later.
            try:
                hr.wait(lambda: core.get(hr.FOOTSWITCH)[f"FootSwitchText{n}"] == want["label"], "label")
            except SystemExit:
                pass  # reported below
        got = read_footswitch(core.get(hr.FOOTSWITCH), n)
        wrong = [f"{k} asked {v!r}, got {got.get(k)!r}" for k, v in want.items() if got.get(k) != v]
        if wrong:
            problems.append(f"Footswitch {n}: " + ", ".join(wrong))
    return problems


def dump_footswitches(core):
    """The loaded rig's footswitches, leaving out a new rig's defaults."""
    values = core.get(hr.FOOTSWITCH)
    fs = {}
    for n in FS_SWITCHES:
        a = read_footswitch(values, n)
        if a["block"] == "Unassigned" or (n == 10 and a["block"] == "Tempo"):
            continue
        if a["mode"] == "scene":
            print(f"Note: footswitch {n} is a scene switch; scenes aren't in the file yet.", file=sys.stderr)
            continue
        if a["param"] == "On":
            del a["param"]
        if a["mode"] == "latch":
            del a["mode"]
        if values[f"UserFootSwitchText{n}"]:
            a["label"] = values[f"UserFootSwitchText{n}"]
        else:
            del a["label"]  # the Core's own short name for the block
        fs[str(n)] = a
    return fs


def update_footswitches(core, rig):
    """Load an existing rig, set its footswitches from the file, and save it."""
    name = rig["name"].strip()
    state = core.get(hr.RIGS)
    if name not in state["RigNames"]:
        fail(f"No rig named {name!r} on the Core; build it first.")
    if state["dirty"]:
        fail(f"{state['loadedName']!r} has unsaved changes. Save or discard them on the Core first.")
    hr.load(core, name)
    want = {b["block"] for b in rig["blocks"] if b}
    try:
        # The chain fills in a moment after the rig reports loaded.
        hr.wait(lambda: set(filter(None, hr.chain(core))) == want, "load the chain", tries=30)
    except SystemExit:
        fail(f"{name!r} on the Core has different blocks from the file; rebuild it instead.")
    problems = assign_footswitches(core, rig.get("footswitches", {}))
    if problems:
        hr.load(core, name, discard=True)
        fail(f"{name!r}: the Core didn't take every footswitch, so nothing was saved:\n  " + "\n  ".join(problems))
    if not core.get(hr.RIGS)["dirty"]:
        print(f"{name!r}: footswitches already match.")
        return
    if not core.call(hr.RIGS, "saveRig"):
        fail(f"The Core didn't save {name!r}.")
    hr.wait(lambda: not core.get(hr.RIGS)["dirty"], f"save {name!r}")
    print(f"{name!r}: footswitches set and saved.")


# --- signal path, split mix and expression pedal ----------------------------
#
#     "routing": "Middle Split 3-4-3",
#     "mix": {"A Level": -3, "B Level": 0},
#     "pedal": {"A": [{"block": "Mix", "param": "A <Crossfade> B", "min": 100, "max": 50}]}
#
# Changing the routing doesn't move blocks; it changes which slots sit on which
# path. From the Core's web editor (slots 1-14; A is the upper path, B the lower):
#
#     Straight            1-14 in series
#     Middle Split 3-4-3  1-3, then A 4-7 / B 8-11, then 12-14
#     Middle Split 5-3-3  1-5, then A 6-8 / B 9-11, then 12-14
#     Middle Split 7-2-3  1-7, then A 8-9 / B 10-11, then 12-14
#     Immediate Split     A 1-5 / B 6-10, then 11-14
#
# "mix" sets the split's Mix block, by the names the Core shows (A Level,
# B Level, A Pan, B Pan, Delay, Crossfade). "pedal" assigns the expression
# pedal (MIDI CC1, or one plugged into the Core): "A" and "B" are its two
# assignments, switched by its toe switch or CC14. Each entry's "min" and
# "max" are the parameter's value at heel and toe, as a percentage of its
# range; min above max runs it backwards. "mode" is Classic (the default, one
# parameter per side), Advanced (up to four) or Auto-Engage (up to two).

ROUTINGS = ["Straight", "Middle Split 3-4-3", "Middle Split 5-3-3", "Middle Split 7-2-3",
            "Immediate Split"]  # the Core's Routing 0-4; 5-9 are vocal and dual-input paths
MIX = f"{hr.PATCH}/Mix"
PEDALS = {"A": "/Evil/Engine/Pedal1", "B": "/Evil/Engine/Pedal2"}
PEDAL_MODES = {"Classic": 1, "Advanced": 4, "Auto-Engage": 2}  # mode: entries per side
PEDAL_FEATURES = {"Input", "Mix", "Output", "Looper", "Drum Machine"}


def mix_params(core):
    """The Mix block's parameters by the names the Core shows: {"A Level": "Para1Level", ...}."""
    v = core.get(MIX)
    return {label: p for label, p in zip(v["labels"], v["order"]) if label}


def check_routing(core, rig, blocks):
    errs = []
    routing = rig.get("routing", "Straight")
    msg = one_of('"routing"', routing, ROUTINGS)
    if msg:
        errs.append(msg)
    mix = rig.get("mix", {})
    if not isinstance(mix, dict):
        errs.append('"mix" should be an object of setting: value.')
    elif mix:
        if routing == "Straight":
            errs.append('"mix" only applies to a split "routing".')
        names, schema = mix_params(core), core.meta(MIX)
        for label, value in mix.items():
            if label not in names:
                errs.append(one_of("Mix", label, list(names)))
            else:
                errs += filter(None, [check_value("Mix", label, {label: schema[names[label]]}, value)])
    pedal = rig.get("pedal", {})
    if not isinstance(pedal, dict):
        return errs + ['"pedal" should be {"A": [...], "B": [...]}.']
    extra = set(pedal) - {"mode", *PEDALS}
    if extra:
        errs.append(f"pedal: unknown keys {', '.join(sorted(extra))}.")
    mode = pedal.get("mode", "Classic")
    msg = one_of("pedal mode", mode, list(PEDAL_MODES))
    if msg:
        return errs + [msg]
    for side in PEDALS:
        entries = pedal.get(side, [])
        if not isinstance(entries, list) or len(entries) > PEDAL_MODES[mode]:
            errs.append(f"pedal {side}: a list of up to {PEDAL_MODES[mode]} in {mode} mode.")
            continue
        for e in entries:
            if not isinstance(e, dict) or not isinstance(e.get("block"), str) or not isinstance(e.get("param"), str):
                errs.append(f'pedal {side}: each entry needs "block" and "param".')
                continue
            if set(e) - {"block", "param", "min", "max"}:
                errs.append(f"pedal {side}: unknown keys {', '.join(sorted(set(e) - {'block', 'param', 'min', 'max'}))}.")
            if e["block"] not in blocks | PEDAL_FEATURES:
                errs.append(f"pedal {side}: {e['block']!r} isn't in the rig's chain.")
            if e["block"] == "Mix" and routing == "Straight":
                errs.append(f"pedal {side}: the Mix block only exists in a split \"routing\".")
            for end in ("min", "max"):
                v = e.get(end, 0 if end == "min" else 100)
                if isinstance(v, bool) or not isinstance(v, (int, float)) or not 0 <= v <= 100:
                    errs.append(f"pedal {side} {end}: a percentage, 0 to 100.")
    return errs


def assign_pedal(core, pedal):
    """Assign the loaded rig's expression pedal and read it back. Returns mismatches.
    Assigning a parameter sets it to the pedal's position at once, so anything
    the pedal controls has to be set after this."""
    problems = []
    if not pedal:
        return problems
    mode = pedal.get("mode", "Classic")
    core.put(PEDALS["A"], {"PedalMode": list(PEDAL_MODES).index(mode)})
    for side, path in PEDALS.items():
        for i, e in enumerate(pedal.get(side, []), start=1):
            params = [str(p) for p in core.call(path, "paramList", i - 1, e["block"])]
            if e["param"] not in params:
                problems.append(one_of(f"pedal {side} {e['block']}", e["param"], params))
                continue
            # Like a footswitch: the block first, which picks a default parameter.
            core.put(path, {f"Module{i}": e["block"]})
            hr.wait(lambda: core.get(path)[f"Module{i}"] == e["block"], f"assign pedal {side}")
            lo, hi = e.get("min", 0) / 100, e.get("max", 100) / 100
            core.put(path, {f"Param{i}": e["param"]})
            core.put(path, {f"Min{i}": lo, f"Max{i}": hi})
            v = core.get(path)
            got = (v[f"Module{i}"], v[f"Param{i}"], v[f"Min{i}"], v[f"Max{i}"])
            if got[:2] != (e["block"], e["param"]) or not (same(got[2], lo) and same(got[3], hi)):
                problems.append(f"pedal {side}: asked for {e}, the Core has {got}")
    if core.get(PEDALS["A"])["PedalMode"] != list(PEDAL_MODES).index(mode):
        problems.append(f"pedal: couldn't set {mode} mode")
    return problems


def dump_pedal(core):
    pedal = {}
    mode = list(PEDAL_MODES)[core.get(PEDALS["A"])["PedalMode"]]
    for side, path in PEDALS.items():
        v = core.get(path)
        entries = [{"block": v[f"Module{i}"], "param": v[f"Param{i}"],
                    "min": round(v[f"Min{i}"] * 100), "max": round(v[f"Max{i}"] * 100)}
                   for i in range(1, 5) if v[f"Module{i}"] != "Unassigned"]
        if entries:
            pedal[side] = entries
    if pedal and mode != "Classic":
        pedal = {"mode": mode, **pedal}
    return pedal


def check_file(core, block, param, path, ftype):
    if not isinstance(path, str):
        return [f"{block} {param}: expected a file path, got {path!r}"]
    if path and not hr.file_exists(core, path, ftype):
        return [f"{block} {param}: {path!r} isn't on the Core."]
    return []


def check_tone3000(core, block, t3k, schema, params):
    """Problems with a block's "tone3000" entry: which model to download into
    the block's file parameter (LoadedClone) if it isn't on the Core yet."""
    where = f"{block} tone3000"
    if not isinstance(t3k, dict) or not isinstance(t3k.get("tone"), int) or not isinstance(t3k.get("model"), str):
        return [f'{where}: expected {{"tone": <tone id>, "model": "<model name>"}}']
    if set(t3k) - {"tone", "model", "file"}:
        return [f"{where}: unknown keys {', '.join(sorted(set(t3k) - {'tone', 'model', 'file'}))}"]
    if hr.file_type(schema.get("LoadedClone", {})) != hr.NAM_FILE_TYPE:
        return [f"{where}: {block!r} doesn't load NAM models."]
    if "LoadedClone" in params:
        return [f'{where}: set either "tone3000" or "LoadedClone", not both.']
    if nam_on_core(core, t3k):
        return []
    names = [m["name"] for m in hr.tone3000_models(core, t3k["tone"])]
    if t3k["model"] not in names:
        return [one_of(where, t3k["model"], names) if names else f"{where}: tone {t3k['tone']} has no models."]
    return []


def nam_on_core(core, t3k):
    """The model's file on the Core, or None. "file" names a copy that's
    already there under a name of its own; otherwise a download of the model
    is looked for in the Tone3000 folder."""
    if t3k.get("file") and hr.file_exists(core, t3k["file"], hr.NAM_FILE_TYPE):
        return t3k["file"].lstrip("/")
    name = safe_name(t3k["model"])
    for f in hr.ls(core, hr.TONE3000_FOLDER, hr.NAM_FILE_TYPE):
        if hr.saved_as(f, name):
            return f"{hr.TONE3000_FOLDER}/{f}"
    return None


def safe_name(name):
    """A model name to download under, without the characters the Core's own
    download dialog strips. The Core may change more (see hr.saved_as)."""
    return "".join("_" if ch in '<>:"/\\|?*' else ch for ch in name).strip()[:200]


def read_rig(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        fail(f"Can't read {path}: {e}")


# --- building --------------------------------------------------------------

def same(a, b):
    if isinstance(a, float) or isinstance(b, float):
        return abs(float(a) - float(b)) < 1e-3
    return a == b


def apply_settings(core, block, params):
    """Write a block's parameters and read them back. Returns mismatches."""
    data = hr.serialize(core, block)
    children = hr.params(data)
    for param, value in params.items():
        if param not in children:
            # In the schema but not in the block's saved settings: the Core
            # wouldn't store it with the rig.
            return [f"{block} {param}: the Core doesn't save this parameter with a rig"]
        # Tag the value by its own type: a delay time is a number with Sync
        # off and a note value ("1/4") with it on.
        children[param] = hr.encode(value, children[param])
    hr.deserialize(core, block, data)
    back = hr.params(hr.serialize(core, block))
    return [f"{block} {p}: asked for {v!r}, the Core has {back[p][hr.field(back[p])]!r}"
            for p, v in params.items() if not same(back[p][hr.field(back[p])], v)]


def file_params(core, block, settings):
    schema = core.meta(hr.block_path(block)) or {}
    return [p for p in settings if hr.file_type(schema.get(p, {})) is not None]


def fetch_models(core, rig):
    """The NAM file for each block with a "tone3000" entry, by block name,
    downloading the ones the Core doesn't have yet."""
    paths = {}
    for b in rig["blocks"]:
        t3k = (b or {}).get("tone3000")
        if not t3k:
            continue
        path = nam_on_core(core, t3k)
        if not path:
            model = next(m for m in hr.tone3000_models(core, t3k["tone"]) if m["name"] == t3k["model"])
            print(f"Downloading {t3k['model']!r} from Tone3000 (tone {t3k['tone']})...")
            path = hr.tone3000_download(core, model, safe_name(t3k["model"]))
        paths[b["block"]] = path
    return paths


def build(core, rig):
    name = rig["name"].strip()
    state = core.get(hr.RIGS)
    if name in state["RigNames"]:
        fail(f"A rig named {name!r} already exists. Rename it on the Core, or change \"name\" in the file.")
    if state["dirty"]:
        fail(f"{state['loadedName']!r} has unsaved changes. Save or discard them on the Core first.")
    start = state["loadedName"]
    types = hr.module_types(core)
    models = fetch_models(core, rig)

    saved = False
    try:
        if not core.call(hr.RIGS, "makeNewRig", -1):
            fail("The Core wouldn't start a new rig.")
        hr.wait(lambda: core.get(hr.RIGS)["loadedName"] == "" and not any(hr.chain(core, types)),
                "start a new rig")
        for slot, b in enumerate(rig["blocks"]):
            if b is not None:
                core.call(hr.CHAIN, "setModuleTypeInternal", slot, types.index(b["block"]))
        want = [None if b is None else b["block"] for b in rig["blocks"]]
        want += [None] * (hr.SLOTS - len(want))
        hr.wait(lambda: hr.chain(core, types) == want, "place the blocks")
        routing = ROUTINGS.index(rig.get("routing", "Straight"))
        core.put(hr.CHAIN, {"Routing": routing})
        hr.wait(lambda: core.get(hr.CHAIN)["Routing"] == routing, "set the signal path")

        problems = []
        for b in rig["blocks"]:
            if b is None:
                continue
            settings = dict(b.get("set", {}))
            if "tone3000" in b:
                settings["LoadedClone"] = models[b["block"]]
            files = file_params(core, b["block"], settings)
            # File paths run from the top of the Core's storage, with no leading
            # slash: with one, the Core finds nothing.
            settings.update({p: settings[p].lstrip("/") for p in files})
            if settings:
                problems += apply_settings(core, b["block"], settings)
            if any(settings[p] for p in files):
                path = hr.block_path(b["block"])
                try:
                    hr.wait(lambda: not core.get(path).get("FileMissing"), "load the files")
                except SystemExit:
                    problems.append(f"{b['block']}: the Core couldn't load {core.get(path)['FileMissing']!r}")
            if "on" in b:
                core.put(hr.block_path(b["block"]), {"On": b["on"]})
                if core.get(hr.block_path(b["block"]))["On"] != b["on"]:
                    problems.append(f"{b['block']}: couldn't switch it {'on' if b['on'] else 'off'}")
        problems += assign_footswitches(core, rig.get("footswitches", {}))
        problems += assign_pedal(core, rig.get("pedal", {}))
        if rig.get("mix"):
            names = mix_params(core)
            problems += apply_settings(core, "Mix", {names[k]: v for k, v in rig["mix"].items()})
        if problems:
            fail("The Core didn't take every setting, so nothing was saved:\n  " + "\n  ".join(problems))

        if not core.call(hr.RIGS, "saveRigAs", name, -1):
            fail(f"The Core didn't save {name!r}.")
        def saved_ok():
            s = core.get(hr.RIGS)
            return s["loadedName"] == name and not s["dirty"] and name in s["RigNames"]
        hr.wait(saved_ok, f"save {name!r}")
        saved = True
    finally:
        if not saved and start and core.get(hr.RIGS)["loadedName"] != start:
            hr.load(core, start, discard=True)
    placed = sum(b is not None for b in rig["blocks"])
    print(f"Built {name!r}: {placed} blocks. It's loaded on the Core now.")


def build_all(core, rigs, skip_existing):
    """Build several rigs, then go back to the rig that was loaded before."""
    names = core.get(hr.RIGS)["RigNames"]
    if skip_existing:
        for r in rigs:
            if r["name"].strip() in names:
                print(f"Skipping {r['name']!r}: already on the Core.")
        rigs = [r for r in rigs if r["name"].strip() not in names]
    start = core.get(hr.RIGS)["loadedName"]
    for rig in rigs:
        build(core, rig)
    if len(rigs) > 1 and start:
        hr.load(core, start)
        print(f"Back on {start!r}.")


# --- dumping ---------------------------------------------------------------

def dump(core, name):
    """The loaded rig (loading it first if need be) as a rig file."""
    state = core.get(hr.RIGS)
    if name not in state["RigNames"]:
        near = difflib.get_close_matches(name, state["RigNames"], n=3)
        fail(f"No rig named {name!r}." + (f" Did you mean {' or '.join(map(repr, near))}?" if near else ""))
    start = state["loadedName"]
    if start != name:
        if state["dirty"]:
            fail(f"{start!r} has unsaved changes, and dumping {name!r} means loading it. "
                 "Save or discard them on the Core first.")
        hr.load(core, name)
    elif state["dirty"]:
        print(f"Note: {name!r} has unsaved changes; the file gets them, not the saved rig.", file=sys.stderr)
    try:
        slots = hr.chain(core)
        while slots and slots[-1] is None:
            slots.pop()
        blocks = []
        for block in slots:
            if block is None:
                blocks.append(None)
                continue
            children = hr.params(hr.serialize(core, block))
            entry = {"block": block}
            props = core.get(hr.block_path(block))
            if "On" in props:
                entry["on"] = props["On"]
            entry["set"] = {p: c[hr.field(c)] for p, c in children.items()}
            if entry["set"].get("DoubleMode"):
                print(f"Note: {block} has Double Mode on; only its first side is in the file.", file=sys.stderr)
                entry["set"]["DoubleMode"] = False
            blocks.append(entry)
        routing = core.get(hr.CHAIN)["Routing"]
        mix = {}
        if 0 < routing < len(ROUTINGS):
            labels = {p: label for label, p in mix_params(core).items()}
            mix = {labels[p]: c[hr.field(c)] for p, c in hr.params(hr.serialize(core, "Mix")).items()
                   if p in labels}
        elif routing:
            print(f"Note: {name!r} uses a vocal or dual-input signal path; the file has it as Straight.",
                  file=sys.stderr)
        pedal = dump_pedal(core)
        # A parameter the pedal controls is wherever the pedal last left it.
        for e in pedal.get("A", []) + pedal.get("B", []):
            if e["block"] == "Mix":
                mix.pop("Crossfade" if e["param"] == "A <Crossfade> B" else e["param"], None)
        footswitches = dump_footswitches(core)
    finally:
        if start != name and start:
            hr.load(core, start)
    rig = {"name": name}
    if 0 < routing < len(ROUTINGS):
        rig["routing"] = ROUTINGS[routing]
        rig["mix"] = mix
    rig["blocks"] = blocks
    if pedal:
        rig["pedal"] = pedal
    if footswitches:
        rig["footswitches"] = footswitches
    return rig


def format_rig(rig):
    """JSON with one line per block's settings, so files diff well."""
    lines = ["{", f'  "name": {json.dumps(rig["name"], ensure_ascii=False)},']
    if rig.get("note"):
        lines.append(f'  "note": {json.dumps(rig["note"], ensure_ascii=False)},')
    for key in ("routing", "mix", "pedal"):
        if rig.get(key):
            lines.append(f'  "{key}": {json.dumps(rig[key], ensure_ascii=False)},')
    lines.append('  "blocks": [')
    rows = []
    for b in rig["blocks"]:
        if b is None:
            rows.append("    null")
            continue
        head = {k: v for k, v in b.items() if k != "set"}
        if not b.get("set"):
            rows.append("    " + json.dumps(head, ensure_ascii=False))
            continue
        inner = [f"      {json.dumps(p, ensure_ascii=False)}: {json.dumps(v, ensure_ascii=False)}"
                 for p, v in b["set"].items()]
        rows.append("    " + json.dumps(head, ensure_ascii=False)[:-1] + ', "set": {\n'
                    + ",\n".join(inner) + "\n    }}")
    lines.append(",\n".join(rows))
    fs = rig.get("footswitches")
    if not fs:
        return "\n".join(lines + ["  ]", "}"]) + "\n"
    lines += ["  ],", '  "footswitches": {']
    lines.append(",\n".join(f"    {json.dumps(k)}: {json.dumps(v, ensure_ascii=False)}"
                            for k, v in sorted(fs.items(), key=lambda kv: int(kv[0]))))
    return "\n".join(lines + ["  }", "}"]) + "\n"


# --- listing blocks --------------------------------------------------------

def list_blocks(core, category):
    cats = [str(c) for c in core.get(hr.BLOCKS)["BlockSelectorCategoriesForDisplay"]]
    keys = [str(c) for c in core.get(hr.BLOCKS)["BlockSelectorCategories"]]
    for key, shown in zip(keys, cats):
        if category and category.lower() not in (key.lower(), shown.lower()):
            continue
        names = core.call(hr.BLOCKS, "categoryBlocks", key, False)
        print(f"{shown}: {', '.join(map(str, names))}")


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0],
                                 formatter_class=argparse.RawDescriptionHelpFormatter,
                                 epilog="\n".join(__doc__.splitlines()[1:]))
    ap.add_argument("--core", default="headrushcore.local", help="Core address (default headrushcore.local)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("dump", help="save a rig on the Core to a file")
    p.add_argument("rig")
    p.add_argument("-o", "--out", help="file to write (default: print it)")
    p = sub.add_parser("check", help="check rig files against the Core without changing anything")
    p.add_argument("files", nargs="+")
    p = sub.add_parser("build", help="create rigs on the Core from files")
    p.add_argument("files", nargs="+")
    p.add_argument("--skip-existing", action="store_true",
                   help="skip files whose rig is already on the Core instead of stopping")
    p = sub.add_parser("footswitches", help="set the footswitches of rigs already on the Core from their files")
    p.add_argument("files", nargs="+")
    p = sub.add_parser("blocks", help="list the blocks the Core has, by category")
    p.add_argument("category", nargs="?")
    args = ap.parse_args()
    core = hr.Core(args.core)

    if args.cmd == "dump":
        text = format_rig(dump(core, args.rig))
        if args.out:
            Path(args.out).write_text(text, encoding="utf-8", newline="\n")
            print(f"Wrote {args.out}")
        else:
            sys.stdout.write(text)
    elif args.cmd == "footswitches":
        rigs = [read_rig(f) for f in args.files]
        bad = [f"{f}:\n  " + "\n  ".join(errs) for f, rig in zip(args.files, rigs)
               if (errs := check_footswitches(rig.get("footswitches", {}),
                                              {b["block"] for b in rig.get("blocks", []) if b}))]
        if bad:
            fail("\n".join(bad))
        start = core.get(hr.RIGS)["loadedName"]
        for rig in rigs:
            update_footswitches(core, rig)
        if len(rigs) > 1 and start:
            hr.load(core, start)
            print(f"Back on {start!r}.")
    elif args.cmd in ("check", "build"):
        rigs = {f: read_rig(f) for f in args.files}
        bad = []
        for f, rig in rigs.items():
            errs = check(core, rig)
            if errs:
                bad.append(f"{f}:\n  " + "\n  ".join(errs))
            elif args.cmd == "check":
                print(f"{f}: OK")
        if bad:
            fail("\n".join(bad))
        if args.cmd == "build":
            build_all(core, list(rigs.values()), args.skip_existing)
    else:
        list_blocks(core, args.category)


if __name__ == "__main__":
    try:
        main()
    except OSError as e:
        sys.exit(f"Can't reach the Core: {e}. Is HeadRush Remote on, and is the address right?")
