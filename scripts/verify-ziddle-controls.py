"""Check the matcher's dial values against the effect code's display formatters."""

import json
from pathlib import Path
import subprocess

from zoom_match.firmware import EFFECT_IDS, FIRMWARE_NAME, FirmwareRenderer, _effect_values
from zoom_match.models import MODEL
from zoom_match.search import parameter_values


def main() -> None:
    local = Path(".local-ziddle")
    engine = FirmwareRenderer(local / "ziddle", local / FIRMWARE_NAME, local / "stock-b1-four")
    command = [
        str(engine.executable), "effect", "show", *map(str, sorted(engine.effects.glob("*.ZD2"))),
        "--values", "--firmware", str(engine.firmware), "--json",
    ]
    reply = subprocess.run(command, env=engine.environment, text=True, capture_output=True, check=True)
    records = {row["result"]["effect"]["name"]: row["result"] for row in json.loads(reply.stdout)["payload"]}
    checked = 0
    for category, models in MODEL.items():
        for name, metadata in models.items():
            record = records[name]
            if record["effect"]["address"]["id"] != EFFECT_IDS[name]:
                raise ValueError(f"{name} has a different stored effect ID.")
            controls = {knob["name"]: knob["values"] for knob in record["values"]}
            for position, (knob, spec) in enumerate(metadata["parameters"].items()):
                for expected in parameter_values(spec):
                    step = {"category": category, "model": name, "params": {knob: expected}}
                    dial = _effect_values(step)[position]
                    display = controls[knob][dial]
                    actual = display
                    if isinstance(expected, (int, float)):
                        display = display.lower()
                        actual = float(display[:-1]) * 1000 if display.endswith("k") else float(display)
                    if actual != expected:
                        raise ValueError(f"{name} {knob} raw {dial} displays {display!r}, expected {expected!r}.")
                    checked += 1
    print(f"Verified {checked:,} searchable dial positions across {len(records)} stock modules.")


if __name__ == "__main__":
    main()
