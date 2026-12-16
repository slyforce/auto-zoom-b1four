"""Loopback-only Ziddle render API for the browser audition UI.

Run with ``python -m zoom_match.server`` after installing the local Ziddle
runtime with ``python3 scripts/setup-ziddle.py``.
"""

from __future__ import annotations

import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
import json
import math
import mimetypes
import secrets
import signal
import soundfile as sf
from pathlib import Path
from threading import Lock, Thread
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import tempfile
from urllib.parse import parse_qs, unquote, urlparse

from .audio import write_audio
from .firmware import DEVICE_RATE, FirmwareRenderer, canonical_patch, encode_patch
from scipy.signal import resample_poly


ROOT = Path(__file__).resolve().parents[1]
SITE_ROOT = (ROOT / "site" / "dist").resolve()
RUNS_ROOT = (ROOT / "dist").resolve()
DEFAULT_ZIDDLE = ROOT / ".local-ziddle" / "ziddle"
DEFAULT_FIRMWARE = ROOT / ".local-ziddle" / "B1_FOUR_v2.00_Win_E.zip"
DEFAULT_EFFECTS = ROOT / ".local-ziddle" / "stock-b1-four"
MAX_BODY_BYTES = 56 * 1024 * 1024
MAX_AUDIO_BYTES = 20 * 1024 * 1024
MAX_AUDIO_SECONDS = 8.0
MAX_JOBS = 3
RESULT_TTL_SECONDS = 15 * 60
SUPPORTED_SUFFIXES = {".wav", ".mp3", ".flac", ".ogg", ".aif", ".aiff"}


@dataclass
class RenderJob:
    identifier: str
    directory: tempfile.TemporaryDirectory
    input_path: Path
    patch_path: Path
    output_path: Path
    created: float
    start_seconds: float
    duration_seconds: float
    status: str = "queued"
    message: str = "Waiting for the Ziddle renderer."
    summary: dict | None = None


