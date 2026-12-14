# Zoom B1 FOUR bass tone matcher

Turn an isolated processed bass track into settings you can enter on a Zoom B1 FOUR or B1X FOUR. Use a clean DI of the same take when available. With only the processed track, the matcher can generate a generic Precision-style DI as its starting point.

## Setup

Use Python 3.10 or later. From the project directory:

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -e .
```

With uv, use `uv run zoom-match` in place of `zoom-match` in the examples. The package uses NumPy, SciPy and SoundFile and runs locally on CPU.

## Browser inspector

Open `site/dist/index.html` in a current desktop browser. Under **Fit a bass clip**, select a processed clip, optionally add a clean DI of the same take, and optionally enter start and end times like `2:28` and `2:34`. The app fits up to 30 seconds in a local browser worker. It opens the result in the inspector and can download a ZIP containing the settings, report, and audio. Without a clean DI, select fingerstyle or pickstyle for the assumed input.

**Search assumptions** defaults to Compressor → Overdrive → EQ → Amp → Cabinet with all five stages required. Set a stage to **Optional** to allow bypass, or **Off** to remove it. Select a model, effect order, and search effort in the same section. The results show up to five distinct chains and five knob variations of the winner. The exported report records the assumptions used.

Under **Clean DI library**, open your local `di-library` folder, or pick individual files. Choose a clip and compare it clean or through the current candidate. This audition uses the first 30 seconds and preserves the original fit scores. Add or remove files in the folder, then reopen it to refresh the list. The workspace folder is ignored by Git. The local examples include a Fender Precision clean clip, a sampled fingerstyle groove, and a synthetic practice groove.

To inspect an existing run, select `report.json`, `reference.wav`, `dry.wav`, and `preview-*.wav` together using **Open report & WAVs**. For a measured report, select the ranking report, the reference used to rank it and capture files such as `01.wav`. Name the reference `reference.wav` for the inspector.

The browser and Python engines use the same constrained model catalog. Their objectives, alignment and search differ, so compare scores within a report. Audio stays local to the browser. Use the Python CLI to rank new physical captures.

The static source is already under `site/dist`. To serve it with Python, use `python3 -m http.server 8765 --directory site/dist` and open `http://localhost:8765`. Rebuild the bundled demo WAVs and data with `python3 site/make_example.py`. The demo scores are illustrative and its audio is synthetic.

In Chrome or Edge on Windows, use **USB pedal → Read my Zoom** to see saved slots and transfer a selected candidate. The transfer supports the B1 FOUR series firmware 2.00. See [Zoom USB patch transfer](docs/zoom-usb-patch-transfer.md) for the controls and supported layout.

## Fit a pair

Export `clean.wav` and `processed.wav` from the same performance with consistent gain and no unrelated tracks. WAV is recommended. The matcher averages channels to mono and resamples both inputs to 24 kHz by default.

```sh
zoom-match fit clean.wav processed.wav --out match
```

Open `match/settings.txt` and enter candidate 01 in Edit mode or Zoom Guitar Lab. Keep the listed effect order and bypass unused slots. Audition `preview-01.wav` against `reference.wav`. `patch.json` holds the winning settings and `report.json` holds the shortlist, scores, alignment and sample regions. `dry.wav` contains the aligned source. JSON patch files are this tool's format. To transfer a CLI result over USB, open its report in the browser inspector and use the pedal panel.

