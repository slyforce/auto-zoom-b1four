"""Install a local Ziddle interpreter and download Zoom's B1 FOUR 2.00 archive."""

from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
from urllib.request import urlopen
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
LOCAL = ROOT / ".local-ziddle"
VERSION = "1796941187"
IMAGE = f"b1-four-ziddle:{VERSION}"
SOURCE = f"ziddle-{VERSION}"
FIRMWARE = "B1_FOUR_v2.00_Win_E.zip"
DOCKERFILE = """\
FROM rust:bookworm@sha256:e8e9a26557403bec5a37ba8b0c3f57ec0992f984ade7dee820071ab418a86b85
RUN apt-get update -qq && apt-get install -y -qq libasound2-dev libudev-dev libdbus-1-dev pkg-config
WORKDIR /workspace
COPY . /workspace
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/workspace/target \\
    CARGO_BUILD_JOBS=6 cargo build --locked --release -p ziddle-cli && \\
    mkdir /runtime && cp target/release/ziddle /runtime/ && \\
    cp -L /usr/lib/x86_64-linux-gnu/libasound.so.2 /usr/lib/x86_64-linux-gnu/libdbus-1.so.3 /runtime/
"""
BLUETOOTH_STUB = """\
pub(super) fn serving_main_thread() {}
pub(super) fn serve_main_slice() -> bool { false }
pub(super) fn paired_ports() -> crate::Result<Vec<super::super::LinkPort>> {
    Ok(Vec::new())
}
pub(super) fn run(channel: super::Channel) {
    let _ = channel.opened.send(Err(crate::Error::refused(
        "opening Bluetooth",
        ziddle_pedal_formats::Refusal::Rule("this build is for offline rendering".into()),
    )));
}
"""


def download(url: str, path: Path, expected: str) -> None:
    if path.is_file() and sha256(path.read_bytes()).hexdigest() == expected:
        return
    with urlopen(url, timeout=60) as response:
        data = response.read()
    if sha256(data).hexdigest() != expected:
        raise ValueError(f"{path.name} did not match the pinned SHA-256.")
    path.write_bytes(data)


def install_effects() -> None:
    target = LOCAL / "stock-b1-four"
    target.mkdir(exist_ok=True)
    entries = json.loads(Path(__file__).with_name("b1-four-effects.lock.json").read_text())

    def install(entry: dict) -> None:
        expected = entry["files"]
        if all((target / name).is_file() and sha256((target / name).read_bytes()).hexdigest() == digest
               for name, digest in expected.items()):
            return
        with urlopen(entry["source"], timeout=60) as response:
            data = BytesIO(response.read())
        with ZipFile(data) as archive:
            for name, digest in expected.items():
                member, = [item for item in archive.namelist() if Path(item).name == name]
                contents = archive.read(member)
                if sha256(contents).hexdigest() != digest:
                    raise ValueError(f"{name} did not match the pinned SHA-256.")
                (target / name).write_bytes(contents)

    with ThreadPoolExecutor(max_workers=5) as pool:
        list(pool.map(install, entries))


def main() -> None:
    LOCAL.mkdir(exist_ok=True)
    download(
        f"https://zoomcorp.com/documents/135/{FIRMWARE}",
        LOCAL / FIRMWARE,
        "f317dc6232027c04e83d34dfba8b40f09fc60f13e3f3e5b37d6605a186b19963",
    )
    install_effects()
    if not shutil.which("docker"):
        raise SystemExit("Install Docker or supply an existing Ziddle executable to zoom-match.")
    with tempfile.TemporaryDirectory(prefix="setup-ziddle-") as directory:
        work = Path(directory)
        archive = work / "ziddle.zip"
        download(
            f"https://berbasoft.com/ziddle/{SOURCE}.zip",
            archive,
            "d29fcf778afd9f50ed3ecf8821f723cfc261e14d371781d25b01a2d80c66e51f",
        )
        with ZipFile(archive) as source:
            source.extractall(work)
        build = work / SOURCE
        # This source release omits the Linux Bluetooth implementation.
        bluetooth = build / "crates/3-act/pedal-link/src/transport/bluetooth/linux.rs"
        if not bluetooth.exists():
            bluetooth.write_text(BLUETOOTH_STUB)
        (build / "Dockerfile").write_text(DOCKERFILE)
        subprocess.run(["docker", "build", "--platform", "linux/amd64", "-t", IMAGE, build], check=True)
        runtime = work / "runtime.tar"
        with runtime.open("wb") as stream:
            subprocess.run(
                ["docker", "run", "--rm", "--network", "none", IMAGE,
                 "tar", "-C", "/runtime", "-cf", "-", "ziddle", "libasound.so.2", "libdbus-1.so.3"],
                stdout=stream, check=True,
            )
        with tarfile.open(runtime) as files:
            for name in ("ziddle", "libasound.so.2", "libdbus-1.so.3"):
                with files.extractfile(name) as member:
                    staged = LOCAL / (name + ".new")
                    staged.write_bytes(member.read())
                    staged.chmod(0o755)
                    staged.replace(LOCAL / name)
    print(f"Installed the Ziddle interpreter and Zoom updater archive in {LOCAL}")


if __name__ == "__main__":
    main()
