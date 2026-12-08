// RuntimeConfig model helpers for the editor: limits, defaults, normalization,
// validation, cycle-pool upkeep, and human-readable summaries. The wire layout
// lives in postcard.js; this module is about the in-memory shape the UI edits
// (the same JSON shape as firmware/scripts/cdc_config_client.py).
//
// Limits mirror firmware/src/config/mod.rs.

import { PAGE_BUTTONS, THRU_FIELDS, SYSEX_CMDS, CYCLE_LONG, PRESS_EDGE, HOLD_EDGE } from "./postcard.js";

export { PAGE_BUTTONS, THRU_FIELDS, CYCLE_LONG, PRESS_EDGE, HOLD_EDGE };
export const MAX_PAGES = 8;
export const LABEL_CAP = 12; // UTF-8 bytes
export const NAME_CAP = 16; // UTF-8 bytes
export const MAX_GROUPS = 8;
export const MAX_CYCLES = 8;
export const MAX_STEPS = 8;
/** Hold time when a button's hold_time is 0 (firmware config::DEFAULT_HOLD_MS). */
export const DEFAULT_HOLD_MS = 500;
/** hold_time is stored in 10 ms units, 1..255 (0 = default). */
export const HOLD_UNIT_MS = 10;

/** A button's hold threshold in ms. */
export const holdMs = (b) => (b.hold_time ? b.hold_time * HOLD_UNIT_MS : DEFAULT_HOLD_MS);

/** The action slots a button has, in wire order. */
export const ACTION_SLOTS = Object.freeze(["on_press", "on_long_press", "on_release", "on_long_release"]);

/**
 * Footswitch names in the config's button order (scan index). The physical
 * layout differs; see BOARD_LAYOUT.
 */
export const SLOT_NAMES = Object.freeze(["1", "2", "3", "4", "A", "B", "C", "D", "UP", "DOWN"]);

/** Physical layout: [row][col] -> button index. Top row 1-4 + UP, bottom A-D + DOWN. */
export const BOARD_LAYOUT = Object.freeze([
  [0, 1, 2, 3, 8],
  [4, 5, 6, 7, 9],
]);

/** Katana commands with their value ranges and (where useful) value names. */
export const KATANA = Object.freeze({
  recall_preset: { label: "Recall channel", min: 0, max: 4, names: ["Panel", "CH1", "CH2", "CH3", "CH4"] },
  amp_type: { label: "Amp type", min: 0, max: 4, names: ["Acoustic", "Clean", "Crunch", "Lead", "Brown"] },
  gain: { label: "Gain", min: 0, max: 100 },
  volume: { label: "Volume", min: 0, max: 100 },
});

const enc = new TextEncoder();
export const byteLen = (s) => enc.encode(s ?? "").length;

/** Truncate to at most `cap` UTF-8 bytes without splitting a character. */
export function truncateToBytes(s, cap) {
  s = s ?? "";
  if (byteLen(s) <= cap) return s;
  let out = "";
  for (const ch of s) {
    if (byteLen(out + ch) > cap) break;
    out += ch;
  }
  return out;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(+v) ? Math.trunc(+v) : lo));

export const NONE = Object.freeze({ type: "none" });

export function emptyButton() {
  return {
    label: "",
    color: [0, 0, 0],
    on_press: { type: "none" },
    on_long_press: { type: "none" },
    group: 0,
    press_edge: "release",
    hold_edge: "release",
    hold_time: 0,
    on_release: { type: "none" },
    on_long_release: { type: "none" },
  };
}

export function emptyPage(name = "") {
  return {
    name,
    buttons: Array.from({ length: PAGE_BUTTONS }, emptyButton),
    encoder: { bind: "none" },
    expr: [{ bind: "none" }, { bind: "none" }],
  };
}

export function emptyConfig() {
  return { pages: [emptyPage("PAGE 1")], midi_thru: Object.fromEntries(THRU_FIELDS.map((f) => [f, false])), cycles: [] };
}

export const clone = (x) => structuredClone(x);

