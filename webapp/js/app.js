// Entry point for the live editor (index.html).

import { createStore } from "./ui/store.js";
import { createSync } from "./ui/sync.js";
import { mountEditor } from "./ui/editor.js";
import { loadDeviceNames } from "./ui/devices.js";

// Device command names are optional; the editor works without them.
await loadDeviceNames();
const store = createStore();
const sync = createSync(store);
mountEditor(document.getElementById("app"), store, sync);
// Reopen a device this browser already has permission for; no prompt.
sync.tryKnown();
