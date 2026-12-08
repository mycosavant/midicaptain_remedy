# Live editor (Remedy firmware)

`index.html` edits the configuration of a MIDI Captain running the Remedy
(Rust/Embassy) firmware over USB serial. With **Live** on, each change reaches
the pedal about a third of a second after you stop typing. The device writes it
to flash and applies it without rebooting, and stays on the page you're
editing.

The stock-firmware preset file editor is `oem.html` (`app.js` + `style.css`).
It builds Paint Audio `page*.txt` / `gekey*.dat` files and has no device link.

## Run

Web Serial needs Chrome or Edge and a secure context (`https://` or
`localhost`; not `file://`).

```bash
node webapp/test/serve.mjs 5199     # then open http://localhost:5199/
```

Click **Connect device** and pick `2E8A:102D` (serial `RMDY-DEV-0001`). After
the first time, the editor reconnects by itself when the page loads or the
pedal is plugged in.

## What you can edit

- **Switches:** label, LED colour, press action, hold action, radio group.
  Press actions: CC (on/off, momentary, fixed value, self-toggling device),
  program change, bank up/down, multi-state, page next/previous/go to, Katana
  commands, keyboard shortcut (press the keys to record it), media key, tuner,
  tap tempo. Every one of these also works as a hold action, except
  multi-state.
- **Timing, per switch:** whether the press action sends the moment the
  switch goes down or when you lift your foot (the default, which lets the same
  switch also have a hold action), whether the hold action sends as soon as the
  hold time is up or on release, the hold time itself (100-2550 ms, default
  500), and two extra actions on release: one after a short press, one after a
  hold. These match the stock firmware's `short_dw` / `long` / `short_up` /
  `long_up`. With "the moment you press" and a hold action, a hold sends both.
- **Multi-state (keytimes):** a list of up to 8 states on the switch itself.
  Each press sends the next state. Hold can step back, jump to the first state,
  or run a normal hold action.
- **Pages:** up to 8; add, rename, duplicate, reorder, delete. "Go to page"
  targets follow moves and deletes. Each page binds the encoder and both
  expression pedals.
- **MIDI thru** routing (device-wide).

Undo/redo (Ctrl+Z / Ctrl+Shift+Z) covers every edit. Copy/paste a switch with
Ctrl+C / Ctrl+V. Arrow keys move around the board. The working config is kept
in the browser, so a reload doesn't lose it. Export/Import uses the same JSON
as `firmware/scripts/cdc_config_client.py get --json` / `set`.

## Layout

```
webapp/
├── index.html, css/editor.css, js/app.js   live editor
├── oem.html, app.js, style.css             stock-firmware file editor
├── js/device/      no DOM; runs in Node
│   ├── varint.js, crc16.js, cobs.js, frame.js   framing
│   ├── postcard.js       RuntimeConfig <-> bytes (proto v9)
│   ├── runtimeconfig.js  limits, defaults, normalize, validate, summaries
│   ├── serial.js         Web Serial transport
│   └── protocol.js       CdcLink: hello / getConfig / setConfig
├── js/ui/
│   ├── store.js    config + selection + undo history + local draft
│   ├── sync.js     connect, auto-reconnect, debounced live push
│   ├── editor.js   the view
│   ├── keys.js     browser key codes <-> USB HID usages
│   └── dom.js      element helper
└── test/
    ├── codec.test.mjs         npm test
    ├── config_vectors.json    from gen_config_vectors.py
    ├── golden_vectors.json    framing vectors, from gen_golden.py
    └── fixtures/device_v8.bin a v8 config read from a real device (migration test)
```

## Keeping the codec in step with the firmware

The wire format is defined by `firmware/src/config/mod.rs` and
`firmware/src/proto.rs`. `firmware/scripts/cdc_config_client.py` is the
reference host client, checked byte-for-byte against hardware.
`js/device/postcard.js` is a port of it with the same JSON shape.

After any firmware wire change:

1. Update `cdc_config_client.py` and check it against a device.
2. Update `postcard.js` and `PROTO_VERSION` in `protocol.js`.
3. `python webapp/test/gen_config_vectors.py` (it imports the Python client,
   so the vectors come from the reference, not a second copy).
4. `cd webapp && npm test`.

## Not done yet

- `REBOOT` (0x04) is not implemented on the device.
- No import from stock-firmware preset files into a Remedy config.
- One global MIDI channel (set on the device), not per action.
