// The live editor view. Rendering is plain DOM; the store owns the config.
//
// Two rules keep typing smooth:
//  1. Text and number fields commit with kind "light", which repaints the
//     board/tabs/status but never rebuilds the panel holding the field.
//  2. Full repaints go through keepFocus(), which restores focus and caret to
//     the field with the same data-fk key after the DOM is rebuilt.

import { el, clear } from "./dom.js";
import { keyName, eventToHid } from "./keys.js";
import {
  namesAvailable, namesOn, setNamesOn, deviceName, commandFor, commandGroups,
  actionForCommand, commandHint, programHint,
} from "./devices.js";
import { openRigLinks } from "./rigs.js";
import {
  SLOT_NAMES, BOARD_LAYOUT, KATANA, MEDIA_KEYS, THRU_FIELDS, CYCLE_LONG,
  MAX_PAGES, MAX_GROUPS, MAX_CYCLES, MAX_STEPS, LABEL_CAP, NAME_CAP,
  ACTION_SLOTS, DEFAULT_HOLD_MS, HOLD_UNIT_MS, holdMs, emptyButton,
  byteLen, truncateToBytes, emptyPage, defaultAction, defaultStep, setPressAction,
  duplicatePage, compactCycles, cycleRefs, describeAction, describeStep, validateConfig,
  normalizeConfig, clone,
} from "../device/runtimeconfig.js";

// ── colour helpers ─────────────────────────────────────────────────────────
// The firmware stores colours at "device level" (its palette peaks at 48) and
// scales by the LED-brightness setting. The editor shows them at full
// brightness so the hue reads on screen, and stores picks at device level.
const DEVICE_LEVEL = 48;
const hex2 = (n) => n.toString(16).padStart(2, "0");
function displayHex([r, g, b]) {
  const m = Math.max(r, g, b);
  if (m === 0) return "#000000";
  const k = 255 / m;
  return `#${hex2(Math.round(r * k))}${hex2(Math.round(g * k))}${hex2(Math.round(b * k))}`;
}
function fromPicker(hex) {
  const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const m = Math.max(...v);
  return m === 0 ? [0, 0, 0] : v.map((c) => Math.round((c * DEVICE_LEVEL) / m));
}
const L = DEVICE_LEVEL;
const SWATCHES = [
  ["Off", [0, 0, 0]], ["Red", [L, 0, 0]], ["Orange", [L, L / 4, 0]], ["Amber", [L, L / 2, 0]],
  ["Yellow", [L, L, 0]], ["Green", [0, L, 0]], ["Cyan", [0, L, L]], ["Blue", [0, 0, L]],
  ["Purple", [L / 2, 0, L]], ["Pink", [L, 0, L / 2]], ["White", [L, L, L]],
];

// ── action catalogue ───────────────────────────────────────────────────────
const TAP_GROUPS = [
  ["MIDI", [["cc", "Control change (CC)"], ["pc", "Program change"], ["pc_step", "Bank / program up-down"]]],
  ["States", [["cycle", "Multi-state (keytimes)"]]],
  ["Pages", [["page_next", "Next page"], ["page_prev", "Previous page"], ["page_change", "Go to page…"]]],
  ["BOSS Katana", [["sysex", "Katana command"]]],
  ["Computer (USB)", [["hid_key", "Keyboard shortcut"], ["hid_media", "Media key"]]],
  ["Tools", [["tuner", "Tuner"], ["tap_tempo", "Tap tempo (Katana delay)"]]],
];
/** The action menu, plus the device's named commands when those are on. */
const tapGroups = () => (namesOn() ? [...TAP_GROUPS, [deviceName(), [["named", `${deviceName()} command`]]]] : TAP_GROUPS);
/** A command picked by name the first time: something harmless and common. */
const FIRST_COMMAND_CC = 17;
function pickerValue(a) {
  if (a.type === "hid") return a.hid === "consumer" ? "hid_media" : "hid_key";
  if (a.type === "cc" && commandFor(a.cc)) return "named";
  return a.type;
}
function actionFromPicker(v, prev, slot) {
  if (v === "hid_key") return { type: "hid", hid: "key", keycode: 0x2c, modifiers: 0 };
  if (v === "hid_media") return { type: "hid", hid: "consumer", usage: 0xcd };
  if (v === "named") {
    const cur = prev.type === "cc" ? commandFor(prev.cc) : undefined;
    return actionForCommand(cur ?? commandFor(FIRST_COMMAND_CC), slot);
  }
  return defaultAction(v, prev);
}
/** Board text for an action: the command's name when it has one. */
const describe = (a, cfg) => (a.type === "cc" && commandFor(a.cc) ? commandFor(a.cc).action : describeAction(a, cfg, keyName));

const CC_MODES = [
  ["toggle", "On / off (127, then 0)", "Each press flips between 127 and 0. The LED shows the state."],
  ["momentary", "Momentary (127 while held)", "127 when pressed, 0 when released. Hold action is ignored."],
  ["fixed", "Send a fixed value", "Sends the same value every press. No on/off state."],
  ["trigger", "Self-toggling device", "Sends the same value every press, but the LED still shows on/off. Use for plugins or devices that flip their own state on any message."],
];
const ccMode = (v) => (v === "toggle" || v === "momentary" ? v : typeof v === "object" ? "trigger" : "fixed");

const BINDINGS = [
  ["none", "Nothing"], ["cc", "Control change (CC)"], ["sysex:volume", "Katana volume"], ["sysex:wah", "Katana wah / pedal"],
];
const bindingValue = (b) => (b.bind === "sysex" ? `sysex:${b.param}` : b.bind);

