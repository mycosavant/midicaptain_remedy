// Device sync: connect / auto-reconnect over Web Serial, and live push.
//
// With live sync on, every edit is sent shortly after you stop changing
// things. One SET is in flight at a time; edits made while it runs are sent
// right after, so the device always ends on the latest config. The device
// writes the config to flash and applies it before it replies.

import { CdcLink } from "../device/protocol.js";
import { normalizeConfig, validateConfig } from "../device/runtimeconfig.js";

const LIVE_KEY = "mc-remedy-live";
const DEBOUNCE_MS = 300;

/**
 * status: "unsupported" | "disconnected" | "connecting" | "synced"
 *       | "pending" | "sending" | "invalid" | "error"
 */
export function createSync(store) {
  const link = new CdcLink();
  const listeners = new Set();
  const st = {
    status: CdcLink.isSupported() ? "disconnected" : "unsupported",
    message: "",
    version: null,
    live: localStorage.getItem(LIVE_KEY) !== "off",
    deviceRev: -1, // store.rev the device is known to hold
    timer: null,
    inflight: null,
    loading: false, // replacing the config with the device's; not an edit
  };

  const emit = () => listeners.forEach((fn) => fn());
  const set = (status, message = "") => {
    st.status = status;
    st.message = message;
    emit();
  };
  const connected = () => link.isOpen && st.version !== null;
  const dirty = () => connected() && st.deviceRev !== store.rev;

  link.onClose = () => {
    st.version = null;
    clearTimeout(st.timer);
    set("disconnected", "Device unplugged. Plug it back in; the editor reconnects on its own.");
  };

  async function handshakeAndRead({ fromDraft }) {
    set("connecting", "Talking to the device…");
    st.version = await link.hello();
    const cfg = await link.getConfig();
    const differs = JSON.stringify(normalizeConfig(cfg)) !== JSON.stringify(store.config);
    st.loading = true;
    try {
      store.replace(cfg, { history: fromDraft && differs });
    } finally {
      st.loading = false;
    }
    st.deviceRev = store.rev;
    set(
      "synced",
      fromDraft && differs
        ? "Loaded the device's config. Your previous local draft is one Undo away."
        : "Connected. Showing the device's current config.",
    );
  }

  async function open(port, opts) {
    try {
      if (port) await link.connectPort(port);
      else await link.connect();
      await handshakeAndRead(opts);
    } catch (e) {
      st.version = null;
      await link.disconnect().catch(() => {});
      if (e?.name === "NotFoundError") set("disconnected", ""); // picker cancelled
      else set("error", friendly(e));
    }
  }

  function friendly(e) {
    const m = e?.message ?? String(e);
    if (/protocol mismatch/.test(m)) return m;
    if (/Failed to open|already open|NetworkError/i.test(m))
      return "Couldn't open the port. Close other programs using it (serial monitor, another editor tab) and try again.";
    if (/timed out/.test(m)) return "The device didn't answer. Is it running the Remedy firmware?";
    return m;
  }

  async function push() {
    clearTimeout(st.timer);
    if (!connected() || st.inflight) return;
    if (!dirty()) {
      set("synced");
      return;
    }
    const errors = validateConfig(store.config);
    if (errors.length) {
      set("invalid", "Not sent: fix the highlighted problem first.");
      return;
    }
    const rev = store.rev;
    set("sending");
    st.inflight = link
      .setConfig(normalizeConfig(store.config))
      .then(() => {
        st.deviceRev = rev;
        set(dirty() ? "pending" : "synced");
      })
      .catch((e) => set("error", `Send failed: ${friendly(e)}`))
      .finally(() => {
        st.inflight = null;
        if (st.live && dirty() && st.status !== "error") schedule();
      });
    await st.inflight;
  }

  function schedule() {
    clearTimeout(st.timer);
    st.timer = setTimeout(push, DEBOUNCE_MS);
  }

  store.subscribe((kind) => {
    if (kind === "select" || st.loading || !connected()) return;
    if (st.live) {
      if (!st.inflight) set("pending");
      schedule();
    } else {
      set("pending");
    }
  });

  // Reconnect without a prompt when a known device appears (plug-in or reload).
  async function tryKnown() {
    if (connected() || st.status === "connecting" || !CdcLink.isSupported()) return;
    const [port] = await CdcLink.knownPorts();
    if (port) await open(port, { fromDraft: true });
  }
  if (CdcLink.isSupported()) navigator.serial.addEventListener("connect", () => setTimeout(tryKnown, 400));

  return {
    get status() {
      return st.status;
    },
    get message() {
      return st.message;
    },
    get version() {
      return st.version;
    },
    get live() {
      return st.live;
    },
    get connected() {
      return connected();
    },
    get dirty() {
      return dirty();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    tryKnown,
    connect: () => open(null, { fromDraft: true }),
    async disconnect() {
      clearTimeout(st.timer);
      await st.inflight;
      st.version = null;
      await link.disconnect();
      set("disconnected", "");
    },
    send: push,
    async reload() {
      if (!connected()) return;
      await st.inflight;
      try {
        await handshakeAndRead({ fromDraft: true });
      } catch (e) {
        set("error", friendly(e));
      }
    },
    setLive(on) {
      st.live = on;
      localStorage.setItem(LIVE_KEY, on ? "on" : "off");
      if (on && dirty()) schedule();
      emit();
    },
  };
}
