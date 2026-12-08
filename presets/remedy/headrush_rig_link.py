"""Link HeadRush Core rigs to the MIDI Captain's RIGS page, both ways.

    python presets/remedy/headrush_rig_link.py "Clean Rig" "Crunch" "Lead"
    python presets/remedy/headrush_rig_link.py --unlink "Clean Rig" "Crunch"
    python presets/remedy/headrush_rig_link.py --list

The n-th rig named becomes RIG n on the RIGS page (headrush-core.json sends
Program Change n-1 from RIG n). For each rig this:

1. sets its MIDI PROG number to n, so RIG n on the MIDI Captain loads it;
2. attaches a MIDI Out preset "MC RIG n" (created once, shared) that sends
   Program Change n-1 whenever the rig loads, so the MIDI Captain lights RIG n
   however you got there: from the Core's own switches, its screen, the web
   editor, or NEXT/PREV RIG;
3. saves the rig.

The second part needs the Core's MIDI OUT cabled to the MIDI Captain's MIDI IN.

It talks to the Core's web API (Global Settings > HeadRush Remote must be on),
does what the Core's own web editor does, and touches nothing else. It loads
each rig to edit it, so it refuses to start if the loaded rig has unsaved
changes, and it reloads the rig you started on when it's done.
"""

import argparse
import json
import sys
import time
import urllib.request

PRESET = "MC RIG {n}"
MAX_RIGS = 8
CHANNEL = 1  # the Core's MIDI Out channel; the MIDI Captain listens on all


class Core:
    def __init__(self, host):
        self.base = f"http://{host}/api/v1"

    def _req(self, method, path, body=None):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(self.base + path, data=data, method=method,
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=15) as r:
            raw = r.read()
        return json.loads(raw) if raw else None

    def get(self, obj):
        return self._req("GET", f"/object-properties{obj}")

    def put(self, obj, props):
        self._req("PUT", f"/object-properties{obj}", props)

    def call(self, obj, method, *args):
        return self._req("POST", f"/object-method{obj}/{method}", {"arguments": list(args)})["methodReturnValue"]


RIGS, RIG, MIDI_OUT = "/Evil/API/Rigs", "/Evil/Engine/Patch/Rig", "/Evil/Engine/MIDIOutCtrl"


def rig_index(core):
    v = core.get(RIGS)
    return {name: (rid, sr) for name, rid, sr in zip(v["RigNames"], v["RigIds"], v["RigSrIds"])}


def load(core, rigs, name):
    rid, sr = rigs[name]
    if not core.call(RIGS, "loadRigConfirm", rid, sr):
        raise SystemExit(f"The Core refused to load {name!r}.")
    for _ in range(50):  # loading is asynchronous
        if core.get(RIGS)["loadedName"] == name:
            return
        time.sleep(0.1)
    raise SystemExit(f"Timed out loading {name!r}.")


def ensure_preset(core, n):
    """The shared MIDI Out preset for RIG n: Program Change n-1 on CHANNEL."""
    name = PRESET.format(n=n)
    if name not in core.call(MIDI_OUT, "presets"):
        core.call(MIDI_OUT, "loadPreset", "", False)  # start from an empty buffer
        props = {f"Type{i}": 0 for i in range(1, 6)}
        props.update({"Type1": 1, "Chan1": CHANNEL, "Val11": n - 1})
        core.put(MIDI_OUT, props)
        if not core.call(MIDI_OUT, "createPreset", name):
            raise SystemExit(f"Couldn't create MIDI Out preset {name!r}.")
        print(f"  created MIDI Out preset {name!r} (Program Change {n - 1})")
    return name


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("rigs", nargs="*", help=f"rig names in RIGS-page order (up to {MAX_RIGS})")
    ap.add_argument("--unlink", action="store_true", help="remove the MIDI PROG number and MIDI Out from these rigs")
    ap.add_argument("--list", action="store_true", help="show rigs and their MIDI PROG numbers")
    ap.add_argument("--core", default="headrushcore.local", help="Core address (default headrushcore.local)")
    args = ap.parse_args()
    core = Core(args.core)

    if args.list:
        v = core.get(RIGS)
        print(f"Loaded: {v['loadedName']} (MIDI PROG {v['loadedProgMIDICC']})")
        print("\n".join(f"  {n}" for n in v["RigNames"]))
        return
    if not args.rigs or len(args.rigs) > MAX_RIGS:
        ap.error(f"name 1 to {MAX_RIGS} rigs")

    rigs = rig_index(core)
    missing = [r for r in args.rigs if r not in rigs]
    if missing:
        raise SystemExit(f"No rig named {', '.join(map(repr, missing))}. Try --list.")
    state = core.get(RIGS)
    if state["dirty"]:
        raise SystemExit(f"{state['loadedName']!r} has unsaved changes. Save or discard them on the Core first.")
    start = state["loadedName"]

    try:
        for n, name in enumerate(args.rigs, start=1):
            load(core, rigs, name)
            if args.unlink:
                core.put(RIGS, {"loadedProgMIDICC": -1})
                core.put(RIG, {"MIDIOut": "--"})
                what = "unlinked"
            else:
                free = core.get(RIGS)["availableProgMIDICC"]
                current = core.get(RIGS)["loadedProgMIDICC"]
                # The Core numbers MIDI PROG from 0 in the API (0 = "1" on screen).
                prog = n - 1
                if current != prog and prog not in free:
                    print(f"  {name}: MIDI PROG {n} belongs to another rig; leaving this rig's number alone")
                else:
                    core.put(RIGS, {"loadedProgMIDICC": prog})
                core.put(RIG, {"MIDIOut": ensure_preset(core, n)})
                what = f"RIG {n}"
            if not core.call(RIGS, "saveRig"):
                raise SystemExit(f"The Core didn't save {name!r}.")
            print(f"{name}: {what}")
    finally:
        if start in rigs and core.get(RIGS)["loadedName"] != start:
            load(core, rigs, start)


if __name__ == "__main__":
    try:
        main()
    except OSError as e:
        sys.exit(f"Can't reach the Core: {e}. Is HeadRush Remote on, and is the address right?")
