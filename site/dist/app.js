"use strict";

const byId = (id) => document.getElementById(id);
const player = byId("audio");
let report;
let selected;
let active = "reference";
let tracks = [];
let objects = new Map();
let plotCache = new Map();
let audioContext;
let currentTime = 0;
let duration = 0;
let reportName = "";
let importRevision = 0;
const trackVolumes = { reference: 1, preview: 0.15, dry: 1 };

const categoryNames = { compressor: "Comp", distortion: "Drive", eq: "EQ", amp: "Amp", cab: "Cab" };
const colours = { reference: "#8eb3f4", preview: "#d3f879", dry: "#e7a36f" };

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

const finite = (value) => typeof value === "number" && Number.isFinite(value);
const score = (value) => finite(value) ? value.toFixed(3) : "—";

function timeLabel(value) {
  const tenths = Math.floor(Math.max(0, value) * 10 + 0.0001);
  return Math.floor(tenths / 600) + ":" + String(Math.floor(tenths / 10) % 60).padStart(2, "0") + "." + tenths % 10;
}

function safeName(value) {
  return typeof value === "string" && /^[^/\\\u0000]+\.wav$/i.test(value) ? value : null;
}

function parseReport(blob) {
  if (!blob || !Array.isArray(blob.candidates) || !blob.candidates.length) {
    throw new Error("Choose a report.json with at least one patch candidate.");
  }
  const ids = new Set();
  for (const candidate of blob.candidates) {
    if (!candidate || typeof candidate.id !== "string" || ids.has(candidate.id) || !Array.isArray(candidate.patch)) {
      throw new Error("Every candidate needs a distinct ID and a patch list.");
    }
    ids.add(candidate.id);
    for (const step of candidate.patch) {
      if (!step || typeof step.model !== "string" || typeof step.category !== "string" ||
          !step.params || typeof step.params !== "object" || Array.isArray(step.params)) {
        throw new Error("A patch block is missing its model, category or parameters.");
      }
    }
  }
  return blob;
}

function getSource(name) {
  if (!name) return "";
  return objects.get(name.toLowerCase())?.url || "";
}

function sampleRate() {
  const rate = report.sample_rate || report.reference_overlap?.sample_rate;
  return finite(rate) && rate > 0 ? rate : null;
}

function rangeLabel(range, rate) {
  if (!Array.isArray(range) || range.length !== 2 || !range.every(finite) || !rate) return null;
  return range.map((sample) => (sample / rate).toFixed(2)).join("–") + " s";
}

function renderRun() {
  const observed = report.backend === "measured-pedal";
  const emulated = report.backend === "firmware-emulator";
  const refinement = report.backend === "pedal-refinement-proposals";
  const synthetic = report.input_mode?.startsWith?.("synthetic-");
  byId("run-kind").textContent = observed ? "Pedal recordings" :
    emulated ? "Zoom firmware emulation" : refinement ? "Refinement round" : "Unverified software fit";
  byId("run-name").textContent = synthetic ? "Synthetic " + report.input_mode.slice(10) + " DI" : reportName;
  byId("run-note").textContent = observed ? "Imported recordings compared over one shared reference interval." :
    emulated ? "Ziddle ran Zoom’s B1 FOUR effect code on the supplied or assumed DI." :
    refinement ? "Proposed control changes for another recording round." :
    "Browser fit scores and previews are uncalibrated search aids, not renders of the Zoom firmware.";
  byId("sample-rate").textContent = sampleRate() ? sampleRate().toLocaleString() + " Hz" : "";
  byId("firmware-auditions").hidden = true;

  byId("validation-label").textContent = observed ? "Delay" : report.validation_note ? "Final quarter" : "Held out";
  byId("score-label").textContent = observed ? "Capture score" : emulated ? "Firmware score" : "Software score";
  byId("rank-note").textContent = refinement ? "Candidate 01 repeats the starting patch." :
    observed && report.engine === "browser" ? "Lower scores mean the recorded spectrum and dynamics were closer. Playback preserves the recorded levels." :
    emulated ? "Lower scores mean a closer emulated render within this report. " +
      (report.validation_note || "Held-out audio was excluded from ranking.") :
    !observed ? "Scores describe the browser fit estimate. Use a Ziddle firmware render or pedal recording to audition the patch." :
    report.candidates.some((entry) => entry.candidate_kind === "variation") ?
      "Variations use the winning effect chain with different knob settings." :
    "Lower scores are closer within this report.";
  renderResults();
  renderPatch();
  renderStats();
  renderTracks(false);
  document.dispatchEvent(new Event("zoom-report-loaded"));
}

