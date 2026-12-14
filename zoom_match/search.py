"""Fit discrete pedal settings against a paired recording."""

from __future__ import annotations

from dataclasses import dataclass
from itertools import product
from typing import Callable

import numpy as np

from .loss import ToneLoss
from .models import CAB_FOR_AMP, MODEL, render


ORDERS = {
    "eq-before-amp": ("compressor", "distortion", "eq", "amp"),
    "eq-before-drive": ("compressor", "eq", "distortion", "amp"),
    "eq-after-amp": ("compressor", "distortion", "amp", "eq"),
}
CATEGORIES = ORDERS["eq-before-amp"]


def parameter_values(spec: dict) -> tuple:
    if "values" in spec:
        return tuple(spec["values"])
    low, high = spec["range"]
    return tuple(range(low, high + 1, spec.get("step", 1)))


@dataclass
class Domain:
    topology: tuple[tuple[str, str], ...]
    indices: tuple[int, ...]
    controls: tuple[tuple, ...]
    defaults: tuple[int, ...]

    @classmethod
    def from_topology(cls, topology: tuple[tuple[str, str], ...]) -> Domain:
        indices, controls, defaults = [], [], []
        for slot, (category, name) in enumerate(topology):
            for spec in MODEL[category][name]["parameters"].values():
                values = parameter_values(spec)
                indices.append(slot)
                controls.append(values)
                defaults.append(values.index(spec["default"]))
        return cls(topology, tuple(indices), tuple(controls), tuple(defaults))

    def patch(self, knobs: tuple[int, ...]) -> list[dict]:
        settings = iter(values[index] for values, index in zip(self.controls, knobs))
        return [
            {
                "category": category,
                "model": name,
                "params": {
                    parameter: next(settings)
                    for parameter in MODEL[category][name]["parameters"]
                },
            }
            for category, name in self.topology
        ]

    def encode(self, patch: list[dict]) -> tuple[int, ...]:
        settings = (
            (name, step.get("params", {}).get(name, spec["default"]))
            for step in patch
            for name, spec in MODEL[step["category"]][step["model"]]["parameters"].items()
        )
        knobs = []
        for options, (name, value) in zip(self.controls, settings):
            if name == "MID-F" and value not in options:
                # Older reports used a guessed grid. Start refinement at the
                # closest frequency that can actually be set on the pedal.
                value = min(options, key=lambda position: abs(position - value))
            knobs.append(options.index(value))
        return tuple(knobs)


def _domains(filters: dict[str, list[str]], orders: list[str], cabinet: bool) -> list[Domain]:
    choices = [filters.get(category) or [None, *MODEL[category]] for category in CATEGORIES]
    topologies = {}
    for selected in product(*choices):
        models = dict(zip(CATEGORIES, selected))
        for order in orders:
            topology = tuple((category, models[category]) for category in ORDERS[order] if models[category])
            amp = models["amp"]
            if cabinet and amp in CAB_FOR_AMP:
                topology += (("cab", CAB_FOR_AMP[amp]),)
            topologies[topology] = None
    return [Domain.from_topology(topology) for topology in topologies]


def _rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(np.square(x, dtype=np.float64))))


def _scoring_windows(
    dry: np.ndarray, target: np.ndarray, rate: int, max_seconds: float
) -> tuple[list[tuple[int, int]], tuple[int, int] | None]:
    window_seconds = min(1.5, max_seconds)
    parts = max(1, int(np.ceil(len(dry) / (window_seconds * rate))))
    edges = np.linspace(0, len(dry), parts + 1, dtype=int)
    blocks = [(int(start), int(end)) for start, end in zip(edges, edges[1:]) if end > start]
    levels = np.array([min(_rms(dry[a:b]), _rms(target[a:b])) for a, b in blocks])
    active = np.flatnonzero(levels >= max(1e-6, levels.max() * 0.1)).tolist()
    if not active:
        raise ValueError("The DI and target have no jointly active section after alignment.")
    validation = blocks[active.pop()] if len(active) >= 3 else None
    count = min(len(active), max(1, int(max_seconds / window_seconds)))
    groups = np.array_split(active, count)
    return [blocks[max(group, key=levels.__getitem__)] for group in groups], validation


def _render_score(dry: np.ndarray, rate: int, patch: list[dict], windows: list) -> float:
    values = []
    for start, end, loss in windows:
        warmup = max(0, start - int(rate * 0.35))
        audio = render(dry[warmup:end], rate, patch)
        values.append(loss.score(audio[start - warmup:]))
    return float(np.mean(values))


def _propose(
    domain: Domain, center: tuple[int, ...], rng: np.random.Generator, scale: float,
    coordinate: bool = False,
) -> tuple[int, ...]:
    knobs = list(center)
    movable = [i for i, values in enumerate(domain.controls) if len(values) > 1]
    if not movable:
        return center
    count = 1 if coordinate else int(rng.integers(1, min(len(movable), 5) + 1))
    for i in rng.choice(movable, size=count, replace=False):
        width = len(domain.controls[i]) - 1
        radius = max(1, round(width * scale))
        low, high = max(0, center[i] - radius), min(width, center[i] + radius)
        index = int(rng.integers(low, high))
        knobs[i] = index + (index >= center[i])
    return tuple(knobs)


