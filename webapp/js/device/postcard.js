// postcard codec for `RuntimeConfig` (proto v9), the byte layout the device
// speaks.
//
// Port of encode_config / decode_config in firmware/scripts/cdc_config_client.py,
// the host client verified byte-exact against hardware, which in turn mirrors
// firmware/src/config/mod.rs. The JSON shape is the same as the Python client's,
// so a config file moves freely between the webapp and the CLI.
// webapp/test/codec.test.mjs checks this module against vectors the Python
// client generates (test/gen_config_vectors.py).
//
// Layout (postcard: enum tags and lengths are LEB128 varints, plain u8 fields
// are one raw byte, i8 is one two's-complement byte):
//   RuntimeConfig = varint(n) Page*n  ThruRoutes  varint(n) CycleDef*n
//   Page          = String name  Button[10]  Binding encoder  Binding expr[2]
//   Button        = String label  u8 r g b  Action on_press  Action on_long_press  u8 group
//                   varint PressEdge  varint HoldEdge  u8 hold_time
//                   Action on_release  Action on_long_release          (v9)
//   ThruRoutes    = bool usb_to_din, din_to_usb, din_to_din, usb_to_usb
//   CycleDef      = varint(n) Step*n  varint CycleLong
//
// Field order and variant order are append-only on the firmware side; keep the
// tag tables below in declaration order.

import { pushVarint, decodeVarint } from "./varint.js";

export const PAGE_BUTTONS = 10;
export const THRU_FIELDS = Object.freeze(["usb_to_din", "din_to_usb", "din_to_din", "usb_to_usb"]);
export const CYCLE_LONG = Object.freeze(["none", "reset", "reverse"]);
export const PRESS_EDGE = Object.freeze(["release", "down"]);
export const HOLD_EDGE = Object.freeze(["release", "threshold"]);
/** config::SysexCmd, in declaration order. */
export const SYSEX_CMDS = Object.freeze(["recall_preset", "amp_type", "gain", "volume"]);
/** config::ContinuousSysex, in declaration order. */
export const CONT_SYSEX = Object.freeze(["volume", "wah"]);

// config::Action discriminants.
const A = Object.freeze({
  none: 0, cc: 1, pc: 2, sysex: 3, page_change: 4, page_next: 5, page_prev: 6,
  tuner: 7, pc_step: 8, cycle: 9, hid: 10, tap_tempo: 11,
});
export const ACTION_TYPES = Object.freeze(Object.keys(A));
const A_NAME = Object.fromEntries(Object.entries(A).map(([k, v]) => [v, k]));

const ENC = new TextEncoder();
const DEC = new TextDecoder("utf-8", { fatal: true });

export class CodecError extends Error {
  constructor(msg) {
    super(`postcard: ${msg}`);
    this.name = "CodecError";
  }
}

// ── encode ──────────────────────────────────────────────────────────────

class Writer {
  constructor() {
    this.out = [];
  }
  u8(v) {
    if (!Number.isInteger(v) || v < 0 || v > 255) throw new CodecError(`u8 out of range: ${v}`);
    this.out.push(v);
  }
  i8(v) {
    if (!Number.isInteger(v) || v < -128 || v > 127) throw new CodecError(`i8 out of range: ${v}`);
    this.out.push(v & 0xff);
  }
  varint(v) {
    pushVarint(this.out, v);
  }
  str(s) {
    const b = ENC.encode(s ?? "");
    this.varint(b.length);
    for (const x of b) this.out.push(x);
  }
  bool(v) {
    this.out.push(v ? 1 : 0);
  }
}

function indexOf(table, name, what) {
  const i = table.indexOf(name);
  if (i < 0) throw new CodecError(`unknown ${what}: ${name}`);
  return i;
}

function encSysex(w, cmd, arg) {
  w.varint(indexOf(SYSEX_CMDS, cmd, "sysex cmd"));
  w.u8(arg);
}