function renderResults() {
  const body = byId("results");
  body.replaceChildren();
  const best = Math.min(...report.candidates.map((entry) => finite(entry.score) ? entry.score : Infinity));
  const delta = (value) => {
    if (!finite(value) || !finite(best)) return "—";
    const difference = value - best;
    return (difference > 0 ? "+" : "") + difference.toFixed(3);
  };
  for (const entry of report.candidates) {
    const row = el("tr");
    row.classList.toggle("is-selected", entry === selected);
    const first = el("td");
    const button = el("button", entry.id, "pick");
    button.type = "button";
    button.setAttribute("aria-label", "Inspect patch " + entry.id);
    button.setAttribute("aria-pressed", String(entry === selected));
    button.onclick = () => {
      selected = entry;
      for (const child of body.rows) {
        const picked = child === row;
        child.classList.toggle("is-selected", picked);
        child.querySelector("button")?.setAttribute("aria-pressed", String(picked));
      }
      renderPatch();
      renderTracks(!player.paused);
    };
    first.append(button);
    const chain = entry.patch.map((step) => step.model).join(" / ") || "All effects bypassed";
    const effectCell = el("td", chain, "chain");
    if (entry.candidate_kind === "variation") effectCell.append(el("small", "Knob variation", "candidate-kind"));
    if (finite(entry.reference_level_difference_db)) {
      effectCell.append(el("small", `Raw render ${entry.reference_level_difference_db.toFixed(1)} dB vs reference`, "candidate-kind"));
    }
    if (entry.firmware_render?.peak > 1) {
      effectCell.append(el("small", "Raw digital peak exceeds full scale", "candidate-kind"));
    }
    if (Array.isArray(entry.adjustments)) {
      for (const adjustment of entry.adjustments) effectCell.append(el("small", adjustment, "candidate-kind"));
    }
    let last = score(entry.validation_score);
    if (report.backend === "measured-pedal") {
      last = finite(entry.lag_samples) && sampleRate() ?
        (entry.lag_samples * 1000 / sampleRate()).toFixed(1) + " ms" : "—";
      if (finite(entry.level_difference_db)) {
        effectCell.append(el("small", `Recorded level ${entry.level_difference_db.toFixed(1)} dB vs reference`, "candidate-kind"));
      }
      if (entry.near_full_scale) effectCell.append(el("small", "Possible clipping", "candidate-kind"));
    }
    row.append(first, effectCell, el("td", score(entry.score), "fit mono"),
      el("td", delta(entry.score), "mono"), el("td", last, "mono"));
    body.append(row);
  }
  if (finite(report.clean_score)) {
    const row = el("tr");
    row.append(el("td", "DI"), el("td", "Unprocessed baseline", "chain"),
      el("td", score(report.clean_score), "mono"), el("td", delta(report.clean_score), "mono"),
      el("td", score(report.clean_validation_score), "mono"));
    body.append(row);
  }
}

