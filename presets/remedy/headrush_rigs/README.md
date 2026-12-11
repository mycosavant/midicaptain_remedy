# HeadRush Core rig files

Rigs as JSON, built on a Core over its web API by `../headrush_rig_build.py`.
Global Settings > HeadRush Remote must be on, and the computer on the same
network as the Core.

```bash
cd presets/remedy
python headrush_rig_build.py build headrush_rigs/blues/*.json --skip-existing
python headrush_rig_build.py build headrush_rigs/clean.json
python headrush_rig_build.py dump "My Rig" -o headrush_rigs/my_rig.json
python headrush_rig_build.py check headrush_rigs/my_rig.json
python headrush_rig_build.py footswitches headrush_rigs/*/*.json
python headrush_rig_build.py blocks Reverb
```

If `headrushcore.local` doesn't resolve, pass the Core's IP address with
`--core 192.168.x.y`. Building several files at once puts the Core back on the
rig it started on when it's done.

## The packs

| Folder | Rigs | What's in it |
|---|---|---|
| `blues/` | 7 | Texas Flood, Chicago Tweed, Bluesbreaker, Voodoo Fuzz, Smooth Dumble, Slow Burn Lead, Delta Slide |
| `ambient/` | 6 | Shimmer Swell, Grain Cloud, Reverse Dream, Frozen Pad, Lo-Fi Tape, Machine Elves |
| `worship/` | 6 | Edge Clean, Dotted Eighth, Swell Pad, Drive Stack, Soaring Lead, Ambient Bed |
| `jazz/` | 6 | JC Clean, Polytone, Blackface Archtop, Twin Warm, Fusion Lead, Organ Trio |
| `synth/` | 8 | Saw Lead, Sub Bass, Arp Machine, Glitch Sequencer, Bit Crusher, Stutter Gate, Electric Piano, Envelope Funk |
| `nam/` | 22 | One rig per classic amp, all NAM captures (list below) |
| `drone/` | 5 | Builder, Tanpura, Doom Wall, Cathedral, Grain Field |
| `fx/` | 3 | Glitch Clean, Glitch Crunch, Glitch Lead: momentary-effect playgrounds |
| (top level) | 3 | Remedy Clean, Remedy Crunch, Remedy Lead: built-in blocks only |

Rig names on the Core start with the pack ("Blues - Texas Flood"), so each pack
sorts together. Each file's `"note"` says what the rig is for and what its
spare slots do.

Every rig uses the same slots, so a block switch does the same job on all of
them (the Core's "Block n on/off" CC is 74 + n):

| Slot | Job | On/off CC |
|---|---|---|
| 1 | Gate, volume swell or wah | 75 |
| 2 | Compressor (or freeze, octave, crusher) | 76 |
| 3 | Drive or boost | 77 |
| 4 | Amp, NAM capture or synth | 78 |
| 5 | Cab or IR (empty when the capture includes the cab) | 79 |
| 6 | Modulation | 80 |
| 7 | Delay | 81 |
| 8 | Reverb | 82 |
| 9 | Extra (second delay, second drive, EQ) | 83 |

The drone and fx rigs add a momentary bank in slots 9-14, all saved off, for
the MIDI Captain's HR MOMENT page (each effect is on only while its switch is
held):

| Slot | Effect | Block | CC |
|---|---|---|---|
| 9 | STUTTER | Splicer, tempo-synced | 83 |
| 10 | FREEZE (fx) / BLOOM (drone) | Hold / Feedback | 84 |
| 11 | CHOP | Tremolo, square, 1/16 | 85 |
| 12 | OCTAVE | Wham, +1 octave | 86 |
| 13 | CRUSH | 8-Bit Crush | 87 |
| 14 | REVERSE | Reverse Delay, 100% wet | 88 |

The drone rigs change slots 1-8: 1 swell, 2 drive, 3 DRONE A (Hold), 4 DRONE B
(Hold 2), 5 amp, 6 filter or modulation, 7 delay, 8 reverb. Play a note and
switch slot 3 on to hold it, stack a second with slot 4, then turn the swell off
and play over it. The drive sits before the holds, so it dirties your playing
and not the drone. The MIDI Captain's HR DRONE page has these switches.

