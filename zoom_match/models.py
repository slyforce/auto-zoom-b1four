"""Offline, deliberately approximate DSP surrogates for selected Zoom B1 FOUR effects.

Effect names and parameter ranges follow Zoom's official effect list. The listed
defaults are neutral/midpoint starting points because Zoom does not publish
factory parameter defaults in that list. These algorithms are not Zoom firmware
emulations; they are useful differentiable-by-ear building blocks for tone search.

MID-F's official range is printed as 32–6.3k, without a step list. This module
uses the standard rounded 1/3-octave sequence from 31.5 Hz through 6.3 kHz as an
inferred set of dial positions. Integer slider values are an optimizer
convenience for controls whose official lists give a numeric range only.
"""

from __future__ import annotations

from typing import Any, Mapping, Sequence

import numpy as np
from scipy import signal

OFFICIAL_EFFECT_LIST = "https://zoomcorp.com/documents/1330/E_B1FOUR_FX-list.pdf"


def _p(lo: float, hi: float, default: float | str, *, values=None):
    d = {"range": (lo, hi), "default": default, "default_inferred": True}
    if values is not None:
        d["values"] = tuple(values)
    return d


_MID_F_VALUES = (32, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400,
                 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000,
                 5000, 6300)


MODEL: dict[str, dict[str, dict[str, Any]]] = {
    "compressor": {
        "160 Comp": {"description": "dbx 160A-style compressor", "parameters": {
            "THRSH": _p(-60, 0, -24), "Ratio": _p(1, 10, 4, values=tuple(range(1, 11))),
            "Knee": _p(0, 1, "SOFT", values=("SOFT", "HARD")), "VOL": _p(0, 100, 50)}},
        "DYN Comp": {"description": "Dyna Comp-style compressor", "parameters": {
            "Sense": _p(0, 10, 5), "ATTCK": _p(0, 1, "FAST", values=("SLOW", "FAST")),
            "Tone": _p(0, 100, 50), "VOL": _p(0, 100, 50)}},
    },
    "distortion": {
        "Dark OD": {"description": "Darkglass Microtubes B3K-style overdrive", "parameters": {
            "Gain": _p(0, 100, 35), "ATTCK": _p(0, 2, "FLAT", values=("CUT", "FLAT", "BOOST")),
            "Blend": _p(0, 100, 70), "VOL": _p(0, 100, 50)}},
        "BassTsDRV": {"description": "Ibanez TS808-style overdrive", "parameters": {
            "Gain": _p(0, 100, 35), "Tone": _p(0, 100, 50), "BAL": _p(0, 100, 70), "VOL": _p(0, 100, 50)}},
        "Squeak": {"description": "ProCo RAT-style distortion", "parameters": {
            "Gain": _p(0, 100, 35), "FLTR": _p(0, 100, 50), "VOL": _p(0, 100, 50), "DryMx": _p(0, 100, 40)}},
    },
    "eq": {
        "BassGEQ": {"description": "7-band bass graphic equalizer", "parameters": {
            **{k: _p(-12, 12, 0) for k in ("50", "120", "400", "500", "800", "4.5k", "10k")},
            "VOL": _p(0, 100, 50)}},
    },
    "amp": {
        "AMPG SVT": {"description": "Ampeg SVT-style bass amp", "parameters": {
            "Bass": _p(-20, 20, 0), "MID-F": _p(32, 6300, 800, values=_MID_F_VALUES), "MID": _p(-20, 20, 0),
            "Treble": _p(-20, 20, 0), "Gain": _p(0, 100, 35, values=tuple(range(101))),
            "Ultra": _p(0, 4, "OFF", values=("OFF", "LOW", "HI", "BOTH", "CUT")), "VOL": _p(0, 100, 50)}},
        "BMAN100": {"description": "Fender Bassman 100-style bass amp", "parameters": {
            "Bass": _p(10, 100, 55), "MID-F": _p(32, 6300, 800, values=_MID_F_VALUES), "MID": _p(10, 100, 55),
            "Treble": _p(10, 100, 55), "Gain": _p(10, 100, 35, values=tuple(range(10, 101))),
            "Deep": _p(0, 1, "OFF", values=("OFF", "ON")), "VOL": _p(10, 100, 50)}},
    },
    "cab": {
        "SVT8x10": {"description": "Ampeg SVT-810E cabinet", "parameters": {
            "DYN20": _p(0, 100, 50), "DYN57": _p(0, 100, 50), "Bottom": _p(0, 100, 50), "BAL": _p(0, 100, 100)}},
        "FD-B4x12": {"description": "Fender Bassman 100 4x12 cabinet", "parameters": {
            "DYN20": _p(0, 100, 50), "DYN57": _p(0, 100, 50), "Bottom": _p(0, 100, 50), "BAL": _p(0, 100, 100)}},
    },
}

# Matching cabinet suggestion for app-created patches; user can replace/omit it.
CAB_FOR_AMP = {"AMPG SVT": "SVT8x10", "BMAN100": "FD-B4x12"}


def _value(params: Mapping[str, Any], key: str, default: Any) -> Any:
    return params.get(key, default)