/** A sensible starting action for each type, used when the user switches type. */
export function defaultAction(type, prev = {}) {
  const cc = prev.cc ?? 80;
  switch (type) {
    case "cc":
      return { type, cc, value: "toggle" };
    case "pc":
      return { type, program: prev.program ?? 0 };
    case "pc_step":
      return { type, step: 1 };
    case "sysex":
      return { type, cmd: "amp_type", arg: 1 };
    case "page_change":
      return { type, page: 0 };
    case "hid":
      return { type, hid: "key", keycode: 0x2c, modifiers: 0 };
    case "cycle":
      return { type, index: -1 }; // allocated by setPressAction
    default:
      return { type };
  }
}

export function defaultStep(prev) {
  if (prev?.type === "cc") return { type: "cc", cc: prev.cc, value: Math.min(127, prev.value + 64) };
  if (prev?.type === "pc") return { type: "pc", program: Math.min(127, prev.program + 1) };
  if (prev?.type === "sysex") {
    const m = KATANA[prev.cmd];
    return { type: "sysex", cmd: prev.cmd, arg: Math.min(m.max, prev.arg + 1) };
  }
  return { type: "cc", cc: 80, value: 0 };
}

// ── cycle pool upkeep ──────────────────────────────────────────────────────
// Buttons reference cycles by index (Action::Cycle). The UI hides the pool:
// choosing "Multi-state" allocates a cycle, and any cycle no button's on_press
// refers to is dropped, with indices compacted.

export function cycleRefs(cfg) {
  const refs = new Map(); // cycle index -> [{page, button}]
  cfg.pages.forEach((p, pi) =>
    p.buttons.forEach((b, bi) => {
      if (b.on_press?.type === "cycle") {
        const list = refs.get(b.on_press.index) ?? [];
        list.push({ page: pi, button: bi });
        refs.set(b.on_press.index, list);
      }
    }),
  );
  return refs;
}

/** Drop unreferenced cycles and renumber references. Mutates cfg. */
export function compactCycles(cfg) {
  const refs = cycleRefs(cfg);
  const remap = new Map();
  const kept = [];
  cfg.cycles.forEach((c, i) => {
    if (refs.has(i)) {
      remap.set(i, kept.length);
      kept.push(c);
    }
  });
  cfg.cycles = kept;
  for (const p of cfg.pages)
    for (const b of p.buttons) {
      if (b.on_press?.type === "cycle") b.on_press.index = remap.get(b.on_press.index) ?? 0;
      // Multi-state lives only in the tap slot (the UI's model); clear it from
      // the others rather than keep a dangling index.
      for (const slot of ["on_long_press", "on_release", "on_long_release"])
        if (b[slot]?.type === "cycle") b[slot] = { type: "none" };
    }
}

/**
 * Set a button's tap action, allocating a fresh cycle for "cycle". Returns an
 * error string if the pool is full. Mutates cfg.
 */
export function setPressAction(cfg, button, action) {
  if (action.type === "cycle" && !(action.index >= 0 && action.index < cfg.cycles.length)) {
    compactCycles(cfg);
    if (cfg.cycles.length >= MAX_CYCLES)
      return `All ${MAX_CYCLES} multi-state slots are in use. Change another multi-state switch first.`;
    const first = { type: "cc", cc: 80, value: 0 };
    cfg.cycles.push({ steps: [first, defaultStep(first)], long: "none" });
    action = { type: "cycle", index: cfg.cycles.length - 1 };
  }
  button.on_press = action;
  compactCycles(cfg);
  return null;
}

/** Deep-copy a page, giving copied multi-state switches their own cycles. */
export function duplicatePage(cfg, pageIndex) {
  const copy = clone(cfg.pages[pageIndex]);
  for (const b of copy.buttons) {
    if (b.on_press.type !== "cycle") continue;
    if (cfg.cycles.length >= MAX_CYCLES) {
      b.on_press = { type: "none" };
      continue;
    }
    cfg.cycles.push(clone(cfg.cycles[b.on_press.index]));
    b.on_press = { type: "cycle", index: cfg.cycles.length - 1 };
  }
  copy.name = truncateToBytes(`${cfg.pages[pageIndex].name} copy`, NAME_CAP);
  return copy;
}

