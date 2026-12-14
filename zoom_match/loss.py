"""Cached multiresolution objective for matching processed bass audio."""

from __future__ import annotations

import numpy as np
from scipy.ndimage import uniform_filter1d
from scipy.signal import stft


class ToneLoss:
    """Compare a candidate recording against a fixed target.

    The score is lower for closer matches. STFT log magnitudes at several
    resolutions capture tone and transient detail; frame RMS envelopes capture
    level dynamics. Magnitudes are *not* independently peak-normalized, so
    overall gain differences remain audible to the objective.
    """

    def __init__(self, target: np.ndarray, sample_rate: int, *, synthetic_input: bool = False):
        self.sample_rate = int(sample_rate)
        self.synthetic_input = synthetic_input
        self.target = np.nan_to_num(np.asarray(target, dtype=np.float32).reshape(-1), nan=0.0, posinf=0.0, neginf=0.0)
        self.n = len(self.target)
        self._sizes = tuple(n for n in (256, 512, 1024, 2048, 4096) if n <= max(self.n, 256))
        if not self._sizes:
            self._sizes = (256,)
        self._floors = []
        self._target_logs = []
        self._freq_weights = []
        for n in self._sizes:
            spec = self._spectrum(self.target, n)
            floor = max(float(spec.max()) * 1e-4, 1e-12)
            self._floors.append(floor)
            self._target_logs.append(np.log(spec + floor))
            freqs = np.fft.rfftfreq(n, d=1.0 / max(self.sample_rate, 1))
            weights = np.zeros_like(freqs)
            for band, weight in (
                (freqs <= 250, 0.35),
                ((freqs > 250) & (freqs <= 2000), 0.45),
                (freqs > 2000, 0.20),
            ):
                if band.any():
                    weights[band] = weight / band.sum()
            self._freq_weights.append(weights.astype(np.float32)[:, None])
        self._target_env = self._envelope(self.target)
        self._env_floor = max(float(np.max(self._target_env)) * 1e-4, 1e-10)

    @staticmethod
    def _fit(x: np.ndarray, n: int) -> np.ndarray:
        if len(x) >= n:
            return x[:n]
        return np.pad(x, (0, n - len(x)))

    def _spectrum(self, x: np.ndarray, n_fft: int) -> np.ndarray:
        if len(x) < n_fft:
            x = np.pad(x, (0, n_fft - len(x)))
        _, _, z = stft(x, nperseg=n_fft, noverlap=3 * n_fft // 4,
                       boundary="zeros", padded=True)
        mag = np.abs(z).astype(np.float32)
        if self.synthetic_input:
            # A synthesized note can start slightly early/late. Average the
            # spectrum over a short neighborhood when matching that source.
            frames = max(1, round(0.06 * self.sample_rate / (n_fft // 4)))
            mag = np.maximum(0, uniform_filter1d(mag, frames, axis=1))
        return mag

    def _envelope(self, x: np.ndarray) -> np.ndarray:
        # A 10 ms RMS envelope with 5 ms hop, stable for both bass notes and
        # pick transients.
        frame = max(16, int(round(self.sample_rate * 0.010)))
        hop = max(1, frame // 2)
        x = self._fit(x, frame)
        count = max(1, 1 + (len(x) - frame) // hop)
        shape = (count, frame)
        strides = (x.strides[0] * hop, x.strides[0])
        frames = np.lib.stride_tricks.as_strided(x, shape=shape, strides=strides)
        return np.sqrt(np.mean(frames * frames, axis=1) + 1e-14).astype(np.float32)

    def score(self, candidate: np.ndarray) -> float:
        """Return a finite nonnegative distance; lower is a better match."""
        x = np.asarray(candidate, dtype=np.float32).reshape(-1)
        x = self._fit(x, self.n)
        x = np.nan_to_num(x, nan=0.0, posinf=0.0, neginf=0.0)
        if not self.n:
            return 0.0

        spectral = []
        for n_fft, ref_log, floor, weights in zip(self._sizes, self._target_logs, self._floors, self._freq_weights):
            cur = self._spectrum(x, n_fft)
            # Target-relative floor prevents near-silent bins from dominating;
            # band weighting gives bass fundamentals more influence than the
            # much larger population of upper-frequency bins.
            log_err = np.abs(np.log(cur + floor) - ref_log)
            spectral.append(float(np.sum(log_err * weights) / (np.sum(weights) * log_err.shape[1])))
        env = self._envelope(x)
        m = min(len(env), len(self._target_env))
        env_loss = float(np.mean(np.abs(np.log(env[:m] + self._env_floor) - np.log(self._target_env[:m] + self._env_floor)))) if m else 0.0

        # Penalize near-full-scale plateaus, a common symptom of a clipped
        # plugin output. The small weight avoids overwhelming tone matching.
        clipping = float(np.mean(np.abs(x) >= 0.999)) if len(x) else 0.0
        envelope_weight = 0.10 if self.synthetic_input else 0.20
        result = (1 - envelope_weight) * float(np.mean(spectral)) + envelope_weight * env_loss + 0.05 * clipping
        return float(result) if np.isfinite(result) else float("inf")

    @staticmethod
    def level_matching_guidance() -> str:
        return ("Set the processor/output gain to the same calibrated recording level as the target before comparing. "
                "Do not peak-normalize each render independently: this objective intentionally scores overall gain.")
