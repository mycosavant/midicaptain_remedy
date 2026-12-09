// "HeadRush rigs" panel: pick a Core rig for each switch that sends a Program
// Change, and link them (see js/headrush/core.js for what linking does).

import { el, clear } from "./dom.js";
import { LABEL_CAP, SLOT_NAMES, truncateToBytes } from "../device/runtimeconfig.js";
import { Core, CoreError, readCore, applyLinks, scanLinks, enableProgramChange } from "../headrush/core.js";

const HOST_KEY = "mc-remedy-core-host";
const LINKS_KEY = "mc-remedy-rig-links"; // { host: { program: rig } }
const DEFAULT_HOST = "headrushcore.local";

function loadLinks(host) {
  try {
    const all = JSON.parse(localStorage.getItem(LINKS_KEY) ?? "{}");
    return new Map(Object.entries(all[host] ?? {}).map(([p, r]) => [Number(p), r]));
  } catch {
    return new Map();
  }
}
function saveLinks(host, links) {
  let all = {};
  try {
    all = JSON.parse(localStorage.getItem(LINKS_KEY) ?? "{}");
  } catch {
    /* start over */
  }
  all[host] = Object.fromEntries(links);
  localStorage.setItem(LINKS_KEY, JSON.stringify(all));
}

/** The switches that send a Program Change, grouped by program number. */
export function programSlots(cfg) {
  const slots = new Map();
  cfg.pages.forEach((page, pi) =>
    page.buttons.forEach((b, bi) => {
      if (b.on_press?.type !== "pc") return;
      const p = b.on_press.program;
      if (!slots.has(p)) slots.set(p, []);
      slots.get(p).push({ page: pi, button: bi, where: `${page.name || `Page ${pi + 1}`}, switch ${SLOT_NAMES[bi]}` });
    }));
  return [...slots].sort((a, b) => a[0] - b[0]).map(([program, buttons]) => ({ program, buttons }));
}