// ── normalize / validate ───────────────────────────────────────────────────

function normSysex(cmd, arg) {
  const c = SYSEX_CMDS.includes(cmd) ? cmd : "amp_type";
  return { cmd: c, arg: clamp(arg, KATANA[c].min, KATANA[c].max) };
}

function normAction(a, cycleCount) {
  switch (a?.type) {
    case "cc": {
      let v = a.value;
      if (v && typeof v === "object") v = { trigger: clamp(v.trigger, 0, 127) };
      else if (v !== "toggle" && v !== "momentary") v = clamp(v, 0, 127);
      return { type: "cc", cc: clamp(a.cc, 0, 127), value: v };
    }
    case "pc":
      return { type: "pc", program: clamp(a.program, 0, 127) };
    case "sysex":
      return { type: "sysex", ...normSysex(a.cmd, a.arg) };
    case "page_change":
      return { type: "page_change", page: clamp(a.page, 0, MAX_PAGES - 1) };
    case "pc_step":
      return { type: "pc_step", step: clamp(a.step, -128, 127) || 1 };
    case "cycle":
      return a.index >= 0 && a.index < cycleCount ? { type: "cycle", index: a.index } : { type: "none" };
    case "hid":
      return a.hid === "consumer"
        ? { type: "hid", hid: "consumer", usage: clamp(a.usage, 0, 0xffff) }
        : { type: "hid", hid: "key", keycode: clamp(a.keycode, 0, 255), modifiers: clamp(a.modifiers, 0, 255) };
    case "page_next":
    case "page_prev":
    case "tuner":
    case "tap_tempo":
      return { type: a.type };
    default:
      return { type: "none" };
  }
}

function normStep(s) {
  if (s?.type === "pc") return { type: "pc", program: clamp(s.program, 0, 127) };
  if (s?.type === "sysex") return { type: "sysex", ...normSysex(s.cmd, s.arg) };
  return { type: "cc", cc: clamp(s?.cc, 0, 127), value: clamp(s?.value, 0, 127) };
}

function normBinding(b) {
  if (b?.bind === "cc") return { bind: "cc", cc: clamp(b.cc, 0, 127) };
  if (b?.bind === "sysex") return { bind: "sysex", param: b.param === "wah" ? "wah" : "volume" };
  return { bind: "none" };
}

/** A clean, in-range deep copy that the codec will accept. */
export function normalizeConfig(cfg) {
  const cycles = (cfg?.cycles ?? []).slice(0, MAX_CYCLES).map((c) => ({
    steps: (c.steps ?? []).slice(0, MAX_STEPS).map(normStep),
    long: CYCLE_LONG.includes(c.long) ? c.long : "none",
  }));
  const pages = (cfg?.pages ?? []).slice(0, MAX_PAGES).map((p) => ({
    name: truncateToBytes(p?.name, NAME_CAP),
    buttons: Array.from({ length: PAGE_BUTTONS }, (_, i) => {
      const b = p?.buttons?.[i] ?? emptyButton();
      const c = b.color ?? [0, 0, 0];
      return {
        label: truncateToBytes(b.label, LABEL_CAP),
        color: [0, 1, 2].map((k) => clamp(c[k], 0, 255)),
        on_press: normAction(b.on_press, cycles.length),
        on_long_press: normAction(b.on_long_press, cycles.length),
        group: clamp(b.group, 0, MAX_GROUPS),
        press_edge: PRESS_EDGE.includes(b.press_edge) ? b.press_edge : "release",
        hold_edge: HOLD_EDGE.includes(b.hold_edge) ? b.hold_edge : "release",
        hold_time: clamp(b.hold_time, 0, 255),
        on_release: normAction(b.on_release, cycles.length),
        on_long_release: normAction(b.on_long_release, cycles.length),
      };
    }),
    encoder: normBinding(p?.encoder),
    expr: [normBinding(p?.expr?.[0]), normBinding(p?.expr?.[1])],
  }));
  if (pages.length === 0) pages.push(emptyPage("PAGE 1"));
  const thru = cfg?.midi_thru ?? {};
  const out = { pages, midi_thru: Object.fromEntries(THRU_FIELDS.map((f) => [f, !!thru[f]])), cycles };
  compactCycles(out);
  return out;
}

