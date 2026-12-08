// Device sync: connect / auto-reconnect over Web Serial, and live push.
//
// With live sync on, every edit is sent shortly after you stop changing
// things. One SET is in flight at a time; edits made while it runs are sent
// right after, so the device always ends on the latest config. The device
// writes the config to flash and applies it before it replies.

import { CdcLink, REBOOT_TARGET } from "../device/protocol.js";
import { PROTO_ERROR } from "../device/frame.js";
import { normalizeConfig, validateConfig } from "../device/runtimeconfig.js";

const LIVE_KEY = "mc-remedy-live";
const DEBOUNCE_MS = 300;

/**
 * status: "unsupported" | "disconnected" | "connecting" | "synced"
 *       | "pending" | "sending" | "invalid" | "error" | "updating"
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
    updating: false, // sent to the bootloader; the port closing is expected
  };

  const emit = () => listeners.forEach((fn) => fn());
  const set = (status, message = "") => {
    st.status = status;
    st.message = message;
    emit();
  };
  const connected = () => link.isOpen && st.version !== null;
  const dirty = () => connected() && st.deviceRev !== store.rev;

  const UPDATE_MSG =
    "Update mode: drag the firmware's .uf2 file onto the RPI-RP2 drive. The editor reconnects when the MIDI Captain restarts.";

  link.onClose = () => {
    st.version = null;
    clearTimeout(st.timer);
    if (st.updating) set("updating", UPDATE_MSG);
    else set("disconnected", "Device unplugged. Plug it back in; the editor reconnects on its own.");
  };

  async function handshakeAndRead({ fromDraft, afterUpdate = false }) {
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
    const draftNote = fromDraft && differs ? " Your previous local draft is one Undo away." : "";
    set(
      "synced",
      afterUpdate
        ? `The MIDI Captain restarted and reconnected.${draftNote}`
        : draftNote
          ? `Loaded the device's config.${draftNote}`
          : "Connected. Showing the device's current config.",
    );
  }

  async function open(port, opts) {
    const afterUpdate = st.updating;
    st.updating = false;
    try {
      if (port) await link.connectPort(port);
      else await link.connect();
      await handshakeAndRead({ ...opts, afterUpdate });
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
    /**
     * Restart the device into its USB bootloader for a firmware update.
     * Unsent edits stay in this editor's draft. Resolves false (with the
     * reason in `message`) if the device didn't accept.
     */
    async enterBootloader() {
      if (!connected()) return false;
      clearTimeout(st.timer);
      await st.inflight;
      st.updating = true;
      try {
        await link.reboot(REBOOT_TARGET.BOOTLOADER);
      } catch (e) {
        st.updating = false;
        set("error", PROTO_ERROR[e?.code] === "BadCommand"
          ? "This firmware is older than the update button and the switch 1 shortcut. Update it once with the debug probe or the BOOTSEL pads (firmware/README.md); after that, this button works."
          : `Couldn't start update mode: ${friendly(e)}`);
        return false;
      }
      st.version = null;
      await link.disconnect().catch(() => {});
      set("updating", UPDATE_MSG);
      return true;
    },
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
