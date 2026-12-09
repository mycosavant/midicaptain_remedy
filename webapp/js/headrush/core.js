// HeadRush Core rig linking, over the Core's web API through serve.mjs's
// /core/<address>/ proxy (the Core sends no CORS headers).
//
// Linking rig R to Program Change p does what headrush_rig_link.py does:
// set R's MIDI PROG number to p, so the MIDI Captain's button loads it, and
// attach a MIDI Out preset "MC RIG <p+1>" that sends Program Change p when R
// loads, so the MIDI Captain lights that button however the rig was chosen.
//
// The Core lets two rigs hold the same PROG number, and then the Program
// Change loads whichever it finds first. So before giving p to R, whoever
// holds p loses it. The API can't say which rig holds a number without
// loading rigs one by one, so this remembers what it linked and only scans
// when it has to.

const RIGS = "/Evil/API/Rigs";
const RIG = "/Evil/Engine/Patch/Rig";
const MIDI_OUT = "/Evil/Engine/MIDIOutCtrl";
const MIDI_SETTINGS = "/Evil/Engine/Settings/Midi";
const OUT_CHANNEL = 1; // the MIDI Captain listens on every channel
const NO_OUT = "--";

export const presetName = (program) => `MC RIG ${program + 1}`;

export class CoreError extends Error {}

export class Core {
  /** `origin` is for callers outside the page (tests); the page leaves it out. */
  constructor(host, origin = "") {
    this.host = host.trim();
    this.base = `${origin}/core/${encodeURIComponent(this.host)}/api/v1`;
  }

