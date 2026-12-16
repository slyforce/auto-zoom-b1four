"use strict";

(() => {
  const cleanButton = byId("library-dry");
  const wetButton = byId("library-wet");
  const player = byId("library-player");
  const chooser = byId("library-clip");
  const status = byId("library-status");
  const startInput = byId("library-start");
  const durationInput = byId("library-duration");
  const { maxSeconds, decode, extract, encodeWav } = zoomBrowserAudio;
  const audioExtension = /\.(wav|mp3|flac|m4a|aac|ogg|opus|aif|aiff|webm)$/i;
  player.volume = 0.4;

  let entries = [];
  let inputFile = null;
  let inputRevision = 0;
  let renderController = null;
  let patch = selected;
  let cleanUrl = "";
  let wetUrl = "";
  let mode = "clean";
  let seekOnLoad = null;
  let resumeOnLoad = false;

  function updateButtons() {
    cleanButton.disabled = !cleanUrl;
    wetButton.disabled = !inputFile || Boolean(renderController);
    cleanButton.setAttribute("aria-pressed", String(mode === "clean"));
    wetButton.setAttribute("aria-pressed", String(mode === "wet"));
  }

  function fileLabel(file) {
    return ((file.webkitRelativePath || "").split("/").slice(1).join("/") || file.name).replace(audioExtension, "");
  }

  function setMedia(next, resume = resumeOnLoad || !player.paused, position = seekOnLoad ?? player.currentTime) {
    const url = next === "clean" ? cleanUrl : wetUrl;
    mode = next;
    updateButtons();
    if (!url || player.getAttribute("src") === url) return;
    seekOnLoad = position;
    resumeOnLoad = resume;
    player.src = url;
    player.hidden = false;
  }

  function clearMedia() {
    player.pause();
    player.removeAttribute("src");
    player.load();
    player.hidden = true;
    seekOnLoad = null;
    resumeOnLoad = false;
    for (const url of [cleanUrl, wetUrl]) if (url) URL.revokeObjectURL(url);
    cleanUrl = wetUrl = "";
    updateButtons();
  }

  function cancelRender() {
    if (renderController) renderController.abort();
    renderController = null;
  }

  async function responseError(response) {
    let detail = "";
    try {
      const body = await response.json();
      detail = body.message || body.error || "";
    } catch (_) {
      try { detail = (await response.text()).trim(); } catch (_) { /* no response body */ }
    }
    return new Error(detail || `Local firmware service returned HTTP ${response.status}.`);
  }

  async function base64File(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
    }
    return btoa(binary);
  }

  async function submitRender(file, patchSteps, request) {
    const audioBase64 = await base64File(file);
    const body = JSON.stringify({ audio_base64: audioBase64, filename: file.name, patch: patchSteps,
      start_seconds: Number(startInput.value), duration_seconds: Number(durationInput.value) });
    return request("/api/render", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body
    });
  }

  async function firmwareRender() {
    if (!inputFile) return;
    cancelRender();
    const controller = new AbortController();
    renderController = controller;
    updateButtons();
    const revision = inputRevision;
    const candidate = patch;
    const previousPosition = player.currentTime || 0;
    const wasPlaying = !player.paused;
    player.pause();
    if (wetUrl) URL.revokeObjectURL(wetUrl);
    wetUrl = "";
    updateButtons();
    status.textContent = "Checking the local Ziddle firmware service…";
    const current = () => revision === inputRevision && candidate === patch && renderController === controller;
    const request = async (url, options) => {
      const response = await fetch(url, { ...options, signal: controller.signal });
      if (!response.ok) throw await responseError(response);
      return response;
    };

    try {
      const healthResponse = await request("/api/health");
      const health = await healthResponse.json();
      if (health.ok !== true || health.engine !== "ziddle") {
        throw new Error("The local service is not reporting Ziddle as its renderer.");
      }
      if (!current()) return;

      status.textContent = "Sending the selected DI bytes to Ziddle for patch " + candidate.id + "…";
      const jobResponse = await submitRender(inputFile, candidate.patch, request);
      const { job_id: jobId } = await jobResponse.json();
      if (typeof jobId !== "string" || !jobId) throw new Error("The firmware service did not return a render job ID.");
      if (!current()) return;

      while (current()) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        const pollResponse = await request("/api/render?job_id=" + encodeURIComponent(jobId));
        const job = await pollResponse.json();
        if (job.status === "queued") status.textContent = "Firmware render queued for patch " + candidate.id + "…";
        else if (job.status === "running") status.textContent = "Ziddle is rendering patch " + candidate.id + "…";
        else if (job.status === "error") throw new Error(job.message || "Ziddle could not render this patch.");
        else if (job.status === "done") {
          const audioResponse = await request("/api/render?job_id=" + encodeURIComponent(jobId) + "&audio=1");
          const audio = await audioResponse.blob();
          if (!current()) return;
          if (!audio.size) throw new Error("Ziddle returned an empty render.");
          wetUrl = URL.createObjectURL(audio);
          setMedia("wet", wasPlaying, previousPosition);
          status.textContent = "Patch " + candidate.id + " · rendered by Ziddle B1 FOUR firmware.";
          return;
        } else throw new Error("The firmware service returned an unknown job status.");
      }
    } catch (error) {
      if (error.name !== "AbortError" && current()) {
        const networkFailure = error instanceof TypeError && /fetch/i.test(error.message);
        status.textContent = networkFailure
          ? "Firmware render failed: cannot reach the local Ziddle service. Start it with scripts/zoom-match-server start."
          : "Firmware render failed: " + (error.message || "The local Ziddle service is unavailable.");
        if (mode === "wet") setMedia("clean", false, previousPosition);
      }
    } finally {
      if (renderController === controller) {
        renderController = null;
        updateButtons();
      }
    }
  }

  async function loadClip(file) {
    const revision = ++inputRevision;
    cancelRender();
    inputFile = file || null;
    clearMedia();
    if (!file) return;
    status.textContent = "Reading " + fileLabel(file) + "…";
    let context;
    try {
      context = new AudioContext();
      const buffer = await decode(context, file);
      if (revision !== inputRevision) return;
      const end = Math.min(buffer.duration, maxSeconds);
      if (end < 0.1) throw new Error("Choose a clip at least 0.1 seconds long.");
      const decoded = await extract(buffer, 0, end);
      if (revision !== inputRevision) return;
      let power = 0, peak = 0;
      for (const sample of decoded) {
        power += sample * sample;
        peak = Math.max(peak, Math.abs(sample));
      }
      const rms = Math.sqrt(power / Math.max(1, decoded.length));
      const gain = Math.min(0.08 / Math.max(rms, 1e-8), 0.35 / Math.max(peak, 1e-8));
      cleanUrl = URL.createObjectURL(encodeWav(decoded.map((sample) => sample * gain), 24000));
      setMedia("clean", false, 0);
      status.textContent = fileLabel(file) + " ready. Firmware renders use the original selected file bytes.";
      updateButtons();
    } catch (error) {
      if (revision === inputRevision) {
        inputFile = null;
        status.textContent = error.message || "Could not open this clip.";
        updateButtons();
      }
    } finally {
      if (context) context.close().catch(() => {});
    }
  }

  function openEntries(event) {
    const files = Array.from(event.target.files);
    event.target.value = "";
    if (!files.length) return;
    entries = files.filter((file) => file.type.startsWith("audio/") || audioExtension.test(file.name))
      .sort((a, b) => fileLabel(a).localeCompare(fileLabel(b), undefined, { numeric: true }));
    chooser.replaceChildren(...entries.map((file, i) => new Option(fileLabel(file), String(i))));
    chooser.disabled = !entries.length;
    if (!entries.length) {
      chooser.append(new Option("No supported audio found"));
      loadClip(null);
      status.textContent = "Choose a folder containing WAV, MP3 or other supported audio files.";
      return;
    }
    loadClip(entries[0]);
  }

  player.addEventListener("loadedmetadata", () => {
    if (seekOnLoad !== null) player.currentTime = Math.min(player.duration, seekOnLoad);
    const resume = resumeOnLoad;
    seekOnLoad = null;
    resumeOnLoad = false;
    if (resume) player.play().catch(() => {});
  });
  player.addEventListener("play", () => byId("audio").pause());
  byId("audio").addEventListener("play", () => player.pause());
  byId("library-folder").addEventListener("change", openEntries);
  byId("library-files").addEventListener("change", openEntries);
  chooser.addEventListener("change", () => loadClip(entries[Number(chooser.value)]));
  cleanButton.addEventListener("click", () => setMedia("clean"));
  wetButton.addEventListener("click", () => {
    if (wetUrl) setMedia("wet");
    else firmwareRender();
  });
  document.addEventListener("zoom-patch-selected", (event) => {
    if (event.detail === patch) return;
    patch = event.detail;
    cancelRender();
    if (wetUrl) URL.revokeObjectURL(wetUrl);
    wetUrl = "";
    if (mode === "wet" && cleanUrl) setMedia("clean", false, player.currentTime);
    status.textContent = inputFile ? "Patch changed. Select Firmware render to audition it." : status.textContent;
    updateButtons();
  });
})();
