# Zoom B1 FOUR bass tone matcher

This project helps compare B1 FOUR/B1X FOUR patches against a bass reference. Python effect audio is rendered only by Ziddle executing Zoom's B1 FOUR 2.00 effect code. Automatic `fit` and `infer` are disabled until a bounded Ziddle-only search is available; they never fall back to a software approximation.

## Setup

Use Python 3.10 or later:

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -e .
python3 scripts/setup-ziddle.py
```

The setup script installs pinned Ziddle and official effect files in ignored `.local-ziddle/`. It requires x86-64 Linux or WSL with Docker. The updater is read as data.

## Render and rank with firmware

Render a patch on a clean DI. Ziddle runs at 44.1 kHz; keep excerpts short because a full chain may take roughly a minute of CPU per second of audio.

```sh
zoom-match emulate clean.wav --patch patch.json --out audition.wav
# `render` is an alias for `emulate`.
zoom-match firmware-rank candidates/report.json --out firmware-round --refine 2
```

A firmware-rank report includes raw Ziddle WAVs, listening copies, `.zptc` patches, and scores labeled `firmware-emulator`. It can refine around the highest scoring patch. Candidate files may be produced by `refine`, a prior report, or another patch authoring workflow. See [Firmware emulation](docs/firmware-emulation.md) for render evidence and signal limitations.

The current `fit` and `infer` commands return a clear disabled message. A Ziddle-only bounded search has not been implemented, so these commands do not produce candidate scores. Target-only inference is disabled because a processed target cannot recover the original performance DI. Use a clean DI from the same take, `firmware-rank` for software comparisons, or physical pedal recordings for analog comparisons.

## Reports and browser inspector

Run the local frontend and Ziddle render backend together:

To serve the static inspector:

```sh
python -m zoom_match.server
```

Then open `http://127.0.0.1:8765/`. The service serves the static inspector and renders browser audition requests through Ziddle. It binds to loopback only. Reports, playback, and analog capture ranking work in the browser; `fit` and `infer` remain disabled, and user audio stays in the browser until explicitly submitted for a local firmware audition.

The USB pedal panel uses Windows Web MIDI and the PTCF v1 codec. It reviews the destination, backs up the original patch, and verifies read-back for each slot write. See [USB patch transfer](docs/zoom-usb-patch-transfer.md).

## Record and rank the physical pedal

1. Reamp the same clean DI through the Zoom input and record its analog output, keeping playback start, gains, global EQ, and patch volume consistent.
2. Save each capture as `<candidate-id>.wav`.
3. Rank them against a reference:

```sh
zoom-match rank reference.wav --candidates firmware-round/report.json --captures captures --out measured-round
```

Measured scores come from physical recordings and remain distinct from firmware-emulator scores. `zoom-match refine --patch measured-round/patch.json --out next-round` proposes nearby legal settings; capture those patches and rank the recordings in another round.

## Supported controls and workflows

`zoom-match models` lists the hardware catalog and control ranges. The catalog is constrained to documented B1 FOUR/B1X FOUR controls. Amp and cabinet use separate slots and a patch has at most five effects. See [B1 FOUR effects reference](docs/zoom-b1-four-effects.md).

The paired workflow expects a clean DI and processed target from the same take. User WAVs and generated audition rounds belong outside source files. For target-only work, use a real clean take where possible; the former synthetic-DI inference path is disabled.

See [USB patch transfer](docs/zoom-usb-patch-transfer.md) and [Firmware emulation](docs/firmware-emulation.md) for hardware and emulator details.
