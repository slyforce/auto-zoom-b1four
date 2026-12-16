"""Create level-matched browser audition WAVs from raw firmware renders."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from scipy.signal import resample_poly, sosfilt
import soundfile as sf


RATE = 44100
PEAK_CEILING_DB = -9
# K-weighting at 48 kHz. Use weighted RMS over the whole audition, with
# peak headroom shared across the clips being compared.
K_WEIGHTING = [
    [1.53512485958697, -2.69169618940638, 1.19839281085285, 1, -1.69065929318241, 0.73248077421585],
    [1, -2, 1, 1, -1.99004745483398, 0.99007225036621],
]


def level_and_peak(samples: np.ndarray) -> tuple[float, float]:
    mono = samples.mean(axis=1)
    weighted = sosfilt(K_WEIGHTING, resample_poly(mono, 160, 147))
    level = float(np.sqrt(np.mean(weighted**2)))
    peak = float(np.max(np.abs(resample_poly(samples, 4, 1, axis=0))))
    if not np.isfinite(peak) or level < 1e-8:
        raise ValueError("An audition WAV is silent or contains nonfinite audio.")
    return level, peak


def prepare(raw: Path, destination: Path) -> None:
    if raw.resolve() == destination.resolve():
        raise ValueError("Provide separate folders for raw renders and the listening copies.")
    destination.mkdir(parents=True, exist_ok=True)
    metadata = {}
    ceiling = 10 ** (PEAK_CEILING_DB / 20)
    for clean in sorted(raw.glob("*-clean.wav")):
        clip = clean.stem.removesuffix("-clean")
        paths = [clean, *sorted(raw.glob(f"{clip}-*.wav"))]
        tracks = {}
        for path in dict.fromkeys(paths):
            samples, rate = sf.read(path, dtype="float32", always_2d=True)
            if rate != RATE or not len(samples):
                raise ValueError(f"{path} must be a nonempty WAV at {RATE} Hz.")
            tracks[path.name] = samples, *level_and_peak(samples)
        # Match to the clean level or attenuate the whole group if any file
        # would exceed the playback peak ceiling at that level.
        clean_level = tracks[clean.name][1]
        target = min(clean_level, *(ceiling * level / peak for _, level, peak in tracks.values()))
        metadata[clip] = {}
        for name, (samples, level, peak) in tracks.items():
            gain = target / level
            output = destination / name
            temporary = output.with_suffix(".tmp")
            sf.write(temporary, samples * gain, RATE, format="WAV", subtype="PCM_24")
            temporary.replace(output)
            metadata[clip][name] = {
                "raw_weighted_level_dbfs": float(20 * np.log10(level)),
                "playback_gain_db": float(20 * np.log10(gain)),
                "playback_peak_dbfs": float(20 * np.log10(peak * gain)),
            }
    if not metadata:
        raise ValueError("No matching *-clean.wav files in the raw audition folder.")
    (destination / "playback-levels.json").write_text(json.dumps(metadata, indent=2) + "\n")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("raw", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    prepare(args.raw, args.destination)


if __name__ == "__main__":
    main()
