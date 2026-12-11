"""A small client for the HeadRush Core's web API (the one its web editor uses).

Global Settings > HeadRush Remote must be on. No authentication; everything is
JSON over HTTP on the local network.

    GET  /api/v1/object-properties<path>          property values
    PUT  /api/v1/object-properties<path>          set properties (JSON object)
    GET  /api/v1/object-meta<path>                property schema
    POST /api/v1/object-method<path>/<method>     {"arguments": [...]}
"""

import json
import time
import urllib.error
import urllib.request

RIGS = "/Evil/API/Rigs"
SAVE_DIALOG = "/Evil/API/RigSaveDialog"
BLOCKS = "/Evil/API/Blocks"
CHAIN = "/Evil/Engine/Patch/Chain"
RIG = "/Evil/Engine/Patch/Rig"
PATCH = "/Evil/Engine/Patch"
FOOTSWITCH = "/Evil/Engine/FootSwitch"
FILES = "/Evil/API/FileAccess"
TONE3000 = "/Evil/API/Tone3000"
SLOTS = 14
LOAD_SETTLE = 1.0  # seconds to wait after a rig load (see load)
NAM_FILE_TYPE = 9  # the Core's file type number for .nam models
TONE3000_FOLDER = "Neural Amp Modeler/Tone 3000"  # where the Core saves downloads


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

    def meta(self, obj):
        """The schema of an object's properties, or None if it doesn't exist."""
        try:
            return self._req("GET", f"/object-meta{obj}")["properties"]
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            raise

    def call(self, obj, method, *args):
        return self._req("POST", f"/object-method{obj}/{method}", {"arguments": list(args)})["methodReturnValue"]


def wait(pred, what, tries=60):
    """Poll until pred() is true: the Core does most things asynchronously."""
    for _ in range(tries):
        if pred():
            return
        time.sleep(0.1)
    raise SystemExit(f"Timed out waiting for the Core to {what}.")


def rig_index(core):
    v = core.get(RIGS)
    return {name: (rid, sr) for name, rid, sr in zip(v["RigNames"], v["RigIds"], v["RigSrIds"])}


def load(core, name, discard=False):
    """Load a rig by name. With discard, drop unsaved changes to the loaded rig
    (the Core asks first, the same as its own screen does)."""
    state = core.get(RIGS)
    if state["loadedName"] == name and not state["dirty"]:
        return  # the Core refuses to load the rig it's on
    rid, sr = rig_index(core)[name]
    if not core.call(RIGS, "loadRigConfirm", rid, sr):
        raise SystemExit(f"The Core refused to load {name!r}.")
    if discard:
        time.sleep(0.3)
        if core.get(SAVE_DIALOG).get("displayDialog"):
            core.call(SAVE_DIALOG, "discard")
    # loadedName switches about half a second before the rig's own settings
    # (MIDI Out among them); Rig.PresetName switches with those.
    wait(lambda: core.get(RIGS)["loadedName"] == name and core.get(RIG)["PresetName"] == name,
         f"load {name!r}")
    # The footswitch assignments trail PresetName: for up to about 0.25 s they
    # still show the previous rig's. Nothing marks when they've caught up.
    time.sleep(LOAD_SETTLE)


def block_path(name):
    """The object holding a block's settings: "Eleven Reverb" -> .../Eleven_Reverb."""
    return f"{PATCH}/{name.replace(' ', '_')}"


def module_types(core):
    """Block names, indexed by the Core's module type number (0 = empty slot)."""
    return [str(n) for n in core.get(BLOCKS)["ModuleTypes"]]


def chain(core, types=None):
    """The loaded rig's signal chain: a block name per slot, None if empty."""
    types = types or module_types(core)
    c = core.get(CHAIN)
    out = [types[int(c[f"ModuleType{i}"])] for i in range(1, SLOTS + 1)]
    return [None if n == types[0] else n for n in out]