## The Core's footswitches

Every rig assigns the Core's own footswitches (Stomp and Hybrid mode) the same
way. Bank A is the same five stomps on every rig; bank B holds what's special
about the rig. The colours match the MIDI Captain's HR pages, and each switch
is labelled with the block it switches (SPRING, TAPE ECHO, UNI-VIBE), so a
switch that's dark has nothing in its slot on that rig.

| Switch | Genre and NAM rigs | FX rigs | Drone rigs | Colour |
|---|---|---|---|---|
| 1 | Drive (slot 3) | Drive | Drive (slot 2) | Orange |
| 2 | Modulation (slot 6) | Chorus | Filter/mod (slot 6) | Purple |
| 3 | Delay (slot 7) | Delay | Delay | Green |
| 4 | Reverb (slot 8) | Reverb | Reverb | Light blue |
| 5 | Comp (slot 2) | Comp | Swell (slot 1) | Blue (drone: white) |
| 6 | Gate/swell/wah (slot 1) | Gate | DRONE A (slot 3) | White (drone: yellow) |
| 7 | Extra (slot 9), if any | CHOP (slot 11) | DRONE B (slot 4) | Pink / orange / yellow |
| 8 | | STUTTER, momentary | STUTTER, momentary | Pink |
| 9 | | FREEZE, momentary | BLOOM, momentary | Light blue / pink |
| 10 | Tap tempo | Tap tempo | Tap tempo | |

All switches latch except 8 and 9 in the fx and drone rigs. A momentary switch
loses its hold function on the Core, which is why they sit in bank B: in bank
A, holding 1 still changes bank, 2 the footswitch mode, 4 the looper and 5 the
tuner.

In a rig file:

```json
"footswitches": {
  "1": {"block": "Greener", "label": "DRIVE", "color": "Orange"},
  "8": {"block": "Splicer", "mode": "momentary", "label": "STUTTER", "color": "Pink"}
}
```

`"block"` is a block in the rig or a Core feature (`Looper`, `Tempo`, `Drum
Machine`...); `"param"` defaults to `"On"`; `"mode"` is `"latch"` (default) or
`"momentary"`. Switches left out keep a new rig's default: unassigned, and 10
is tap tempo. `build` sets them and checks them before saving. `footswitches`
sets them on rigs already on the Core and saves them, without touching the
blocks or their settings; switches a file leaves out are left as they are.

The MIDI Captain can't take its switch behaviour from the Core: the Core sends
nothing over MIDI about its footswitches, and its footswitch CCs (49-53) did
nothing in testing on software 5.2.0. So the two are matched by layout
instead, and the MIDI Captain's momentary switches are set in its own preset.

## Notes

The genre packs mix the Core's own amps with NAM captures; the synth pack
uses the Core's guitar-to-synth blocks (Hybrid, Electric, DB-33), which track
the pitch you play. Delays with a note value (`"Delay": "3/16"`) follow the
tempo, so tap it to the song.

These are starting points dialed from each amp's known settings, not tones
matched by ear. The NAM captures are set to Normalize, which evens out their
levels, but the built-in amps aren't level-matched yet: play through a pack,
set each rig's level to taste, and save.

## NAM captures from Tone3000

