"""Audio I/O and alignment helpers for Zoom B1 FOUR tone matching."""

from __future__ import annotations

from math import gcd
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.ndimage import uniform_filter1d
from scipy.signal import correlate, resample_poly


def read_audio(path: str | Path, sample_rate: int) -> np.ndarray:
    """Read audio as mono float32 at ``sample_rate`` (averaging channels)."""
    try:
        audio, source_rate = sf.read(path, dtype="float32", always_2d=True)
    except (RuntimeError, ValueError) as exc:
        raise ValueError(f"Could not decode audio file {path!s}: {exc}") from exc
    mono = audio.mean(axis=1, dtype=np.float32)
    mono = np.nan_to_num(mono, nan=0.0, posinf=0.0, neginf=0.0)
    if source_rate != sample_rate and len(mono):
        factor = gcd(int(source_rate), int(sample_rate))
        mono = resample_poly(mono, sample_rate // factor, source_rate // factor).astype(np.float32)
    return mono


def write_audio(path: str | Path, audio: np.ndarray, sample_rate: int) -> None:
    """Write mono audio, creating parent directories as needed."""
    output = np.asarray(audio, dtype=np.float32).reshape(-1)
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    # FLOAT WAV preserves the exact candidate values and avoids introducing
    # integer quantization or silent clipping into objective evaluations.
    sf.write(path, output, sample_rate, subtype="FLOAT", format="WAV")


def align_audio(
    dry: np.ndarray,
    target: np.ndarray,
    sample_rate: int,
    max_shift_seconds: float = 0.5,
    shift_samples: int | None = None,
) -> tuple[np.ndarray, np.ndarray, int]:
    """Align dry input to target and return equal-length overlapping portions.

    Positive lag means the dry signal starts later than the target. Supply
    ``shift_samples`` to override correlation (positive has the same meaning).
    Alignment uses absolute normalized correlation so polarity reversals and
    moderate gain/filter/clipping differences do not derail lag selection.
    Output polarity and amplitude are left untouched.
    """
    x = np.asarray(dry, dtype=np.float32).reshape(-1)
    y = np.asarray(target, dtype=np.float32).reshape(-1)
    if not len(x) or not len(y):
        return x[:0].copy(), y[:0].copy(), 0

    if shift_samples is None:
        limit = min(int(round(max_shift_seconds * sample_rate)), min(len(x), len(y)) // 2)
        lag = _estimate_lag(x, y, sample_rate, limit) if limit > 0 else 0
    else:
        lag = int(shift_samples)

    # lag > 0: dry is delayed; lag < 0: dry leads target.
    x_start, y_start = max(lag, 0), max(-lag, 0)
    count = max(0, min(len(x) - x_start, len(y) - y_start))
    return x[x_start : x_start + count].copy(), y[y_start : y_start + count].copy(), lag


def _estimate_lag(x: np.ndarray, y: np.ndarray, rate: int, limit: int) -> int:
    # Bass notes contain closely spaced waveform-correlation peaks. Find an
    # approximate shift from the envelope over the take before refining it.
    hop = max(1, round(0.005 * rate))

    def envelope(a: np.ndarray) -> np.ndarray:
        power = np.square(a, dtype=np.float64)
        return np.sqrt(np.maximum(uniform_filter1d(power, hop * 2)[::hop], 0))

    x_env, y_env = envelope(x), envelope(y)
    envelope_corr = correlate(x_env, y_env, method="fft")
    zero = len(y_env) - 1
    radius = min((limit + hop - 1) // hop, len(x_env) - 1, len(y_env) - 1)
    if radius == 0:
        coarse = 0
    else:
        best = int(np.argmax(envelope_corr[zero - radius:zero + radius + 1])) - radius
        coarse = int(np.clip(best * hop, -limit, limit))

    # Use an energetic excerpt that fits inside both clips, including when
    # the whole recording is shorter than the waveform correlation window.
    fine = max(1, round(0.025 * rate))
    first = max(0, -coarse) + fine
    last = min(len(y), len(x) - coarse) - fine
    if last - first < max(8, round(0.05 * rate)):
        return coarse
    length = min(last - first, 3 * rate)
    if length == last - first:
        start = first
    else:
        envelope_start = first // hop
        envelope_end = max(envelope_start + 1, last // hop)
        loudest = int(np.argmax(y_env[envelope_start:envelope_end])) + envelope_start
        start = int(np.clip(loudest * hop - length // 2, first, last - length))
    low, high = max(-limit, coarse - fine), min(limit, coarse + fine)
    ref = y[start:start + length].astype(np.float64)
    ref -= ref.mean()
    strip = x[start + low:start + high + length].astype(np.float64)
    ref_norm = np.linalg.norm(ref)
    if ref_norm < 1e-10:
        return coarse
    dots = correlate(strip, ref, mode="valid", method="fft")
    sums = np.r_[0.0, np.cumsum(strip)]
    squares = np.r_[0.0, np.cumsum(strip * strip)]
    variances = squares[length:] - squares[:-length] - (sums[length:] - sums[:-length]) ** 2 / length
    norm = ref_norm * np.sqrt(np.maximum(variances, 1e-20))
    scores = np.abs(dots) / norm
    if float(scores.max()) < 0.15:
        return coarse
    return low + int(np.argmax(scores))