function renderPatch() {
  byId("patch-id").textContent = selected.id;
  byId("download-zptc").hidden = report.backend !== "firmware-emulator";
  const rack = byId("rack");
  rack.replaceChildren();
  if (!selected.patch.length) rack.append(el("li", "All effects bypassed.", "chain"));
  selected.patch.forEach((effect, index) => {
    const item = el("li");
    const details = el("details", undefined, "effect");
    details.open = true;
    const summary = el("summary");
    summary.append(el("span", String(index + 1).padStart(2, "0"), "slot"),
      el("span", effect.model, "model"), el("span", Object.hasOwn(categoryNames, effect.category) ?
        categoryNames[effect.category] : effect.category, "kind"));
    const knobs = el("dl", undefined, "knobs");
    for (const [name, value] of Object.entries(effect.params)) {
      const pair = el("div");
      pair.append(el("dt", name), el("dd", String(value)));
      knobs.append(pair);
    }
    details.append(summary, knobs);
    item.append(details);
    rack.append(item);
  });
  document.dispatchEvent(new CustomEvent("zoom-patch-selected", { detail: selected }));
}

function renderStats() {
  const stats = byId("run-stats");
  stats.replaceChildren();
  const values = [["Candidates", report.candidates.length], ["Chains screened", report.chains_screened],
    ["Settings scored", report.evaluations], ["Dry baseline", finite(report.clean_score) ? score(report.clean_score) : null],
    ["Missing captures", report.missing_captures?.length], ["Emulation failures", report.render_errors?.length],
    ["DI source", report.backend === "firmware-emulator" ? report.input_mode : null], ["Search seed", report.seed],
    ["Search budget", report.assumptions?.search_budget]];
  for (const [name, value] of values) {
    if (!finite(value) && typeof value !== "string") continue;
    const pair = el("div");
    pair.append(el("dt", name), el("dd", value.toLocaleString()));
    stats.append(pair);
  }
  const rate = sampleRate();
  const ranges = Array.isArray(report.training_windows_samples) ?
    report.training_windows_samples.map((range) => rangeLabel(range, rate)).filter(Boolean) : [];
  const validation = rangeLabel(report.validation_window_samples, rate);
  const overlap = report.reference_overlap;
  const overlapLabel = overlap ? rangeLabel([overlap.start_sample, overlap.end_sample], rate) : null;
  const details = [];
  if (ranges.length) details.push("Training " + ranges.join(", "));
  if (validation) details.push("Held out " + validation);
  if (overlapLabel) details.push("Shared reference " + overlapLabel);
  if (Array.isArray(report.source_excerpt_seconds) && report.source_excerpt_seconds.every(finite)) {
    details.push("Source " + report.source_excerpt_seconds.map(timeLabel).join("–"));
  }
  if (finite(report.target_lag_samples) && rate) {
    details.push("Target shift " + (report.target_lag_samples * 1000 / rate).toFixed(1) + " ms");
  }
  byId("run-intervals").textContent = details.join(" · ");
}

function makeTracks() {
  const observed = report.backend === "measured-pedal";
  const emulated = report.backend === "firmware-emulator";
  const rate = sampleRate() || 1;
  const interval = report.reference_overlap;
  const start = observed && finite(interval?.start_sample) ? interval.start_sample / rate : 0;
  const shift = observed && finite(selected.lag_samples) ? selected.lag_samples / rate : 0;
  const candidateFile = observed
    ? safeName(selected.capture_file) || safeName(selected.id + ".wav")
    : emulated ? safeName(selected.firmware_file) : null;
  const specs = [
    ["reference", "Reference", "reference.wav", start],
    ["preview", observed ? "Pedal recording" : "Firmware render", candidateFile, Math.max(0, start + shift)]
  ];
  if (!observed || getSource("dry.wav")) specs.push(["dry", "Clean DI", "dry.wav", start]);
  return specs.map(([id, label, name, offset]) => ({
    id, label, name, offset, url: getSource(name), colour: colours[id]
  }));
}

function updateDuration() {
  if (report.backend === "measured-pedal" && sampleRate() && finite(report.reference_overlap?.samples)) {
    duration = Math.max(0, report.reference_overlap.samples / sampleRate());
  } else {
    duration = Math.max(0, ...tracks.map((track) => (plotCache.get(track.url)?.duration || 0) - track.offset));
    if (player.currentSrc && finite(player.duration)) {
      duration = Math.max(duration, player.duration - (tracks.find((track) => track.id === active)?.offset || 0));
    }
  }
  const labels = duration ? [0, 0.25, 0.5, 0.75, 1].map((x) => el("span", timeLabel(x * duration))) : [];
  byId("timeline").replaceChildren(...labels);
  updatePlayhead();
}

