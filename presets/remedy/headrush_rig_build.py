"""Build HeadRush Core rigs from files, and save rigs to files.

    python presets/remedy/headrush_rig_build.py dump "My Rig" -o my_rig.json
    python presets/remedy/headrush_rig_build.py check my_rig.json
    python presets/remedy/headrush_rig_build.py build my_rig.json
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
    unknown_keys = {k for k in rig if k not in ("name", "blocks", "note")}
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
    return errs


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
    finally:
        if start != name and start:
            hr.load(core, start)
    return {"name": name, "blocks": blocks}


def format_rig(rig):
    """JSON with one line per block's settings, so files diff well."""
    lines = ["{", f'  "name": {json.dumps(rig["name"], ensure_ascii=False)},']
    if rig.get("note"):
        lines.append(f'  "note": {json.dumps(rig["note"], ensure_ascii=False)},')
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
    lines += ["  ]", "}"]
    return "\n".join(lines) + "\n"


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
