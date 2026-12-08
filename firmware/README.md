# MIDICaptain Remedy — Rust + Embassy firmware

Rust port of the MIDI Captain firmware. **Status: functionally complete
for the single-device live use case (Waves 1–3 merged).** The full
input→router→output pipeline runs on hardware: footswitches/encoder/
expression pedals → config-driven action dispatch → display + LEDs + MIDI.
Landed and merged: the config/page action system (8 action tiers — CC
toggle/momentary/trigger, Program Change + step, radio groups, multi-state
cycles, tap-tempo, USB-HID, MIDI-thru matrix), the page-grid performance
screen, the settings menu with live pedal calibration, an on-device config
editor (`Mode::Edit`), a chromatic tuner mode, flash persistence, and a
USB-CDC config-sync link (COBS+CRC-16, GET/SET, hot-reload). See
[`HANDOFF.md`](HANDOFF.md) for the remaining tail (SysEx-in routing →
device sync, PWM backlight, audio-DSP tuner, webapp sync) and
[`ARCHITECTURE.md`](ARCHITECTURE.md) for the task graph.

This crate lives alongside the existing CircuitPython firmware in
[`../remedy/`](../remedy/). That code is the **behavioural reference**
(observable port behaviours, BOSS Katana SysEx, page layouts, expression
calibration). The Rust architecture is fresh — see
[`ARCHITECTURE.md`](ARCHITECTURE.md) for the task graph.

## Quickstart

Prerequisites:

```powershell
rustup target add thumbv6m-none-eabi
cargo install elf2uf2-rs       # for UF2 flashing (default runner)
py -m pip install pyserial     # the runner script talks to the MC over USB serial
# Optional, once you have a debug probe:
# cargo install probe-rs-tools
```

> ⚠️  The `rust-toolchain.toml` pins `channel = "stable"` and the
> `thumbv6m-none-eabi` target. On first `cargo build`, rustup will
> install both automatically.

Build:

```powershell
# from this directory
cargo build --bins --examples              # dev build (app binary + examples)
cargo build --bins --examples --release    # production build
```

The green gate (run before pushing) is both of:

```powershell
cargo build  --release --bins --examples
cargo clippy --release --lib --bins --examples -- -D warnings
```

Flash the app binary or a particular example — see below for the two paths.

> **Validating a change?** [`TESTING.md`](TESTING.md) is the full playbook —
> the gate, the on-hardware self-tests, on-device manual checks, the CDC /
> MIDI-monitor tooling, a per-feature validation matrix, and a pre-merge
> checklist.

## Flashing

### Over USB (no probe)

The default runner is [`scripts/flash_usb.py`](scripts/flash_usb.py). From
this directory:

```powershell
cargo run --release --bin midicaptain     # the application firmware
cargo run --release --example blink       # or any example
```

If the MC is running the Remedy firmware, the script asks it to restart into
the RP2040's ROM USB bootloader, waits for the `RPI-RP2` drive, converts the
ELF to UF2 and copies it over. The bootloader flashes it and restarts the MC.
Saved config and settings live above the firmware image, so they survive.
It also works on a plain `.uf2`: `py scriptslash_usb.py firmware.uf2`.

Ways into the bootloader, from easiest:

1. **The REBOOT command** over the USB serial link (`scripts/cdc_config_client.py
   COM5 bootloader`). The runner script does this for you, and so does the
   webapp's **Update firmware** button.
2. **The 1200-baud touch:** open the MC's serial port at 1200 baud and close
   it. Flashing tools that know the convention do this; so does
   [`../scripts/bootsel_hammer.py`](../scripts/bootsel_hammer.py).
