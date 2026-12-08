# HeadRush Core rig files

Rigs as JSON, built on a Core over its web API by `../headrush_rig_build.py`.
Global Settings > HeadRush Remote must be on, and the computer on the same
network as the Core.

```bash
cd presets/remedy
python headrush_rig_build.py build headrush_rigs/clean.json
python headrush_rig_build.py dump "My Rig" -o headrush_rigs/my_rig.json
python headrush_rig_build.py check headrush_rigs/my_rig.json
python headrush_rig_build.py blocks Reverb
```

If `headrushcore.local` doesn't resolve, pass the Core's IP address with
`--core 192.168.x.y`.

## The starter pack

| File | Rig | Amp | Cab |
|---|---|---|---|
| clean.json | Remedy Clean | 65 Black SR | 4x10 Black SR |
| crunch.json | Remedy Crunch | 68 Plexiglas 50W | 4x12 Green 25W |
| lead.json | Remedy Lead | 82 Lead 800 100W | 4x12 Classic 30W |

All three use the same slots, so a block switch does the same job on every rig:

| Slot | Block | On/off CC |
|---|---|---|
| 1 | Gate | 75 |
| 2 | Gray Comp | 76 |
| 3 | Greener (drive) | 77 |
| 4 | Amp | 78 |
| 5 | Cab | 79 |
| 6 | Chorus | 80 |
| 7 | Dyn Delay | 81 |
| 8 | Reverb | 82 |

They use only the Core's built-in blocks, with no IRs or clones, so they don't
depend on files being on your Core. Built and verified on a Core running
software 5.2.0. They're starting points, not finished tones: nobody has matched
the levels by ear yet, so set each rig's Amp Level to taste and save.

## Rig files

Slots are listed in chain order, up to 14; `null` leaves a slot empty. Each
block takes `"on"` (true or false) and `"set"`, the parameters to change.
Anything left out keeps the Core's default for a new block. Names and values are
what `dump` writes and the Core's screen shows: `"Type": "65 Black SR"`,
`"Delay": "1/4"` (with `"Sync": true`), `"Mix": 25`.

`check` tests a file against the Core's own limits without changing anything:
block and parameter names, ranges, and choices, with suggestions for typos.
`build` checks first, then creates the rig, reads every value back, and saves
only if they all match. It never overwrites a rig, and it won't start while the
loaded rig has unsaved changes.

Known limits:

- Blocks with Double Mode on are built single; the second side isn't captured.
- Files the rig points at (IRs, amp clones, NAM models) aren't copied. A rig
  dumped from one Core builds on another only if it has the same files.
- Scenes, Hardware Assign and footswitch assignments aren't in the file yet.
