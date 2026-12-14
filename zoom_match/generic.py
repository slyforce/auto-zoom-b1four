"""Create a plausible generic Precision-style DI from a processed target.

This is a convenience fallback when no clean DI take exists. A processed bass
signal does not uniquely encode its source: effects obscure the original
pickup, strings, articulation and dynamics. The result is a steady, monophonic
reference following estimated pitch and note timing, not a reconstruction of
the performer's actual DI.
"""

from __future__ import annotations

import numpy as np
from scipy.signal import resample_poly
from math import gcd


def _yin_pitch(frame: np.ndarray, sample_rate: int, low_hz: float = 28.0,
               high_hz: float = 420.0) -> float:
    """Small YIN-style difference estimate, returning 0 when uncertain."""
    frame = frame.astype(np.float64)
    frame -= frame.mean()
    energy = float(np.dot(frame, frame))
    if energy < 1e-10:
        return 0.0
    tau_min = max(2, int(sample_rate / high_hz))
    tau_max = min(len(frame) // 2, int(sample_rate / low_hz))
    if tau_max <= tau_min:
        return 0.0
    # Difference via squared-distance identity, evaluated only over the bass
    # pitch range. A cumulative mean normalized difference is more resilient
    # than selecting the largest raw autocorrelation peak.
    diff = np.zeros(tau_max + 1, dtype=np.float64)
    for tau in range(1, tau_max + 1):
        delta = frame[:-tau] - frame[tau:]
        diff[tau] = np.dot(delta, delta)
    cmnd = np.ones_like(diff)
    running = np.cumsum(diff[1:])
    cmnd[1:] = diff[1:] * np.arange(1, len(diff)) / (running + 1e-15)
    threshold = 0.18
    candidates = np.flatnonzero(cmnd[tau_min:tau_max + 1] < threshold)
    if len(candidates):
        tau = int(candidates[0] + tau_min)
        while tau + 1 <= tau_max and cmnd[tau + 1] < cmnd[tau]:
            tau += 1
    else:
        tau = int(np.argmin(cmnd[tau_min:tau_max + 1]) + tau_min)
        if cmnd[tau] > 0.55:
            return 0.0
    # Parabolic interpolation gives smoother pitch tracks than integer lags.
    if 1 <= tau < tau_max:
        a, b, c = cmnd[tau - 1:tau + 2]
        denom = a - 2 * b + c
        if abs(denom) > 1e-12:
            tau += 0.5 * (a - c) / denom
    return float(sample_rate / tau) if tau > 0 else 0.0


def generic_di(target: np.ndarray, sample_rate: int, style: str = "finger") -> np.ndarray:
    """Synthesize a normalized, monophonic generic P-style bass DI.

    ``style`` is ``"finger"`` or ``"pick"``. Pitch and gate are inferred from
    the target; pluck level is deliberately standardized, so the processed
    target's loudness contour is not copied. The harmonic profile, pluck
    envelope and pickup coloration are generic approximations only.
    """
    if style not in {"finger", "pick"}:
        raise ValueError("style must be 'finger' or 'pick'")
    x = np.nan_to_num(np.asarray(target, dtype=np.float32).reshape(-1),
                      nan=0.0, posinf=0.0, neginf=0.0)
    n = len(x)
    if n == 0:
        return x.copy()
    sr = int(sample_rate)
    if sr <= 0:
        raise ValueError("sample_rate must be positive")

    # Envelope gate rejects amp/effect tails, while a short smoothing pass
    # avoids rapid on/off changes. It conveys note timing, not target loudness.
    frame_len = max(32, int(sr * 0.020))
    hop = max(1, int(sr * 0.010))
    frame_starts = np.arange(0, n, hop)
    rms = np.empty(len(frame_starts), dtype=np.float64)
    pitches = np.zeros(len(frame_starts), dtype=np.float64)
    for i, start in enumerate(frame_starts):
        end = min(n, start + frame_len)
        segment = x[start:end]
        rms[i] = np.sqrt(np.mean(segment.astype(np.float64) ** 2) + 1e-15)
    # Gate calibrated to the recording's active level, but output pluck
    # amplitude is fixed below. Keep thresholds low enough for quiet passages.
    peak_env = float(np.max(rms))
    gate = max(peak_env * 0.055, 2e-5)
    active = rms > gate

    # Downsample for pitch tracking. An 85 ms window can span two periods of
    # low E or low B, which a short onset window cannot resolve.
    pitch_rate = min(5000, sr)
    factor = gcd(sr, pitch_rate)
    pitch_input = resample_poly(x, pitch_rate // factor, sr // factor)
    half = int(pitch_rate * 0.0425)
    for i in np.flatnonzero(active):
        center = int((frame_starts[i] + hop // 2) * pitch_rate / sr)
        lo, hi = max(0, center - half), min(len(pitch_input), center + half)
        pitches[i] = _yin_pitch(pitch_input[lo:hi], pitch_rate)

    # Bridge dropouts within 40 ms of a pitched frame. Keep unpitched
    # passages silent instead of assigning them a low B.
    valid = active & (pitches > 0)
    if not np.any(valid):
        raise ValueError("No monophonic bass pitch detected. Try an isolated track or supply a clean DI.")
    idx = np.arange(len(pitches))
    voiced = np.flatnonzero(valid)
    nearest = np.searchsorted(voiced, idx)
    left = voiced[np.maximum(nearest - 1, 0)]
    right = voiced[np.minimum(nearest, len(voiced) - 1)]
    active &= np.minimum(np.abs(idx - left), np.abs(right - idx)) <= 4
    pitches = np.interp(idx, voiced, pitches[valid])
    pitch_track = np.interp(np.arange(n), frame_starts, pitches)
    gate_track = np.interp(np.arange(n), frame_starts, active.astype(float))
    # Smooth gate edges over ~8 ms to avoid clicks.
    smooth_n = min(n, max(1, int(sr * 0.008)))
    gate_track = np.convolve(gate_track, np.ones(smooth_n) / smooth_n, mode="same")

    # Reset the pluck for a gate onset or a change of more than a semitone
    # between successive estimates. Leave the oscillator phase continuous.
    pitch_jump = np.r_[False, np.abs(np.diff(np.log2(pitches))) > 1 / 12]
    onset_frames = np.flatnonzero(active & (~np.r_[False, active[:-1]] | pitch_jump))
    onset_samples = frame_starts[onset_frames]
    if len(onset_samples) == 0 and peak_env > gate:
        onset_samples = np.array([0])
    attack = np.full(n, 0.65, dtype=np.float64)
    tau = max(1, int(sr * (0.055 if style == "pick" else 0.075)))
    for onset in onset_samples:
        end = min(n, int(onset) + 4 * tau)
        t = np.arange(end - int(onset), dtype=np.float64)
        fade_in = np.minimum(t / max(1, int(sr * 0.004)), 1.0)
        transient = 0.65 + 0.35 * fade_in * np.exp(-t / tau)
        attack[int(onset):end] = np.maximum(attack[int(onset):end], transient)

    # Add a neutral harmonic series with continuous phase. It sounds DI-like,
    # but does not attempt to reproduce the unknown source timbre.
    harmonics = 10 if style == "finger" else 14
    weights = np.array([1.0 / (k ** (1.45 if style == "finger" else 1.15))
                        for k in range(1, harmonics + 1)])
    weights /= weights.sum()
    phase = np.cumsum(2 * np.pi * pitch_track / sr)
    result = np.zeros(n, dtype=np.float64)
    for k, weight in enumerate(weights, 1):
        result += weight * np.sin(k * phase)
    result *= gate_track * attack
    result *= 0.20 / max(float(np.max(np.abs(result))), 1e-12)
    return result.astype(np.float32)