function updatePlayhead() {
  const fraction = duration ? Math.min(1, currentTime / duration) : 0;
  for (const track of tracks) {
    if (track.head) track.head.style.left = (fraction * 100) + "%";
  }
  byId("clock").textContent = timeLabel(currentTime);
}

function setPlayState(playing) {
  byId("play").setAttribute("aria-label", playing ? "Pause" : "Play");
  byId("play-icon").textContent = playing ? "Ⅱ" : "▶";
}

function chooseTrack(id, play = !player.paused) {
  const target = tracks.find((track) => track.id === id && track.url);
  if (!target) return;
  active = id;
  for (const track of tracks) {
    track.tab.setAttribute("aria-pressed", String(track.id === active));
    track.row.classList.toggle("active", track.id === active);
  }
  player.volume = trackVolumes[id] ?? 1;
  byId("audio-volume").value = String(Math.round(player.volume * 100));
  if (player.getAttribute("src") === target.url) return;
  player.pause();
  player.src = target.url;
  if (play) player.play().catch(() => setPlayState(false));
}

function seek(value) {
  currentTime = Math.max(0, Math.min(duration, value));
  const track = tracks.find((item) => item.id === active);
  if (player.readyState >= 1 && track) {
    player.currentTime = Math.min(player.duration, currentTime + track.offset);
  }
  updatePlayhead();
}

function drawTrack(track) {
  if (!track.canvas) return;
  const data = plotCache.get(track.url);
  if (!data || !duration) return;
  const canvas = track.canvas;
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
  const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, width, height);
  ctx.strokeStyle = "#354040";
  ctx.beginPath();
  ctx.moveTo(0, height / 2);
  ctx.lineTo(width, height / 2);
  ctx.stroke();
  ctx.fillStyle = track.colour;
  const step = 3 * ratio;
  for (let x = 0; x < width; x += step) {
    const from = (track.offset + duration * x / width) / data.duration;
    const to = (track.offset + duration * (x + step) / width) / data.duration;
    const first = Math.floor(from * data.peaks.length);
    const last = Math.min(data.peaks.length, Math.ceil(to * data.peaks.length));
    let peak = 0;
    for (let j = Math.max(0, first); j < last; j++) peak = Math.max(peak, data.peaks[j]);
    const amp = Math.max(1, Math.min(1, peak * 2.2) * height * 0.44);
    ctx.fillRect(x, height / 2 - amp, Math.max(1, step * 0.62), amp * 2);
  }
}

async function analyze(track) {
  if (plotCache.has(track.url)) return;
  const file = objects.get(track.name.toLowerCase())?.file;
  if (!file) return;
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context) return;
  try {
    audioContext ||= new Context();
    const cache = plotCache;
    const decoded = await audioContext.decodeAudioData(await file.arrayBuffer());
    const samples = decoded.getChannelData(0);
    const step = Math.max(1, Math.ceil(samples.length / 900));
    const peaks = [];
    for (let i = 0; i < samples.length; i += step) {
      let maximum = 0;
      for (let j = i; j < Math.min(i + step, samples.length); j++) maximum = Math.max(maximum, Math.abs(samples[j]));
      peaks.push(maximum);
    }
    cache.set(track.url, { duration: decoded.duration, peaks });
  } catch {
    // Playback through the media element may still be available.
  }
}

