"""Utilities for comparing measured Zoom B1 FOUR patch captures."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np

from . import audio
from .loss import ToneLoss


def _json_safe(value: Any) -> Any:
    """Convert common NumPy/container metadata into JSON primitives."""
    if isinstance(value, dict):
        return {str(key): _json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(item) for item in value]
    if isinstance(value, np.ndarray):
        return value.tolist()
    if isinstance(value, np.generic):
        return value.item()
    if isinstance(value, Path):
        return str(value)
    return value


def rank_captures(
    target_path: str | Path,
    captures_dir: str | Path,
    candidates: list[dict[str, Any]],
    sample_rate: int,
    max_shift_seconds: float,
) -> dict[str, Any]:
    """Score available measured captures against a target and rank them.

    All captures are aligned against the target, then scored over the exact
    reference interval shared by every available capture. Alignment does not
    change gain, so the loss also evaluates the recorded output level.

    ``align_audio`` reports positive lag when its first argument (the
    reference here) is delayed relative to the capture. The returned
    ``lag_samples`` uses the more intuitive capture-delay convention instead:
    positive means the capture starts later than the reference.
    """
    target = audio.read_audio(target_path, sample_rate)
    if len(target) < sample_rate // 4 or float(np.max(np.abs(target))) < 1e-6:
        raise ValueError("Provide at least 0.25 seconds of audible reference audio.")
    capture_root = Path(captures_dir)

    available: list[dict[str, Any]] = []
    missing: list[str] = []
    for candidate in candidates:
        candidate_id = str(candidate["id"])
        capture_path = capture_root / f"{candidate_id}.wav"
        if not capture_path.is_file():
            missing.append(candidate_id)
            continue
        capture = audio.read_audio(capture_path, sample_rate)
        if len(capture) < sample_rate // 4 or float(np.max(np.abs(capture))) < 1e-6:
            raise ValueError(f"Capture {capture_path} is silent or shorter than 0.25 seconds.")
        aligned_reference, aligned_capture, align_lag = audio.align_audio(
            target,
            capture,
            sample_rate,
            max_shift_seconds=max_shift_seconds,
        )
        # In align_audio's implementation, positive lag crops the first
        # argument, so the aligned reference begins at this target offset.
        reference_start = max(int(align_lag), 0)
        available.append(
            {
                "candidate": candidate,
                "id": candidate_id,
                "capture_delay": -int(align_lag),
                "reference_start": reference_start,
                "reference_end": reference_start + len(aligned_reference),
                "aligned_capture": aligned_capture,
            }
        )

    if not available:
        raise ValueError(f"No matching capture WAV files found in {capture_root}")

    common_start = max(item["reference_start"] for item in available)
    common_end = min(item["reference_end"] for item in available)
    if common_end - common_start < sample_rate // 4:
        raise ValueError("Available captures share less than 0.25 seconds of aligned reference audio.")

    common_reference = target[common_start:common_end]
    loss = ToneLoss(common_reference, sample_rate)
    ranked: list[dict[str, Any]] = []
    for item in available:
        offset = common_start - item["reference_start"]
        common_capture = item["aligned_capture"][offset : offset + len(common_reference)]
        # Keep caller-provided candidate metadata intact, while exposing the
        # canonical id and patch at the top level for convenient serialization.
        info = _json_safe(dict(item["candidate"]))
        ranked.append(
            {
                **info,
                "id": item["id"],
                "patch": info.get("patch", []),
                "score": loss.score(common_capture),
                "lag_samples": item["capture_delay"],
                "capture_file": f"{item['id']}.wav",
            }
        )

    ranked.sort(key=lambda result: (result["score"], result["id"]))
    return {
        "candidates": ranked,
        "missing_captures": missing,
        "reference_overlap": {
            "start_sample": common_start,
            "end_sample": common_end,
            "samples": common_end - common_start,
            "sample_rate": int(sample_rate),
        },
        "lag_convention": "positive means the capture starts later than the target",
        "gain_normalized": False,
    }