The default search tries bypass and selected models for each category, with the compressor first and EQ before either the drive or the amp. The paired cabinet occupies a fifth slot when applicable. Use `--no-cab` when you want to audition through your own cabinet. Candidates use only the categories you allowed, and a bypassed block can win. The B1 FOUR uses separate amp and cabinet effects and has five effect slots. [Zoom operation manual](https://zoomcorp.com/media/documents/E_B1FOUR.pdf) · [Zoom effects list](https://zoomcorp.com/media/documents/E_B1FOUR_FX-list.pdf)

See the [B1 FOUR effects reference](docs/zoom-b1-four-effects.md) for the effect index, supported control ranges, and the settings the matcher uses as starting points.

```sh
zoom-match models
zoom-match fit clean.wav processed.wav --out svt --amp "AMPG SVT" --distortion "Dark OD" --budget 2400
zoom-match render another-di.wav --patch match/patch.json --out another-preview.wav
```

Repeat a model flag to allow more than one choice, including `off`. Use `--order eq-after-amp` to move EQ after the amp and before the cabinet. Raise `--budget` for more settings per chain. A lower score means a closer match under the same comparison. The fit report includes a clean DI baseline and, when there are enough active passages, a separate held-out score. Raise `--max-shift` or set `--shift-samples` if alignment cuts to the wrong notes. The manual shift is at the working sample rate and is positive when the DI waveform is delayed relative to the reference.

## Start with the processed track alone

Use a solo, mostly monophonic bass track, preferably with several notes across the register you care about.

```sh
zoom-match infer processed.wav --style finger --out inferred
zoom-match infer processed.wav --style pick --out inferred-pick
```

This estimates pitch and note timing, creates a generic plucked bass DI in `dry.wav`, then searches for B1 FOUR settings using that assumed input. Use the style closest to how you play. Compare the resulting patches using your bass at the input level you actually use. Track-only results are rougher because pickups, strings, articulation and amp/EQ can change the same parts of the sound. Compression is particularly ambiguous without the original playing dynamics. Chords, a mix with drums or other instruments, octave effects and heavily distorted notes can cause pitch errors. Listen to `dry.wav` first and inspect the paired recordings if you can make them.

## Choose by recording the actual pedal

The offline DSP approximates Zoom's models. It is useful for narrowing the search. To choose against the actual hardware:

1. Play the same `dry.wav` through an interface and reamp box (or an instrument level reamp output) into the B1 FOUR. Record the pedal's analog output with the interface. Use the matching `reference.wav` and keep pedal global EQ, patch volume, and interface gains fixed while comparing. Leave headroom and avoid independent normalization.
2. Enter each candidate's settings and record its entire output as `captures/01.wav`, `captures/02.wav`, etc. Reamp with the same playback start each time. You can compare a subset.
3. Rank the captures and optionally generate a new set of small control changes around the measured winner:

```sh
zoom-match rank match/reference.wav --candidates match/report.json --captures captures --out ranked
zoom-match refine --patch ranked/patch.json --out refine-1
```

`ranked/settings.txt` lists patches in measured order. Capture `refine-1` in a fresh directory, then run `rank` again against its report. Candidate 01 always repeats the starting patch, so each round has a reference. Use a different `--seed` for another set of changes. Measured candidates are scored on the same aligned overlap. Measured scores and surrogate scores use different audio and may use different regions of that audio, so compare scores within a report.

## Related projects

| Project | Relevance to this workflow |
| --- | --- |
| [DeepAFx-ST](https://github.com/csteinmetz1/DeepAFx-ST) and [dasp-pytorch](https://github.com/csteinmetz1/dasp-pytorch/) | Research and DSP tools for matching a processing style with editable effects such as EQ and compression. They inspired the reference-based objective. |
| [Blind extraction of guitar effects](https://link.springer.com/article/10.1186/s13636-024-00330-0) | Demonstrates extracting guitar effects from processed audio under modeling assumptions. |
| [Adversarial Guitar Amplifier Modelling With Unpaired Data](https://arxiv.org/abs/2211.00943) | Demonstrates that a convincing tone approximation from unpaired recordings is possible with a learned model. |
| [Neural Amp Modeler](https://github.com/sdatkinson/neural-amp-modeler) | Learns an amp or pedal capture from paired recordings. The B1 FOUR workflow here needs settings for its built-in models. |
| [zoom-zt2](https://github.com/mungewell/zoom-zt2) | Documents the Zoom USB MIDI and PTCF formats used by the pedal panel. |

## Development handoff

The installable package is in `zoom_match/`. `cli.py` handles files and reports, `search.py` handles the discrete chain and setting search, `models.py` controls the supported effects and preview DSP, `audio.py` and `loss.py` handle alignment and scoring, `generic.py` builds an assumed DI, and `hardware.py` ranks pedal captures. Model starting values are inferred rather than factory presets. The search uses a seeded, bounded heuristic, so a score can improve with further search or hardware measurements. No firmware, audio examples, model weights, network service or physical pedal is required for offline mode.

The repo has no supplied audio pair or hardware recordings. Use your own recording for a listening comparison. The output directories contain generated WAVs and settings and can be moved to another session together with the original input files.