function renderTracks(play) {
  tracks = makeTracks();
  const tabs = byId("audio-tabs");
  const workspace = byId("tracks");
  tabs.replaceChildren();
  workspace.replaceChildren();
  for (const track of tracks) {
    const tab = el("button", track.label);
    tab.type = "button";
    tab.disabled = !track.url;
    tab.setAttribute("aria-pressed", "false");
    tab.onclick = () => chooseTrack(track.id);
    const row = el("div", undefined, "track");
    const label = el("span", track.label, "track-name");
    const wave = el("button", undefined, "wave");
    wave.type = "button";
    wave.disabled = !track.url;
    wave.setAttribute("aria-label", "Seek in " + track.label);
    if (track.url) {
      track.canvas = el("canvas");
      track.canvas.setAttribute("aria-hidden", "true");
      track.head = el("span", undefined, "playhead");
      wave.append(track.canvas, track.head);
      wave.onclick = (event) => {
        chooseTrack(track.id);
        const box = wave.getBoundingClientRect();
        seek(event.detail ? duration * (event.clientX - box.left) / box.width : currentTime);
      };
      wave.onkeydown = (event) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          chooseTrack(track.id);
          seek(currentTime + (event.key === "ArrowLeft" ? -0.5 : 0.5));
        }
      };
    } else {
      wave.append(el("span", "No WAV loaded", "empty"));
    }
    row.append(label, wave);
    workspace.append(row);
    tabs.append(tab);
    track.tab = tab;
    track.row = row;
  }
  const chosen = tracks.find((track) => track.id === active && track.url) || tracks.find((track) => track.url);
  byId("play").disabled = !chosen;
  const missing = tracks.filter((track) => track.name && !track.url).map((track) => track.name);
  byId("audio-help").textContent = missing.length ? "Missing WAVs · " + missing.join(", ") :
    report.backend === "firmware-emulator" && report.level_matched ? "Firmware WAVs are level-matched to the reference; playback starts at 15% volume." : "";
  if (chosen) chooseTrack(chosen.id, play);
  else {
    player.pause();
    player.removeAttribute("src");
    player.load();
  }
  updateDuration();
  const revision = tracks;
  Promise.all(tracks.filter((track) => track.url).map(analyze)).then(() => {
    if (tracks !== revision) return;
    updateDuration();
    tracks.forEach(drawTrack);
  });
}

function disposeAudio() {
  player.pause();
  player.removeAttribute("src");
  player.load();
  for (const { url } of objects.values()) URL.revokeObjectURL(url);
  objects = new Map();
  plotCache = new Map();
  active = "reference";
  currentTime = 0;
  duration = 0;
}

function reset() {
  importRevision++;
  disposeAudio();
  report = null;
  selected = null;
  reportName = "";
  tracks = [];
  byId("file-status").textContent = "Select report.json and its WAVs together. Files stay in this browser.";
}

function showLocalResult(result, files, filename) {
  const parsed = parseReport(result);
  importRevision++;
  disposeAudio();
  report = parsed;
  reportName = filename;
  selected = report.candidates[0];
  for (const [name, file] of Object.entries(files)) {
    objects.set(name.toLowerCase(), { file, url: URL.createObjectURL(file) });
  }
  byId("file-status").textContent = "Report ready · " + objects.size + " local WAVs.";
  renderRun();
}

byId("files").addEventListener("change", async (event) => {
  const revision = ++importRevision;
  const files = Array.from(event.target.files);
  event.target.value = "";
  const json = files.find((file) => file.name.toLowerCase() === "report.json") ||
    files.find((file) => /\.json$/i.test(file.name));
  const wavs = files.filter((file) => /\.wav$/i.test(file.name));
  if (!files.length) return;
  try {
    if (json && json.size > 5 * 1024 * 1024) throw new Error("Choose a report smaller than 5 MB.");
    const incoming = json ? parseReport(JSON.parse(await json.text())) : null;
    if (revision !== importRevision) return;
    if (!incoming && !report) throw new Error("Select report.json first, or select it together with the WAVs.");
    if (incoming) {
      disposeAudio();
          report = incoming;
      reportName = json.name;
      selected = report.candidates[0];
    }
    for (const file of wavs) {
      const name = file.name.toLowerCase();
      const old = objects.get(name);
      if (old) {
        URL.revokeObjectURL(old.url);
        plotCache.delete(old.url);
      }
      objects.set(name, { file, url: URL.createObjectURL(file) });
    }
    byId("file-status").textContent = "Report open · " + objects.size + " local WAV" + (objects.size === 1 ? "" : "s") + ".";
    renderRun();
  } catch (error) {
    if (revision === importRevision) byId("file-status").textContent = error.message || "Could not read the selected files.";
  }
});