class RenderService:
    def __init__(self, renderer: FirmwareRenderer):
        self.renderer = renderer
        self.jobs: dict[str, RenderJob] = {}
        self.lock = Lock()
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="ziddle-render")

    def close(self) -> None:
        self.executor.shutdown(wait=True, cancel_futures=True)
        with self.lock:
            for job in self.jobs.values():
                job.directory.cleanup()
            self.jobs.clear()

    def _expire_results(self) -> None:
        now = time.monotonic()
        expired = [
            key for key, job in self.jobs.items()
            if job.status in {"done", "error"} and now - job.created > RESULT_TTL_SECONDS
        ]
        for key in expired:
            self.jobs.pop(key).directory.cleanup()

    def enqueue(
        self,
        filename: str,
        audio: bytes,
        patch: list[dict],
        start_seconds: float | None = None,
        duration_seconds: float | None = None,
    ) -> str:
        if not audio or len(audio) > MAX_AUDIO_BYTES:
            raise ValueError(f"Audio must be between 1 byte and {MAX_AUDIO_BYTES // (1024 * 1024)} MB.")
        suffix = Path(filename).suffix.lower()
        if suffix not in SUPPORTED_SUFFIXES:
            raise ValueError("Send a WAV, MP3, FLAC, OGG, AIFF, or AIF clip.")
        if any(not isinstance(step, dict) for step in patch):
            raise ValueError("Every patch effect must be an object.")
        try:
            canonical, _ = canonical_patch(patch)
        except (KeyError, TypeError, IndexError) as exc:
            raise ValueError("Patch contains an unsupported B1 FOUR effect or setting.") from exc
        if len(canonical) > 5:
            raise ValueError("A B1 FOUR patch can contain at most five effects.")
        try:
            patch_bytes = encode_patch(canonical, for_renderer=True)
        except (KeyError, TypeError, IndexError) as exc:
            raise ValueError("Patch contains an unsupported B1 FOUR effect or setting.") from exc

        with self.lock:
            self._expire_results()
            if len(self.jobs) >= MAX_JOBS:
                raise RuntimeError("The local render queue is full. Retrieve or wait for an existing render.")
            directory = tempfile.TemporaryDirectory(prefix="zoom-b1-four-render-")
            work = Path(directory.name)
            input_path = work / ("input" + suffix)
            patch_path = work / "patch.zptc"
            output_path = work / "render.wav"
            input_path.write_bytes(audio)
            patch_path.write_bytes(patch_bytes)
            try:
                info = sf.info(input_path)
            except (RuntimeError, ValueError) as exc:
                directory.cleanup()
                raise ValueError("The local renderer could not decode this audio. Try WAV, MP3, or FLAC.") from exc
            if info.frames <= 0 or info.samplerate <= 0:
                directory.cleanup()
                raise ValueError("The selected clip is empty or has an invalid sample rate.")
            source_duration = info.frames / info.samplerate
            start = 0.0 if start_seconds is None else float(start_seconds)
            if not math.isfinite(start) or start < 0 or start >= source_duration:
                directory.cleanup()
                raise ValueError(f"start_seconds must be between 0 and {source_duration:.3f} seconds.")
            remaining = source_duration - start
            duration = min(MAX_AUDIO_SECONDS, remaining) if duration_seconds is None else float(duration_seconds)
            if not math.isfinite(duration) or duration <= 0 or duration > MAX_AUDIO_SECONDS:
                directory.cleanup()
                raise ValueError(f"duration_seconds must be greater than 0 and at most {MAX_AUDIO_SECONDS:g} seconds.")
            if start + duration > source_duration + 1e-6:
                directory.cleanup()
                raise ValueError("The selected excerpt ends after the source audio.")

            identifier = secrets.token_urlsafe(18)
            job = RenderJob(
                identifier, directory, input_path, patch_path, output_path, time.monotonic(), start, duration
            )
            self.jobs[identifier] = job
            self.executor.submit(self._render, job)
            return identifier

    def _render(self, job: RenderJob) -> None:
        with self.lock:
            if job.identifier not in self.jobs:
                job.directory.cleanup()
                return
            job.status = "running"
            job.message = "Rendering with Zoom B1 FOUR firmware in Ziddle."
        try:
            dry = _read_excerpt(job.input_path, job.start_seconds, job.duration_seconds)
            if not len(dry):
                raise ValueError("The selected audio contains no decoded samples.")
            dry_path = job.input_path.with_name("dry.wav")
            write_audio(dry_path, dry, DEVICE_RATE)
            summary = self.renderer.render_file(job.patch_path, dry_path, job.output_path)
            job.input_path.unlink(missing_ok=True)
            dry_path.unlink(missing_ok=True)
            job.patch_path.unlink(missing_ok=True)
            with self.lock:
                job.summary = summary
                job.status = "done"
                job.message = "Firmware render complete."
        except Exception as exc:  # noqa: BLE001 - publish renderer failures to the local UI.
            job.input_path.unlink(missing_ok=True)
            job.patch_path.unlink(missing_ok=True)
            job.input_path.with_name("dry.wav").unlink(missing_ok=True)
            with self.lock:
                job.status = "error"
                job.message = str(exc)[:500]

    def status(self, identifier: str) -> dict:
        with self.lock:
            self._expire_results()
            job = self.jobs.get(identifier)
            if not job:
                raise KeyError("Render job expired or does not exist.")
            result = {"status": job.status, "message": job.message}
            if job.summary is not None:
                result["summary"] = job.summary
            return result

    def take_audio(self, identifier: str) -> bytes:
        with self.lock:
            self._expire_results()
            job = self.jobs.get(identifier)
            if not job:
                raise KeyError("Render job expired or does not exist.")
            if job.status != "done":
                raise RuntimeError("Firmware render is not complete.")
            try:
                audio = job.output_path.read_bytes()
            except OSError as exc:
                raise KeyError("Firmware output is no longer available.") from exc
            self.jobs.pop(identifier)
            job.directory.cleanup()
            return audio