const THRU_LABELS = {
  usb_to_din: "USB → MIDI out (5-pin)",
  din_to_usb: "MIDI in (5-pin) → USB",
  din_to_din: "MIDI in → MIDI out (daisy chain)",
  usb_to_usb: "USB → USB (loopback, rarely needed)",
};

// ── small form builders ────────────────────────────────────────────────────

function field(label, control, hint) {
  return el("label", { class: "field" }, el("span", { class: "field-label" }, label), control, hint ? el("small", { class: "hint" }, hint) : null);
}

/** Integer input that commits on every keystroke and tidies itself on blur. */
function intInput({ fk, value, min, max, onValue, width = "5em", title }) {
  const inp = el("input", { type: "number", inputmode: "numeric", min, max, value, "data-fk": fk, style: `width:${width}`, title });
  inp.addEventListener("input", () => {
    if (inp.value === "" || inp.value === "-") return; // mid-typing
    const n = Math.max(min, Math.min(max, Math.trunc(+inp.value)));
    if (Number.isFinite(n)) onValue(n);
  });
  inp.addEventListener("change", () => {
    const n = Math.max(min, Math.min(max, Math.trunc(+inp.value || 0)));
    inp.value = n;
    onValue(n);
  });
  return inp;
}

function select({ fk, value, options, onValue, groups }) {
  const s = el("select", { "data-fk": fk });
  const addOpt = (parent, [v, label]) => parent.append(el("option", { value: v, selected: String(v) === String(value) }, label));
  if (groups) for (const [g, opts] of groups) {
    const og = el("optgroup", { label: g });
    opts.forEach((o) => addOpt(og, o));
    s.append(og);
  }
  (options ?? []).forEach((o) => addOpt(s, o));
  s.addEventListener("change", () => onValue(s.value));
  return s;
}

/** Re-render `fn` while preserving focus + caret on the field with the same data-fk. */
function keepFocus(fn) {
  const a = document.activeElement;
  const fk = a?.dataset?.fk;
  let sel = null;
  try {
    sel = fk && "selectionStart" in a ? [a.selectionStart, a.selectionEnd] : null;
  } catch {
    sel = null; // number inputs throw on selectionStart
  }
  fn();
  if (!fk) return;
  const n = document.querySelector(`[data-fk="${CSS.escape(fk)}"]`);
  if (!n) return;
  n.focus({ preventScroll: true });
  if (sel) try { n.setSelectionRange(...sel); } catch { /* not a text field */ }
}

// ── the editor ─────────────────────────────────────────────────────────────

