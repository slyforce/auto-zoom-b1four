"""Supported B1 FOUR effect catalog and control metadata.

MID-F's official range is printed as 32–6.3k. The search uses the 32 dial
positions from the B1 FOUR series 2.00 amp models. Integer slider values
remain a coarse search choice for some other controls.
"""

from __future__ import annotations

from typing import Any

OFFICIAL_EFFECT_LIST = "https://zoomcorp.com/documents/1330/E_B1FOUR_FX-list.pdf"


def _p(lo: float, hi: float, default: float | str, *, values=None):
    d = {"range": (lo, hi), "default": default, "default_inferred": True}
    if values is not None:
        d["values"] = tuple(values)
    return d


_MID_F_VALUES = (32, 40, 50, 63, 70, 80, 100, 120, 140, 150, 160, 180,
                 200, 220, 250, 300, 350, 400, 450, 500, 630, 800, 1000,
                 1200, 1600, 2000, 2500, 3000, 3600, 4000, 4500, 6300)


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


__all__ = ["MODEL", "CAB_FOR_AMP", "OFFICIAL_EFFECT_LIST"]
