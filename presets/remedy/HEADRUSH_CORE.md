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
3. For the RIGS page: on each rig you want there, set **MIDI PROG** 1-8 in its
   Hardware Assign screen. Program Change 0 loads the rig set to 1, and so on.
   Rigs without a number can still be reached with NEXT RIG / PREV RIG.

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

On every page the encoder and expression pedal 1 send CC1 (the Core's external
expression pedal).

## Known limits

- The Core sends nothing back over MIDI about which screen is open, so the
  MIDI Captain can't show it. DRUMS, LOOPER and TUNER are open/close toggles: if
  you also open those screens on the Core itself, a press may close one instead
  of opening it.
- Rig LEDs on the RIGS page show the last one picked on the MIDI Captain, not
  a change made on the Core.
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
- [ ] RIGS page loads the rigs you numbered 1-8.

## Change it

Edit `headrush_core.py` and run it (`python presets/remedy/headrush_core.py`),
or import the JSON in the webapp and edit there.