  async _req(method, path, body) {
    let res;
    try {
      res = await fetch(this.base + path, {
        method,
        headers: { "X-Remedy": "1", "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new CoreError("The editor's server stopped answering.");
    }
    const text = await res.text();
    const json = (() => {
      try {
        return text ? JSON.parse(text) : null;
      } catch {
        return undefined;
      }
    })();
    if (json === undefined && res.status === 404)
      throw new CoreError("This page isn't served by the webapp's own server, which talking to the Core needs. Start it with: node webapp/serve.mjs");
    if (!res.ok) throw new CoreError(json?.error ?? `The Core answered ${res.status}.`);
    return json;
  }

  get(obj) {
    return this._req("GET", `/object-properties${obj}`);
  }
  put(obj, props) {
    return this._req("PUT", `/object-properties${obj}`, props);
  }
  async call(obj, method, ...args) {
    return (await this._req("POST", `/object-method${obj}/${method}`, { arguments: args })).methodReturnValue;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Whether `name` is fully loaded. loadedName and the PROG number switch about
 * half a second before the rig's own settings (MIDI Out among them), and
 * Rig.PresetName switches with those, so both have to match before reading
 * or writing the rig.
 */
async function isLoaded(core, name) {
  const [r, rig] = await Promise.all([core.get(RIGS), core.get(RIG)]);
  return r.loadedName === name && rig.PresetName === name;
}

async function until(pred, what, tries = 60) {
  for (let i = 0; i < tries; i++) {
    if (await pred()) return;
    await sleep(100);
  }
  throw new CoreError(`Timed out waiting for the Core to ${what}.`);
}

/** What the panel needs to show: rigs, what's loaded, which numbers are taken. */
export async function readCore(core) {
  const [r, midi] = await Promise.all([core.get(RIGS), core.get(MIDI_SETTINGS)]);
  const available = new Set(r.availableProgMIDICC);
  return {
    rigs: r.RigNames.map(String),
    loaded: r.loadedName,
    loadedProgram: r.loadedProgMIDICC,
    dirty: r.dirty,
    receivesProgramChange: !!midi.ReceiveProgramChange,
    // The loaded rig's own number shows as available, so check it separately.
    taken: (p) => !available.has(p) || r.loadedProgMIDICC === p,
  };
}

export const enableProgramChange = (core) => core.put(MIDI_SETTINGS, { ReceiveProgramChange: true });

class Session {
  constructor(core, onStep) {
    this.core = core;
    this.step = onStep ?? (() => {});
  }

  async index() {
    const r = await this.core.get(RIGS);
    this.ids = new Map(r.RigNames.map((n, i) => [String(n), [r.RigIds[i], r.RigSrIds[i]]]));
    return r;
  }

  async load(name) {
    const r = await this.core.get(RIGS);
    if (r.loadedName === name && !r.dirty) return;
    const id = this.ids.get(name);
    if (!id) throw new CoreError(`No rig named "${name}" on the Core.`);
    // Right after a save the Core can turn a load down; give it a moment.
    let accepted = false;
    for (let i = 0; i < 5 && !accepted; i++) {
      if (i) await sleep(300);
      accepted = await this.core.call(RIGS, "loadRigConfirm", ...id);
    }
    if (!accepted) throw new CoreError(`The Core refused to load "${name}".`);
    await until(() => isLoaded(this.core, name), `load "${name}"`);
  }

  async program() {
    return (await this.core.get(RIGS)).loadedProgMIDICC;
  }

  async save(name) {
    if (!(await this.core.call(RIGS, "saveRig"))) throw new CoreError(`The Core didn't save "${name}".`);
    await until(async () => !(await this.core.get(RIGS)).dirty, `save "${name}"`);
  }

  /** Take Program Change `program` away from the loaded rig `name`. */
  async release(name, program) {
    let changed = false;
    if ((await this.program()) === program) {
      await this.core.put(RIGS, { loadedProgMIDICC: -1 });
      changed = true;
    }
    const out = (await this.core.get(RIG)).MIDIOut;
    if (out === presetName(program)) {
      await this.core.put(RIG, { MIDIOut: NO_OUT });
      changed = true;
    }
    if (changed) await this.save(name);
    return changed;
  }

  async ensurePreset(program) {
    const name = presetName(program);
    if ((await this.core.call(MIDI_OUT, "presets")).includes(name)) return name;
    await this.core.call(MIDI_OUT, "loadPreset", "", false); // start from an empty buffer
    const props = {};
    for (let i = 1; i <= 5; i++) props[`Type${i}`] = 0;
    Object.assign(props, { Type1: 1, Chan1: OUT_CHANNEL, Val11: program }); // 1 = Program Change
    await this.core.put(MIDI_OUT, props);
    if (!(await this.core.call(MIDI_OUT, "createPreset", name))) throw new CoreError(`Couldn't create MIDI Out preset "${name}".`);
    return name;
  }

  /**
   * Find which rig holds each of `programs`, trying `hints` (program -> rig)
   * first, then every rig in order. Returns program -> rig for those found.
   */
  async findHolders(programs, hints, skip) {
    const want = new Set(programs);
    const found = new Map();
    const note = async (name) => {
      const p = await this.program();
      if (want.has(p)) {
        found.set(p, name);
        want.delete(p);
      }
    };
    for (const p of [...want]) {
      const name = hints.get(p);
      if (name && this.ids.has(name) && !skip.has(name) && want.has(p)) {
        this.step({ kind: "check", rig: name });
        await this.load(name);
        await note(name);
      }
    }
    const names = [...this.ids.keys()].filter((n) => !skip.has(n));
    for (let i = 0; i < names.length && want.size; i++) {
      this.step({ kind: "scan", rig: names[i], index: i + 1, of: names.length });
      await this.load(names[i]);
      await note(names[i]);
    }
    return found;
  }
}

/**
 * Apply a plan. `assign`: program -> rig name, the rigs to link. `release`:
 * program -> rig name, links to undo (a slot that was emptied). `hints`:
 * program -> rig name, what this browser linked before. `onStep` gets
 * progress events. Returns the links now on the Core (program -> rig).
 *
 * Refuses to start while the loaded rig has unsaved changes, and reloads the
 * starting rig at the end, even on failure.
 */
export async function applyLinks(core, { assign, release = new Map(), hints = new Map() }, onStep) {
  const s = new Session(core, onStep);
  const start = await s.index();
  if (start.dirty) throw new CoreError(`"${start.loadedName}" has unsaved changes. Save or discard them on the Core first.`);
  const rigs = [...assign.values()];
  if (new Set(rigs).size !== rigs.length) throw new CoreError("The same rig is picked for two buttons.");
  for (const name of [...rigs, ...release.values()])
    if (!s.ids.has(name)) throw new CoreError(`No rig named "${name}" on the Core.`);

  // Read before changing anything: the Core updates its list of free numbers
  // a moment after each save, so reading it mid-run can be stale.
  const before = await readCore(core);
  const busy = [...assign.keys()].filter((p) => before.taken(p) && !release.has(p));

  const linked = new Map();
  try {
    for (const [p, name] of release) {
      s.step({ kind: "release", rig: name, program: p });
      await s.load(name);
      await s.release(name, p);
    }

    // Numbers we're about to hand out that some rig already holds.
    if (busy.length) {
      const holders = await s.findHolders(busy, hints, new Set());
      for (const [p, holder] of holders) {
        if (assign.get(p) === holder) continue; // already the right rig
        s.step({ kind: "release", rig: holder, program: p });
        await s.load(holder);
        await s.release(holder, p);
      }
    }

    for (const [p, name] of assign) {
      s.step({ kind: "link", rig: name, program: p });
      await s.load(name);
      await core.put(RIGS, { loadedProgMIDICC: p });
      await core.put(RIG, { MIDIOut: await s.ensurePreset(p) });
      await s.save(name);
      const [prog, out] = [await s.program(), (await core.get(RIG)).MIDIOut];
      if (prog !== p || out !== presetName(p))
        throw new CoreError(`"${name}" didn't keep its settings (PROG ${prog}, MIDI Out ${out}).`);
      linked.set(p, name);
    }
  } finally {
    s.step({ kind: "restore", rig: start.loadedName });
    await s.load(start.loadedName).catch(() => {});
  }
  s.step({ kind: "done" });
  return linked;
}

/**
 * Which rig holds each of `programs`, by loading rigs one by one. Slow
 * (every rig loads in turn) and audible; reloads the starting rig after.
 */
export async function scanLinks(core, programs, onStep) {
  const s = new Session(core, onStep);
  const start = await s.index();
  if (start.dirty) throw new CoreError(`"${start.loadedName}" has unsaved changes. Save or discard them on the Core first.`);
  try {
    const state = await readCore(core);
    return await s.findHolders(programs.filter((p) => state.taken(p)), new Map(), new Set());
  } finally {
    await s.load(start.loadedName).catch(() => {});
  }
}