function encAction(w, a) {
  const t = a?.type ?? "none";
  if (!(t in A)) throw new CodecError(`unknown action type: ${t}`);
  w.varint(A[t]);
  switch (t) {
    case "cc": {
      w.u8(a.cc);
      const v = a.value;
      if (v === "toggle") w.varint(1);
      else if (v === "momentary") w.varint(2);
      else if (v && typeof v === "object" && "trigger" in v) {
        w.varint(3);
        w.u8(v.trigger);
      } else {
        w.varint(0);
        w.u8(v);
      }
      break;
    }
    case "pc":
      w.u8(a.program);
      break;
    case "sysex":
      encSysex(w, a.cmd, a.arg);
      break;
    case "page_change":
      w.u8(a.page);
      break;
    case "pc_step":
      w.i8(a.step);
      break;
    case "cycle":
      w.u8(a.index);
      break;
    case "hid":
      if (a.hid === "key") {
        w.varint(0);
        w.u8(a.keycode);
        w.u8(a.modifiers);
      } else if (a.hid === "consumer") {
        if (!Number.isInteger(a.usage) || a.usage < 0 || a.usage > 0xffff)
          throw new CodecError(`u16 out of range: ${a.usage}`);
        w.varint(1);
        w.varint(a.usage);
      } else throw new CodecError(`unknown hid report: ${a.hid}`);
      break;
    // none, page_next, page_prev, tuner, tap_tempo: tag only
  }
}

function encStep(w, s) {
  switch (s.type) {
    case "cc":
      w.varint(0);
      w.u8(s.cc);
      w.u8(s.value);
      break;
    case "pc":
      w.varint(1);
      w.u8(s.program);
      break;
    case "sysex":
      w.varint(2);
      encSysex(w, s.cmd, s.arg);
      break;
    default:
      throw new CodecError(`unknown step type: ${s.type}`);
  }
}

function encBinding(w, b) {
  const kind = b?.bind ?? "none";
  if (kind === "none") w.varint(0);
  else if (kind === "cc") {
    w.varint(1);
    w.u8(b.cc);
  } else if (kind === "sysex") {
    w.varint(2);
    w.varint(indexOf(CONT_SYSEX, b.param, "continuous sysex"));
  } else throw new CodecError(`unknown binding: ${kind}`);
}

/**
 * Serialize a RuntimeConfig to its postcard blob.
 * @param {{pages:Array, midi_thru?:object, cycles?:Array}} cfg
 * @returns {Uint8Array}
 */
export function encodeConfig(cfg) {
  const pages = cfg?.pages ?? [];
  if (pages.length === 0) throw new CodecError("config needs at least one page");
  const w = new Writer();
  w.varint(pages.length);
  for (const p of pages) {
    w.str(p.name);
    if (p.buttons?.length !== PAGE_BUTTONS)
      throw new CodecError(`page "${p.name}" needs exactly ${PAGE_BUTTONS} buttons`);
    for (const b of p.buttons) {
      w.str(b.label);
      const c = b.color ?? [0, 0, 0];
      w.u8(c[0]);
      w.u8(c[1]);
      w.u8(c[2]);
      encAction(w, b.on_press);
      encAction(w, b.on_long_press);
      w.u8(b.group ?? 0);
      // v9 timing; a config without these fields gets the v8-equivalent defaults.
      w.varint(indexOf(PRESS_EDGE, b.press_edge ?? "release", "press edge"));
      w.varint(indexOf(HOLD_EDGE, b.hold_edge ?? "release", "hold edge"));
      w.u8(b.hold_time ?? 0);
      encAction(w, b.on_release ?? { type: "none" });
      encAction(w, b.on_long_release ?? { type: "none" });
    }
    encBinding(w, p.encoder);
    encBinding(w, p.expr?.[0]);
    encBinding(w, p.expr?.[1]);
  }
  const thru = cfg.midi_thru ?? {};
  for (const f of THRU_FIELDS) w.bool(thru[f]);
  const cycles = cfg.cycles ?? [];
  w.varint(cycles.length);
  for (const c of cycles) {
    w.varint(c.steps.length);
    for (const s of c.steps) encStep(w, s);
    w.varint(indexOf(CYCLE_LONG, c.long ?? "none", "cycle long-press mode"));
  }
  return Uint8Array.from(w.out);
}

// ── decode ──────────────────────────────────────────────────────────────

class Reader {
  constructor(data) {
    this.d = data;
    this.i = 0;
  }
  u8() {
    if (this.i >= this.d.length) throw new CodecError("unexpected end of input");
    return this.d[this.i++];
  }
  i8() {
    const b = this.u8();
    return b >= 128 ? b - 256 : b;
  }
  varint() {
    const [v, p] = decodeVarint(this.d, this.i);
    this.i = p;
    return v;
  }
  str() {
    const n = this.varint();
    if (this.i + n > this.d.length) throw new CodecError("string overruns input");
    const s = DEC.decode(this.d.subarray(this.i, this.i + n));
    this.i += n;
    return s;
  }
  bool() {
    const b = this.u8();
    if (b > 1) throw new CodecError(`bad bool byte ${b}`);
    return b === 1;
  }
}

