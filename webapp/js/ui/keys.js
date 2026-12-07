// USB HID keyboard usages (Usage Page 0x07) <-> browser KeyboardEvent.code,
// so the editor can record a shortcut by having the user press it.

const CODE_TO_USAGE = new Map();
const USAGE_NAME = new Map();

function add(code, usage, name) {
  if (code) CODE_TO_USAGE.set(code, usage);
  USAGE_NAME.set(usage, name);
}

for (let i = 0; i < 26; i++) {
  const ch = String.fromCharCode(65 + i);
  add(`Key${ch}`, 0x04 + i, ch);
}
for (let i = 1; i <= 9; i++) add(`Digit${i}`, 0x1d + i, String(i));
add("Digit0", 0x27, "0");
[
  ["Enter", 0x28, "Enter"], ["Escape", 0x29, "Esc"], ["Backspace", 0x2a, "Backspace"],
  ["Tab", 0x2b, "Tab"], ["Space", 0x2c, "Space"], ["Minus", 0x2d, "-"], ["Equal", 0x2e, "="],
  ["BracketLeft", 0x2f, "["], ["BracketRight", 0x30, "]"], ["Backslash", 0x31, "\\"],
  ["Semicolon", 0x33, ";"], ["Quote", 0x34, "'"], ["Backquote", 0x35, "`"],
  ["Comma", 0x36, ","], ["Period", 0x37, "."], ["Slash", 0x38, "/"],
  ["CapsLock", 0x39, "CapsLock"],
  ["PrintScreen", 0x46, "PrtSc"], ["ScrollLock", 0x47, "ScrLk"], ["Pause", 0x48, "Pause"],
  ["Insert", 0x49, "Ins"], ["Home", 0x4a, "Home"], ["PageUp", 0x4b, "PgUp"],
  ["Delete", 0x4c, "Del"], ["End", 0x4d, "End"], ["PageDown", 0x4e, "PgDn"],
  ["ArrowRight", 0x4f, "→"], ["ArrowLeft", 0x50, "←"], ["ArrowDown", 0x51, "↓"], ["ArrowUp", 0x52, "↑"],
  ["NumpadDivide", 0x54, "Num /"], ["NumpadMultiply", 0x55, "Num *"], ["NumpadSubtract", 0x56, "Num -"],
  ["NumpadAdd", 0x57, "Num +"], ["NumpadEnter", 0x58, "Num Enter"],
  ["Numpad1", 0x59, "Num 1"], ["Numpad2", 0x5a, "Num 2"], ["Numpad3", 0x5b, "Num 3"],
  ["Numpad4", 0x5c, "Num 4"], ["Numpad5", 0x5d, "Num 5"], ["Numpad6", 0x5e, "Num 6"],
  ["Numpad7", 0x5f, "Num 7"], ["Numpad8", 0x60, "Num 8"], ["Numpad9", 0x61, "Num 9"],
  ["Numpad0", 0x62, "Num 0"], ["NumpadDecimal", 0x63, "Num ."],
].forEach(([c, u, n]) => add(c, u, n));
for (let i = 1; i <= 12; i++) add(`F${i}`, 0x39 + i, `F${i}`);
for (let i = 13; i <= 24; i++) add(`F${i}`, 0x68 + (i - 13), `F${i}`);

/** Modifier bits in the HID report (left-hand keys). */
export const MOD = Object.freeze({ ctrl: 0x01, shift: 0x02, alt: 0x04, gui: 0x08 });
const MOD_CODES = new Set([
  "ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight",
]);

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");

/** Human name for a keycode + modifier mask, e.g. "Ctrl+Shift+Z". */
export function keyName(keycode, modifiers = 0) {
  const parts = [];
  // Right-hand modifier bits (4-7) display the same as left-hand ones.
  const m = (modifiers | (modifiers >> 4)) & 0x0f;
  if (m & MOD.ctrl) parts.push("Ctrl");
  if (m & MOD.alt) parts.push(isMac ? "Option" : "Alt");
  if (m & MOD.shift) parts.push("Shift");
  if (m & MOD.gui) parts.push(isMac ? "Cmd" : "Win");
  parts.push(USAGE_NAME.get(keycode) ?? `0x${keycode.toString(16).padStart(2, "0")}`);
  return parts.join("+");
}

/**
 * Convert a keydown event to {keycode, modifiers}, or null while only a
 * modifier is held (the user is still building the chord) or the key has no
 * HID mapping.
 */
export function eventToHid(e) {
  if (MOD_CODES.has(e.code)) return null;
  const keycode = CODE_TO_USAGE.get(e.code);
  if (keycode === undefined) return null;
  const modifiers =
    (e.ctrlKey ? MOD.ctrl : 0) | (e.shiftKey ? MOD.shift : 0) | (e.altKey ? MOD.alt : 0) | (e.metaKey ? MOD.gui : 0);
  return { keycode, modifiers };
}
