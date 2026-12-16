"use strict";

const clip = document.querySelector("#clip");
const patch = document.querySelector("#patch");
const player = document.querySelector("#audio");
const clean = document.querySelector("#clean");
const wet = document.querySelector("#wet");
const level = document.querySelector("#playback-level");
const status = document.querySelector("#playback-status");
const version = player.dataset.version;
let source = "clean";
let pending = null;
let activeFile = null;
let pendingFile = null;
let loadRevision = 0;
const objectUrls = new Map();

player.volume = Number(level.value) / 100;
level.addEventListener("input", () => { player.volume = Number(level.value) / 100; });
player.addEventListener("volumechange", () => { level.value = String(Math.round(player.volume * 100)); });

async function switchAudio(kind, preservePosition, playFromGesture = false) {
  source = kind;
  clean.setAttribute("aria-pressed", String(source === "clean"));
  wet.setAttribute("aria-pressed", String(source === "wet"));
  const file = clip.value + "-" + (kind === "wet" ? patch.value : "clean") + ".wav?v=" + version;
  if (activeFile === file) {
    if (pendingFile) {
      ++loadRevision;
      pendingFile = null;
      pending = null;
    }
    if (playFromGesture) {
      player.play().then(() => { status.textContent = "Playing " + (kind === "wet" ? "the B1 FOUR firmware render." : "the clean DI."); })
        .catch(() => { status.textContent = "Playback could not start. Press Play in the audio controls."; });
    }
    return;
  }
  if (pendingFile === file) {
    if (playFromGesture && pending) {
      pending.resume = true;
      status.textContent = "Loading the selected audio; playback will continue when it is ready.";
    }
    return;
  }

  const revision = ++loadRevision;
  pendingFile = file;
  pending = {
    position: preservePosition ? (pending?.position ?? player.currentTime) : 0,
    resume: playFromGesture || pending?.resume || !player.paused
  };
  if (playFromGesture) status.textContent = "Loading the selected audio; playback will continue when it is ready.";
  try {
    let url = file;
    if (location.protocol !== "file:") {
      if (!objectUrls.has(file)) {
        const response = await fetch(file);
        if (!response.ok) throw new Error(`Could not load ${file}: ${response.status}`);
        objectUrls.set(file, URL.createObjectURL(await response.blob()));
      }
      url = objectUrls.get(file);
    }
    if (revision !== loadRevision) {
      return;
    }
    activeFile = file;
    pendingFile = null;
    player.src = url;
  } catch (error) {
    if (revision === loadRevision) {
      pending = null; pendingFile = null;
      status.textContent = "Could not load the selected audio. Use Play in the audio controls to retry.";
    }
    console.error(error);
  }
}

function updateAvailablePatches() {
  for (const option of patch.options) {
    option.hidden = option.disabled = Boolean(option.dataset.clip && option.dataset.clip !== clip.value);
  }
  if (patch.selectedOptions[0]?.disabled) patch.value = "eq-strong";
}

player.addEventListener("loadedmetadata", () => {
  if (!pending) return;
  const { position, resume } = pending;
  pending = null;
  if (Math.abs(player.currentTime - position) < 0.001) {
    if (resume) player.play().then(() => { status.textContent = "Playing " + (source === "wet" ? "the B1 FOUR firmware render." : "the clean DI."); })
      .catch(() => { status.textContent = "Audio is ready. Press Play in the audio controls."; });
    return;
  }
  player.addEventListener("seeked", () => {
    if (resume) player.play().then(() => { status.textContent = "Playing " + (source === "wet" ? "the B1 FOUR firmware render." : "the clean DI."); })
      .catch(() => { status.textContent = "Audio is ready. Press Play in the audio controls."; });
  }, { once: true });
  player.currentTime = Math.min(position, player.duration);
});
player.addEventListener("error", () => { pending = null; status.textContent = "Audio failed to load. Press Play in the audio controls to retry."; });
player.addEventListener("play", () => { if (!pending) status.textContent = "Playing " + (source === "wet" ? "the B1 FOUR firmware render." : "the clean DI."); });
player.addEventListener("pause", () => { if (player.currentTime > 0) status.textContent = "Paused."; });
window.addEventListener("pagehide", () => {
  for (const url of objectUrls.values()) URL.revokeObjectURL(url);
  objectUrls.clear();
});
clip.addEventListener("change", () => {
  updateAvailablePatches();
  switchAudio(source, false);
});
patch.addEventListener("change", () => switchAudio(source, true));
clean.addEventListener("click", () => switchAudio("clean", true, true));
wet.addEventListener("click", () => switchAudio("wet", true, true));
updateAvailablePatches();
if (location.protocol !== "file:") {
  player.removeAttribute("src");
  player.load();
  switchAudio("clean", false);
}
