# Zoom B1 FOUR effects reference

This is a compact reference for the effect list used by the bass tone matcher. It records Zoom's published effect names, parameter labels, numeric ranges and enumerated choices for the models currently represented in `zoom_match/models.py`. The offline renderer is an approximate DSP surrogate; it is not Zoom firmware or a reconstruction of Zoom's internal algorithms.

## Official references

- [B1 FOUR / B1X FOUR Effect Types and Parameters (PDF)](https://zoomcorp.com/media/documents/E_B1FOUR_FX-list.pdf) — names, ranges, choices and Guitar Lab markers.
- [B1 FOUR / B1X FOUR Operation Manual (PDF)](https://zoomcorp.com/media/documents/E_B1FOUR.pdf) — patch slots, editing and processing overflow behavior.
- [B1 FOUR support page](https://zoomcorp.com/en/de/multi-effects/bass-effects/b1-four-b1x-four/b1b1x-four-support/) — official downloads and support material.

The effect list is a 2019 Zoom document. In it, `★` marks a Guitar Lab additional effect. Treat starred effects as add-on effects to install/manage through Guitar Lab. None of the five effects in the Orion example below is starred, so those effect types do not require a Guitar Lab add-on. The operation manual describes Guitar Lab as the way to add effects distributed online and manage/edit patches.

## What the official list covers

The PDF groups effect types under **DYNAMICS**, **FILTER**, **DRIVE**, **AMP**, **CABINET**, **MODULATION**, **SFX**, **DELAY**, **REVERB**, and **PEDAL**. This name index covers the five tone-shaping sections used by the matcher; the full PDF remains the source for every other type and its controls.

### Dynamics

`SlowATTCK`, `ZNR`, `OptComp`, `BlackOpt`, `LMT-76`, `160 Comp`, `DualComp` ★, `MB Comp`, `DYN Comp`, `Glam Comp`.

### Filter (includes EQ and filter effects)

`SeqFLTR`, `Exciter`, `BassA-Wah`, `Z Tron`, `A-Filter` ★, `Bass Cry`, `BassGEQ`, `St Ba GEQ` ★, `BassPEQ`, `Splitter`, `Low EQ` ★, `High EQ`, `EnvFilter` ★.

### Drive

`EP Stomp`, `RC Boost` ★, `NYC Muff`, `Squeak`, `Bass DRV`, `D.I Plus`, `Dark Pre`, `Bass BB`, `DI-5`, `Bass Pre`, `Bass OD` ★, `BassTsDRV`, `Dark OD`, `BlueB BOD`, `VooDoo-B`, `BaFzSmile` ★, `BassMetal` ★, `BassOctFZ`.

### Amp

`AMPG SVT`, `BMAN100`, `SMR400`, `AG 750`, `TE400SMX`, `AC 370`, `Mini MkB`, `EBH360`, `FlipTop`.

### Cabinet

`SVT8x10`, `SVT4x10TW`, `FD-B4x12`, `SMR4x10TW`, `AG4x10TW`, `TE4x10`, `AC1x18`, `MkB2x8TW`, `EB4x10TW`, `AM1x15`.

## Matcher model catalog and official controls

Range endpoints and enum choices below are from Zoom's effect list. A semicolon separates controls. `k` means thousand (for example `6.3k` = 6,300 Hz). Zoom's list gives the ranges, but generally does not publish per-effect factory values or numeric increments.

| Matcher category | Exact Zoom model | Official parameters and ranges / choices |
| --- | --- | --- |
| compressor | `160 Comp` | `THRSH` −60–0; `Ratio` 1.0–10.0; `Knee` SOFT/HARD; `VOL` 0–100 |
| compressor | `DYN Comp` | `Sense` 0–10; `ATTCK` SLOW/FAST; `Tone` 0–100; `VOL` 0–100 |
| distortion | `Dark OD` | `Gain` 0–100; `ATTCK` CUT/FLAT/BOOST; `Blend` 0–100; `VOL` 0–100 |
| distortion | `BassTsDRV` | `Gain` 0–100; `Tone` 0–100; `BAL` 0–100; `VOL` 0–100 |
| distortion | `Squeak` | `Gain` 0–100; `FLTR` 0–100; `VOL` 0–100; `DryMx` 0–100 |
| eq | `BassGEQ` | `50`, `120`, `400`, `500`, `800`, `4.5k`, `10k`: each −12.0–12.0; `VOL` 0–100 |
| amp | `AMPG SVT` | `Bass` −20.0–20.0; `MID-F` 32–6.3k; `MID` −20.0–20.0; `Treble` −20.0–20.0; `Gain` 0–100; `Ultra` OFF/LOW/HI/BOTH/CUT; `VOL` 0–100 |
| amp | `BMAN100` | `Bass`, `MID`, `Treble`, `Gain`, `VOL`: each 10–100; `MID-F` 32–6.3k; `Deep` OFF/ON |
| cab | `SVT8x10` | `DYN20`, `DYN57`, `Bottom`, `BAL`: each 0–100 |
| cab | `FD-B4x12` | `DYN20`, `DYN57`, `Bottom`, `BAL`: each 0–100 |

The cabinet controls are documented separately from the amp controls. `DYN20` and `DYN57` are modeled microphone levels; `Bottom` adjusts low frequencies and `BAL` blends original and cabinet-processed sound.

### Repo starting values and optimizer grid

The values below are matcher starting points, not Zoom factory presets. Each parameter metadata entry in `MODEL` marks its default as inferred (`default_inferred: true`). Defaults are neutral or midpoint choices made for search; they are not claims about a new pedal or factory patch.

| Model | Inferred matcher defaults |
| --- | --- |
| `160 Comp` | `THRSH` −24; `Ratio` 4; `Knee` SOFT; `VOL` 50 |
| `DYN Comp` | `Sense` 5; `ATTCK` FAST; `Tone` 50; `VOL` 50 |
| `Dark OD` | `Gain` 35; `ATTCK` FLAT; `Blend` 70; `VOL` 50 |
| `BassTsDRV` | `Gain` 35; `Tone` 50; `BAL` 70; `VOL` 50 |
| `Squeak` | `Gain` 35; `FLTR` 50; `VOL` 50; `DryMx` 40 |
| `BassGEQ` | all seven bands 0; `VOL` 50 |
| `AMPG SVT` | `Bass` 0; `MID-F` 800; `MID` 0; `Treble` 0; `Gain` 35; `Ultra` OFF; `VOL` 50 |
| `BMAN100` | `Bass` 55; `MID-F` 800; `MID` 55; `Treble` 55; `Gain` 35; `Deep` OFF; `VOL` 50 |
| either catalog cabinet | `DYN20` 50; `DYN57` 50; `Bottom` 50; `BAL` 100 |

The matcher makes these choices when turning Zoom's printed ranges into search values:

- `160 Comp` Ratio is searched as integer values 1–10, though Zoom prints the range as 1.0–10.0.
- Amp `Gain` is searched as integer values. This is a practical subset of the printed 0–100 (`AMPG SVT`) or 10–100 (`BMAN100`) range.
- Amp `MID-F` uses the 32 positions in the B1 FOUR series firmware 2.00 amp models: `32, 40, 50, 63, 70, 80, 100, 120, 140, 150, 160, 180, 200, 220, 250, 300, 350, 400, 450, 500, 630, 800, 1000, 1200, 1600, 2000, 2500, 3000, 3600, 4000, 4500, 6300` Hz. Zoom's PDF lists the endpoints. Old reports still play at their saved frequency in the offline preview. USB transfer offers the nearest hardware position in the review if needed. [Firmware 2.00 effect data reference](https://github.com/shooking/ZoomPedalFun/tree/9e6f04ac608688d75c8a6717ffe36765cb3bbecb/B1XFour/DerivedData/2.00)

Use `zoom-match models --json` for the current machine-readable snapshot of supported models, ranges, choices, and inferred defaults. The catalog is deliberately a subset of the pedal's effect list; an effect absent from the command is not currently offered by the matcher.

## Orion 2:30 fitted example

These are the five settings from the Orion 2:30 fitted candidate. They are an example result, distinct from the official Zoom specifications above and from the matcher's inferred starting values. They are not verified as a physical pedal capture by this reference document; keep offline surrogate scores separate from any hardware-recorded scores.

| Slot order | Zoom effect | Candidate settings |
| --- | --- | --- |
| 1 | `160 Comp` | `THRSH` −25; `Ratio` 4.0; `Knee` SOFT; `VOL` 50 |
| 2 | `Dark OD` | `Gain` 12; `ATTCK` FLAT; `Blend` 72; `VOL` 50 |
| 3 | `BassGEQ` | `50` −6; `120` +7; `400` −8; `500` 0; `800` +4; `4.5k` 0; `10k` 0; `VOL` 50 |
| 4 | `BMAN100` | `Bass` 55; `MID-F` 800; `MID` 55; `Treble` 55; `Gain` 14; `Deep` OFF; `VOL` 66 |
| 5 | `FD-B4x12` | `DYN20` 50; `DYN57` 50; `Bottom` 35; `BAL` 100 |

The example uses five effect slots. The amp and cabinet are separate effects; `FD-B4x12` is a suggested matching cabinet for `BMAN100`, not an inseparable part of that amp model. A cabinet block can be omitted when using an external bass amp/cab path.

## Slot count and processing limits

The operation manual says patches can contain at most five effects, processed in their displayed chain order. Amp and cabinet are independent effects and each consumes a slot. Five selected blocks therefore fill the Orion chain. The manual also documents a separate DSP-capacity limit: when the device displays **PROCESS OVERFLOW**, it bypasses effects even if the patch is within the five-slot count. Removing or changing an effect clears the condition. A representable five-block patch is not a guarantee against this runtime warning.

