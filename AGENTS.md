# Project orientation

Read README.md for installation, the paired and target-only workflows, the hardware capture loop, and the source map. The Python entry point is `zoom-match` (or `python -m zoom_match` in an activated environment).

Keep the optimizer's output representable on the Zoom B1 FOUR/B1X FOUR. The catalog in `zoom_match/models.py` is a subset of documented controls. Amp and cab use separate slots and the patch limit is five. Keep scores from offline previews and physical captures labeled separately.

Use `docs/zoom-b1-four-effects.md` to look up controls and the corresponding pages of Zoom's official guide. Keep the reference consistent with model catalog changes.

User WAVs and generated improvement rounds live outside source files. A clean same-take DI and wet target make the best starting point. For target-only work, inspect the synthetic `dry.wav` before using its patch candidates.

The browser fitter and inspector are a dependency-free static site in `site/dist`. The fitter runs `matcher-dsp.js`, `matcher-input.js`, and `matcher-search.js` in a browser worker. Keep the hardware controls synchronized with `zoom_match/models.py` and the inspector compatible with the manifests from fit, infer, rank and refine. The example generator in `site/make_example.py` creates only the bundled synthetic WAVs and illustrative data. User files stay browser-local. The MIDI port check only enumerates devices.

The audition library is a local `di-library/` folder selected in the browser. Keep its audio outside the app bundle and version control.

The USB pedal panel uses Windows Web MIDI and the PTCF v1 codec. Preserve destination review, original patch backup, and read-back verification for every slot write. See `docs/zoom-usb-patch-transfer.md` before changing the protocol or hardware model mapping.