def _norm(v: Any, lo: float, hi: float) -> float:
    return float(np.clip((float(v) - lo) / (hi - lo), 0.0, 1.0))


def _biquad(x: np.ndarray, sr: int, kind: str, freq: float, gain_db: float = 0.0, q: float = 0.8) -> np.ndarray:
    f = float(np.clip(freq, 20, sr * 0.475))
    if kind == "peak":
        b, a = signal.iirpeak(f, q, fs=sr)
        # A peak-shaped correction centered at f, with requested boost/cut.
        base = signal.lfilter(b, a, x)
        return x + (10.0 ** (gain_db / 20.0) - 1.0) * base
    b, a = signal.butter(2, f, btype=kind, fs=sr)
    return signal.lfilter(b, a, x)


def _eq_band(x: np.ndarray, sr: int, freq: float, db: float) -> np.ndarray:
    # Broad overlapping peaking bands approximate the pedal's graphic sliders.
    if db == 0:
        return x
    return _biquad(x, sr, "peak", freq, db, q=0.72)


def _compress(x: np.ndarray, sr: int, threshold_db: float, ratio: float, attack: float, release: float) -> np.ndarray:
    """Vectorized envelope compressor with attack and smoothed gain reduction."""
    eps = 1e-10
    power = x * x
    aa = np.exp(-1.0 / max(1.0, attack * sr))
    ar = np.exp(-1.0 / max(1.0, release * sr))
    env2 = signal.lfilter([1.0 - aa], [1.0, -aa], power)
    env = np.sqrt(np.maximum(env2, eps))
    level = 20 * np.log10(env + eps)
    over = np.maximum(0.0, level - threshold_db)
    gain_db = -over * (1.0 - 1.0 / max(1.0, ratio))
    gain = 10 ** (gain_db / 20)
    # Smooth gain to avoid zipper-like sample changes, initialized at its first
    # target so the filter does not fade in from zero at the start of each clip.
    gain = signal.lfilter([1 - ar], [1, -ar], gain, zi=[ar * gain[0]])[0]
    return x * gain


def _drive(x: np.ndarray, gain: float, tone: float, sr: int, flavor: str) -> np.ndarray:
    g = 1.0 + 24.0 * gain * gain
    if flavor == "rat":
        y = np.arctan(g * x) * (2 / np.pi)
    elif flavor == "ts":
        y = np.tanh(g * x) / np.tanh(g)
    else:
        # Asymmetric soft clipping gives a fuller, harmonically rich bass OD.
        y = np.tanh(g * x + 0.12 * g * x * x) / np.tanh(g)
    cutoff = 600 + 9000 * tone
    return _biquad(y, sr, "lowpass", cutoff)


