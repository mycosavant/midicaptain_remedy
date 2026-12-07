// Editor state: the working config, selection, and undo/redo history. Every
// change goes through commit(), which records history, saves a local draft
// (so a reload never loses work), and notifies listeners.

import { emptyConfig, normalizeConfig, clone } from "../device/runtimeconfig.js";

const DRAFT_KEY = "mc-remedy-draft-v8";
const HISTORY_LIMIT = 200;
const COALESCE_MS = 1200;

export function createStore() {
  const s = {
    config: loadDraft() ?? emptyConfig(),
    page: 0,
    button: 0,
    undo: [],
    redo: [],
    lastKey: null,
    lastAt: 0,
    rev: 0, // bumps on every change; the sync layer compares against it
  };
  const listeners = new Set();

  function emit(kind) {
    for (const fn of listeners) fn(kind);
  }

  function saveDraft() {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(s.config));
    } catch {
      /* storage full or disabled: drafts are a convenience */
    }
  }

  return {
    get config() {
      return s.config;
    },
    get page() {
      return Math.min(s.page, s.config.pages.length - 1);
    },
    get button() {
      return s.button;
    },
    get rev() {
      return s.rev;
    },
    get canUndo() {
      return s.undo.length > 0;
    },
    get canRedo() {
      return s.redo.length > 0;
    },
    activePage() {
      return s.config.pages[this.page];
    },
    activeButton() {
      return this.activePage().buttons[s.button];
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    /**
     * Apply an edit. `mutate(config)` changes the config in place. To abort
     * (nothing is recorded) it returns `{ error: "why" }`; any other return
     * value is ignored, so one-line arrow mutators are fine.
     * Options:
     *   key   — edits with the same key in quick succession share one undo
     *           step (typing a label is one undo, not one per letter)
     *   kind  — "light" (text-like edit: views that hold the input stay put)
     *           or "full" (structure changed: re-render everything)
     */
    commit(mutate, { key = null, kind = "full" } = {}) {
      const before = JSON.stringify(s.config);
      const res = mutate(s.config);
      if (res && typeof res === "object" && typeof res.error === "string") {
        s.config = JSON.parse(before);
        return res.error;
      }
      if (JSON.stringify(s.config) === before) return null;
      const now = Date.now();
      if (!(key && key === s.lastKey && now - s.lastAt < COALESCE_MS)) {
        s.undo.push(before);
        if (s.undo.length > HISTORY_LIMIT) s.undo.shift();
      }
      s.redo.length = 0;
      s.lastKey = key;
      s.lastAt = now;
      s.rev++;
      saveDraft();
      emit(kind);
      return null;
    },

    undo() {
      if (!s.undo.length) return;
      s.redo.push(JSON.stringify(s.config));
      s.config = JSON.parse(s.undo.pop());
      s.lastKey = null;
      s.rev++;
      saveDraft();
      emit("full");
    },
    redo() {
      if (!s.redo.length) return;
      s.undo.push(JSON.stringify(s.config));
      s.config = JSON.parse(s.redo.pop());
      s.lastKey = null;
      s.rev++;
      saveDraft();
      emit("full");
    },

    select({ page = s.page, button = s.button } = {}) {
      s.page = page;
      s.button = button;
      emit("select");
    },

    /**
     * Replace the whole config (device read, file import). Recorded as one
     * undo step unless `history` is false, e.g. the first read on connect.
     */
    replace(cfg, { history = true } = {}) {
      if (history) s.undo.push(JSON.stringify(s.config));
      else s.undo.length = 0;
      s.redo.length = 0;
      s.config = normalizeConfig(clone(cfg));
      s.page = Math.min(s.page, s.config.pages.length - 1);
      s.lastKey = null;
      s.rev++;
      saveDraft();
      emit("full");
    },
  };
}

function loadDraft() {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    return raw ? normalizeConfig(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}
