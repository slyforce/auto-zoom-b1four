"""Command line entry points and portable patch reports."""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
import re
import sys

from .audio import align_audio, read_audio, write_audio
from .hardware import rank_captures
from .models import MODEL, render
from .search import CATEGORIES, ORDERS, fit, neighbors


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


def _settings(candidates: list[dict]) -> str:
    lines = ["Zoom B1 FOUR / B1X FOUR settings", "Use the slots in the order shown. Bypass any unused slots."]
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
    (path / "settings.txt").write_text(_settings(candidates), encoding="utf-8")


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
    target = read_audio(args.target, args.rate)
    if args.command == "infer":
        from .generic import generic_di

        dry = generic_di(target, args.rate, args.style)
        lag = 0
        input_mode = f"synthetic-{args.style}"
    else:
        dry = read_audio(args.di, args.rate)
        dry, target, lag = align_audio(dry, target, args.rate, args.max_shift, args.shift_samples)
        if args.shift_samples is None and args.max_shift > 0 and abs(lag) >= (args.max_shift - 0.005) * args.rate:
            print("Alignment is near the search limit. Check the starts or supply --shift-samples.", file=sys.stderr)
        input_mode = "paired-di"

    filters = {
        category: [None if name == "off" else name for name in selected]
        for category in CATEGORIES
        if (selected := getattr(args, category))
    }
    out = _output_dir(args.out)
    report = fit(
        dry,
        target,
        args.rate,
        filters=filters,
        orders=args.order or ["eq-before-amp", "eq-before-drive"],
        cabinet=not args.no_cab,
        budget=args.budget,
        seed=args.seed,
        top=args.top,
        train_seconds=args.train_seconds,
        synthetic_input=args.command == "infer",
        progress=lambda message: print(message, file=sys.stderr, flush=True),
    )
    report.update(
        input_mode=input_mode,
        target_lag_samples=-lag,
        lag_convention="positive means the target is delayed relative to the DI",
        seed=args.seed,
    )
    for candidate in report["candidates"]:
        candidate["preview_file"] = f"preview-{candidate['id']}.wav"
        write_audio(out / candidate["preview_file"], render(dry, args.rate, candidate["patch"]), args.rate)
    write_audio(out / "dry.wav", dry, args.rate)
    write_audio(out / "reference.wav", target, args.rate)
    _write_report(out, report)
    winner = report["candidates"][0]
    print(f"Best offline score {winner['score']:.4f} (dry {report['clean_score']:.4f}). Settings and audio in {out}.")


def _render(args: argparse.Namespace) -> None:
    patch, _ = _load_patch(args.patch, args.candidate)
    dry = read_audio(args.di, args.rate)
    if not len(dry):
        raise ValueError("DI file is empty.")
    if args.out.exists():
        raise ValueError(f"Output file already exists: {args.out}")
    write_audio(args.out, render(dry, args.rate, patch), args.rate)
    print(args.out)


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
    parser.add_argument("--rate", type=_rate, default=24000)
    parser.add_argument("--budget", type=_positive, default=1200, help="maximum number of offline renders to score")
    parser.add_argument("--top", type=_positive, default=5, help="number of distinct chains to save")
    parser.add_argument("--seed", type=_positive, default=1)
    parser.add_argument("--train-seconds", type=_nonnegative, default=4.5, help="maximum training audio per candidate")
    parser.add_argument("--no-cab", action="store_true", help="omit the cabinet block")
    parser.add_argument("--order", action="append", choices=ORDERS, help="try a chain order, repeat to try several")
    for category in CATEGORIES:
        parser.add_argument(
            f"--{category}", action="append", choices=("off", *MODEL[category]),
            help=f"restrict {category} model selection; repeat to allow multiple models",
        )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="zoom-match", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    paired = commands.add_parser("fit", help="fit from a clean DI and processed reference of the same take")
    paired.add_argument("di", type=Path)
    paired.add_argument("target", type=Path)
    paired.add_argument("--max-shift", type=_nonnegative, default=0.5, help="maximum alignment lag in seconds")
    paired.add_argument("--shift-samples", type=int, help="force lag at --rate; positive means the DI is delayed")
    _fit_options(paired, "match")
    paired.set_defaults(handler=_fit)

    infer = commands.add_parser("infer", help="fit from a processed monophonic bass track using a synthetic DI")
    infer.add_argument("target", type=Path)
    infer.add_argument("--style", choices=("finger", "pick"), default="finger")
    _fit_options(infer, "inferred")
    infer.set_defaults(handler=_fit)

    preview = commands.add_parser("render", help="preview a saved patch on a DI with the offline model")
    preview.add_argument("di", type=Path)
    preview.add_argument("--patch", type=Path, required=True, help="patch.json or report.json")
    preview.add_argument("--candidate", help="candidate ID when providing a report")
    preview.add_argument("--rate", type=_rate, default=24000)
    preview.add_argument("--out", type=Path, required=True)
    preview.set_defaults(handler=_render)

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
    if hasattr(args, "train_seconds") and args.train_seconds < 0.25:
        parser.error("--train-seconds must be at least 0.25")
    try:
        args.handler(args)
    except (OSError, ValueError, KeyError, TypeError, argparse.ArgumentTypeError) as exc:
        print(f"zoom-match: {exc}", file=sys.stderr)
        return 2
    return 0
