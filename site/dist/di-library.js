"use strict";

(() => {
  const cleanButton = byId("library-dry");
  const wetButton = byId("library-wet");
  const player = byId("library-player");
  const chooser = byId("library-clip");
  const status = byId("library-status");
  const { sampleRate, maxSeconds, decode, extract, encodeWav } = zoomBrowserAudio;
  const audioExtension = /\.(wav|mp3|flac|m4a|aac|ogg|opus|aif|aiff|webm)$/i;

  let entries = [];
  let input = null;
  let inputRevision = 0;
  let patch = selected;
  let worker = null;
  let cleanUrl = "";
  let wetUrl = "";
  let instrumentLabel = "";
  let mode = "wet";
  let mediaMode = null;
  let seekOnLoad = null;
  let pausedWet = null;

  function updateButtons() {
    cleanButton.disabled = !cleanUrl;
    wetButton.disabled = !wetUrl;
    cleanButton.setAttribute("aria-pressed", String(mode === "clean"));
    wetButton.setAttribute("aria-pressed", String(mode === "wet"));
  }

  function fileLabel(file) {
    return ((file.webkitRelativePath || "").split("/").slice(1).join("/") || file.name).replace(audioExtension, "");
  }

  function setMedia(next, resume = !player.paused, position = seekOnLoad ?? player.currentTime) {
    const url = next === "clean" ? cleanUrl : wetUrl;
    mode = next;
    updateButtons();
    if (!url || player.getAttribute("src") === url) return;
    mediaMode = next;
    seekOnLoad = position;
    player.src = url;
    player.hidden = false;
    if (resume) player.play().catch(() => {});
  }

  function clearMedia() {
    player.pause();
    player.removeAttribute("src");
    player.load();
    player.hidden = true;
    mediaMode = null;
    seekOnLoad = null;
    pausedWet = null;
    for (const url of [cleanUrl, wetUrl]) if (url) URL.revokeObjectURL(url);
    cleanUrl = wetUrl = "";
    updateButtons();
  }

  function stopRender() {
    if (!worker) return;
    worker.port.terminate();
    URL.revokeObjectURL(worker.url);
    worker = null;
  }

  function derivePreview() {
    stopRender();
    if (!input) return;

    if (mediaMode === "wet" && wetUrl) {
      pausedWet = { position: seekOnLoad ?? player.currentTime, resume: !player.paused };
      player.pause();
      player.removeAttribute("src");
      player.load();
      mediaMode = null;
      seekOnLoad = pausedWet.position;
    }
    if (wetUrl) URL.revokeObjectURL(wetUrl);
    wetUrl = "";
    updateButtons();

    const source = createZoomDSP.toString() + `
      self.onmessage = ({ data }) => {
        try {
          const samples = createZoomDSP(data.rate).render(data.input, data.patch);
          postMessage({ samples }, [samples.buffer]);
        } catch (error) {
          postMessage({ error: error.message || String(error) });
        }
      };
    `;
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    const candidate = patch;
    status.textContent = "Rendering patch " + candidate.id + " on " + instrumentLabel + "…";
    let next;
    try {
      next = new Worker(url);
    } catch (error) {
      URL.revokeObjectURL(url);
      status.textContent = "Could not render this patch. The clean clip is available.";
      if (mode === "wet") setMedia("clean", false, pausedWet?.position ?? 0);
      pausedWet = null;
      return;
    }

    worker = { port: next, url };
    const finish = ({ samples, error }) => {
      if (worker?.port !== next) return;
      stopRender();
      if (error) {
        status.textContent = "Could not render patch " + candidate.id + " · " + error;
        if (mode === "wet") setMedia("clean", false, pausedWet?.position ?? 0);
        pausedWet = null;
        return;
      }
      wetUrl = URL.createObjectURL(encodeWav(samples, sampleRate));
      status.textContent = instrumentLabel + " · Patch " + candidate.id + " offline preview";
      if (mode === "wet") setMedia("wet", pausedWet?.resume ?? false, pausedWet?.position ?? 0);
      pausedWet = null;
      updateButtons();
    };
    next.onmessage = ({ data }) => finish(data);
    next.onerror = () => finish({ error: "The audio worker could not start." });
    next.postMessage({ input, patch: candidate.patch, rate: sampleRate });
  }

  async function loadClip(file) {
    const revision = ++inputRevision;
    stopRender();
    input = null;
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
      input = decoded;
      instrumentLabel = fileLabel(file) + (buffer.duration > maxSeconds ? " (first " + maxSeconds + " seconds)" : "");
      cleanUrl = URL.createObjectURL(encodeWav(input, sampleRate));
      if (mode === "clean") setMedia("clean", false, 0);
      derivePreview();
    } catch (error) {
      if (revision === inputRevision) status.textContent = error.message || "Could not open this clip.";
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
    seekOnLoad = null;
  });
  player.addEventListener("play", () => byId("audio").pause());
  byId("audio").addEventListener("play", () => player.pause());
  byId("library-folder").addEventListener("change", openEntries);
  byId("library-files").addEventListener("change", openEntries);
  chooser.addEventListener("change", () => loadClip(entries[Number(chooser.value)]));
  cleanButton.addEventListener("click", () => {
    setMedia("clean", pausedWet?.resume ?? !player.paused, pausedWet?.position ?? seekOnLoad ?? player.currentTime);
    pausedWet = null;
  });
  wetButton.addEventListener("click", () => setMedia("wet"));
  document.addEventListener("zoom-patch-selected", (event) => {
    if (event.detail === patch) return;
    patch = event.detail;
    derivePreview();
  });
})();
