# Digital rendering with Zoom B1 FOUR effect code

Bass Match Lab uses Ziddle's TI C674x interpreter to execute the official Zoom effect modules. The renderer takes a WAV and a patch record. It initializes the Zoom program environment, applies the patch controls and processes audio on the computer at 44.1 kHz. A render requires neither a connected pedal nor Guitar Lab. [Ziddle](https://berbasoft.com/ziddle/) · [Zoom B1 FOUR 2.00 download](https://zoomcorp.com/en/us/multi-effects/bass-effects/b1-four-b1x-four/b1b1x-four-support/)

## Inputs and provenance

- `scripts/setup-ziddle.py` pins the Ziddle source archive and official Zoom updater by SHA-256. The downloaded source release omits the Linux Bluetooth implementation. The setup script supplies a stub for that unused transport.
- The updater contains the B1 FOUR program image and a guitar effect store. The bass modules come from Zoom's Guitar Lab download catalog for model `0x6E000E00`. `scripts/b1-four-effects.lock.json` pins the ten files used by the matcher. Reports include hashes for the local emulator binary, updater and modules. [Zoom Guitar Lab effect catalog](https://www.zoom.co.jp/archive/ZDLM/AllZDL3.lst)
- The renderer uses the same displayed knob values as the exported patch, converted to stored dial positions. Wide effects occupy an extra page in a pedal record. The temporary Ziddle record represents each such effect once and omits the final amp storage field beyond the seven published controls. The exported pedal patch preserves both the wide page markers and the amp storage field.
- Ziddle's firmware table gives the Four series 2.00 image a declared chain cost ceiling of 230. The highest five-effect cost in the matcher catalog is 212.65 from the stock modules' metadata. The emulator report verifies a successful render with no substituted DSP memory. ADC and DAC behavior, global settings on a particular unit, and analog signal levels have no calibration in this workflow.

Run `python3 scripts/verify-ziddle-controls.py` from the activated environment to compare the catalog's control mappings with the stock modules' display formatters. This checked 3,438 searchable dial positions across the ten modules. In a separate check, a 50 Hz tone through BassGEQ changed by 8.75 dB between dial labels 0 and +6. The standalone effect and patch render agreed within `7.5e-9` sample amplitude on that check. The dial text describes a setting, while the firmware render exposes its response.

## Matching and listening

`firmware-rank` renders each supplied patch with Ziddle and scores its output against the reference using log spectra at several time resolutions and an RMS envelope. When requested, it proposes small control changes around the best firmware-scoring patch and evaluates those the same way. The selection objective covers the first 75% of clips at least two seconds long. The report also shows the score on the last 25%. Automatic `fit` and `infer` are currently disabled because bounded candidate search has not been implemented with Ziddle as its renderer. The legal-control `refine` command only proposes settings; it does not render or score audio.

By default each candidate's software playback gain is set relative to the reference RMS in the first part of the clip. This suppresses recording-level differences in the ranking and reuses the same gain on the held-out portion. The raw firmware WAV and original level difference are saved. Use `firmware-rank --keep-level` to score the raw output level as part of the match when the reference and DI gains are calibrated. The report lists any adjustment made when an older report supplies a MID-F value between dial positions.

With a target-only file, pickups and playing dynamics remain unknown. A score measures what the firmware did to the supplied source. The former target-only path synthesized an assumed DI and is disabled along with automatic fitting.

## Reopening local audio

Open the result report and WAVs using the browser's file picker. A localhost server may also expose an individual result folder through an ignored symlink under `site/dist/runs`. For example, from the repository root:

```sh
mkdir -p site/dist/runs
ln -s ../../../dist/orion-firmware site/dist/runs/orion-firmware
```

Open `http://127.0.0.1:8765/?run=orion-firmware#inspector` on that machine. Serve only on loopback with user audio. Keep symlinked recordings outside the portable site ZIP.
