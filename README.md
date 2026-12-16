# Zoom B1 FOUR bass tone matcher

This project helps compare B1 FOUR/B1X FOUR patches against a bass reference. Python effect audio is rendered only by Ziddle executing Zoom's B1 FOUR 2.00 effect code. The browser fitter uses a bounded search scored from exact Ziddle renders.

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

The browser's **Fit settings with B1 FOUR firmware** workflow works best with a clean DI and processed target from the same take. If a DI is unavailable, target-only mode can generate a generic fingerstyle or pickstyle DI hypothesis by estimating pitch and note timing from the target. That synthesized input is not a reconstruction: processed audio can obscure pitch, note boundaries, source dynamics, pickup response, and articulation, so the inferred notes and resulting fit can be wrong. Input synthesis is separate from effects processing: every candidate effect chain is rendered and scored only through Ziddle executing Zoom firmware. The candidate budget is 1–12 (default 2); each candidate requires a full Ziddle render, so larger budgets take longer. Up to four candidate renders can run in parallel (default 4, configurable in the page); this may reduce elapsed time on multi-core systems while increasing CPU use. Scores use `ToneLoss` against the aligned target and are labeled `firmware-emulator`; they describe emulator comparisons, not calibrated physical-pedal measurements. Result WAVs and reports are temporary and become eligible for cleanup after 15 minutes, when the service next checks jobs, or at shutdown.

## Reports and browser inspector

Run the local frontend and Ziddle render backend together. In WSL, install the
user service once so it is managed independently from this chat or terminal:

```sh
scripts/zoom-match-server install
scripts/zoom-match-server status
```

Open `http://127.0.0.1:8765/`. The enabled systemd user service restarts after
failures while WSL is running. Logs are written to ignored `.local-ziddle/web.log`.
Use `scripts/zoom-match-server stop`, `start`, or `restart` to manage it.
The foreground command remains available for development:

```sh
python -m zoom_match.server
```

The service serves the static inspector and processes fit and audition requests through Ziddle. It binds to loopback only, accepting both `127.0.0.1` and `localhost` browser origins. User audio remains in the browser until explicitly submitted; fit uploads the target and optional DI to the local service for temporary processing, while browser capture ranking handles analog WAVs locally.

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

The paired workflow expects a clean DI and processed target from the same take and is recommended. Target-only fitting is also available with an explicitly generic synthetic DI hypothesis; see [Firmware emulation](docs/firmware-emulation.md) for its limitations. User WAVs and generated audition rounds belong outside source files.

See [USB patch transfer](docs/zoom-usb-patch-transfer.md) and [Firmware emulation](docs/firmware-emulation.md) for hardware and emulator details.
