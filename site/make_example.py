"""Generate the site's synthetic listening example using only Python stdlib."""

from __future__ import annotations

from array import array
import json
from math import exp, pi, sin, tanh
from pathlib import Path
import sys
import wave


DIST = Path(__file__).parent / "dist"
RATE = 24000
BEAT = 0.48
NOTES = (28, 28, 31, 33, 28, None, 35, 31, 26, 26, 28, 31, 33, 31, 28, None)


def bass() -> list[float]:
    audio = []
    for beat, note in enumerate(NOTES):
        for i in range(round(BEAT * RATE)):
            time = i / RATE
            value = 0.0
            if note is not None and time < BEAT - 0.045:
                fundamental = 440 * 2 ** ((note - 69) / 12)
                phase = 2 * pi * fundamental * time
                attack = min(1, time / 0.008)
                release = min(1, (BEAT - 0.045 - time) / 0.04)
                value = (
                    0.155 * attack * release * (0.32 + 0.68 * exp(-4.4 * time))
                    * (0.88 if beat % 3 == 1 else 1.0)
                    * (sin(phase) + 0.53 * exp(-2 * time) * sin(phase * 2)
                       + 0.26 * sin(phase * 3) + 0.11 * sin(phase * 5))
                )
            audio.append(value)
    return audio


def process(signal: list[float], gain: float, blend: float, lowpass: float, volume: float) -> list[float]:
    output = []
    envelope = filtered = 0.0
    coefficient = 1 - exp(-2 * pi * lowpass / RATE)
    for x in signal:
        envelope += (0.005 if abs(x) > envelope else 0.0007) * (abs(x) - envelope)
        levelled = x * (1 + 9 * max(0, envelope - 0.065)) ** -0.65
        saturated = tanh(gain * (levelled + 0.9 * levelled ** 2))
        filtered += coefficient * (saturated - filtered)
        output.append(volume * ((1 - blend) * x + blend * filtered / gain))
    return output


def save(name: str, values: list[float]) -> list[float]:
    folder = DIST / "example"
    folder.mkdir(exist_ok=True)
    with wave.open(str(folder / name), "wb") as file:
        file.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        raw = array("h", (round(32767 * max(-1, min(1, x))) for x in values))
        if sys.byteorder != "little":
            raw.byteswap()
        file.writeframes(raw.tobytes())
    step = max(1, len(values) // 400)
    return [round(max(map(abs, values[i:i + step])), 4) for i in range(0, len(values), step)]


def effect(category: str, model: str, **params) -> dict:
    return {"category": category, "model": model, "params": params}


def main() -> None:
    dry = bass()
    wet = process(dry, 8.5, 0.78, 3400, 3.2)
    variants = [
        process(dry, 7.9, 0.72, 4200, 3.13),
        process(dry, 5.3, 0.60, 2700, 2.85),
        process(dry, 3.8, 0.42, 6200, 2.85),
    ]
    waves = {"dry.wav": save("dry.wav", dry), "reference.wav": save("reference.wav", wet)}
    comp = effect("compressor", "160 Comp", THRSH=-24, Ratio=4, Knee="SOFT", VOL=54)
    eq = effect("eq", "BassGEQ", **{"50": 2, "120": 3, "400": -3, "500": -1, "800": 1, "4.5k": 3, "10k": -1, "VOL": 51})
    svt = effect("amp", "AMPG SVT", Bass=3, **{"MID-F": 800}, MID=2, Treble=-2, Gain=39, Ultra="OFF", VOL=54)
    cab = effect("cab", "SVT8x10", DYN20=57, DYN57=38, Bottom=52, BAL=92)
    bassman = effect("amp", "BMAN100", Bass=64, **{"MID-F": 630}, MID=49, Treble=47, Gain=28, Deep="OFF", VOL=55)
    fender = effect("cab", "FD-B4x12", DYN20=49, DYN57=44, Bottom=51, BAL=89)
    patches = [
        [comp, effect("distortion", "Dark OD", Gain=41, ATTCK="FLAT", Blend=64, VOL=51), eq, svt, cab],
        [comp, effect("distortion", "BassTsDRV", Gain=32, Tone=48, BAL=53, VOL=48), bassman, fender],
        [eq, svt, cab],
    ]
    candidates = []
    for index, (audio, patch, score, validation) in enumerate(
        zip(variants, patches, (0.287, 0.346, 0.431), (0.314, 0.382, 0.469)), 1
    ):
        identifier = f"{index:02d}"
        name = f"preview-{identifier}.wav"
        waves[name] = save(name, audio)
        candidates.append({"id": identifier, "patch": patch, "score": score,
                           "validation_score": validation, "preview_file": name})
    data = {
        "duration": len(dry) / RATE,
        "waveforms": waves,
        "report": {
            "format_version": 1, "backend": "offline-surrogate", "input_mode": "paired-di",
            "sample_rate": RATE, "evaluations": 1200, "chains_screened": 108,
            "clean_score": 0.683, "clean_validation_score": 0.711,
            "target_lag_samples": 0, "training_windows_samples": [[0, 36000], [72000, 108000]],
            "validation_window_samples": [144000, len(dry)], "candidates": candidates,
        },
    }
    (DIST / "example.js").write_text("window.bassExample = " + json.dumps(data, separators=(",", ":")) + ";\n")


if __name__ == "__main__":
    main()