byId("play").onclick = () => {
  if (!player.paused) player.pause();
  else {
    if (duration && currentTime >= duration - 0.03) seek(0);
    player.play().catch(() => setPlayState(false));
  }
};
byId("audio-volume").addEventListener("input", (event) => {
  player.volume = Number(event.currentTarget.value) / 100;
  trackVolumes[active] = player.volume;
});
player.addEventListener("play", () => setPlayState(true));
player.addEventListener("pause", () => setPlayState(false));
player.addEventListener("error", () => {
  setPlayState(false);
  if (player.getAttribute("src")) byId("audio-help").textContent = "The browser could not play this WAV. Try a PCM WAV export.";
});
player.addEventListener("loadedmetadata", () => {
  updateDuration();
  seek(currentTime);
  tracks.forEach(drawTrack);
});
player.addEventListener("timeupdate", () => {
  if (player.readyState < 1) return;
  const offset = tracks.find((track) => track.id === active)?.offset || 0;
  currentTime = Math.max(0, player.currentTime - offset);
  if (duration && currentTime >= duration) {
    player.pause();
    currentTime = duration;
  }
  updatePlayhead();
});
player.addEventListener("ended", () => setPlayState(false));

byId("download").onclick = () => {
  const data = new Blob([JSON.stringify(selected.patch, null, 2) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(data);
  const link = el("a");
  link.href = url;
  link.download = "patch-" + selected.id.replace(/[^\w-]/g, "_") + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
byId("download-zptc").onclick = () => {
  const target = { target: 0x40, patchSize: 760 };
  const codec = zoomPedalCodec.createPatch(selected.patch, "BassMatch", target, zoomHardwareCatalog);
  const url = URL.createObjectURL(new Blob([codec.raw.slice(0, codec.length)], { type: "application/octet-stream" }));
  const link = el("a");
  link.href = url;
  link.download = "patch-" + selected.id.replace(/[^\w-]/g, "_") + ".zptc";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

async function openLocalRun() {
  const run = new URLSearchParams(location.search).get("run");
  if (!run || !/^[a-zA-Z0-9_-]+$/.test(run)) return;
  const revision = ++importRevision;
  const help = byId("file-status");
  help.textContent = "Opening the local report and audio…";
  try {
    const root = "runs/" + run + "/";
    const response = await fetch(root + "report.json");
    if (!response.ok) throw new Error("Local report unavailable.");
    const incoming = parseReport(await response.json());
    const names = new Set(["reference.wav", "dry.wav"]);
    for (const candidate of incoming.candidates) {
      const file = safeName(incoming.backend === "firmware-emulator" ? candidate.firmware_file : candidate.capture_file);
      if (file) names.add(file);
    }
    const files = await Promise.all([...names].map(async (name) => {
      const wav = await fetch(root + encodeURIComponent(name));
      return wav.ok ? [name, await wav.blob()] : null;
    }));
    if (revision !== importRevision) return;
    showLocalResult(incoming, Object.fromEntries(files.filter(Boolean)), incoming.title || run);
    if (typeof incoming.audition_run === "string" && /^[a-zA-Z0-9_-]+$/.test(incoming.audition_run)) {
      const link = byId("firmware-auditions");
      link.href = "runs/" + incoming.audition_run + "/";
      link.hidden = false;
    }
  } catch (error) {
    if (revision === importRevision) help.textContent = error.message || "Could not open the local report.";
  }
}

window.addEventListener("resize", () => tracks.forEach(drawTrack));
openLocalRun();
