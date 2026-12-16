"""Sound-based comparison of candidates rendered by the B1 FOUR emulator."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Callable

import numpy as np

from .audio import read_audio, write_audio
from .firmware import DEVICE_RATE, FirmwareRenderer, canonical_patch, encode_patch
from .loss import ToneLoss
from .search import neighbors


def _rms(samples: np.ndarray) -> float:
    return float(np.sqrt(np.mean(np.square(samples, dtype=np.float64))))


def compare_firmware(
    engine: FirmwareRenderer,
    candidates: list[dict],
    dry: np.ndarray,
    reference: np.ndarray,
    out: Path,
    *,
    input_mode: str,
    jobs: int,
    refine_count: int,
    level_match: bool,
    progress: Callable[[str], None],
) -> dict:
    """Rank the stock effect code's output and optionally try nearby controls."""
    if len(dry) != len(reference) or len(dry) < DEVICE_RATE // 2:
        raise ValueError("Provide at least half a second of aligned DI and reference of the same length.")
    if min(_rms(dry), _rms(reference)) < 1e-6:
        raise ValueError("The DI or reference is silent.")

    holdout = len(dry) * 3 // 4 if len(dry) >= 2 * DEVICE_RATE else len(dry)
    training_loss = ToneLoss(reference[:holdout], DEVICE_RATE)
    validation_loss = ToneLoss(reference[holdout:], DEVICE_RATE) if holdout < len(dry) else None
    target_level = _rms(reference[:holdout])
    write_audio(out / "reference.wav", reference, DEVICE_RATE)
    input_file = out / "dry.wav"
    write_audio(input_file, dry, DEVICE_RATE)

    def evaluate(candidate: dict) -> dict:
        ident = candidate["id"]
        progress(f"Rendering {ident} through B1 FOUR effect code…")
        raw_path = out / f"firmware-{ident}.wav"
        try:
            patch, adjustments = canonical_patch(candidate["patch"])
            if patch:
                compact = out / f".render-{ident}.ptcf"
                compact.write_bytes(encode_patch(patch, for_renderer=True))
                try:
                    summary = engine.render_file(compact, input_file, raw_path)
                finally:
                    compact.unlink(missing_ok=True)
                audio = read_audio(raw_path, DEVICE_RATE)
            else:
                summary = {"bypassed_digital_input": True}
                audio = dry
                write_audio(raw_path, audio, DEVICE_RATE)
            level = _rms(audio[:holdout])
            if level < 1e-6 or len(audio) != len(dry):
                raise ValueError("The rendered audio is silent or has an unexpected duration.")
            ratio = target_level / level
            adjusted = audio * ratio if level_match else audio
            preview_file = f"preview-{ident}.wav"
            write_audio(out / preview_file, adjusted, DEVICE_RATE)
            patch_file = f"patch-{ident}.zptc"
            (out / patch_file).write_bytes(encode_patch(patch))
            progress(f"Finished {ident}.")
            return {
                "id": ident, "patch": patch, "candidate_kind": candidate.get("candidate_kind"),
                "score": training_loss.score(adjusted[:holdout]),
                "validation_score": validation_loss.score(adjusted[holdout:]) if validation_loss else None,
                "reference_level_difference_db": float(-20 * np.log10(ratio)),
                "preview_file": preview_file,
                "firmware_file": raw_path.name,
                "patch_file": patch_file,
                "adjustments": adjustments,
                "firmware_render": {key: value for key, value in summary.items() if key != "output"},
            }
        except (OSError, ValueError, KeyError) as exc:
            raw_path.unlink(missing_ok=True)
            progress(f"Candidate {ident}: {exc}")
            return {"id": ident, "error": str(exc)}

    with ThreadPoolExecutor(max_workers=jobs) as pool:
        results = list(pool.map(evaluate, candidates))
        valid = [item for item in results if "score" in item]
        if valid and refine_count:
            best = min(valid, key=lambda item: item["score"])
            used = {item["id"].lower() for item in candidates}
            trial_ids = (f"refine-{i:02d}" for i in range(1, refine_count + len(used) + 1)
                         if f"refine-{i:02d}" not in used)
            trial_patches = neighbors(best["patch"], refine_count + 1, seed=1)[1:]
            trials = [
                {"id": ident, "patch": patch, "candidate_kind": "variation"}
                for ident, patch in zip(trial_ids, trial_patches)
            ]
            results.extend(pool.map(evaluate, trials))

    ranked = sorted((item for item in results if "score" in item), key=lambda item: item["score"])
    errors = [item for item in results if "error" in item]
    if not ranked:
        raise ValueError("No patch could be ranked. " + " ".join(
            f"{item['id']}: {item['error']}" for item in errors
        ))
    dry_gain = target_level / _rms(dry[:holdout]) if level_match else 1.0
    return {
        "backend": "firmware-emulator",
        "sample_rate": DEVICE_RATE,
        "input_mode": input_mode,
        "firmware": engine.provenance(),
        "score_method": "Multiresolution log-spectrum and RMS envelope difference",
        "level_matched": level_match,
        "training_windows_samples": [[0, holdout]],
        "validation_window_samples": [holdout, len(dry)] if validation_loss else None,
        "clean_score": training_loss.score(dry[:holdout] * dry_gain),
        "clean_validation_score": validation_loss.score(dry[holdout:] * dry_gain) if validation_loss else None,
        "evaluations": len(results),
        "render_errors": errors,
        "candidates": ranked,
    }