def _apply(category: str, model: str, params: Mapping[str, Any], x: np.ndarray, sr: int) -> np.ndarray:
    if category == "compressor":
        if model == "160 Comp":
            thr = float(_value(params, "THRSH", -24))
            ratio = float(_value(params, "Ratio", 4))
            y = _compress(x, sr, thr, ratio, 0.012, 0.11)
            knee = str(_value(params, "Knee", "SOFT"))
            if knee == "SOFT":
                # Blend in a gentler knee around threshold.
                y2 = _compress(x, sr, thr + 4, max(1.0, ratio * 0.65), 0.012, 0.11)
                y = 0.65 * y + 0.35 * y2
            return y * (10 ** ((float(_value(params, "VOL", 50)) - 50) / 40))
        sense = _norm(_value(params, "Sense", 5), 0, 10)
        y = _compress(x, sr, -34 + 28 * (1 - sense), 1 + sense * 5, 0.003 if _value(params, "ATTCK", "FAST") == "FAST" else 0.025, 0.16)
        tone = _norm(_value(params, "Tone", 50), 0, 100)
        y = _biquad(y, sr, "lowpass", 1800 + tone * 15000)
        return y * (10 ** ((float(_value(params, "VOL", 50)) - 50) / 40))
    if category == "distortion":
        gain = _norm(_value(params, "Gain", 35), 0, 100)
        if model == "BassTsDRV":
            wet = _drive(x, gain, _norm(_value(params, "Tone", 50), 0, 100), sr, "ts")
            mix = _norm(_value(params, "BAL", 70), 0, 100)
        elif model == "Squeak":
            wet = _drive(x, gain, 1 - _norm(_value(params, "FLTR", 50), 0, 100), sr, "rat")
            mix = 1 - _norm(_value(params, "DryMx", 40), 0, 100)
        else:
            tone = {"CUT": .28, "FLAT": .58, "BOOST": .88}.get(_value(params, "ATTCK", "FLAT"), .58)
            wet = _drive(x, gain, tone, sr, "bass")
            mix = _norm(_value(params, "Blend", 70), 0, 100)
        y = x * (1 - mix) + wet * mix
        return y * (10 ** ((float(_value(params, "VOL", 50)) - 50) / 40))
    if category == "eq":
        y = x.copy()
        for key, freq in (("50", 50), ("120", 120), ("400", 400), ("500", 500), ("800", 800), ("4.5k", 4500), ("10k", 10000)):
            y = _eq_band(y, sr, freq, float(_value(params, key, 0)))
        return y * (10 ** ((float(_value(params, "VOL", 50)) - 50) / 40))
    if category == "amp":
        if model == "BMAN100":
            bass = (float(_value(params, "Bass", 55)) - 55) * 0.18
            mid = (float(_value(params, "MID", 55)) - 55) * 0.18
            treble = (float(_value(params, "Treble", 55)) - 55) * 0.18
            gain = _norm(_value(params, "Gain", 35), 10, 100)
            freq = float(_value(params, "MID-F", 800))
            y = _eq_band(x, sr, 100, bass)
            y = _eq_band(y, sr, freq, mid)
            y = _eq_band(y, sr, 4000, treble)
            y = _drive(y, gain * 0.65, 0.65, sr, "bass")
            if _value(params, "Deep", "OFF") == "ON":
                y = _eq_band(y, sr, 75, 4)
        else:
            y = _eq_band(x, sr, 100, float(_value(params, "Bass", 0)))
            y = _eq_band(y, sr, float(_value(params, "MID-F", 800)), float(_value(params, "MID", 0)))
            y = _eq_band(y, sr, 4500, float(_value(params, "Treble", 0)))
            gain = _norm(_value(params, "Gain", 35), 0, 100)
            if gain > 0.04:
                y = _drive(y, gain * 0.72, .68, sr, "bass")
            ultra = _value(params, "Ultra", "OFF")
            if ultra in ("LOW", "BOTH"):
                y = _eq_band(y, sr, 80, 3.5)
            if ultra in ("HI", "BOTH"):
                y = _eq_band(y, sr, 3500, 3.5)
            if ultra == "CUT":
                y = _eq_band(y, sr, 800, -4)
        return y * (10 ** ((float(_value(params, "VOL", 50)) - 50) / 40))
    if category == "cab":
        # A compact cabinet/mic surrogate: roll off subsonic and fizzy extremes,
        # then mix in broad low and mic-presence responses. BAL crossfades dry/wet.
        y = _biquad(x, sr, "highpass", 32 if model == "SVT8x10" else 38)
        y = _biquad(y, sr, "lowpass", 8500 if model == "SVT8x10" else 7000)
        bottom = _norm(_value(params, "Bottom", 50), 0, 100)
        y = _eq_band(y, sr, 95, (bottom - .5) * 8)
        mic20 = _norm(_value(params, "DYN20", 50), 0, 100)
        mic57 = _norm(_value(params, "DYN57", 50), 0, 100)
        y = _eq_band(y, sr, 2500, (mic57 - .5) * 5)
        y = _eq_band(y, sr, 180, (mic20 - .5) * 2)
        mix = _norm(_value(params, "BAL", 100), 0, 100)
        return x * (1 - mix) + y * mix
    raise ValueError(f"Unsupported model category: {category}")


def render(audio: np.ndarray, sample_rate: int, patch: Sequence[Mapping[str, Any]]) -> np.ndarray:
    """Render mono/stereo float audio through an ordered list of effect steps.

    Each patch step is ``{'category': ..., 'model': ..., 'params': {...}}``.
    Input shape is samples or samples-by-channels; output preserves that shape.
    Parameters may be omitted and then use the inferred starting defaults in
    ``MODEL``. An explicit ``{'bypass': True}`` step is skipped.
    """
    if sample_rate <= 0:
        raise ValueError("sample_rate must be positive")
    out = np.asarray(audio, dtype=np.float64)
    if out.ndim not in (1, 2):
        raise ValueError("audio must have shape (samples,) or (samples, channels)")
    if not np.all(np.isfinite(out)):
        raise ValueError("audio must contain only finite samples")
    for step in patch:
        if step.get("bypass", False):
            continue
        category, model = step["category"], step["model"]
        if category not in MODEL or model not in MODEL[category]:
            raise KeyError(f"Unknown B1 FOUR surrogate: {category}/{model}")
        params = step.get("params", {})
        spec = MODEL[category][model]["parameters"]
        unknown = set(params) - set(spec)
        if unknown:
            raise KeyError(f"Unknown {model} parameter(s): {', '.join(sorted(unknown))}")
        for key, value in params.items():
            meta = spec[key]
            if "values" in meta and key != "MID-F":
                if value not in meta["values"]:
                    raise ValueError(f"{model}.{key} must be one of {meta['values']}")
            else:
                lo, hi = meta["range"]
                if (not isinstance(value, (int, float, np.number)) or
                        not lo <= float(value) <= hi or
                        ("values" in meta and value not in meta["values"])):
                    raise ValueError(f"{model}.{key} must be in [{lo}, {hi}]")
        if out.ndim == 1:
            out = _apply(category, model, params, out, sample_rate)
        else:
            out = np.column_stack([_apply(category, model, params, out[:, ch], sample_rate)
                                   for ch in range(out.shape[1])])
    return out.astype(np.asarray(audio).dtype if np.issubdtype(np.asarray(audio).dtype, np.floating) else np.float32)


__all__ = ["MODEL", "CAB_FOR_AMP", "OFFICIAL_EFFECT_LIST", "render"]