def fit(
    dry: np.ndarray,
    target: np.ndarray,
    rate: int,
    *,
    filters: dict[str, list[str]],
    orders: list[str],
    cabinet: bool,
    budget: int,
    seed: int,
    top: int,
    train_seconds: float,
    synthetic_input: bool = False,
    progress: Callable[[str], None] | None = None,
) -> dict:
    """Screen discrete effect combinations, then tune the most promising settings."""
    if len(dry) != len(target) or len(dry) < rate // 4:
        raise ValueError("Provide at least 0.25 seconds of overlapping DI and target audio.")
    if min(_rms(dry), _rms(target)) < 1e-6:
        raise ValueError("The aligned DI or target is effectively silent.")

    training, validation = _scoring_windows(dry, target, rate, train_seconds)
    def score_windows(intervals: list[tuple[int, int]]) -> list:
        return [(a, b, ToneLoss(target[a:b], rate, synthetic_input=synthetic_input)) for a, b in intervals]

    windows = score_windows(training)
    holdout = score_windows([validation]) if validation else []
    domains = _domains(filters, orders, cabinet)
    if budget < len(domains):
        raise ValueError(f"{len(domains)} chains are in scope. Increase --budget or narrow the effect choices.")
    rng = np.random.default_rng(seed)
    scores: list[dict[tuple[int, ...], float]] = [{} for _ in domains]
    evaluated = 0

    def evaluate(domain_index: int, knobs: tuple[int, ...]) -> bool:
        nonlocal evaluated
        seen = scores[domain_index]
        if knobs in seen or evaluated >= budget:
            return False
        patch = domains[domain_index].patch(knobs)
        seen[knobs] = _render_score(dry, rate, patch, windows)
        evaluated += 1
        return True

    def best(i: int) -> tuple[int, ...]:
        return min(scores[i], key=scores[i].__getitem__)

    def ranked(indices) -> list[int]:
        return sorted(indices, key=lambda i: min(scores[i].values()))

    if progress:
        progress(f"Scoring {len(domains)} effect chains on {len(windows)} sections of the DI.")
    for i, domain in enumerate(domains):
        evaluate(i, domain.defaults)

    # Every chain gets its default setting first. Screen nearby settings before
    # pruning so amp and drive models can compete beyond their starting values.
    screening_budget = min(budget, max(len(domains) * 2, budget // 3))
    for _ in range(16):
        previous = evaluated
        for i in rng.permutation(len(domains)):
            if evaluated >= screening_budget:
                break
            domain = domains[i]
            proposal = _propose(domain, domain.defaults, rng, 0.45)
            evaluate(i, proposal)
        if evaluated == previous or evaluated >= screening_budget:
            break

    beam_size = min(len(domains), max(top, 12))
    beam = [i for i in ranked(range(len(domains))) if domains[i].controls][:beam_size]
    if progress:
        progress(f"Refining up to {len(beam)} chains after {evaluated} initial evaluations.")
    tuning_start = evaluated
    for _ in range(budget):
        if evaluated >= budget or not beam:
            break
        previous = evaluated
        for i in beam:
            domain = domains[i]
            fraction = (evaluated - tuning_start) / max(1, budget - tuning_start)
            scale = max(0.01, 0.3 * (1 - fraction) ** 2)
            center = best(i)
            for attempt in range(12):
                if attempt >= 5:
                    center = tuple(int(rng.integers(len(v))) for v in domain.controls)
                knobs = _propose(domain, center, rng, scale, coordinate=fraction > 0.7)
                if evaluate(i, knobs) or evaluated >= budget:
                    break
            if evaluated >= budget:
                break
        if evaluated == previous:
            break
        if evaluated - tuning_start >= (budget - tuning_start) * 0.5:
            beam = ranked(beam)[:min(beam_size, max(top, 4))]

    candidates = []
    for i in ranked(range(len(domains)))[:top]:
        knobs = best(i)
        patch = domains[i].patch(knobs)
        candidates.append({
            "id": f"{len(candidates) + 1:02d}",
            "patch": patch,
            "score": scores[i][knobs],
            "validation_score": _render_score(dry, rate, patch, holdout) if holdout else None,
        })
    return {
        "backend": "offline-surrogate",
        "sample_rate": rate,
        "evaluations": evaluated,
        "chains_screened": len(domains),
        "training_windows_samples": training,
        "validation_window_samples": validation,
        "clean_score": _render_score(dry, rate, [], windows),
        "clean_validation_score": _render_score(dry, rate, [], holdout) if holdout else None,
        "candidates": candidates,
    }


def neighbors(patch: list[dict], count: int, seed: int) -> list[list[dict]]:
    """Suggest legal settings near a measured winner, preserving effect models."""
    domain = Domain.from_topology(tuple((step["category"], step["model"]) for step in patch))
    center = domain.encode(patch)
    rng = np.random.default_rng(seed)
    variants = [center]
    seen = {center}
    for attempt in range(count * 30):
        if len(variants) >= count:
            break
        knobs = _propose(domain, center, rng, 0.10 if attempt < count * 5 else 0.25, coordinate=True)
        if knobs not in seen:
            seen.add(knobs)
            variants.append(knobs)
    return [domain.patch(knobs) for knobs in variants]