3. **Hold Switch 1 while powering on.** The firmware checks this before
   anything else starts, so it works even with a build that hangs later in
   boot. Use it after flashing an example (examples don't answer 1 or 2).
4. **The BOOTSEL pads** under the back cover (see [`HARDWARE.md`](HARDWARE.md)),
   for a build that doesn't boot at all. The bootloader is in mask ROM, so this
   always works.

The firmware also runs a hardware watchdog: if the router stops responding
for 4 s, or the firmware stops running entirely, the MC restarts within about
8 s more, and logs why on the next boot.

### With a debug probe: `probe-rs run`

A probe on the SWD pads (see [`HARDWARE.md`](HARDWARE.md)) gives you RTT logs
and breakpoints. Override the runner per command:

```powershell
$env:CARGO_TARGET_THUMBV6M_NONE_EABI_RUNNER = "probe-rs run --chip RP2040 --speed 1000"
cargo run --release --bin midicaptain
```

(Unset the env var, or open a fresh shell, to go back to USB.)

## Examples

Bring-up / transport sanity checks and per-module proof binaries. Keep
features *out* of these — they exercise one module each; real behaviour
lives under `src/`.

| Example | What it proves |
|---|---|
| `blink` | Chip + Embassy executor alive, PIO+DMA WS2812 driver works on GP7. Lights LED 0 of the chain through red → green → blue at ~3 Hz. |
| `serial_echo` | USB CDC ACM device on VID 0x2E8A (RP2040 standard), composite-friendly descriptors, echoes bytes, handles the 1200-baud BOOTSEL touch. |
| `midi_passthrough` | USB-MIDI device + DIN UART at 31250 baud, bidirectional bridge between them. Channel-voice messages only (no SysEx) — superseded by `midi_engine_test` for the real engine. |
| `display_splash` | Brings up the ST7789 (mipidsi 0.10, `Deg0`+offset(0,0), colour inversion ON) and renders the Remedy splash. **Hardware-validated.** |
| `display_widgets` | Animates `ValueBar` + `TextPanel`, logging dirty-flag gating (SPI quiet when nothing changed). |
| `encoder_test` | Logs `EncoderEvent`s: detented turns, velocity acceleration, debounced push. |
| `expression_test` | Logs `ExprEvent`s from both ADC pedals (GP27/GP28) with smoothing + calibration mapping. |
| `leds_test` | Cycles `LedFrame`s through the 30-pixel chain via the LED task (keeps every channel ≤ 32). |
| `storage_test` | Writes a distinctive value to every setting, reads it back through real flash, asserts the round-trip (and persistence across reboots). |
| `midi_engine_test` | Byte-exact codec self-test (Katana DT1/RQ1, Roland checksum, SysEx USB round-trip, running-status decode) vs the CircuitPython reference, then runs the live mux. |

## Logging

`defmt-rtt` carries log output, which needs the probe: with `probe-rs run`
logs stream automatically. Flashed over USB, the firmware still logs, but
nothing reads it until a probe attaches (`probe-rs attach`).

Default level is `info`. Override per-run:

```powershell
$env:DEFMT_LOG = "trace"
cargo run --release --example blink
```

## What's verified

- `cargo build --release --bins --examples` → clean (app binary + all examples).
- `cargo clippy --release --bins --examples -- -D warnings` → clean.
- **ST7789 display: hardware-validated** on real silicon (Pi Debug Probe):
  splash + widgets render upright, centred, flicker-free.
- MIDI codec: `midi_engine_test`'s self-test asserts byte-exactness against
  vectors from the CircuitPython reference (`remedy/lib/midi.py`).
- Self-tests gate behaviour: `config_selftest`, `storage_coexist_selftest`,
  `proto_selftest`, `pitch_selftest` (run them per `TESTING.md §3`).
- **App pipeline hardware-validated** on real silicon (probe-rs/SWD): clean
  boot, footswitch → page-nav + toggle LEDs, flash settings persist across
  reboot. The audio-DSP tuner front-end (GP26) is the one path still
  awaiting a hardware mod before its `adc_task` can be validated.

## What's next

Waves 1–3 are merged. The remaining tail (see [`HANDOFF.md`](HANDOFF.md)
for the dependency map and parallel/serial split):

1. **Route `SYSEX_IN` into the router** (serial glue) — incoming Roland/
   Katana SysEx is parsed but not yet consumed; this unblocks device sync.
2. **Device sync** — a Katana DT1 *response* parser (`src/midi/katana.rs`
   has the builders, not the parser) + an RQ1 boot sweep that reflects amp
   state on the toggle LEDs.
3. **PWM backlight** — `src/display.rs` drives the backlight GPIO-high;
   wrap it in PWM and wire the deferred "Display Brightness" menu item.
4. **Webapp live-config sync** (cross-branch, PR #31 open) — its JS codec
   must be re-synced to the current `RuntimeConfig` / `PROTO_VERSION = 8`.
5. **Tuner Phase 3 (audio DSP)** — `src/pitch.rs` (YIN) is done; an
   `adc_task` sampling GP26 is **gated on the analog front-end hardware
   mod** (`HARDWARE.md`).

## Repo conventions

- `Cargo.lock` is committed (this is a binary-producing crate).
- `target/` is gitignored locally.
- All firmware work belongs in this directory — `../remedy/` is the
  CircuitPython reference and stays read-only until the port catches up.

## Toolchain versions pinned

As of May 2026:

| Crate | Version | Note |
|---|---|---|
| `embassy-rp` | 0.10 | Latest stable; RP2040 HAL |
| `embassy-executor` | 0.10 | `platform-cortex-m` feature (was `arch-cortex-m`) |
| `embassy-usb` | 0.6 | Has both `cdc_acm` and `midi` classes |
| `embassy-time` | 0.5 | Tick driver via embassy-rp |
| `embassy-sync` | 0.8 | Bounded channels & mutexes |
| `embassy-usb` (driver) | 0.6 / 0.2 | USB-MIDI + CDC classes |
| `mipidsi` | 0.10 | ST7789 driver (hardware-validated) |
| `embedded-graphics` | 0.8 | Primitives + built-in mono fonts |
| `sequential-storage` | 7.2 | Flash KV settings store (`src/storage.rs`) |
| `smart-leds` | 0.4 | WS2812 colour type (PIO driver via embassy-rp) |
| `defmt` | 1.0 | Stable release |

`portable-atomic` is pulled in with the `critical-section` feature so
`static_cell` and a couple of embassy crates can use `AtomicBool::cas`
on Cortex-M0+ (which has no native CAS).
