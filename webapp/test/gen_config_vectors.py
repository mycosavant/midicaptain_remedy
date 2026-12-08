#!/usr/bin/env python3
"""Generate RuntimeConfig (proto v9) test vectors for the JS codec.

The reference is firmware/scripts/cdc_config_client.py, the host client whose
postcard codec was verified byte-exact against a real device. This script
imports its encode_config/decode_config rather than reimplementing them, so
the JS codec is checked against the same code that talks to hardware.

    python webapp/test/gen_config_vectors.py

Writes config_vectors.json (one vector per line). The framing vectors
(varint/COBS/CRC/frame) live in golden_vectors.json, from gen_golden.py.
"""
from __future__ import annotations

import json
import random
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
sys.path.insert(0, str(REPO / "firmware" / "scripts"))

import cdc_config_client as ref  # noqa: E402

OUT = HERE / "config_vectors.json"
FIXTURE = HERE / "fixtures" / "device_v8.bin"

SYSEX_RANGES = {"recall_preset": 4, "amp_type": 4, "gain": 100, "volume": 100}
SLOT = ["SW1", "SW2", "SW3", "SW4", "A", "B", "C", "D", "UP", "DOWN"]


def rand_label(rng: random.Random, cap: int) -> str:
    # Mix ASCII with multi-byte UTF-8 so byte-length handling is exercised;
    # stay within the byte cap like the firmware's heapless::String does.
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 +-#é♪"
    out = ""
    for _ in range(rng.randint(0, cap)):
        ch = rng.choice(alphabet)
        if len((out + ch).encode()) > cap:
            break
        out += ch
    return out


def rand_sysex(rng):
    cmd = rng.choice(list(SYSEX_RANGES))
    return cmd, rng.randint(0, SYSEX_RANGES[cmd])


def rand_action(rng, n_cycles: int) -> dict:
    t = rng.choice(["none", "cc", "pc", "sysex", "page_change", "page_next", "page_prev",
                    "tuner", "pc_step", "cycle", "hid", "tap_tempo"])
    if t == "cc":
        v = rng.choice([rng.randint(0, 127), "toggle", "momentary", {"trigger": rng.randint(0, 127)}])
        return {"type": "cc", "cc": rng.randint(0, 127), "value": v}
    if t == "pc":
        return {"type": "pc", "program": rng.randint(0, 127)}
    if t == "sysex":
        cmd, arg = rand_sysex(rng)
        return {"type": "sysex", "cmd": cmd, "arg": arg}
    if t == "page_change":
        return {"type": "page_change", "page": rng.randint(0, 7)}
    if t == "pc_step":
        return {"type": "pc_step", "step": rng.choice([-128, -10, -1, 1, 5, 127])}
    if t == "cycle":
        return {"type": "cycle", "index": rng.randint(0, max(n_cycles - 1, 0))}
    if t == "hid":
        if rng.random() < 0.5:
            return {"type": "hid", "hid": "key", "keycode": rng.randint(0, 255), "modifiers": rng.randint(0, 255)}
        return {"type": "hid", "hid": "consumer", "usage": rng.choice([0, 127, 128, 205, 0x3FFF, 0xFFFF])}
    return {"type": t}


def rand_step(rng) -> dict:
    t = rng.choice(["cc", "pc", "sysex"])
    if t == "cc":
        return {"type": "cc", "cc": rng.randint(0, 127), "value": rng.randint(0, 127)}
    if t == "pc":
        return {"type": "pc", "program": rng.randint(0, 127)}
    cmd, arg = rand_sysex(rng)
    return {"type": "sysex", "cmd": cmd, "arg": arg}


def rand_binding(rng) -> dict:
    t = rng.choice(["none", "cc", "sysex"])
    if t == "cc":
        return {"bind": "cc", "cc": rng.randint(0, 127)}
    if t == "sysex":
        return {"bind": "sysex", "param": rng.choice(["volume", "wah"])}
    return {"bind": "none"}


def rand_config(rng, *, pages=None, cycles=None, steps=None) -> dict:
    n_cycles = rng.randint(0, 8) if cycles is None else cycles
    cfg = {"pages": [], "midi_thru": {f: rng.random() < 0.5 for f in ref.THRU_FIELDS}, "cycles": []}
    for p in range(rng.randint(1, 8) if pages is None else pages):
        cfg["pages"].append({
            "name": rand_label(rng, 16),
            "buttons": [{
                "label": rand_label(rng, 12),
                "color": [rng.randint(0, 255) for _ in range(3)],
                "on_press": rand_action(rng, n_cycles),
                "on_long_press": rand_action(rng, n_cycles),
                "group": rng.randint(0, 8),
                "press_edge": rng.choice(ref.PRESS_EDGE),
                "hold_edge": rng.choice(ref.HOLD_EDGE),
                "hold_time": rng.choice([0, 1, 30, 50, 127, 255]),
                "on_release": rand_action(rng, n_cycles),
                "on_long_release": rand_action(rng, n_cycles),
            } for _ in range(ref.PAGE_BUTTONS)],
            "encoder": rand_binding(rng),
            "expr": [rand_binding(rng), rand_binding(rng)],
        })
    for _ in range(n_cycles):
        n = rng.randint(1, 8) if steps is None else steps
        cfg["cycles"].append({"steps": [rand_step(rng) for _ in range(n)],
                              "long": rng.choice(list(ref.CYCLE_LONG))})
    return cfg


def vector(name: str, cfg: dict) -> dict:
    blob = ref.encode_config(cfg)
    # Decode through the reference too, so the expected JSON is the canonical
    # shape (e.g. midi_thru booleans present, binding dicts normalized).
    canonical = ref.decode_config(blob)
    assert ref.encode_config(canonical) == blob, name
    return {"name": name, "config": canonical, "postcard_hex": blob.hex()}


def main() -> int:
    rng = random.Random(0x5EED)
    vectors = []
    if FIXTURE.exists():
        # A real v8 device blob, migrated the way the firmware does on boot.
        vectors.append(vector("device_fixture_v8_migrated",
                              ref.decode_config(FIXTURE.read_bytes(), v8=True)))
    vectors.append(vector("minimal", {"pages": [{"name": "", "buttons": [
        {"label": "", "color": [0, 0, 0], "on_press": {"type": "none"},
         "on_long_press": {"type": "none"}, "group": 0}] * 10}]}))
    vectors.append(vector("worst_case", rand_config(rng, pages=8, cycles=8, steps=8)))
    for i in range(40):
        vectors.append(vector(f"random_{i:03d}", rand_config(rng)))

    # One vector per line keeps the file small and diffs readable.
    lines = ",\n".join(json.dumps(v, ensure_ascii=True, separators=(",", ":")) for v in vectors)
    provenance = "gen_config_vectors.py; encoded by firmware/scripts/cdc_config_client.py (hardware-verified)"
    OUT.write_text(
        f'{{"_provenance":"{provenance}",\n"proto_version":{ref.PROTO_VERSION},\n"configs":[\n{lines}\n]}}\n',
        encoding="utf-8",
    )
    print(f"wrote {len(vectors)} config vectors (proto v{ref.PROTO_VERSION}) -> {OUT.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
