"""Bounded patch fitting scored only from exact B1 FOUR emulator renders.

Each candidate costs a complete Ziddle render, so keep the budget small.
"""
from __future__ import annotations

from pathlib import Path
from typing import Callable
from concurrent.futures import ThreadPoolExecutor, as_completed
from threading import Lock
import numpy as np

from .audio import align_audio, read_audio, write_audio
from .firmware import DEVICE_RATE, FirmwareRenderer, canonical_patch, encode_patch
from .loss import ToneLoss
from .models import CAB_FOR_AMP, MODEL
from .search import neighbors


def fit_firmware(engine: FirmwareRenderer, dry: np.ndarray, target: np.ndarray,
                 base_patch: list[dict], out: Path, *, budget: int = 8,
                 workers: int = 4,
                 shift_samples: int | None = None,
                 progress: Callable[[str, int, int, str], None] | None = None) -> dict:
    """Align two excerpts and render/score a bounded set of legal patch proposals.

    ``base_patch`` is the selected chain and models; proposals only change
    controls. Input arrays must already be mono at ``DEVICE_RATE``. Every
    score and WAV comes from FirmwareRenderer output.
    """
    if not 1 <= budget <= 12:
        raise ValueError("candidate budget must be between 1 and 12")
    if isinstance(workers, bool) or not isinstance(workers, int) or not 1 <= workers <= 4:
        raise ValueError("render workers must be an integer from 1 to 4")
    if not isinstance(base_patch, list) or len(base_patch) > 5:
        raise ValueError("patch must contain at most five effects")
    for step in base_patch:
        category, model = step.get("category"), step.get("model")
        if category not in MODEL or model not in MODEL[category]:
            raise ValueError(f"unsupported effect {category!r}/{model!r}")
        allowed = MODEL[category][model]["parameters"]
        if set(step.get("params", {})) - set(allowed):
            raise ValueError(f"unknown controls for {model}")
    categories = [step["category"] for step in base_patch]
    if categories.count("amp") > 1 or categories.count("cab") > 1:
        raise ValueError("a patch may contain at most one amp and one cabinet")
    if "cab" in categories:
        cab_index = categories.index("cab")
        amp_indices = [i for i, category in enumerate(categories) if category == "amp"]
        if not amp_indices or amp_indices[0] >= cab_index:
            raise ValueError("a cabinet must follow its compatible amp")
        amp_model = base_patch[amp_indices[0]]["model"]
        if CAB_FOR_AMP.get(amp_model) != base_patch[cab_index]["model"]:
            raise ValueError("cabinet is not compatible with the selected amp")
    dry, target, lag = align_audio(dry, target, DEVICE_RATE, shift_samples=shift_samples)
    if len(dry) < DEVICE_RATE // 2 or len(dry) != len(target):
        raise ValueError("aligned DI and target excerpts must be at least 0.5 seconds")
    out = Path(out); out.mkdir(parents=True, exist_ok=True)
    write_audio(out / "dry.wav", dry, DEVICE_RATE)
    write_audio(out / "reference.wav", target, DEVICE_RATE)
    target_loss = ToneLoss(target, DEVICE_RATE)
    input_path = out / "dry.wav"
    proposals = [base_patch]
    if budget > 1 and base_patch:
        proposals.extend(neighbors(base_patch, budget, seed=1)[1:budget])
    proposals = proposals[:budget]
    progress_lock = Lock()
    completed = 0

    def render_candidate(i: int, proposal: list[dict]) -> tuple[int, dict]:
        nonlocal completed
        ident = f"fit-{i:02d}"
        if progress is not None:
            with progress_lock:
                progress("candidate-start", completed, len(proposals), ident)
        patch, adjustments = canonical_patch(proposal)
        if not patch:
            raise ValueError("firmware fitting requires at least one effect")
        compact, wav = out / f".{ident}.ptcf", out / f"firmware-{ident}.wav"
        compact.write_bytes(encode_patch(patch, for_renderer=True))
        try:
            summary = engine.render_file(compact, input_path, wav)
        finally:
            compact.unlink(missing_ok=True)
        audio = read_audio(wav, DEVICE_RATE)
        if len(audio) != len(dry) or not np.isfinite(audio).all():
            raise ValueError(f"{ident}: renderer returned invalid duration or samples")
        patch_file = f"patch-{ident}.zptc"
        (out / patch_file).write_bytes(encode_patch(patch))
        result = {"id": ident, "patch": patch, "score": target_loss.score(audio),
                  "candidate_kind": "base" if i == 0 else "control-neighbor",
                  "firmware_file": wav.name, "patch_file": patch_file,
                  "adjustments": adjustments,
                  "firmware_render": {k: v for k, v in summary.items() if k != "output"}}
        with progress_lock:
            completed += 1
            if progress is not None:
                progress("candidate-complete", completed, len(proposals), ident)
        return i, result

    # Each Ziddle invocation gets its own patch and output paths. Share only the
    # immutable input WAV, renderer configuration, and target feature cache.
    indexed_results = []
    with ThreadPoolExecutor(max_workers=min(workers, len(proposals)),
                            thread_name_prefix="ziddle-render") as pool:
        futures = [pool.submit(render_candidate, i, proposal)
                   for i, proposal in enumerate(proposals)]
        for future in as_completed(futures):
            indexed_results.append(future.result())
    indexed_results.sort(key=lambda item: item[0])
    results = [item[1] for item in indexed_results]
    results.sort(key=lambda c: c["score"])
    return {"backend": "firmware-emulator", "sample_rate": DEVICE_RATE,
            "alignment_lag_samples": lag,
            "score_method": "ToneLoss on exact Ziddle render output",
            "runtime_note": "Each candidate requires a full firmware emulator render; use a small budget.",
            "evaluations": len(results), "firmware": engine.provenance(),
            "candidates": results}