@dataclass
class FitJob:
    identifier: str
    directory: tempfile.TemporaryDirectory
    created: float
    status: str = "queued"
    message: str = "Waiting for exact firmware search."
    progress: int | None = None
    total: int | None = None
    candidate: str | None = None
    render_status: str | None = None
    active_candidates: set[str] = field(default_factory=set)
    report: dict | None = None
    audio: dict[str, Path] | None = None


class FitService:
    """Transient asynchronous exact-firmware fit jobs."""
    def __init__(self, renderer: FirmwareRenderer):
        self.renderer = renderer
        self.jobs: dict[str, FitJob] = {}
        self.lock = Lock()
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="ziddle-fit")

    def close(self) -> None:
        self.executor.shutdown(wait=True, cancel_futures=True)
        with self.lock:
            for job in self.jobs.values(): job.directory.cleanup()
            self.jobs.clear()

    def _expire(self) -> None:
        now = time.monotonic()
        for key in [k for k, j in self.jobs.items() if j.status in {"done", "error"} and now-j.created > RESULT_TTL_SECONDS]:
            self.jobs.pop(key).directory.cleanup()

    def enqueue(self, payload: dict) -> str:
        encoded_names = [("target_base64", "target_filename")]
        if payload.get("di_base64") is not None:
            encoded_names.append(("di_base64", "di_filename"))
        decoded = []
        for b64name, fname in encoded_names:
            encoded, filename = payload.get(b64name), payload.get(fname)
            if not isinstance(encoded, str) or not isinstance(filename, str): raise ValueError(f"{b64name} and {fname} are required.")
            if len(encoded) > ((MAX_AUDIO_BYTES + 2)//3)*4: raise ValueError("Encoded audio exceeds the local fit size limit.")
            data = base64.b64decode(encoded, validate=True)
            if not data or len(data) > MAX_AUDIO_BYTES: raise ValueError("Audio is empty or exceeds the local fit size limit.")
            suffix = Path(filename).suffix.lower()
            if suffix not in SUPPORTED_SUFFIXES: raise ValueError("Send a WAV, MP3, FLAC, OGG, AIFF, or AIF clip.")
            decoded.append((suffix, data))
        with self.lock:
            self._expire()
            if len(self.jobs) >= MAX_JOBS: raise RuntimeError("The local fit queue is full.")
            directory = tempfile.TemporaryDirectory(prefix="zoom-b1-four-fit-")
            root = Path(directory.name)
            target = root / ("target"+decoded[0][0]); target.write_bytes(decoded[0][1])
            di = None
            if len(decoded) > 1:
                di = root / ("di"+decoded[1][0]); di.write_bytes(decoded[1][1])
            identifier = secrets.token_urlsafe(18)
            job = FitJob(identifier, directory, time.monotonic())
            self.jobs[identifier] = job
            self.executor.submit(self._run, job, target, di, payload)
            return identifier

    def _run(self, job: FitJob, target: Path, di: Path | None, payload: dict) -> None:
        with self.lock: job.status, job.message = "running", "Searching exact Ziddle firmware renders."
        try:
            # Keep the new search module optional until the async handler is invoked.
            from .firmware_search import fit_firmware
            from .models import MODEL
            start = float(payload.get("start_seconds", 0))
            duration = payload.get("duration_seconds")
            if duration is None:
                duration = min(MAX_AUDIO_SECONDS, sf.info(target).duration - start)
            duration = float(duration)
            if not math.isfinite(start) or start < 0 or not math.isfinite(duration) or duration <= 0 or duration > MAX_AUDIO_SECONDS:
                raise ValueError("Invalid excerpt range.")
            reference = _read_excerpt(target, start, duration)
            if di is None:
                from .generic import generic_di
                style = payload.get("generic_style", "finger")
                dry = generic_di(reference, DEVICE_RATE, style=style)
                input_mode = "synthetic-" + style
            else:
                dry = _read_excerpt(di, start, duration)
                input_mode = "paired-di"
            chain = payload.get("chain")
            if not isinstance(chain, list) or not chain or len(chain) > 5:
                raise ValueError("chain must contain one to five effects.")
            base_patch = []
            for step in chain:
                category, model = step.get("category"), step.get("model")
                if category not in MODEL or model not in MODEL[category]: raise ValueError("Unsupported B1 FOUR effect.")
                params = {name: meta["default"] for name, meta in MODEL[category][model]["parameters"].items()}
                base_patch.append({"category": category, "model": model, "params": params})
            budget = payload.get("budget", 2)
            if isinstance(budget, bool) or not isinstance(budget, int) or not 1 <= budget <= 12:
                raise ValueError("budget must be an integer from 1 to 12.")
            workers = payload.get("workers", 4)
            if isinstance(workers, bool) or not isinstance(workers, int) or not 1 <= workers <= 4:
                raise ValueError("workers must be an integer from 1 to 4.")
            with self.lock: job.progress, job.total = 0, budget
            def report_progress(event: str, done: int, total: int, candidate: str) -> None:
                with self.lock:
                    job.progress, job.total, job.candidate = done, total, candidate
                    job.render_status = event
                    if event == "candidate-start":
                        job.active_candidates.add(candidate)
                    elif event == "candidate-complete":
                        job.active_candidates.discard(candidate)
                    job.message = (f"Rendering {candidate} through Ziddle firmware…" if event == "candidate-start"
                                   else f"Finished rendering {candidate}.")
            job.report = fit_firmware(self.renderer, dry, reference, base_patch, Path(job.directory.name), budget=budget, workers=workers, progress=report_progress)
            job.report["render_workers"] = min(workers, budget)
            job.report["input_mode"] = input_mode
            if di is None:
                job.report["assumptions"] = ["Target-only input uses a synthetic generic bass DI inferred from target pitch and note timing.", "The original performance DI, pickup, articulation, and source dynamics cannot be recovered; results depend on this generic hypothesis."]
            root = Path(job.directory.name)
            names = {"dry.wav", "reference.wav"} | {c["firmware_file"] for c in job.report["candidates"]}
            job.audio = {name: root / name for name in names}
            with self.lock:
                job.status, job.message = "done", "Exact firmware search complete."
        except Exception as exc:
            with self.lock:
                job.status, job.message = "error", str(exc)[:500]
                job.active_candidates.clear()
        finally:
            target.unlink(missing_ok=True); di.unlink(missing_ok=True)

    def status(self, identifier: str, result: bool = False) -> dict:
        with self.lock:
            self._expire(); job = self.jobs.get(identifier)
            if not job: raise KeyError("Fit job expired or does not exist.")
            if result:
                if job.status != "done": raise RuntimeError("Firmware fit is not complete.")
                report, audio_paths = job.report, dict(job.audio or {})
            else:
                out = {"status": job.status, "message": job.message}
                if job.progress is not None: out["progress"] = job.progress
                if job.total is not None: out["total"] = job.total
                if job.candidate is not None: out["candidate"] = job.candidate
                if job.render_status is not None: out["render_status"] = job.render_status
                out["active_candidates"] = sorted(job.active_candidates)
                return out
        # Result WAVs can total tens of megabytes. Read and encode them after
        # releasing the service lock so uploads and job polling remain responsive.
        try:
            files = {name: base64.b64encode(path.read_bytes()).decode("ascii") for name, path in audio_paths.items()}
        except OSError as exc:
            raise KeyError("Firmware fit result is no longer available.") from exc
        return {"report": report, "audio": files}


def _read_excerpt(path: Path, start_seconds: float, duration_seconds: float) -> "np.ndarray":
    """Decode only a padded source interval, resample it, then trim to the selection."""
    with sf.SoundFile(path) as source:
        source_rate = int(source.samplerate)
        first = int(round(start_seconds * source_rate))
        last = min(len(source), int(round((start_seconds + duration_seconds) * source_rate)))
        # A small pad lets the resampler settle around the crop boundaries. The
        # returned signal is then cut at the requested time in device-rate frames.
        pad = max(1, int(round(0.05 * source_rate)))
        read_first = max(0, first - pad)
        read_last = min(len(source), last + pad)
        source.seek(read_first)
        audio = source.read(read_last - read_first, dtype="float32", always_2d=True)
    if not len(audio):
        return audio.reshape(-1)
    mono = audio.mean(axis=1, dtype="float32")
    if source_rate != DEVICE_RATE:
        factor = math.gcd(source_rate, DEVICE_RATE)
        mono = resample_poly(mono, DEVICE_RATE // factor, source_rate // factor).astype("float32")
    offset = int(round((first - read_first) * DEVICE_RATE / source_rate))
    count = int(round(duration_seconds * DEVICE_RATE))
    return mono[offset:offset + count].copy()

class RenderRequestHandler(BaseHTTPRequestHandler):
    server_version = "ZoomB1FourLocal/1"
    protocol_version = "HTTP/1.1"

    @property
    def service(self) -> RenderService:
        return self.server.render_service  # type: ignore[attr-defined]

    def _same_origin(self) -> bool:
        port = self.server.server_port
        host = self.headers.get("Host", "").lower()
        if host not in {f"127.0.0.1:{port}", f"localhost:{port}"}:
            return False
        origin = self.headers.get("Origin")
        return origin is None or origin.lower() == f"http://{host}"

    def _send(self, code: int, body: bytes, content_type: str) -> None:
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            # The browser may have navigated away while an audio/report body
            # was being sent. This is a normal client disconnect, not a server
            # failure worth dumping a traceback for.
            pass

    def _json(self, code: int, payload: dict) -> None:
        self._send(code, json.dumps(payload, separators=(",", ":")).encode(), "application/json; charset=utf-8")

    def _static_file(self, head_only: bool = False) -> None:
        raw_path = unquote(urlparse(self.path).path)
        if "\x00" in raw_path or "\\" in raw_path:
            self._json(404, {"error": "File not found."})
            return
        relative = raw_path.lstrip("/") or "index.html"
        target = (SITE_ROOT / relative).resolve()
        if not any(target == root or root in target.parents for root in (SITE_ROOT, RUNS_ROOT)):
            self._json(404, {"error": "File not found."})
            return
        if target.is_dir():
            target = target / "index.html"
        if not target.is_file():
            self._json(404, {"error": "File not found."})
            return
        try:
            body = target.read_bytes()
        except OSError:
            self._json(404, {"error": "File not found."})
            return
        media_type = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if target.suffix == ".js":
            media_type = "text/javascript"
        if head_only:
            self.send_response(200)
            self.send_header("Content-Type", media_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
        else:
            self._send(200, body, media_type)

    def _reject_untrusted(self) -> bool:
        if self._same_origin():
            return False
        self._json(403, {"error": "Requests must use this 127.0.0.1 service origin."})
        return True

    def do_GET(self) -> None:  # noqa: N802 - standard library handler API.
        parsed = urlparse(self.path)
        if self._reject_untrusted():
            return
        if parsed.path == "/api/health":
            self._json(200, {"ok": True, "engine": "ziddle"})
            return
        if parsed.path == "/api/fit":
            query = parse_qs(parsed.query)
            identifier = query.get("job_id", [""])[0]
            if not identifier or len(identifier) > 80:
                self._json(400, {"error": "A valid job_id is required."}); return
            try: self._json(200, self.server.fit_service.status(identifier, query.get("result", [""])[0] == "1"))  # type: ignore[attr-defined]
            except KeyError as exc: self._json(404, {"error": str(exc)})
            except RuntimeError as exc: self._json(409, {"error": str(exc)})
            return
        if parsed.path != "/api/render":
            self._static_file()
            return
        query = parse_qs(parsed.query)
        identifier = query.get("job_id", [""])[0]
        if not identifier or len(identifier) > 80:
            self._json(400, {"error": "A valid job_id is required."})
            return
        try:
            if query.get("audio", [""])[0] == "1":
                audio = self.service.take_audio(identifier)
                self._send(200, audio, "audio/wav")
            else:
                self._json(200, self.service.status(identifier))
        except KeyError as exc:
            self._json(404, {"error": str(exc)})
        except RuntimeError as exc:
            self._json(409, {"error": str(exc)})

    def do_HEAD(self) -> None:  # noqa: N802 - standard library handler API.
        if self._reject_untrusted():
            return
        if urlparse(self.path).path.startswith("/api/"):
            self._json(404, {"error": "Unknown local API route."})
            return
        self._static_file(head_only=True)

    def do_POST(self) -> None:  # noqa: N802 - standard library handler API.
        if self._reject_untrusted():
            return
        route = urlparse(self.path).path
        if route not in {"/api/render", "/api/fit"}:
            self._json(404, {"error": "Unknown local API route."})
            return
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            content_length = 0
        if content_length <= 0 or content_length > MAX_BODY_BYTES:
            self._json(413, {"error": "Request body is empty or exceeds the local render size limit."})
            return
        if self.headers.get_content_type() != "application/json":
            self._json(415, {"error": "Send a JSON request."})
            return
        try:
            payload = json.loads(self.rfile.read(content_length))
            if not isinstance(payload, dict):
                raise ValueError("Request must be a JSON object.")
            if route == "/api/fit":
                identifier = self.server.fit_service.enqueue(payload)  # type: ignore[attr-defined]
                self._json(202, {"job_id": identifier}); return
            filename = payload.get("filename")
            audio_encoded = payload.get("audio_base64")
            patch = payload.get("patch")
            if not isinstance(filename, str) or not isinstance(audio_encoded, str):
                raise ValueError("filename and audio_base64 are required.")
            if not isinstance(patch, list) or len(patch) > 5:
                raise ValueError("patch must be an ordered list of at most five B1 FOUR effects.")
            if len(audio_encoded) > ((MAX_AUDIO_BYTES + 2) // 3) * 4:
                raise ValueError("Encoded audio exceeds the local render size limit.")
            audio = base64.b64decode(audio_encoded, validate=True)
            start_seconds = payload.get("start_seconds")
            duration_seconds = payload.get("duration_seconds")
            for name, value in (("start_seconds", start_seconds), ("duration_seconds", duration_seconds)):
                if value is not None and (isinstance(value, bool) or not isinstance(value, (int, float))):
                    raise ValueError(f"{name} must be a number.")
            identifier = self.service.enqueue(filename, audio, patch, start_seconds, duration_seconds)
            self._json(202, {"job_id": identifier})
        except (json.JSONDecodeError, UnicodeDecodeError, base64.binascii.Error, ValueError) as exc:
            self._json(400, {"error": str(exc)[:500]})
        except RuntimeError as exc:
            self._json(503, {"error": str(exc)[:500]})

    def log_message(self, fmt: str, *args) -> None:
        # Do not log request bodies, source filenames, or user audio metadata.
        print(f"[local-ziddle] {self.address_string()} {fmt % args}")


def build_server(port: int = 8765) -> ThreadingHTTPServer:
    if not 0 <= port <= 65535:
        raise ValueError("Port must be between 0 and 65535.")
    renderer = FirmwareRenderer(DEFAULT_ZIDDLE, DEFAULT_FIRMWARE, DEFAULT_EFFECTS)
    server = ThreadingHTTPServer(("127.0.0.1", port), RenderRequestHandler)
    server.daemon_threads = True
    server.render_service = RenderService(renderer)  # type: ignore[attr-defined]
    server.fit_service = FitService(renderer)  # type: ignore[attr-defined]
    return server


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Run the loopback-only Ziddle render API.")
    parser.add_argument("--port", type=int, default=8765, help="loopback port (default: 8765)")
    args = parser.parse_args(argv)
    server = build_server(args.port)
    print(f"Ziddle render API listening on http://127.0.0.1:{server.server_port}/")
    def request_shutdown(_signum: int, _frame: object) -> None:
        # shutdown() must run off the serve_forever thread. The normal finally
        # block then drains render workers and removes their temporary files.
        Thread(target=server.shutdown, name="server-shutdown", daemon=True).start()

    signal.signal(signal.SIGTERM, request_shutdown)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping the local Ziddle render API.")
    finally:
        server.render_service.close()  # type: ignore[attr-defined]
        server.fit_service.close()  # type: ignore[attr-defined]
        server.server_close()


if __name__ == "__main__":
    main()