def serialize(core, block):
    """A block's settings: {"data": {<kind>: {"children": {param: {"type": t,
    <field>: value}}, ...}}}. <kind> is the block without its instance
    number ("Gate 2" serializes as "Gate"). Hand it back to deserialize."""
    return json.loads(core.call(BLOCKS, "serializeBlock", block, False))


def params(blob):
    """The {param: {"type": t, <field>: value}} inside a serialized block."""
    (body,) = blob["data"].values()
    return body["children"]


def deserialize(core, block, blob):
    core.call(BLOCKS, "deserializeBlock", block, False, json.dumps(blob))


def kind(value):
    return bool if isinstance(value, bool) else str if isinstance(value, str) else float


def encode(value, current):
    """`value` in serialized form, replacing the parameter's `current` entry.

    Keeps the Core's own type tag when the value is the same kind as before
    (files are tagged 8, other text 4). Re-tags when the kind changes: a delay
    time is a number with Sync off and a note value ("1/4") with it on.
    """
    f = field(current)
    if kind(value) is kind(current[f]):
        return {**current, f: value}
    if isinstance(value, bool):
        return {"type": 1, "state": value}
    if isinstance(value, str):
        return {"type": 4, "string": value}
    return {"type": 0, "value": value}


def field(child):
    """The key that holds a serialized parameter's value ("value", "state", "string")."""
    return next(k for k in child if k != "type")


# --- files on the Core -------------------------------------------------------
#
# File parameters (an IR, a NAM model, an amp clone) hold a path from the top
# of the Core's storage, with no leading slash:
# "Impulse Responses/HeadRush/Jr112/Jr112_57_Room.wav". With a leading slash
# the Core finds nothing. The block's FileMissing property is empty once the
# file has loaded, and names the file (or says "No Files") otherwise.

def file_type(prop):
    """The Core's file type number for a file parameter's schema, else None."""
    t = prop.get("x-options", {}).get("fileType")
    return None if t is None else int(t)


def ls(core, folder, ftype):
    """File names (no folders) of type `ftype` in `folder`; folders with ftype 0."""
    return [str(n) for n in core.call(FILES, "ls", folder.strip("/"), ftype)]


def file_exists(core, path, ftype):
    folder, _, name = path.strip("/").rpartition("/")
    return name in ls(core, folder, ftype)


def tone3000(core, method, *args):
    """Call the Core's Tone3000 client. Errors come back inside a JSON reply."""
    reply = json.loads(core.call(TONE3000, method, *args))
    if not reply.get("success"):
        raise SystemExit(f"Tone3000 {method} failed: {reply.get('errorMessage') or 'no reason given'}. "
                         "Is the Core signed in to Tone3000 (its web editor, Tone 3000 tab)?")
    return reply.get("result")


def tone3000_models(core, tone):
    """The models in a Tone3000 tone, newest architecture (A2) first."""
    for arch in (2, 1):
        models = tone3000(core, "fetchModels", json.dumps({"toneId": tone, "architecture": arch}))
        if models:
            return models
    return []


def tone3000_download(core, model, name):
    """Have the Core download a model into TONE3000_FOLDER and wait until it's
    there. Returns the file's path. The Core picks the file name itself
    (it turns "+" into "_", for one), so this looks for the new file rather
    than guessing its name."""
    before = set(ls(core, TONE3000_FOLDER, NAM_FILE_TYPE))
    tone3000(core, "downloadModelToDevice", model["id"], model["url"], name)
    new = []
    wait(lambda: new.extend(set(ls(core, TONE3000_FOLDER, NAM_FILE_TYPE)) - before) or new,
         f"download {name!r}", tries=600)
    time.sleep(1)  # listed as soon as it's created; give the write a moment
    return f"{TONE3000_FOLDER}/{new[0]}"


def saved_as(file, name):
    """Whether `file` is how the Core would save a download called `name`:
    the same, except that punctuation may have become "_"."""
    stem = file[:-4] if file.lower().endswith(".nam") else file
    return len(stem) == len(name) and all(
        a == b or (a == "_" and not b.isalnum()) for a, b in zip(stem, name))