function pick(table, i, what) {
  if (i >= table.length) throw new CodecError(`bad ${what} tag ${i}`);
  return table[i];
}

function decAction(r) {
  const tag = r.varint();
  const t = A_NAME[tag];
  if (t === undefined) throw new CodecError(`bad action tag ${tag}`);
  switch (t) {
    case "cc": {
      const cc = r.u8();
      const vt = r.varint();
      let value;
      if (vt === 0) value = r.u8();
      else if (vt === 1) value = "toggle";
      else if (vt === 2) value = "momentary";
      else if (vt === 3) value = { trigger: r.u8() };
      else throw new CodecError(`bad CcValue tag ${vt}`);
      return { type: t, cc, value };
    }
    case "pc":
      return { type: t, program: r.u8() };
    case "sysex":
      return { type: t, cmd: pick(SYSEX_CMDS, r.varint(), "sysex"), arg: r.u8() };
    case "page_change":
      return { type: t, page: r.u8() };
    case "pc_step":
      return { type: t, step: r.i8() };
    case "cycle":
      return { type: t, index: r.u8() };
    case "hid": {
      const h = r.varint();
      if (h === 0) return { type: t, hid: "key", keycode: r.u8(), modifiers: r.u8() };
      if (h === 1) return { type: t, hid: "consumer", usage: r.varint() };
      throw new CodecError(`bad HidReport tag ${h}`);
    }
    default:
      return { type: t };
  }
}

function decStep(r) {
  const tag = r.varint();
  if (tag === 0) return { type: "cc", cc: r.u8(), value: r.u8() };
  if (tag === 1) return { type: "pc", program: r.u8() };
  if (tag === 2) return { type: "sysex", cmd: pick(SYSEX_CMDS, r.varint(), "sysex"), arg: r.u8() };
  throw new CodecError(`bad step tag ${tag}`);
}

function decBinding(r) {
  const tag = r.varint();
  if (tag === 0) return { bind: "none" };
  if (tag === 1) return { bind: "cc", cc: r.u8() };
  if (tag === 2) return { bind: "sysex", param: pick(CONT_SYSEX, r.varint(), "continuous sysex") };
  throw new CodecError(`bad binding tag ${tag}`);
}

/**
 * Deserialize a postcard blob. Throws CodecError on malformed or trailing input.
 * @param {Uint8Array} data
 */
export function decodeConfig(data) {
  const r = new Reader(data instanceof Uint8Array ? data : Uint8Array.from(data));
  const pages = [];
  for (let n = r.varint(); n > 0; n--) {
    const name = r.str();
    const buttons = [];
    for (let b = 0; b < PAGE_BUTTONS; b++) {
      const label = r.str();
      const color = [r.u8(), r.u8(), r.u8()];
      const on_press = decAction(r);
      const on_long_press = decAction(r);
      const group = r.u8();
      const press_edge = pick(PRESS_EDGE, r.varint(), "press edge");
      const hold_edge = pick(HOLD_EDGE, r.varint(), "hold edge");
      const hold_time = r.u8();
      const on_release = decAction(r);
      const on_long_release = decAction(r);
      buttons.push({
        label, color, on_press, on_long_press, group,
        press_edge, hold_edge, hold_time, on_release, on_long_release,
      });
    }
    const encoder = decBinding(r);
    const expr = [decBinding(r), decBinding(r)];
    pages.push({ name, buttons, encoder, expr });
  }
  const midi_thru = {};
  for (const f of THRU_FIELDS) midi_thru[f] = r.bool();
  const cycles = [];
  for (let n = r.varint(); n > 0; n--) {
    const steps = [];
    for (let s = r.varint(); s > 0; s--) steps.push(decStep(r));
    cycles.push({ steps, long: pick(CYCLE_LONG, r.varint(), "cycle long-press") });
  }
  if (r.i !== r.d.length) throw new CodecError(`${r.d.length - r.i} trailing bytes`);
  return { pages, midi_thru, cycles };
}