/**
 * Problems the user should see before a push. Each entry names where it is so
 * the UI can point at it. Empty list = OK.
 */
export function validateConfig(cfg) {
  const errors = [];
  cfg.pages.forEach((p, pi) => {
    p.buttons.forEach((b, bi) => {
      if (b.on_press.type === "page_change" && b.on_press.page >= cfg.pages.length)
        errors.push({ page: pi, button: bi, msg: `goes to page ${b.on_press.page + 1}, which doesn't exist` });
      const what = { on_long_press: "hold", on_release: "release", on_long_release: "release after hold" };
      for (const [slot, name] of Object.entries(what)) {
        const a = b[slot];
        if (a?.type === "page_change" && a.page >= cfg.pages.length)
          errors.push({ page: pi, button: bi, msg: `${name} goes to page ${a.page + 1}, which doesn't exist` });
      }
      if (b.on_press.type === "cycle" && cfg.cycles[b.on_press.index]?.steps.length === 0)
        errors.push({ page: pi, button: bi, msg: "multi-state switch has no states" });
    });
  });
  return errors;
}

// ── summaries ──────────────────────────────────────────────────────────────

export const MEDIA_KEYS = Object.freeze([
  { usage: 0xcd, label: "Play / Pause" },
  { usage: 0xb7, label: "Stop" },
  { usage: 0xb5, label: "Next track" },
  { usage: 0xb6, label: "Previous track" },
  { usage: 0xe2, label: "Mute" },
  { usage: 0xe9, label: "Volume up" },
  { usage: 0xea, label: "Volume down" },
]);

export function describeSysex(cmd, arg) {
  const m = KATANA[cmd];
  if (!m) return `${cmd} ${arg}`;
  return m.names ? `${m.label}: ${m.names[arg] ?? arg}` : `${m.label} ${arg}`;
}

export function describeStep(s) {
  if (s.type === "cc") return `CC${s.cc}=${s.value}`;
  if (s.type === "pc") return `PC ${s.program}`;
  return describeSysex(s.cmd, s.arg);
}

/** Short summary for board tiles. `keyName` formats HID keys (from keys.js). */
export function describeAction(a, cfg, keyName = (k) => `key ${k}`) {
  switch (a?.type) {
    case "cc":
      if (a.value === "toggle") return `CC${a.cc} on/off`;
      if (a.value === "momentary") return `CC${a.cc} hold`;
      if (typeof a.value === "object") return `CC${a.cc} trig ${a.value.trigger}`;
      return `CC${a.cc}=${a.value}`;
    case "pc":
      return `PC ${a.program}`;
    case "pc_step":
      return a.step === 1 ? "Bank +" : a.step === -1 ? "Bank −" : `Bank ${a.step > 0 ? "+" : ""}${a.step}`;
    case "sysex":
      return describeSysex(a.cmd, a.arg);
    case "page_change":
      return `→ ${cfg?.pages[a.page]?.name || `page ${a.page + 1}`}`;
    case "page_next":
      return "Next page";
    case "page_prev":
      return "Prev page";
    case "tuner":
      return "Tuner";
    case "tap_tempo":
      return "Tap tempo";
    case "cycle": {
      const n = cfg?.cycles[a.index]?.steps.length ?? 0;
      return `${n} states`;
    }
    case "hid":
      if (a.hid === "consumer") return MEDIA_KEYS.find((m) => m.usage === a.usage)?.label ?? `media 0x${a.usage.toString(16)}`;
      return keyName(a.keycode, a.modifiers);
    default:
      return "";
  }
}