The Core has a Tone3000 client built in (its web editor's Tone 3000 tab). A
block with a `"tone3000"` entry names a model there, and `build` has the Core
download it into `Neural Amp Modeler/Tone 3000/` if it doesn't have it yet.
Nothing is copied through this repo: the Core must be signed in to Tone3000,
and each capture stays under its creator's Tone3000 license.

```json
{"block": "Neural Amp Modeler",
 "tone3000": {"tone": 88775, "model": "FNDR BFSR VB Edge WRM2 CAB FREE"},
 "set": {"OutputMode": "Normalize", "Gate": false}}
```

`"tone"` is the number at the end of the capture's Tone3000 address, and
`"model"` the model's name within it (a capture can hold several). If you
already have the model under another file name, add
`"file": "Neural Amp Modeler/..."` and that copy is used instead.

The picks favour full-rig (amp and cab) captures by verified creators, most of
them AmalgamAudio's, ranked by downloads and favourites on Tone3000:

| Rig | Capture (Tone3000 tone) | By |
|---|---|---|
| Super Reverb 65 | Fender Super Reverb 1965, edge of breakup (88775) | AmalgamAudio |
| Deluxe Reverb | Fender Deluxe Reverb reissue, clean (69174) | AmalgamAudio |
| Twin Reverb 65 | Fender '65 Twin Reverb reissue (89797) | Auto Guitar Rig |
| Tweed Deluxe 57 | Fender Tweed Deluxe 5E3 1957, crunch (90842) | AmalgamAudio |
| Bassman 5F6-A | Eric Clapton's Fender Bassman 5F6-A (84556) | Clay Bennett |
| AC30 Top Boost 64 | 1964 Vox AC30 Top Boost, edge of breakup (82521) | AmalgamAudio |
| Matchless HC-30 | Matchless HC-30 EF86, edge of breakup (110434) | AmalgamAudio |
| Two-Rock SSS Clean | Two-Rock SSS, clean (104093) | AmalgamAudio |
| Dumble ODS 102 | Dumble ODS #102, Robben Ford's (30435), amp only + IR | slamminmofo |
| JTM45 Bluesbreaker | 1966 Marshall 1962 Bluesbreaker, crunch (77706) | AmalgamAudio |
| Plexi 1969 | Marshall JMP-50 Lead 1969, crunch (65578) | AmalgamAudio |
| JCM800 2203 | Marshall JMP-100 2203 / JCM800 1975 (98643) | AmalgamAudio |
| JCM900 4100 | Marshall JCM 900 4100 (45684), amp only + IR | Deathblossom Audio |
| Soldano SLO-100 | Soldano SLO-100, drive (108393) | AmalgamAudio |
| Peavey 5150 | Peavey 5150 + Mesa 4x12 full rig (32868) | jpisoutoftune |
| Dual Rectifier | Mesa 90s Dual Rectifier, red modern (87866) | Mad Hatter Amp Lab |
| Mark IIC+ Thrash | Mesa Mark IIC+, "puppet" (79375) | sxntpl |
| Friedman BE-100 | Friedman BE-100 Deluxe, BE channel (117833) | AmalgamAudio |
| Bogner Uberschall | Bogner Uberschall MKII (69300) | AmalgamAudio |
| Diezel VH4 | Diezel VH4 channel 3 (89509) | AmalgamAudio |
| Revv Generator | Revvolutionary (68986) | primalnerd |
| 3rd Power American Dream | 3rd Power American Dream MK II, brownface (6129), amp only + V30 2x12 IR | slamminmofo |

The genre packs use more: Roland JC-120 (10912, TONE3000), Polytone Mini Brute
(56824, matz), Mesa Mark IIC+ (41228, siamsiamguite) and Match Brave (80592,
Tone Junkie).

The amp-only captures use IRs that come with the Core (`Impulse
Responses/HeadRush/...`) or that it already had (`Choptones/...`); `check`
reports any IR your Core doesn't have.

## Rig files

Slots are listed in chain order, up to 14; `null` leaves a slot empty. Each
block takes `"on"` (true or false) and `"set"`, the parameters to change.
Anything left out keeps the Core's default for a new block. Names and values are
what `dump` writes and the Core's screen shows: `"Type": "65 Black SR"`,
`"Delay": "1/4"` (with `"Sync": true`), `"Mix": 25`. File parameters (an IR, a
NAM model) are paths from the top of the Core's storage, with no leading
slash: `"IR": "Impulse Responses/HeadRush/Jr112/Jr112_57_Room.wav"`.

`check` tests files against the Core's own limits without changing anything:
block and parameter names, ranges, choices and files, with suggestions for
typos. `build` checks first, downloads any Tone3000 models, then creates each
rig, reads every value back, makes sure every file loaded, and saves only if
everything matches. It never overwrites a rig, and it won't start while the
loaded rig has unsaved changes.

Known limits:

- Blocks with Double Mode on are built single; the second side isn't captured.
- Files the rig points at (IRs, amp clones, NAM models) aren't copied, except
  Tone3000 models, which the Core downloads itself. A rig dumped from one Core
  builds on another only if it has the same files.
- Scenes, scene footswitches and expression pedal assignments aren't in the
  file yet.
