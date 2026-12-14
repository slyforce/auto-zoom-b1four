"use strict";

const zoomBrowserAudio = (() => {
  const WORK_RATE = 24000;
  const MAX_SECONDS = 30;
  const form = byId("fit-form");
  const progress = byId("fit-progress");
  const status = byId("fit-status");
  const run = byId("fit-submit");
  const stop = byId("fit-cancel");
  const exportButton = byId("fit-export");
  const diInput = byId("fit-di");
  const style = byId("fit-style");
  const stageLabels = { compressor: "Compressor", distortion: "Overdrive", eq: "EQ", amp: "Amp", cab: "Cabinet" };
  const catalog = createZoomDSP(WORK_RATE).catalog;
  const stageControls = {};
  let current = null;
  let lastResult = null;

  function updateChainSummary() {
    const order = byId("fit-order").selectedOptions[0].textContent.split(" → ");
    const modes = new Map(Object.entries(stageControls).map(([category, { mode }]) => [stageLabels[category], mode.value]));
    const shown = order.filter((label) => modes.get(label) !== "off")
      .map((label) => modes.get(label) === "optional" ? label + " (optional)" : label);
    byId("fit-chain-summary").textContent = shown.join(" → ") || "All effects bypassed";
  }

  for (const [category, label] of Object.entries(stageLabels)) {
    const row = el("div", undefined, "fit-stage");
    const mode = el("select");
    const model = el("select");
    mode.setAttribute("aria-label", label + " mode");
    model.setAttribute("aria-label", label + " model");
    for (const name of ["Required", "Optional", "Off"]) mode.append(new Option(name, name.toLowerCase()));
    model.append(new Option(category === "cab" ? "Match the amp" : "Any supported model", ""));
    for (const name of Object.keys(catalog[category])) model.append(new Option(name, name));
    mode.addEventListener("change", () => {
      model.disabled = mode.value === "off";
      updateChainSummary();
    });
    row.append(el("span", label), mode, model);
    byId("fit-stages").append(row);
    stageControls[category] = { mode, model };
  }
  byId("fit-order").addEventListener("change", updateChainSummary);
  updateChainSummary();

  function parseTime(value) {
    value = value.trim();
    if (!value) return null;
    const items = value.split(":");
    if (items.length > 3 || !items.every((item) => /^\d+(?:[.,]\d+)?$/.test(item))) {
      throw new Error("Enter a time in seconds or mm:ss, for example 2:30.5.");
    }
    const parts = items.map((item) => Number(item.replace(",", ".")));
    if (parts.some((part, i) => !Number.isFinite(part) ||
      (i < parts.length - 1 && !Number.isInteger(part)) || (i > 0 && part >= 60))) {
      throw new Error("Enter a valid time, for example 2:30.5.");
    }
    return parts.reduce((total, part) => total * 60 + part, 0);
  }

  async function decode(context, file) {
    if (file.size > 200 * 1024 * 1024) throw new Error("Choose an audio file smaller than 200 MB.");
    try {
      return await context.decodeAudioData(await file.arrayBuffer());
    } catch {
      throw new Error("Could not decode " + file.name + ". Try a PCM WAV or MP3.");
    }
  }

  async function extract(buffer, start, end) {
    const count = Math.floor((end - start) * WORK_RATE);
    const context = new OfflineAudioContext(1, count, WORK_RATE);
    const source = context.createBufferSource();
    source.buffer = buffer;
    // The mono graph applies the browser's channel downmix and resampling.
    source.connect(context.destination);
    source.start(0, start, end - start);
    const output = await context.startRendering();
    return output.getChannelData(0).slice();
  }

  function runWorker(args, job) {
    const workerSource = [createZoomDSP, createZoomInput, runZoomFit].map(String).join("\n") + `
      self.onmessage = ({ data }) => {
        try {
          const result = runZoomFit(data, (value, message) => postMessage({type: "progress", value, message}));
          const buffers = [...new Set(Object.values(result.audio).map(audio => audio.buffer))];
          postMessage({type: "result", result}, buffers);
        } catch (error) {
          postMessage({type: "error", message: error.message || String(error)});
        }
      };
    `;
    const url = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
    return new Promise((resolve, reject) => {
      try {
        job.worker = new Worker(url);
      } catch (error) {
        URL.revokeObjectURL(url);
        reject(error);
        return;
      }
      job.cancelWorker = () => {
        job.worker.terminate();
        URL.revokeObjectURL(url);
        reject(new Error("Cancelled."));
      };
      function finish(callback, value) {
        job.worker.terminate();
        URL.revokeObjectURL(url);
        job.cancelWorker = null;
        callback(value);
      }
      job.worker.onmessage = ({ data }) => {
        if (data.type === "progress" && job === current) {
          status.textContent = data.message;
          progress.value = Math.max(progress.value, data.value);
        }
        if (data.type === "result") finish(resolve, data.result);
        if (data.type === "error") finish(reject, new Error(data.message));
      };
      job.worker.onerror = (error) => finish(reject, new Error(error.message || "The fitting worker could not start."));
      const transfer = [args.target.buffer];
      if (args.dry) transfer.push(args.dry.buffer);
      job.worker.postMessage(args, transfer);
    });
  }

  function encodeWav(samples, sampleRate) {
    const bytes = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(bytes);
    const tag = (offset, text) => Array.from(text).forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
    tag(0, "RIFF"); view.setUint32(4, bytes.byteLength - 8, true);
    tag(8, "WAVE"); tag(12, "fmt "); view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    tag(36, "data"); view.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
      const sample = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(44 + i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
    }
    return new Blob([bytes], { type: "audio/wav" });
  }

  function textBlob(content, type = "application/json") {
    return new Blob([content], { type });
  }

  function settingsText(result) {
    const lines = ["Zoom B1 FOUR / B1X FOUR", "Use the effect slots in the order shown. Bypass unused slots."];
    for (const candidate of result.candidates) {
      lines.push("", "Candidate " + candidate.id + " · fit score " + candidate.score.toFixed(3));
      candidate.patch.forEach((effect, i) => {
        const knobs = Object.entries(effect.params).map(([key, value]) => key + "=" + value).join(", ");
        lines.push((i + 1) + ". " + effect.model + "  " + knobs);
      });
      if (!candidate.patch.length) lines.push("Bypass all effects.");
    }
    return lines.join("\n") + "\n";
  }

  async function createZip(files) {
    const encoder = new TextEncoder(), chunks = [], central = [];
    let offset = 0, centralSize = 0;
    const table = Uint32Array.from({ length: 256 }, (_, i) => {
      let value = i;
      for (let j = 0; j < 8; j++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
      return value;
    });
    for (const [name, blob] of Object.entries(files)) {
      const data = new Uint8Array(await blob.arrayBuffer());
      const filename = encoder.encode(name);
      let crc = 0xffffffff;
      for (const byte of data) crc = (crc >>> 8) ^ table[(crc ^ byte) & 255];
      crc ^= 0xffffffff;
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint32(10, 0x00210000, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, filename.length, true);
      const entry = new DataView(new ArrayBuffer(46));
      entry.setUint32(0, 0x02014b50, true);
      entry.setUint16(4, 20, true); entry.setUint16(6, 20, true);
      entry.setUint32(12, 0x00210000, true);
      entry.setUint32(16, crc, true); entry.setUint32(20, data.length, true); entry.setUint32(24, data.length, true);
      entry.setUint16(28, filename.length, true);
      entry.setUint32(42, offset, true);
      chunks.push(local.buffer, filename, data);
      central.push(entry.buffer, filename);
      offset += local.byteLength + filename.length + data.length;
      centralSize += entry.byteLength + filename.length;
    }
    const end = new DataView(new ArrayBuffer(22)), count = Object.keys(files).length;
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, count, true); end.setUint16(10, count, true);
    end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
    return new Blob([...chunks, ...central, end.buffer], { type: "application/zip" });
  }

  async function startFit(event) {
    event.preventDefault();
    if (current) return;
    if (typeof AudioContext !== "function" || typeof OfflineAudioContext !== "function") {
      status.textContent = "This browser does not support local audio decoding.";
      return;
    }
    let job = null;
    let context = null;
    try {
      const selectedStart = parseTime(byId("fit-start").value) ?? 0;
      const selectedEnd = parseTime(byId("fit-end").value);
      if (selectedEnd !== null && selectedEnd - selectedStart > MAX_SECONDS) {
        throw new Error("Choose an interval of 30 seconds or less.");
      }
      const targetFile = byId("fit-target").files[0];
      if (!targetFile) throw new Error("Choose a processed bass clip first.");
      const diFile = diInput.files[0] ?? null;
      const assumedStyle = style.value;
      const budget = Number(byId("fit-effort").value);
      const assumptions = {
        order: byId("fit-order").value,
        stages: Object.fromEntries(Object.entries(stageControls).map(([category, { mode, model }]) => [
          category, { mode: mode.value, model: mode.value === "off" ? null : model.value || null }
        ]))
      };
      if (assumptions.stages.amp.mode === "off" && assumptions.stages.cab.mode === "required") {
        throw new Error("A required cabinet needs an amp. Enable the amp or change the cabinet mode.");
      }
      current = job = {};
      run.disabled = true;
      stop.hidden = false;
      progress.hidden = false;
      progress.value = 0;
      status.textContent = "Decoding audio…";
      context = new AudioContext();
      const [reference, input] = await Promise.all([
        decode(context, targetFile),
        diFile ? decode(context, diFile) : null
      ]);
      if (current !== job) return;
      const end = selectedEnd ?? Math.min(selectedStart + MAX_SECONDS, reference.duration, input?.duration ?? Infinity);
      if (selectedStart < 0 || end - selectedStart < 0.5 || end > reference.duration + 0.001) {
        throw new Error("Choose at least half a second within the processed clip.");
      }
      if (input && end > input.duration + 0.001) throw new Error("The DI ends before the selected interval. Check both file lengths.");
      const [target, dry] = await Promise.all([
        extract(reference, selectedStart, end), input ? extract(input, selectedStart, end) : null
      ]);
      if (current !== job) return;
      const output = await runWorker({
        target, dry, sampleRate: WORK_RATE, style: assumedStyle, assumptions, budget,
        sourceRange: [selectedStart, end]
      }, job);
      if (current !== job) return;
      const audioFiles = Object.fromEntries(Object.entries(output.audio).map(([name, value]) => [name, encodeWav(value, WORK_RATE)]));
      showBrowserFit(output.report, audioFiles, targetFile.name);
      lastResult = {
        ...audioFiles,
        "report.json": textBlob(JSON.stringify(output.report, null, 2)),
        "patch.json": textBlob(JSON.stringify(output.report.candidates[0].patch, null, 2)),
        "settings.txt": textBlob(settingsText(output.report), "text/plain")
      };
      exportButton.hidden = false;
      progress.value = 100;
      status.textContent = "Fit ready. Play the previews and inspect the pedal settings below.";
      byId("inspector").scrollIntoView?.({ behavior: "smooth", block: "start" });
    } catch (error) {
      if (!job || current === job) status.textContent = error.message || "Could not fit the selected audio.";
    } finally {
      if (context) context.close().catch(() => {});
      if (current === job) {
        current = null;
        run.disabled = false;
        stop.hidden = true;
        progress.hidden = true;
      }
    }
  }

  form.addEventListener("submit", startFit);
  diInput.addEventListener("change", () => { style.disabled = Boolean(diInput.files.length); });
  stop.addEventListener("click", () => {
    const job = current;
    if (!job) return;
    current = null;
    job.cancelWorker?.();
    run.disabled = false;
    stop.hidden = true;
    progress.hidden = true;
    status.textContent = "Fit cancelled.";
  });
  exportButton.addEventListener("click", async () => {
    if (!lastResult) return;
    exportButton.disabled = true;
    try {
      const url = URL.createObjectURL(await createZip(lastResult));
      const link = document.createElement("a");
      link.href = url;
      link.download = "zoom-match-results.zip";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      status.textContent = "Could not package this result. The selected patch is still available in the inspector.";
    } finally {
      exportButton.disabled = false;
    }
  });

  byId("check-midi").addEventListener("click", async () => {
    const output = byId("midi-status");
    if (typeof navigator.requestMIDIAccess !== "function") {
      output.textContent = "This browser or page does not expose Web MIDI. Check the pedal in Zoom Guitar Lab.";
      return;
    }
    try {
      const midi = await navigator.requestMIDIAccess({ sysex: false });
      const names = new Set([...midi.inputs.values(), ...midi.outputs.values()]
        .filter((port) => port.state === "connected").map((port) => port.name || port.manufacturer || "Unnamed MIDI port"));
      output.textContent = names.size ? "Available ports · " + [...names].join(", ") :
        "No MIDI ports found. Check the cable and try again.";
    } catch (error) {
      output.textContent = error.name === "NotAllowedError" ? "The browser or system denied MIDI access." :
        "Could not read the MIDI port list.";
    }
  });

  return { sampleRate: WORK_RATE, maxSeconds: MAX_SECONDS, decode, extract, encodeWav };
})();
