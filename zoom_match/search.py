"""Generate legal patch variations from catalog controls."""

from __future__ import annotations

from dataclasses import dataclass
from itertools import product

import numpy as np

from .models import CAB_FOR_AMP, MODEL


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
    controls: tuple[tuple, ...]
    defaults: tuple[int, ...]

    @classmethod
    def from_topology(cls, topology: tuple[tuple[str, str], ...]) -> Domain:
        controls, defaults = [], []
        for category, name in topology:
            for spec in MODEL[category][name]["parameters"].values():
                values = parameter_values(spec)
                controls.append(values)
                defaults.append(values.index(spec["default"]))
        return cls(topology, tuple(controls), tuple(defaults))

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


def neighbors(patch: list[dict], count: int, seed: int) -> list[list[dict]]:
    """Suggest legal settings near a saved patch without rendering or scoring audio."""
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
