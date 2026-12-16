"""Command line entry points and portable patch reports."""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory

from .audio import align_audio, read_audio, write_audio
from .firmware import DEVICE_RATE, FIRMWARE_NAME, FirmwareRenderer, canonical_patch, encode_patch
from .firmware_fit import compare_firmware
from .hardware import rank_captures
from .models import MODEL
from .search import neighbors


def _positive(value: str) -> int:
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("must be >= 1")
    return number


def _nonnegative(value: str) -> float:
    number = float(value)
    if not math.isfinite(number) or number < 0:
        raise argparse.ArgumentTypeError("must be finite and >= 0")
    return number


def _rate(value: str) -> int:
    rate = int(value)
    if not 22050 <= rate <= 48000:
        raise argparse.ArgumentTypeError("must be between 22050 and 48000 Hz")
    return rate


def _output_dir(path: Path) -> Path:
    if path.exists() and (not path.is_dir() or any(path.iterdir())):
        raise ValueError(f"Output directory {path} must be empty or new.")
    path.mkdir(parents=True, exist_ok=True)
    return path


def _write_json(path: Path, data) -> None:
    path.write_text(json.dumps(data, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def _settings(candidates: list[dict], backend: str | None = None) -> str:
    model = "Zoom B1 FOUR" if backend == "firmware-emulator" else "Zoom B1 FOUR / B1X FOUR"
    lines = [model + " settings", "Use the slots in the order shown. Bypass any unused slots."]
    if backend == "firmware-emulator":
        lines.append("Scores from emulated B1 FOUR effect code and the selected DI.")
    for item in candidates:
        title = f"Candidate {item['id']}"
        if item.get("score") is not None:
            title += f"  (score {item['score']:.4f})"
        lines.extend(("", title))
        for i, step in enumerate(item["patch"], 1):
            values = ", ".join(f"{key}={value}" for key, value in step["params"].items())
            lines.append(f"  {i}. {step['model']}  {values}")
        if not item["patch"]:
            lines.append("  Bypass all effects.")
    return "\n".join(lines) + "\n"


def _write_report(path: Path, report: dict) -> None:
    report = {"format_version": 1, **report}
    candidates = report["candidates"]
    _write_json(path / "report.json", report)
    _write_json(path / "patch.json", candidates[0]["patch"])
    (path / "settings.txt").write_text(_settings(candidates, report.get("backend")), encoding="utf-8")


def _get_candidates(report) -> list[dict]:
    candidates = report.get("candidates") if isinstance(report, dict) else None
    if not isinstance(candidates, list) or not candidates:
        raise ValueError("Expected a report.json with at least one candidate.")
    ids = set()
    for item in candidates:
        if not isinstance(item, dict):
            raise ValueError("Each candidate must be an object.")
        identifier = item.get("id")
        if not isinstance(identifier, str) or not re.fullmatch(r"[a-zA-Z0-9_-]+", identifier):
            raise ValueError("Candidate IDs may contain only letters, digits, underscores and dashes.")
        if identifier in ids or not isinstance(item.get("patch"), list):
            raise ValueError("Each candidate needs a unique ID and a patch list.")
        ids.add(identifier)
    return candidates


def _load_patch(path: Path, identifier: str | None) -> tuple[list[dict], str]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(data, list) and identifier is None:
        return data, "01"
    candidates = _get_candidates(data)
    for candidate in candidates:
        if identifier is None or candidate["id"] == identifier:
            return candidate["patch"], candidate["id"]
    raise ValueError(f"Candidate {identifier} is absent from {path}.")


def _fit(args: argparse.Namespace) -> None:
    raise ValueError(
        "Automatic fit/infer is unavailable until a bounded Ziddle-only search is implemented. "
        "No surrogate audio is generated or scored. Use `zoom-match firmware-rank` with a "
        "candidate report, or rank recordings made on the physical pedal. Install Ziddle with "
        "`python3 scripts/setup-ziddle.py` for firmware rendering."
    )


def _render(args: argparse.Namespace) -> None:
    _emulate(args)


def _firmware_renderer(args: argparse.Namespace) -> FirmwareRenderer:
    try:
        return FirmwareRenderer(args.ziddle, args.firmware, args.effects)
    except FileNotFoundError as exc:
        raise ValueError(f"{exc}. Run python3 scripts/setup-ziddle.py or supply the local files.") from exc


def _emulate(args: argparse.Namespace) -> None:
    engine = _firmware_renderer(args)
    patch, _ = _load_patch(args.patch, args.candidate)
    patch, adjustments = canonical_patch(patch)
    for adjustment in adjustments:
        print(adjustment, file=sys.stderr)
    dry = read_audio(args.di, DEVICE_RATE)
    if not len(dry) or args.out.exists():
        raise ValueError("Provide a nonempty DI and a new output WAV filename.")
    if not patch:
        write_audio(args.out, dry, DEVICE_RATE)
        print(args.out)
        return
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="zoom-firmware-") as directory:
        work = Path(directory)
        input_file, patch_file = work / "di.wav", work / "patch.ptcf"
        write_audio(input_file, dry, DEVICE_RATE)
        patch_file.write_bytes(encode_patch(patch, for_renderer=True))
        engine.render_file(patch_file, input_file, args.out)
    print(args.out)


def _firmware_rank(args: argparse.Namespace) -> None:
    engine = _firmware_renderer(args)
    source = json.loads(args.candidates.read_text(encoding="utf-8"))
    candidates = _get_candidates(source)
    if args.candidate:
        selection = set(args.candidate)
        if selection - {item["id"] for item in candidates}:
            raise ValueError("A requested candidate ID is absent from the source report.")
        candidates = [item for item in candidates if item["id"] in selection]
    directory = args.candidates.parent
    dry = read_audio(args.di or directory / "dry.wav", DEVICE_RATE)
    reference = read_audio(args.target or directory / "reference.wav", DEVICE_RATE)
    out = _output_dir(args.out)
    report = compare_firmware(
        engine, candidates, dry, reference, out,
        input_mode=args.input_mode or source.get("input_mode") or "assumed-di",
        jobs=args.jobs, refine_count=args.refine, level_match=not args.keep_level,
        progress=lambda message: print(message, file=sys.stderr, flush=True),
    )
    if "source_excerpt_seconds" in source:
        report["source_excerpt_seconds"] = source["source_excerpt_seconds"]
    _write_report(out, report)
    winner = report["candidates"][0]
    print(f"Best firmware candidate {winner['id']} (score {winner['score']:.4f}). Settings and audio in {out}.")


def _rank(args: argparse.Namespace) -> None:
    source = json.loads(args.candidates.read_text(encoding="utf-8"))
    candidates = _get_candidates(source)
    rate = args.rate or _rate(str(source.get("sample_rate", 24000)))
    # Keep measured and surrogate scores explicitly named in the output report.
    for item in candidates:
        if source.get("backend") == "offline-surrogate":
            item["surrogate_score"] = item.pop("score", None)
            item["surrogate_validation_score"] = item.pop("validation_score", None)
    report = rank_captures(args.target, args.captures, candidates, rate, args.max_shift)
    report.update(backend="measured-pedal", sample_rate=rate)
    out = _output_dir(args.out)
    _write_report(out, report)
    winner = report["candidates"][0]
    print(f"Best measured candidate {winner['id']} (score {winner['score']:.4f}). Settings in {out}.")
    if report["missing_captures"]:
        print("Missing WAVs for: " + ", ".join(report["missing_captures"]), file=sys.stderr)


def _refine(args: argparse.Namespace) -> None:
    patch, base_id = _load_patch(args.patch, args.candidate)
    proposals = neighbors(patch, args.count, args.seed)
    candidates = [
        {"id": f"{i:02d}", "patch": proposal}
        for i, proposal in enumerate(proposals, 1)
    ]
    out = _output_dir(args.out)
    _write_report(out, {
        "backend": "pedal-refinement-proposals",
        "sample_rate": args.rate,
        "base_candidate": base_id,
        "seed": args.seed,
        "candidates": candidates,
    })
    print(f"Wrote {len(candidates)} patch settings in {out}. Candidate 01 is the starting patch.")


def _models(args: argparse.Namespace) -> None:
    if args.json:
        print(json.dumps(MODEL, indent=2))
    else:
        for category, models in MODEL.items():
            print(f"{category}: {', '.join(models)}")


def _fit_options(parser: argparse.ArgumentParser, default_out: str) -> None:
    parser.add_argument("--out", type=Path, default=Path(default_out), help="new or empty output directory")


def _firmware_options(parser: argparse.ArgumentParser) -> None:
    local = Path(".local-ziddle")
    parser.add_argument("--ziddle", type=Path, default=local / "ziddle", help="Ziddle executable")
    parser.add_argument("--firmware", type=Path, default=local / FIRMWARE_NAME, help="Zoom B1 FOUR 2.00 updater archive")
    parser.add_argument("--effects", type=Path, default=local / "stock-b1-four", help="folder holding official B1 FOUR ZD2 files")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="zoom-match", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    paired = commands.add_parser("fit", help="reserved; currently disabled to prevent surrogate rendering")
    paired.add_argument("di", type=Path)
    paired.add_argument("target", type=Path)
    paired.add_argument("--max-shift", type=_nonnegative, default=0.5, help="maximum alignment lag in seconds")
    paired.add_argument("--shift-samples", type=int, help="force lag at --rate; positive means the DI is delayed")
    _fit_options(paired, "match")
    paired.set_defaults(handler=_fit)

    infer = commands.add_parser("infer", help="reserved; currently disabled to prevent surrogate rendering")
    infer.add_argument("target", type=Path)
    _fit_options(infer, "inferred")
    infer.set_defaults(handler=_fit)

    preview = commands.add_parser("render", help="render a saved patch on a DI with Ziddle (alias for emulate)")
    preview.add_argument("di", type=Path)
    preview.add_argument("--patch", type=Path, required=True, help="patch.json or report.json")
    preview.add_argument("--candidate", help="candidate ID when providing a report")
    preview.add_argument("--out", type=Path, required=True)
    _firmware_options(preview)
    preview.set_defaults(handler=_render)

    emulate = commands.add_parser("emulate", help="render a patch with stock Zoom DSP code via Ziddle")
    emulate.add_argument("di", type=Path)
    emulate.add_argument("--patch", type=Path, required=True, help="patch.json or report.json")
    emulate.add_argument("--candidate", help="candidate ID when providing a report")
    emulate.add_argument("--out", type=Path, required=True, help="new WAV file")
    _firmware_options(emulate)
    emulate.set_defaults(handler=_emulate)

    firmware_rank = commands.add_parser("firmware-rank", help="rank candidates by emulating Zoom DSP")
    firmware_rank.add_argument("candidates", type=Path, help="report.json with candidate patches")
    firmware_rank.add_argument("--candidate", action="append", help="candidate ID to render; repeat to select several")
    firmware_rank.add_argument("--di", type=Path, help="aligned dry WAV; defaults to dry.wav beside the report")
    firmware_rank.add_argument("--target", type=Path, help="aligned reference WAV; defaults to reference.wav beside the report")
    firmware_rank.add_argument("--input-mode", help="input provenance, such as paired-di or sampled-di")
    firmware_rank.add_argument("--jobs", type=_positive, default=2, help="parallel emulator processes")
    firmware_rank.add_argument("--refine", type=int, default=0, help="number of additional nearby settings to emulate")
    firmware_rank.add_argument("--keep-level", action="store_true", help="compare at the raw output level")
    firmware_rank.add_argument("--out", type=Path, required=True, help="new or empty results folder")
    _firmware_options(firmware_rank)
    firmware_rank.set_defaults(handler=_firmware_rank)

    rank = commands.add_parser("rank", help="rank analog reamp recordings on the real pedal")
    rank.add_argument("target", type=Path)
    rank.add_argument("--candidates", type=Path, required=True, help="report.json for the patches being compared")
    rank.add_argument("--captures", type=Path, required=True, help="directory with <candidate-id>.wav files")
    rank.add_argument("--rate", type=_rate)
    rank.add_argument("--max-shift", type=_nonnegative, default=0.5)
    rank.add_argument("--out", type=Path, default=Path("ranked"))
    rank.set_defaults(handler=_rank)

    refine = commands.add_parser("refine", help="propose small changes to a saved patch for another measured round")
    refine.add_argument("--patch", type=Path, required=True, help="patch.json or report.json")
    refine.add_argument("--candidate", help="candidate ID when providing a report")
    refine.add_argument("--count", type=_positive, default=8, help="number of settings including the base patch")
    refine.add_argument("--seed", type=_positive, default=1)
    refine.add_argument("--rate", type=_rate, default=24000)
    refine.add_argument("--out", type=Path, required=True)
    refine.set_defaults(handler=_refine)

    models = commands.add_parser("models", help="list the supported pedal models")
    models.add_argument("--json", action="store_true", help="include parameter metadata")
    models.set_defaults(handler=_models)

    args = parser.parse_args(argv)
    if args.command == "firmware-rank" and args.refine < 0:
        parser.error("--refine must be nonnegative")
    try:
        args.handler(args)
    except (OSError, ValueError, KeyError, TypeError, argparse.ArgumentTypeError) as exc:
        print(f"zoom-match: {exc}", file=sys.stderr)
        return 2
    return 0
