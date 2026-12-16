"""Render stock B1 FOUR 2.00 effects using the offline Ziddle interpreter."""

from __future__ import annotations

from hashlib import sha256
import json
import math
import os
from pathlib import Path
import struct
import subprocess
import soundfile as sf

from .models import MODEL


DEVICE_RATE = 44100
FIRMWARE_NAME = "B1_FOUR_v2.00_Win_E.zip"
EFFECT_IDS = {
    "160 Comp": 0x01800030,
    "DYN Comp": 0x01800060,
    "Dark OD": 0x03800090,
    "BassTsDRV": 0x03800080,
    "Squeak": 0x03000130,
    "BassGEQ": 0x02800051,
    "AMPG SVT": 0x04800011,
    "BMAN100": 0x04800021,
    "SVT8x10": 0x05800010,
    "FD-B4x12": 0x05800020,
}
PARAMETER_OFFSETS = (30, 42, 54, 66, 78, 90, 98, 106)


def canonical_patch(patch: list[dict]) -> tuple[list[dict], list[str]]:
    """Translate legacy MID-F values to their closest physical dial setting."""
    canonical, changes = [], []
    for step in patch:
        params = dict(step.get("params", {}))
        value = params.get("MID-F")
        if step["category"] == "amp" and isinstance(value, (int, float)):
            spec = MODEL["amp"][step["model"]]["parameters"]["MID-F"]
            low, high = spec["range"]
            if low <= value <= high and value not in spec["values"]:
                nearest = min(spec["values"], key=lambda position: abs(position - value))
                params["MID-F"] = nearest
                changes.append(f"{step['model']} MID-F {value} → {nearest} Hz")
        canonical.append({**step, "params": params})
    return canonical, changes


def _effect_values(step: dict) -> list[int]:
    model = step["model"]
    specs = MODEL[step["category"]][model]["parameters"]
    values = []
    for name, spec in specs.items():
        value = step.get("params", {}).get(name, spec["default"])
        if name == "Ratio" and value in spec["values"]:
            values.append((int(value) - 1) * 10)
            continue
        if name != "Gain" and "values" in spec:
            if value not in spec["values"]:
                raise ValueError(f"{model} {name} has no dial position for {value}.")
            values.append(spec["values"].index(value))
            continue
        low, high = spec["range"]
        if not isinstance(value, (int, float)) or not low <= value <= high:
            raise ValueError(f"{model} {name} is outside its supported range.")
        scale = 2 if (
            model == "BassGEQ" and name != "VOL"
            or model == "AMPG SVT" and name in ("Bass", "MID", "Treble")
        ) else 1
        raw = (value - low) * scale
        if raw != int(raw):
            raise ValueError(f"{model} {name} is between dial positions.")
        values.append(int(raw))
    return values


def encode_patch(patch: list[dict], name: str = "BassMatch", *, for_renderer: bool = False) -> bytes:
    """Encode a B1 FOUR patch or its compact form for Ziddle."""
    if len(patch) > 5:
        raise ValueError("The B1 FOUR supports up to five effects.")
    if not name.strip() or len(name) > 10 or not name.isascii() or not name.isprintable():
        raise ValueError("The patch name must have 1–10 basic characters.")

    ids, records = [], []
    for step in patch:
        effect_id = EFFECT_IDS[step["model"]]
        values = _effect_values(step)
        if not for_renderer and step["category"] == "amp":
            values.append(2)  # Extra storage field observed in stock 2.00 patches.
        flags = effect_id << 1 | int(not step.get("bypass"))
        for raw, offset in zip(values, PARAMETER_OFFSETS):
            flags |= raw << offset
        ids.append(effect_id)
        records.append(flags.to_bytes(24, "little"))
        # Ziddle takes logical DSP slots and the public controls. The hardware
        # record also stores the extra display page of each wide effect.
        if not for_renderer and len(values) > 4:
            ids.append(1)  # Continuation record used by wide effects.
            records.append((3).to_bytes(24, "little"))
    for _ in range(5 - len(patch)):
        ids.append(0)
        records.append((1).to_bytes(24, "little"))

    count = len(ids)
    data = b"".join(records)
    return b"".join((
        struct.pack("<4sIIII6x10s", b"PTCF", 80 + count * 28, 1, count, 0x40,
                    name.ljust(10).encode("ascii")),
        struct.pack(f"<{count}I", *ids),
        b"TXJ1\0\0\0\0TXE1\0\0\0\0",
        struct.pack("<4sI", b"EDTB", len(data)), data,
        b"PPRM\x0c\0\0\0" + b"\0" * 8 + b"\x32\0\0\0",
    ))


