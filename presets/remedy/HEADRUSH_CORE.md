# HeadRush Core starter preset

`headrush-core.json` turns the MIDI Captain (Remedy firmware) into a
controller for a HeadRush Core. It sends plain MIDI CC and Program Change, which
the Core handles the same way whatever its own screen is showing. That is what
gets around the Core's drum and looper screens taking over its footswitch hold
actions: the MIDI Captain's rig buttons keep working while a beat or loop is
running. Bench-tested 2026-12-08 on Core software 5.2.0: with the drum screen
open and a beat playing, NEXT RIG / PREV RIG changed rig four times in a row and
the beat never stopped.

CC numbers come from the HeadRush Core User Guide v5.2.0, section 4.23
"External MIDI Control" (the Core this was built against reports software
5.2.0). The numbers changed between Core software versions, so check the guide
for yours if it differs.

## Hook-up and Core settings

1. MIDI Captain **MIDI OUT** (5-pin) to Core **MIDI IN**.
2. On the Core, Global Settings > MIDI: **MIDI Channel** Omni (or the MIDI
   Captain's channel), **Prog Change: Recv** on.
3. For the RIGS page, link up to eight rigs from a PC on the same network
   (Global Settings > HeadRush Remote on). In the webapp, run
   `node webapp/serve.mjs`, open <http://localhost:5173/>, click
   **HeadRush rigs**, pick a rig for each switch and click **Link**. Or from
   a terminal:

   ```
   python presets/remedy/headrush_rig_link.py "Clean" "Crunch" "Lead"
   ```

   Linking a rig to RIG n sets its MIDI PROG number so RIG n loads it, and
   attaches a MIDI Out preset ("MC RIG n") that sends Program Change n-1
   whenever the rig loads. The webapp also renames the switches after the
   rigs. In the script, the n-th rig named becomes RIG n; `--unlink` undoes
   it and `--list` shows the rig names. Rigs that aren't linked are still
   reachable with NEXT RIG / PREV RIG.
4. Optional, for rig tracking: a second cable from the Core's **MIDI OUT** to
   the MIDI Captain's **MIDI IN**. Then the RIGS page lights the rig that's
   actually loaded, even when you change it on the Core itself.

## Layout

Physical layout: top row `1 2 3 4 UP`, bottom row `A B C D DOWN`.
UP and DOWN are the same on every page.

| Switch | Press | Hold |
|---|---|---|
| UP | NEXT RIG (CC17) | next MIDI Captain page |
| DOWN | PREV RIG (CC16) | previous MIDI Captain page |

**Page 1, HR LIVE**

| Switch | Press | Hold |
|---|---|---|
| 1 DRUMS | open/close drum machine (CC31) | drums play/stop (CC42) |
| 2 LOOPER | open/close looper (CC91) | looper start/stop (CC69) |
| 3 RIG VIEW | Rig footswitch mode (CC97) | Stomp footswitch mode (CC94) |
| 4 TUNER | open/close tuner (CC92) | |
| A-D | Scenes 1-4 (CC21-24) | |

**Page 2, HR DRUMS**: PLAY/STOP (42), FILL (43), BRIDGE (44), OUTRO (45),
MUTE (46), ACCENT (47), STYLE + (35; hold = style −, 34), TAP (64; hold =
open/close the drum screen, 31).

**Page 3, HR LOOPER**: REC (70), PLAY/STOP (69), PEEL (72), INSERT (71),
MUTE (73), REVERSE (74), 1/2 SPEED (65; hold = 2X speed, 66), 1/2 LOOP (67;
hold = 2X loop, 68).

**Page 4, HR RIGS**: RIG 1-8 = Program Change 0-7, lit one at a time.

Pages 5-7 switch blocks by their slot in the rig (the Core's "Block n on/off",
CC 74 + n), made for the rig packs in `headrush_rigs/`, which share a slot
layout. The Core flips a block on any value from 64 up and ignores lower ones,
so these send 127 every time: a latching switch sends it on each press, and a
momentary switch sends it on the press and again on the release.

**Page 5, HR STOMPS** (latching): GATE/SWELL, COMP, DRIVE, AMP, CAB/IR, MOD,
DELAY, REVERB = slots 1-8.

**Page 6, HR MOMENT** (on only while held): STUTTER, BLOOM, CHOP, OCTAVE,
CRUSH, REVERSE = slots 9-14 of the drone and fx rigs; TAP (CC64); CHOP LCH
latches slot 11.

**Page 7, HR DRONE** (for the drone rigs): DRIVE, MOD, SWELL, DRONE FX,
SOLO FX = slots 1, 3, 4, 7, 8 (latching); STUTTER, BLOOM, CHOP = slots 9-11
(momentary). The drone rigs run a split path: DRONE FX is the reverb (or
delay) on the drone's path, SOLO FX the delay (or reverb) on your playing's.

The drones themselves, and the fx rigs' FREEZE, are captured on the Core's
own switches (6 and 7, and 9 on the fx rigs). A Hold block captures on its
footswitch "Switch" action, and the MIDI Captain has no way to reach that: a
block on/off CC only bypasses the Hold. The encoder and expression pedal fade
the drone path out on the drone rigs (see below).

The pack rigs also assign the Core's own footswitches to the same blocks, in
the same colours (see `headrush_rigs/README.md`). The MIDI Captain can't read
the Core's latch or momentary setting: the Core sends nothing about its
switches over MIDI, and its footswitch CCs (49-53) did nothing in testing on
software 5.2.0. Each side sets its own switch behaviour; the layouts match.

The block LEDs follow the MIDI Captain's own presses. If a block changes on the
Core itself, or a rig loads with a block on that the LED shows off, the LED
reads inverted until the next press.

On every page the encoder and expression pedal 1 send CC1 (the Core's external
expression pedal). What that does depends on the rig: on the drone rigs it
fades the drone path out toward the bottom of its travel.

## Known limits

- The Core sends nothing back over MIDI about which screen is open, so the
  MIDI Captain can't show it. DRUMS, LOOPER and TUNER are open/close toggles: if
  you also open those screens on the Core itself, a press may close one instead
  of opening it.
- Without the second cable (Core MIDI OUT to MIDI Captain MIDI IN), rig LEDs on
  the RIGS page show the last one picked on the MIDI Captain, not a change made
  on the Core. With it, linked rigs light up however they were loaded.
- The Core's own "Prog Change: Send" setting sent nothing on rig changes in
  testing (software 5.2.0), whether the rig was loaded over MIDI, the web API,
  or with no MIDI channel set. The per-rig MIDI Out preset is what works.
- Scenes only do something if the loaded rig has scenes programmed on the Core.
  Each scene CC flips that scene on or off, and several can be on at once, so
  the scene buttons have no radio-group LED.
- Not yet tested: whether a rig change keeps a looper loop playing, and whether
  RIG VIEW (CC97) leaves the drum/looper screens. See below.

## Bench checklist

With the cable in, these confirm the open questions (the Core's web API shows
rig loads and drum state live, so each can be checked from a PC too):

- [x] DRUMS opens and closes the drum screen.
- [x] With the drum screen open and the beat playing, NEXT RIG / PREV RIG
  change rig and the beat keeps going.
- [ ] LOOPER opens the looper; record a loop; NEXT RIG keeps it playing.
- [ ] RIG VIEW returns from the drum and looper screens to the rig view.
- [x] A linked rig sends its Program Change on load (about 0.4 s after the
  change), whether loaded over MIDI, from the web editor, or by NEXT/PREV RIG;
  unlinked rigs send nothing. The API's MIDI PROG value equals the Program
  Change number (PROG 127 answered PC 127).
- [ ] RIGS page lights the right rig when it changes on the Core.
- [ ] RIGS page loads the rigs you linked.

## Change it

Edit `headrush_core.py` and run it (`python presets/remedy/headrush_core.py`),
or import the JSON in the webapp and edit there.