export function mountEditor(root, store, sync) {
  const R = {
    header: el("header", { class: "bar" }),
    pages: el("nav", { class: "pages", "aria-label": "Pages" }),
    board: el("section", { class: "board", "aria-label": "Footswitches" }),
    pageSettings: el("section", { class: "panel page-settings" }),
    inspector: el("aside", { class: "panel inspector", "aria-label": "Selected switch" }),
    status: el("footer", { class: "statusbar", role: "status" }),
  };
  root.append(
    R.header,
    R.pages,
    el("div", { class: "workspace" }, el("div", { class: "left" }, R.board, R.pageSettings), R.inspector),
    R.status,
  );

  const page = () => store.activePage();
  const btn = () => store.activeButton();
  const edit = (fn, opts) => {
    const err = store.commit(fn, opts);
    if (err) toast(err);
  };
  const editBtn = (key, fn, kind = "light") =>
    edit((cfg) => fn(cfg.pages[store.page].buttons[store.button], cfg), { key: `b${store.page}.${store.button}.${key}`, kind });

  // ── header ──
  function renderHeader() {
    clear(R.header);
    const s = sync.status;
    const pill = {
      unsupported: ["err", "Web Serial unavailable"],
      disconnected: ["off", "Not connected"],
      connecting: ["busy", "Connecting…"],
      synced: ["ok", "On device"],
      pending: ["busy", sync.live ? "Waiting to send…" : "Unsent changes"],
      sending: ["busy", "Sending…"],
      invalid: ["err", "Not sent"],
      error: ["err", "Problem"],
      updating: ["busy", "Update mode"],
    }[s];
    const right = el("div", { class: "bar-actions" });
    if (s === "unsupported") {
      right.append(el("span", { class: "hint" }, "Use Chrome or Edge on localhost/https to talk to the device. You can still edit and export."));
    } else if (!sync.connected) {
      right.append(el("button", { class: "btn primary", onClick: () => sync.connect(), disabled: s === "connecting" }, "Connect device"));
    } else {
      const liveId = "live-toggle";
      right.append(
        el("label", { class: "switch-toggle", for: liveId, title: "Send every change to the device as you edit" },
          el("input", { type: "checkbox", id: liveId, checked: sync.live, onChange: (e) => sync.setLive(e.target.checked) }),
          el("span", {}, "Live")),
        sync.live ? null : el("button", { class: "btn primary", onClick: () => sync.send(), disabled: !sync.dirty }, "Send to device"),
        el("button", { class: "btn", onClick: reloadFromDevice, title: "Discard local edits and read the device again" }, "Reload"),
        el("button", { class: "btn ghost", onClick: () => sync.disconnect() }, "Disconnect"),
      );
    }
    R.header.append(
      el("h1", {}, "MIDI Captain ", el("span", { class: "brand-sub" }, "Remedy editor")),
      el("span", { class: `pill ${pill[0]}` }, pill[1]),
      el("div", { class: "bar-tools" },
        el("button", { class: "btn icon", title: "Undo (Ctrl+Z)", onClick: () => store.undo(), disabled: !store.canUndo }, "↶"),
        el("button", { class: "btn icon", title: "Redo (Ctrl+Shift+Z)", onClick: () => store.redo(), disabled: !store.canRedo }, "↷"),
        el("button", { class: "btn", onClick: exportJson, title: "Save this config as a .json file" }, "Export"),
        el("button", { class: "btn", onClick: importJson, title: "Load a .json config (also works with cdc_config_client.py files)" }, "Import"),
        el("button", { class: "btn", onClick: openDeviceSettings }, "MIDI thru"),
        s === "unsupported" ? null : el("button", { class: "btn", onClick: openFirmwareUpdate }, "Update firmware"),
        el("button", { class: "btn", onClick: () => openRigLinks({ store, edit, toast }), title: "Link HeadRush Core rigs to your Program Change switches" }, "HeadRush rigs"),
        namesAvailable()
          ? el("label", { class: "switch-toggle", title: `Pick ${deviceName()} commands by name instead of CC number` },
            el("input", { type: "checkbox", checked: namesOn(), onChange: (e) => { setNamesOn(e.target.checked); renderAll(); } }),
            el("span", {}, `${deviceName()} names`))
          : null,
      ),
      right,
    );
  }

  async function reloadFromDevice() {
    if (sync.dirty && !confirm("Replace your unsent edits with what's on the device? (Undo can bring them back.)")) return;
    await sync.reload();
  }

  // ── pages ──
  function renderPages() {
    clear(R.pages);
    const cfg = store.config;
    cfg.pages.forEach((p, i) => {
      const bad = validateConfig(cfg).some((e) => e.page === i);
      R.pages.append(
        el("button", {
          class: "tab" + (i === store.page ? " active" : "") + (bad ? " bad" : ""),
          onClick: () => store.select({ page: i }),
          title: `Page ${i + 1}`,
        }, el("span", { class: "tab-num" }, i + 1), p.name || el("em", {}, "untitled")),
      );
    });
    R.pages.append(
      el("button", {
        class: "tab add", title: "Add a page", disabled: cfg.pages.length >= MAX_PAGES,
        onClick: () => {
          edit((c) => {
            const p = emptyPage(`PAGE ${c.pages.length + 1}`);
            // New pages get page navigation on UP/DOWN so you can't strand yourself.
            p.buttons[8] = { ...emptyButton(), label: "NEXT", color: [0, L, L], on_press: { type: "page_next" } };
            p.buttons[9] = { ...emptyButton(), label: "PREV", color: [0, L, L], on_press: { type: "page_prev" } };
            c.pages.push(p);
          });
          store.select({ page: store.config.pages.length - 1, button: 0 });
        },
      }, "+ Page"),
    );
  }

  // ── board ──
  function renderBoard() {
    clear(R.board);
    const cfg = store.config;
    const p = page();
    const problems = validateConfig(cfg).filter((e) => e.page === store.page);
    R.board.append(el("div", { class: "screen" }, el("div", { class: "screen-name" }, p.name || "—"), el("div", { class: "screen-sub" }, `page ${store.page + 1} of ${cfg.pages.length}`)));
    const grid = el("div", { class: "grid" });
    for (const row of BOARD_LAYOUT) for (const bi of row) {
      const b = p.buttons[bi];
      const tap = describe(b.on_press, cfg);
      const holdIgnored = b.on_press.type === "cc" && b.on_press.value === "momentary";
      const cyc = b.on_press.type === "cycle" ? cfg.cycles[b.on_press.index] : null;
      const hold = cyc && cyc.long !== "none" ? (cyc.long === "reset" ? "back to first" : "previous state") : holdIgnored ? "" : describe(b.on_long_press, cfg);
      const bad = problems.some((e) => e.button === bi);
      grid.append(
        el("button", {
          class: "fs" + (bi === store.button ? " selected" : "") + (bad ? " bad" : "") + (b.on_press.type === "none" && !b.label ? " empty" : ""),
          "data-bi": bi,
          onClick: () => store.select({ button: bi }),
          title: `Switch ${SLOT_NAMES[bi]}`,
        },
          el("span", { class: "fs-led", style: `--led:${displayHex(b.color)}` }),
          el("span", { class: "fs-slot" }, SLOT_NAMES[bi], b.group ? el("span", { class: "fs-group", title: `Radio group ${b.group}` }, `G${b.group}`) : null),
          el("span", { class: "fs-label" }, b.label || " "),
          el("span", { class: "fs-tap" }, b.press_edge === "down" && !holdIgnored ? el("span", { class: "fs-edge", title: "Fires the moment the switch goes down" }, "↓ ") : null, tap || "—"),
          hold ? el("span", { class: "fs-hold" }, b.hold_edge === "threshold" ? "hold (instant): " : "hold: ", hold) : null,
        ),
      );
    }
    R.board.append(grid);
  }

  // ── page settings ──
  function renderPageSettings() {
    clear(R.pageSettings);
    const p = page();
    const nameWarn = el("small", { class: "warn" });
    const nameIn = el("input", { type: "text", value: p.name, "data-fk": "page-name", maxlength: 32, placeholder: "Page name", class: "grow" });
    const checkName = () => (nameWarn.textContent = byteLen(nameIn.value) > NAME_CAP ? `Only the first ${NAME_CAP} bytes fit on the device.` : "");
    nameIn.addEventListener("input", () => {
      checkName();
      edit((c) => (c.pages[store.page].name = nameIn.value), { key: `p${store.page}.name`, kind: "light" });
    });
    checkName();

    const pageIdx = store.page;
    const n = store.config.pages.length;
    const tools = el("div", { class: "row tools" },
      el("button", { class: "btn small", disabled: pageIdx === 0, title: "Move page left", onClick: () => movePage(-1) }, "◀ Move"),
      el("button", { class: "btn small", disabled: pageIdx === n - 1, title: "Move page right", onClick: () => movePage(1) }, "Move ▶"),
      el("button", {
        class: "btn small", disabled: n >= MAX_PAGES, onClick: () => {
          edit((c) => c.pages.splice(pageIdx + 1, 0, duplicatePage(c, pageIdx)));
          store.select({ page: pageIdx + 1 });
        },
      }, "Duplicate"),
      el("button", {
        class: "btn small danger", disabled: n <= 1, onClick: () => {
          if (!confirm(`Delete page ${pageIdx + 1} "${p.name}"?`)) return;
          edit((c) => {
            c.pages.splice(pageIdx, 1);
            compactCycles(c);
            // Keep "go to page" targets pointing at the same pages.
            for (const pg of c.pages) for (const b of pg.buttons) for (const slot of ACTION_SLOTS) {
              const a = b[slot];
              if (a.type === "page_change" && a.page > pageIdx) a.page--;
              else if (a.type === "page_change" && a.page === pageIdx) b[slot] = { type: "none" };
            }
          });
          store.select({ page: Math.max(0, pageIdx - 1) });
        },
      }, "Delete page"),
    );

    const binding = (label, get, put, fk) => {
      const b = get();
      const wrap = el("div", { class: "binding" });
      wrap.append(select({
        fk, value: bindingValue(b), options: BINDINGS, onValue: (v) => edit((c) => {
          const [kind, param] = v.split(":");
          put(c, kind === "cc" ? { bind: "cc", cc: b.bind === "cc" ? b.cc : 7 } : kind === "sysex" ? { bind: "sysex", param } : { bind: "none" });
        }),
      }));
      if (b.bind === "cc")
        wrap.append(el("span", { class: "inline-label" }, "CC"), intInput({ fk: `${fk}-cc`, value: b.cc, min: 0, max: 127, onValue: (v) => edit((c) => (get(c).cc = v), { key: `${fk}-cc`, kind: "light" }) }));
      const named = b.bind === "cc" ? commandFor(b.cc) : undefined;
      return field(label, wrap, named ? `${named.action}. ${named.note}` : null);
    };
    const pi = store.page;

    R.pageSettings.append(
      el("h2", {}, "Page ", pi + 1),
      el("div", { class: "row" }, field("Name", nameIn), nameWarn),
      tools,
      el("h3", {}, "Knob and pedals on this page"),
      el("div", { class: "row wrap" },
        binding("Encoder knob", (c = store.config) => c.pages[pi].encoder, (c, v) => (c.pages[pi].encoder = v), "enc"),
        binding("Expression 1", (c = store.config) => c.pages[pi].expr[0], (c, v) => (c.pages[pi].expr[0] = v), "exp1"),
        binding("Expression 2", (c = store.config) => c.pages[pi].expr[1], (c, v) => (c.pages[pi].expr[1] = v), "exp2"),
      ),
    );
  }

  function movePage(dir) {
    const from = store.page;
    const to = from + dir;
    edit((c) => {
      const [p] = c.pages.splice(from, 1);
      c.pages.splice(to, 0, p);
      for (const pg of c.pages) for (const b of pg.buttons) for (const slot of ACTION_SLOTS) {
        const a = b[slot];
        if (a.type !== "page_change") continue;
        if (a.page === from) a.page = to;
        else if (a.page === to) a.page = from;
      }
    });
    store.select({ page: to });
  }

  // ── inspector ──
  function renderInspector() {
    clear(R.inspector);
    const cfg = store.config;
    const b = btn();
    const bi = store.button;

    // Label
    const labelWarn = el("small", { class: "warn" });
    const labelIn = el("input", { type: "text", value: b.label, "data-fk": "label", maxlength: 24, placeholder: "shown on screen", class: "grow" });
    const checkLabel = () => (labelWarn.textContent = byteLen(labelIn.value) > LABEL_CAP ? `Only the first ${LABEL_CAP} bytes fit: "${truncateToBytes(labelIn.value, LABEL_CAP)}"` : "");
    labelIn.addEventListener("input", () => {
      checkLabel();
      editBtn("label", (x) => (x.label = labelIn.value));
    });
    checkLabel();

    // Colour
    const sw = el("div", { class: "swatches" });
    for (const [name, rgb] of SWATCHES) {
      const on = rgb.every((v, i) => v === b.color[i]);
      sw.append(el("button", {
        class: "swatch" + (on ? " on" : ""), title: name, "aria-label": name, style: `--c:${displayHex(rgb)}`,
        onClick: () => editBtn("color", (x) => (x.color = rgb.slice()), "full"),
      }));
    }
    const picker = el("input", { type: "color", value: displayHex(b.color), title: "Any colour", "data-fk": "color" });
    picker.addEventListener("input", () => editBtn("color", (x) => (x.color = fromPicker(picker.value))));
    sw.append(picker);

    R.inspector.append(
      el("div", { class: "insp-head" },
        el("h2", {}, "Switch ", SLOT_NAMES[bi]),
        el("div", { class: "row" },
          el("button", { class: "btn small", onClick: copySwitch, title: "Copy this switch (Ctrl+C)" }, "Copy"),
          el("button", { class: "btn small", onClick: pasteSwitch, disabled: !clipboard, title: "Paste onto this switch (Ctrl+V)" }, "Paste"),
          el("button", { class: "btn small", onClick: clearSwitch, title: "Clear this switch" }, "Clear"),
        ),
      ),
      el("div", { class: "row" }, field("Label", labelIn)), labelWarn,
      field("LED colour", sw),
    );

    // Tap
    const momentary = b.on_press.type === "cc" && b.on_press.value === "momentary";
    const tapBox = el("fieldset", { class: "action" }, el("legend", {}, "Press"));
    tapBox.append(actionEditor("tap", "on_press", b.on_press));
    if (b.on_press.type !== "none" && !momentary) tapBox.append(pressTiming(b));
    R.inspector.append(tapBox);

    if (b.on_press.type === "cycle") R.inspector.append(cycleEditor(b.on_press.index));

    // Hold
    const holdBox = el("fieldset", { class: "action" }, el("legend", {}, "Hold (long press)"));
    const cyc = b.on_press.type === "cycle" ? cfg.cycles[b.on_press.index] : null;
    const cycleHold = cyc && cyc.long !== "none";
    if (momentary) {
      holdBox.append(el("p", { class: "hint" }, "Momentary switches send on press and release, so they have no hold or release actions."));
    } else {
      if (cycleHold) holdBox.append(el("p", { class: "hint" }, "Hold is used by the multi-state switch (see above)."));
      else holdBox.append(actionEditor("hold", "on_long_press", b.on_long_press));
      if (cycleHold || b.on_long_press.type !== "none" || b.on_long_release.type !== "none") holdBox.append(holdTiming(b));
    }
    R.inspector.append(holdBox);

    // Release actions (OEM short_up / long_up)
    if (!momentary) {
      const used = b.on_release.type !== "none" || b.on_long_release.type !== "none";
      const relBox = el("details", { class: "action release", open: used || openRelease },
        el("summary", {}, "On release", used ? "" : el("span", { class: "hint" }, " (optional)")));
      relBox.addEventListener("toggle", () => (openRelease = relBox.open));
      relBox.append(
        el("p", { class: "hint" }, "Extra messages sent when you lift your foot, on top of the press and hold actions."),
        el("h4", {}, "After a short press"),
        actionEditor("rel", "on_release", b.on_release),
        el("h4", {}, "After a hold"),
        actionEditor("lrel", "on_long_release", b.on_long_release),
      );
      R.inspector.append(relBox);
    }

    // Radio group
    const members = (g) => page().buttons.map((x, i) => ({ x, i })).filter(({ x, i }) => g && x.group === g && i !== bi);
    const grpSel = select({
      fk: "group", value: b.group,
      options: [[0, "No group"], ...Array.from({ length: MAX_GROUPS }, (_, i) => [i + 1, `Group ${i + 1}`])],
      onValue: (v) => editBtn("group", (x) => (x.group = +v), "full"),
    });
    const others = members(b.group);
    R.inspector.append(
      el("fieldset", { class: "action" }, el("legend", {}, "Radio group"),
        grpSel,
        el("p", { class: "hint" }, b.group
          ? (others.length ? `Lights one at a time with: ${others.map(({ x, i }) => x.label || SLOT_NAMES[i]).join(", ")}.` : "No other switch on this page is in this group yet.")
          : "Put switches in the same group when only one should be lit at a time, like amp channels."),
      ),
    );
  }

  /** When the tap action fires. */
  function pressTiming(b) {
    const hasHold = b.on_long_press.type !== "none" || (b.on_press.type === "cycle" && store.config.cycles[b.on_press.index]?.long !== "none");
    return el("div", { class: "timing" },
      field("Sends", select({
        fk: "press_edge", value: b.press_edge,
        options: [["release", "When you lift your foot"], ["down", "The moment you press"]],
        onValue: (v) => editBtn("press_edge", (x) => (x.press_edge = v), "full"),
      })),
      el("small", { class: "hint" }, b.press_edge === "down"
        ? (hasHold ? "No delay. Holding the switch sends this and then the hold action." : "No delay.")
        : (hasHold ? "Waits for you to lift your foot, so a hold can send something else instead." : "Sends when you lift your foot. Pick \u201cthe moment you press\u201d for no delay.")),
    );
  }

  /** When the hold action fires, and how long a hold is. */
  function holdTiming(b) {
    return el("div", { class: "timing" },
      field("Sends", select({
        fk: "hold_edge", value: b.hold_edge,
        options: [["release", "When you lift your foot"], ["threshold", "As soon as the hold time is up"]],
        onValue: (v) => editBtn("hold_edge", (x) => (x.hold_edge = v), "full"),
      })),
      el("div", { class: "row wrap" },
        field("Hold time (ms)", intInput({
          fk: "hold_ms", value: holdMs(b), min: 100, max: 255 * HOLD_UNIT_MS, width: "6em",
          onValue: (v) => editBtn("hold_ms", (x) => {
            const t = Math.round(v / HOLD_UNIT_MS);
            x.hold_time = t * HOLD_UNIT_MS === DEFAULT_HOLD_MS ? 0 : t;
          }),
        })),
      ),
    );
  }

  /**
   * Editor for one of a button's action slots. `slot` keys its inputs for
   * focus restore; `field_` is the button field it edits. Multi-state and
   * momentary only make sense in the tap slot.
   */
  function actionEditor(slot, field_, a) {
    const box = el("div", { class: "action-body" });
    const isTap = field_ === "on_press";
    const groups = isTap ? tapGroups() : tapGroups().filter(([g]) => g !== "States");
    const key = (k) => `${slot}.${k}`;
    const set = (fn, kind = "light") => editBtn(key("v"), (b) => fn(b[field_]), kind);

    box.append(select({
      fk: key("type"), value: pickerValue(a), groups, options: [["none", "Nothing"]],
      onValue: (v) => edit((c) => {
        const b = c.pages[store.page].buttons[store.button];
        const next = actionFromPicker(v, b[field_], field_);
        // A command picked by name also names an unlabelled switch.
        if (v === "named" && !b.label && isTap) b.label = commandFor(next.cc)?.label ?? "";
        if (isTap) {
          const error = setPressAction(c, b, next);
          return error ? { error } : undefined;
        }
        b[field_] = next;
      }),
    }));

    const row = el("div", { class: "row wrap" });
    switch (a.type) {
      case "cc": {
        const mode = ccMode(a.value);
        const named = commandFor(a.cc);
        if (namesOn()) {
          box.append(field(`${deviceName()} command`, select({
            fk: key("named"), value: named ? a.cc : "", options: [["", "Other: any CC number"]], groups: commandGroups(),
            onValue: (v) => {
              if (v === "") return;
              const cmd = commandFor(+v);
              edit((c) => {
                const b = c.pages[store.page].buttons[store.button];
                const next = actionForCommand(cmd, field_);
                if (isTap) {
                  const error = setPressAction(c, b, next);
                  if (error) return { error };
                } else b[field_] = next;
                // Rename a switch that is unlabelled or still has the old command's label.
                if (isTap && (!b.label || b.label === named?.label)) b.label = cmd.label;
              });
            },
          })));
        }
        row.append(
          field("CC number", intInput({ fk: key("cc"), value: a.cc, min: 0, max: 127, onValue: (v) => set((x) => (x.cc = v)) })),
          field("Behaviour", select({
            fk: key("mode"), value: mode, options: CC_MODES.filter(([v]) => isTap || v !== "momentary").map(([v, l]) => [v, l]),
            onValue: (m) => set((x) => {
              const cur = typeof x.value === "number" ? x.value : typeof x.value === "object" ? x.value.trigger : 127;
              x.value = m === "fixed" ? cur : m === "trigger" ? { trigger: cur } : m;
            }, "full"),
          })),
        );
        if (mode === "fixed" || mode === "trigger") {
          const cur = mode === "fixed" ? a.value : a.value.trigger;
          row.append(field("Value", intInput({
            fk: key("val"), value: cur, min: 0, max: 127,
            onValue: (v) => set((x) => (x.value = mode === "fixed" ? v : { trigger: v })),
          })));
        }
        box.append(row, el("small", { class: "hint" }, named ? commandHint(named) : CC_MODES.find(([v]) => v === mode)[2]));
        break;
      }
      case "pc":
        row.append(field("Program", intInput({ fk: key("pc"), value: a.program, min: 0, max: 127, onValue: (v) => set((x) => (x.program = v)) }),
          programHint() ?? "0-127. Many devices label these 1-128."));
        box.append(row);
        break;
      case "pc_step": {
        const preset = a.step === 1 ? "up" : a.step === -1 ? "down" : "custom";
        row.append(field("Direction", select({
          fk: key("dir"), value: preset,
          options: [["up", "Up (+1)"], ["down", "Down (−1)"], ["custom", "Custom step"]],
          onValue: (v) => set((x) => (x.step = v === "up" ? 1 : v === "down" ? -1 : x.step * 5 || 5), "full"),
        })));
        if (preset === "custom")
          row.append(field("Step", intInput({ fk: key("step"), value: a.step, min: -128, max: 127, onValue: (v) => set((x) => (x.step = v || 1)) })));
        box.append(row, el("small", { class: "hint" }, "Sends the next/previous program change from the current one (0-127, stops at the ends)."));
        break;
      }
      case "page_change":
        row.append(field("Page", select({
          fk: key("page"), value: a.page,
          options: store.config.pages.map((p, i) => [i, `${i + 1}: ${p.name || "untitled"}`]),
          onValue: (v) => set((x) => (x.page = +v), "full"),
        })));
        box.append(row);
        break;
      case "sysex": {
        const m = KATANA[a.cmd];
        row.append(field("Command", select({
          fk: key("cmd"), value: a.cmd, options: Object.entries(KATANA).map(([k, v]) => [k, v.label]),
          onValue: (v) => set((x) => {
            x.cmd = v;
            x.arg = Math.min(KATANA[v].max, x.arg);
          }, "full"),
        })));
        if (m.names)
          row.append(field("Value", select({ fk: key("arg"), value: a.arg, options: m.names.map((n, i) => [i, n]), onValue: (v) => set((x) => (x.arg = +v), "full") })));
        else
          row.append(field("Value", intInput({ fk: key("arg"), value: a.arg, min: m.min, max: m.max, onValue: (v) => set((x) => (x.arg = v)) })));
        box.append(row);
        break;
      }
      case "hid":
        if (a.hid === "consumer")
          box.append(field("Media key", select({ fk: key("media"), value: a.usage, options: MEDIA_KEYS.map((k) => [k.usage, k.label]), onValue: (v) => set((x) => (x.usage = +v), "full") })));
        else box.append(shortcutRecorder(key("rec"), a, (k) => set((x) => Object.assign(x, k), "full")));
        break;
      case "tuner":
        box.append(el("small", { class: "hint" }, "Shows the tuner. Press any switch to leave it."));
        break;
      case "tap_tempo":
        box.append(el("small", { class: "hint" }, "Tap at least twice. Sets the Katana's delay time from the interval."));
        break;
      case "cycle":
        break; // edited by cycleEditor below
    }
    return box;
  }

  function shortcutRecorder(fk, a, onKey) {
    const b = el("button", { class: "btn recorder", "data-fk": fk, title: "Click, then press the key combination" }, keyName(a.keycode, a.modifiers));
    b.addEventListener("click", () => {
      b.classList.add("listening");
      b.textContent = "Press keys…";
    });
    b.addEventListener("keydown", (e) => {
      if (!b.classList.contains("listening")) return;
      e.preventDefault();
      e.stopPropagation();
      const k = eventToHid(e);
      if (!k) return;
      b.classList.remove("listening");
      onKey(k);
    });
    b.addEventListener("blur", () => {
      if (b.classList.contains("listening")) {
        b.classList.remove("listening");
        b.textContent = keyName(a.keycode, a.modifiers);
      }
    });
    return el("div", { class: "row" }, field("Shortcut", b, "Click the box, then press the keys (e.g. Ctrl+Z)."));
  }

  function cycleEditor(ci) {
    const cfg = store.config;
    const c = cfg.cycles[ci];
    const shared = (cycleRefs(cfg).get(ci) ?? []).filter((r) => !(r.page === store.page && r.button === store.button));
    const box = el("fieldset", { class: "action cycle" }, el("legend", {}, "States"));
    const setC = (fn, kind = "full", k = "c") => edit((x) => fn(x.cycles[ci]), { key: `cyc${ci}.${k}`, kind });

    box.append(el("p", { class: "hint" }, `Each press sends the next state, then wraps to the first. Up to ${MAX_STEPS} states.`));
    if (shared.length)
      box.append(el("p", { class: "warn" }, `Shared with ${shared.map((r) => `page ${r.page + 1} switch ${SLOT_NAMES[r.button]}`).join(", ")}: changes here affect both.`));

    const list = el("ol", { class: "steps" });
    c.steps.forEach((s, si) => {
      const kind = select({
        fk: `st${si}.kind`, value: s.type,
        options: [["cc", "CC value"], ["pc", "Program"], ["sysex", "Katana"]],
        onValue: (v) => setC((cy) => {
          cy.steps[si] = v === "cc" ? { type: "cc", cc: 80, value: 0 } : v === "pc" ? { type: "pc", program: 0 } : { type: "sysex", cmd: "amp_type", arg: 1 };
        }),
      });
      const fields = el("span", { class: "step-fields" });
      const num = (k, val, min, max, label) => [el("span", { class: "inline-label" }, label),
        intInput({ fk: `st${si}.${k}`, value: val, min, max, width: "4.5em", onValue: (v) => setC((cy) => (cy.steps[si][k] = v), "light", `st${si}.${k}`) })];
      if (s.type === "cc") fields.append(...num("cc", s.cc, 0, 127, "CC"), ...num("value", s.value, 0, 127, "="));
      else if (s.type === "pc") fields.append(...num("program", s.program, 0, 127, "PC"));
      else {
        const m = KATANA[s.cmd];
        fields.append(select({ fk: `st${si}.cmd`, value: s.cmd, options: Object.entries(KATANA).map(([k, v]) => [k, v.label]), onValue: (v) => setC((cy) => { cy.steps[si].cmd = v; cy.steps[si].arg = Math.min(KATANA[v].max, cy.steps[si].arg); }) }));
        if (m.names) fields.append(select({ fk: `st${si}.arg`, value: s.arg, options: m.names.map((n, i) => [i, n]), onValue: (v) => setC((cy) => (cy.steps[si].arg = +v)) }));
        else fields.append(...num("arg", s.arg, m.min, m.max, "="));
      }
      list.append(el("li", { class: "step" },
        el("span", { class: "step-n" }, si + 1),
        kind, fields,
        el("span", { class: "step-tools" },
          el("button", { class: "btn icon small", title: "Move up", disabled: si === 0, onClick: () => setC((cy) => cy.steps.splice(si - 1, 0, ...cy.steps.splice(si, 1))) }, "↑"),
          el("button", { class: "btn icon small", title: "Move down", disabled: si === c.steps.length - 1, onClick: () => setC((cy) => cy.steps.splice(si + 1, 0, ...cy.steps.splice(si, 1))) }, "↓"),
          el("button", { class: "btn icon small", title: "Remove state", disabled: c.steps.length <= 1, onClick: () => setC((cy) => cy.steps.splice(si, 1)) }, "✕"),
        ),
      ));
    });
    box.append(list);
    box.append(el("button", {
      class: "btn small", disabled: c.steps.length >= MAX_STEPS,
      onClick: () => setC((cy) => cy.steps.push(defaultStep(cy.steps.at(-1)))),
    }, "+ Add state"));
    box.append(field("Holding the switch", select({
      fk: "cyc.long", value: c.long,
      options: [["none", "Does the hold action below"], ["reverse", "Goes back one state"], ["reset", "Jumps back to the first state"]],
      onValue: (v) => setC((cy) => (cy.long = v)),
    })));
    const used = cfg.cycles.length;
    box.append(el("small", { class: "hint" }, `Multi-state switches in use: ${used} of ${MAX_CYCLES}.`));
    return box;
  }

  // ── switch clipboard ──
  let clipboard = null;
  let openRelease = false;
  function copySwitch() {
    const b = clone(btn());
    clipboard = { button: b, cycle: b.on_press.type === "cycle" ? clone(store.config.cycles[b.on_press.index]) : null };
    toast(`Copied switch ${SLOT_NAMES[store.button]}.`);
    renderInspector();
  }
  function pasteSwitch() {
    if (!clipboard) return;
    edit((c) => {
      const b = clone(clipboard.button);
      const target = c.pages[store.page].buttons;
      if (clipboard.cycle) {
        compactCycles(c);
        if (c.cycles.length >= MAX_CYCLES) return { error: `All ${MAX_CYCLES} multi-state slots are in use.` };
        c.cycles.push(clone(clipboard.cycle));
        b.on_press = { type: "cycle", index: c.cycles.length - 1 };
      }
      target[store.button] = b;
      compactCycles(c);
    });
  }
  function clearSwitch() {
    edit((c) => {
      c.pages[store.page].buttons[store.button] = emptyButton();
      compactCycles(c);
    });
  }

  // ── MIDI thru dialog ──
  function openDeviceSettings() {
    const dlg = el("dialog", { class: "dialog" });
    const t = store.config.midi_thru;
    dlg.append(
      el("h2", {}, "MIDI thru"),
      el("p", { class: "hint" }, "Forward incoming MIDI from one port to another. Applies on every page."),
      ...THRU_FIELDS.map((f) => el("label", { class: "check" },
        el("input", { type: "checkbox", checked: t[f], onChange: (e) => edit((c) => (c.midi_thru[f] = e.target.checked)) }),
        THRU_LABELS[f])),
      el("div", { class: "row end" }, el("button", { class: "btn primary", onClick: () => dlg.close() }, "Done")),
    );
    dlg.addEventListener("close", () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  function openFirmwareUpdate() {
    const dlg = el("dialog", { class: "dialog" });
    const live = sync.connected;
    const start = el("button", { class: "btn primary" }, "Restart in update mode");
    start.addEventListener("click", async () => {
      start.disabled = true;
      start.textContent = "Restarting…";
      await sync.enterBootloader();
      dlg.close();
    });
    dlg.append(
      el("h2", {}, "Update firmware"),
      el("p", {}, live
        ? "The MIDI Captain restarts as a USB drive named RPI-RP2. Then:"
        : "Unplug the MIDI Captain, then hold switch 1 while you plug it back in. It opens as a USB drive named RPI-RP2. Then:"),
      el("ol", {},
        el("li", {}, "Drag the new firmware's .uf2 file onto the RPI-RP2 drive."),
        el("li", {}, "The drive closes and the MIDI Captain restarts on the new firmware. Pages and settings are stored apart from the firmware, so the update doesn't erase them."),
        el("li", {}, live ? "This editor reconnects by itself." : "Click Connect device.")),
      el("p", { class: "hint" }, live
        ? "If the drive doesn't appear, unplug the MIDI Captain and hold switch 1 while you plug it back in."
        : "Building from source? cargo run --release in firmware/ does all of this for you."),
      el("div", { class: "row end" },
        el("button", { class: "btn ghost", onClick: () => dlg.close() }, live ? "Cancel" : "Close"),
        live ? start : null),
    );
    dlg.addEventListener("close", () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  // ── files ──
  function exportJson() {
    const blob = new Blob([JSON.stringify(normalizeConfig(store.config), null, 2)], { type: "application/json" });
    const a = el("a", { href: URL.createObjectURL(blob), download: "midicaptain-config.json" });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  function importJson() {
    const inp = el("input", { type: "file", accept: ".json,application/json" });
    inp.addEventListener("change", async () => {
      const f = inp.files?.[0];
      if (!f) return;
      try {
        const cfg = JSON.parse(await f.text());
        if (!Array.isArray(cfg?.pages)) throw new Error("no pages in file");
        store.replace(cfg);
        store.select({ page: 0, button: 0 });
        toast(`Imported ${f.name}. Undo to go back.`);
      } catch (e) {
        toast(`Couldn't import ${f.name}: ${e.message}`);
      }
    });
    inp.click();
  }

  // ── status bar + toast ──
  let toastTimer = null;
  let toastMsg = "";
  function toast(msg) {
    toastMsg = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastMsg = "";
      renderStatus();
    }, 5000);
    renderStatus();
  }
  function renderStatus() {
    clear(R.status);
    const problems = validateConfig(store.config);
    if (toastMsg) R.status.append(el("span", { class: "toast" }, toastMsg));
    else if (sync.message) R.status.append(el("span", { class: `msg ${sync.status}` }, sync.message));
    if (problems.length)
      R.status.append(...problems.slice(0, 3).map((e) =>
        el("button", { class: "problem", onClick: () => store.select({ page: e.page, button: e.button }) },
          `Page ${e.page + 1}, switch ${SLOT_NAMES[e.button]}: ${e.msg}`)));
  }

  // ── keyboard ──
  document.addEventListener("keydown", (e) => {
    const typing = e.target.closest?.("input, select, textarea, .recorder.listening");
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !typing) {
      e.preventDefault();
      e.shiftKey ? store.redo() : store.undo();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y" && !typing) {
      e.preventDefault();
      store.redo();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && !typing && !getSelection()?.toString()) {
      copySwitch();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v" && !typing) {
      pasteSwitch();
    } else if (!typing && e.target.closest?.(".board") && e.key.startsWith("Arrow")) {
      e.preventDefault();
      let r = BOARD_LAYOUT.findIndex((row) => row.includes(store.button));
      let col = BOARD_LAYOUT[r].indexOf(store.button);
      if (e.key === "ArrowLeft") col = Math.max(0, col - 1);
      if (e.key === "ArrowRight") col = Math.min(4, col + 1);
      if (e.key === "ArrowUp") r = 0;
      if (e.key === "ArrowDown") r = 1;
      store.select({ button: BOARD_LAYOUT[r][col] });
      R.board.querySelector(`[data-bi="${store.button}"]`)?.focus();
    }
  });

  // ── wiring ──
  function renderAll() {
    keepFocus(() => {
      renderHeader();
      renderPages();
      renderBoard();
      renderPageSettings();
      renderInspector();
      renderStatus();
    });
  }
  store.subscribe((kind) => {
    if (kind === "light") {
      // The edited field lives in the inspector or page settings; leave those
      // alone so the caret and IME composition aren't disturbed.
      renderHeader();
      renderPages();
      renderBoard();
      renderStatus();
    } else if (kind === "select") {
      renderAll();
    } else {
      renderAll();
    }
  });
  sync.subscribe(() => {
    renderHeader();
    renderStatus();
  });
  renderAll();
}