class FirmwareRenderer:
    """Temporary file adapter for Ziddle. The only command it calls is patch render."""

    def __init__(self, executable: Path, firmware: Path, effects: Path | None = None):
        self.executable = executable.resolve(strict=True)
        self.firmware = firmware.resolve(strict=True)
        self.effects = effects.resolve(strict=True) if effects else None
        self.firmware_hash = sha256(self.firmware.read_bytes()).hexdigest()
        self.executable_hash = sha256(self.executable.read_bytes()).hexdigest()
        self.environment = os.environ.copy()
        local_library = self.executable.parent
        if (local_library / "libasound.so.2").exists():
            search_path = [str(local_library), *filter(None, [self.environment.get("LD_LIBRARY_PATH")])]
            self.environment["LD_LIBRARY_PATH"] = os.pathsep.join(search_path)

    def render_file(self, patch_file: Path, input_file: Path, output_file: Path) -> dict:
        command = [
            str(self.executable), "patch", "render", str(patch_file.resolve()),
            str(input_file.resolve()), str(output_file.resolve()), "--firmware", str(self.firmware),
            "--engine", "interpreter", "--json",
        ]
        if self.effects:
            command.extend(("--effects", str(self.effects)))
        input_info = sf.info(input_file)
        timeout = max(600, input_info.duration * 120)
        try:
            result = subprocess.run(
                command, capture_output=True, text=True, timeout=timeout, env=self.environment
            )
        except subprocess.TimeoutExpired as exc:
            raise ValueError(f"Ziddle exceeded the {timeout / 60:.0f}-minute render timeout.") from exc
        try:
            reply = json.loads(result.stdout)
        except json.JSONDecodeError:
            reply = {}
        if result.returncode:
            message = (reply.get("error") or {}).get("message") or result.stderr.strip() or result.stdout.strip()
            raise ValueError(f"Ziddle could not render the patch: {message or result.returncode}")
        summary = (reply.get("payload") or {}).get("summary", {})
        if not output_file.is_file():
            raise ValueError("Ziddle returned without a rendered WAV.")
        if reply.get("ok") is not True or "substitutedMemory" not in summary:
            raise ValueError("Ziddle did not return the expected render evidence.")
        if summary["substitutedMemory"]:
            raise ValueError("Ziddle reported substituted DSP memory in the render.")
        if summary.get("frames") != input_info.frames or summary.get("sampleRate") != DEVICE_RATE:
            raise ValueError("Ziddle returned an unexpected sample rate or duration.")
        peak = summary.get("peak")
        if not isinstance(peak, (int, float)) or not math.isfinite(peak):
            raise ValueError("Ziddle returned a nonfinite peak level.")
        return summary

    def provenance(self) -> dict:
        effect_files = []
        if self.effects:
            paths = self.effects.iterdir() if self.effects.is_dir() else [self.effects]
            effect_files = sorted(file for file in paths if file.is_file() and file.suffix.lower() == ".zd2")
        return {
            "device": "Zoom B1 FOUR",
            "device_sample_rate": DEVICE_RATE,
            "emulator": "Ziddle C674x interpreter",
            "executable_sha256": self.executable_hash,
            "firmware_file": self.firmware.name,
            "firmware_sha256": self.firmware_hash,
            "effect_sha256": {file.name: sha256(file.read_bytes()).hexdigest() for file in effect_files},
        }