/** A switch label from a rig name: "#HR - 03 Chime Time" -> "CHIME TIME". */
export function rigLabel(name, program) {
  const s = name
    .replace(/^#?\s*HR\s*-\s*/i, "")
    .replace(/^\d+\s*[-.]?\s*/, "")
    .replace(/\.rig$/i, "")
    .toUpperCase()
    .replace(/[^\x20-\x7e]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return truncateToBytes(s, LABEL_CAP).trim() || `RIG ${program + 1}`;
}

const STEP_TEXT = {
  check: (e) => `Checking ${e.rig}…`,
  scan: (e) => `Looking for the current owner: rig ${e.index} of ${e.of} (${e.rig})…`,
  release: (e) => `Taking Program Change ${e.program + 1} off ${e.rig}…`,
  link: (e) => `Linking ${e.rig} to Program Change ${e.program + 1}…`,
  restore: (e) => `Going back to ${e.rig}…`,
  done: () => "Done.",
};

export function openRigLinks({ store, edit, toast }) {
  const slots = programSlots(store.config);
  const dlg = el("dialog", { class: "dialog wide rig-links" });
  const body = el("div");
  const status = el("p", { class: "hint", role: "status" });
  let core = null;
  let state = null;
  let links = new Map(); // program -> rig, as far as this browser knows
  let busy = false;
  const inputs = new Map(); // program -> <input>

  const host = el("input", { type: "text", value: localStorage.getItem(HOST_KEY) ?? DEFAULT_HOST, "aria-label": "Core address", spellcheck: "false" });
  const connectBtn = el("button", { class: "btn primary", onClick: connect }, "Connect");
  host.addEventListener("keydown", (e) => e.key === "Enter" && connect());
  const nameSwitches = el("input", { type: "checkbox", checked: true });
  const linkBtn = el("button", { class: "btn primary", onClick: link, disabled: true }, "Link");

  const say = (text, kind = "") => {
    status.textContent = text;
    status.className = `hint ${kind}`;
  };
  const setBusy = (on) => {
    busy = on;
    for (const n of [host, connectBtn, linkBtn, nameSwitches, ...inputs.values(), ...body.querySelectorAll("button")]) n.disabled = on;
    if (!on) linkBtn.disabled = !state;
  };

  async function connect() {
    const h = host.value.trim();
    if (!h) return;
    core = new Core(h);
    say("Connecting…");
    setBusy(true);
    try {
      state = await readCore(core);
      localStorage.setItem(HOST_KEY, h);
      links = loadLinks(h);
      // The loaded rig's number is known without asking.
      if (state.loadedProgram >= 0) links.set(state.loadedProgram, state.loaded);
      // Forget links the Core no longer has.
      for (const [p, rig] of links) if (!state.taken(p) || !state.rigs.includes(rig)) links.delete(p);
      say(`Connected: ${state.rigs.length} rigs. Loaded: ${state.loaded}.`, "ok");
      render();
    } catch (e) {
      state = null;
      say(e instanceof CoreError ? e.message : `Couldn't reach the Core: ${e.message}`, "err");
      clear(body);
    } finally {
      setBusy(false);
    }
  }

  function render() {
    clear(body);
    inputs.clear();
    if (!slots.length) {
      body.append(el("p", {}, "No switch sends a Program Change yet. Set a switch's press action to Program change (or load the HeadRush preset), then come back."));
      return;
    }
    const listId = "core-rig-names";
    body.append(el("datalist", { id: listId }, state.rigs.map((r) => el("option", { value: r }))));
    if (!state.receivesProgramChange)
      body.append(el("p", { class: "warn" },
        "The Core ignores Program Change right now, so these switches won't load rigs. ",
        el("button", { class: "btn", onClick: turnOnPc }, "Turn it on")));

    const unknown = slots.filter((s) => state.taken(s.program) && !links.has(s.program));
    const rows = slots.map((s) => {
      const current = links.get(s.program) ?? "";
      const input = el("input", { type: "text", list: listId, value: current, placeholder: "No rig", "aria-label": `Rig for Program Change ${s.program + 1}`, spellcheck: "false" });
      inputs.set(s.program, input);
      const note = el("span", { class: "hint" });
      const update = () => {
        const v = input.value.trim();
        input.classList.toggle("bad", !!v && !state.rigs.includes(v));
        note.textContent =
          v && !state.rigs.includes(v) ? "No rig with that name"
            : v === current ? (current ? "Linked" : state.taken(s.program) ? "Another rig has this number" : "")
              : v ? "Will link" : "Will unlink";
      };
      input.addEventListener("input", update);
      update();
      return el("tr", {},
        el("td", {}, el("b", {}, `PC ${s.program + 1}`), el("div", { class: "hint" }, s.buttons.map((b) => b.where).join("; "))),
        el("td", {}, input),
        el("td", {}, note));
    });
    body.append(
      el("table", { class: "rig-table" },
        el("thead", {}, el("tr", {}, el("th", {}, "Switch"), el("th", {}, "Core rig"), el("th", {}, ""))),
        el("tbody", {}, rows)),
      el("label", { class: "check" }, nameSwitches, "Name the switches after their rigs"),
      unknown.length
        ? el("p", { class: "hint" },
          `${unknown.length === 1 ? "One number is" : `${unknown.length} numbers are`} taken by rigs this editor hasn't linked. `,
          el("button", { class: "btn", onClick: findLinks }, "Find them"),
          ` (loads each rig in turn, about half a second each; you'll hear it)`)
        : null,
    );
  }

  async function turnOnPc() {
    setBusy(true);
    try {
      await enableProgramChange(core);
      state = await readCore(core);
      render();
    } catch (e) {
      say(e.message, "err");
    } finally {
      setBusy(false);
    }
  }

  async function findLinks() {
    const programs = slots.map((s) => s.program).filter((p) => state.taken(p) && !links.has(p));
    setBusy(true);
    try {
      const found = await scanLinks(core, programs, (e) => say(STEP_TEXT[e.kind]?.(e) ?? ""));
      for (const [p, rig] of found) links.set(p, rig);
      saveLinks(core.host, links);
      state = await readCore(core);
      say(found.size ? `Found ${found.size}.` : "None of those numbers belong to a rig any more.", "ok");
      render();
    } catch (e) {
      say(e.message, "err");
    } finally {
      setBusy(false);
    }
  }

  async function link() {
    if (!state) return;
    const assign = new Map();
    const release = new Map();
    for (const { program } of slots) {
      const v = inputs.get(program).value.trim();
      const current = links.get(program);
      if (v && !state.rigs.includes(v)) return say(`There's no rig named "${v}" on the Core.`, "err");
      if (v && v !== current) assign.set(program, v);
      if (!v && current) release.set(program, current);
    }
    const picked = [...inputs.values()].map((i) => i.value.trim()).filter(Boolean);
    if (new Set(picked).size !== picked.length) return say("The same rig is picked for two switches.", "err");
    if (!assign.size && !release.size) return say("Nothing to change.");
    const unknown = [...assign.keys()].filter((p) => state.taken(p) && !links.has(p));
    if (unknown.length && !confirm(
      `Program Change ${unknown.map((p) => p + 1).join(", ")} already belongs to a rig this editor didn't link. ` +
      "To free it, the editor loads rigs one at a time until it finds it, which you'll hear. Go ahead?")) return;

    setBusy(true);
    try {
      const done = await applyLinks(core, { assign, release, hints: links }, (e) => say(STEP_TEXT[e.kind]?.(e) ?? ""));
      for (const p of release.keys()) links.delete(p);
      for (const [p, rig] of done) {
        for (const [q, r] of links) if (r === rig) links.delete(q); // a rig moved
        links.set(p, rig);
      }
      saveLinks(core.host, links);
      if (nameSwitches.checked) {
        const labels = new Map([...release.keys()].map((p) => [p, `RIG ${p + 1}`]));
        for (const [p, rig] of done) labels.set(p, rigLabel(rig, p));
        edit((cfg) => {
          for (const s of slots) {
            if (!labels.has(s.program)) continue;
            for (const b of s.buttons) cfg.pages[b.page].buttons[b.button].label = labels.get(s.program);
          }
        });
      }
      state = await readCore(core);
      const n = done.size + release.size;
      say(`Done: ${n} ${n === 1 ? "switch" : "switches"} updated on the Core.${nameSwitches.checked ? " Switch names updated here too." : ""}`, "ok");
      toast?.("HeadRush rigs linked.");
      render();
    } catch (e) {
      say(e.message, "err");
    } finally {
      setBusy(false);
    }
  }

  dlg.append(
    el("h2", {}, "HeadRush rigs"),
    el("p", { class: "hint" },
      "Pick the Core rig each Program Change switch should load. Linking also makes the Core send that Program Change back whenever the rig loads, so the MIDI Captain lights the right switch even when you change rigs on the Core (needs a cable from the Core's MIDI OUT to the MIDI Captain's MIDI IN)."),
    el("div", { class: "row" }, el("label", { class: "field grow" }, el("span", { class: "field-label" }, "Core address"), host), connectBtn),
    status,
    body,
    el("div", { class: "row end" },
      el("button", { class: "btn ghost", onClick: () => !busy && dlg.close() }, "Close"),
      linkBtn),
  );
  dlg.addEventListener("cancel", (e) => busy && e.preventDefault());
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  connect();
}
