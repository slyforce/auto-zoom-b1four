"use strict";

// Capture ranking uses alignment and descriptive features only. Pedal audio
// rendering remains server side through the Ziddle render API.
function createZoomInput(rate) {
  function rms(samples, start = 0, end = samples.length) {
    let sum = 0;
    for (let i = start; i < end; i++) sum += samples[i] * samples[i];
    return Math.sqrt(sum / Math.max(1, end - start));
  }
  function align(reference, samples, seconds = 2) {
    const limit = Math.min(Math.floor(rate * seconds), samples.length - Math.floor(rate * 0.5));
    const stride = Math.max(1, Math.floor(rate / 4000));
    const coarseLagStep = Math.max(stride, Math.floor(rate / 200));
    let bestLag = 0, best = -Infinity;
    const scoreLag = (lag) => {
      const a = Math.max(0, -lag), b = Math.max(0, lag);
      const n = Math.min(reference.length - a, samples.length - b, rate * 4);
      if (n <= 0) return -Infinity;
      let dot = 0, aa = 0, bb = 0;
      for (let i = 0; i < n; i += stride) {
        const x = reference[a + i], y = samples[b + i];
        dot += x * y; aa += x * x; bb += y * y;
      }
      return Math.abs(dot) / Math.sqrt(Math.max(1e-20, aa * bb));
    };
    // A dense scan over every possible 6-sample shift performed hundreds of
    // millions of multiply-adds for a 30-second capture. Find a coarse peak,
    // then refine only nearby sample offsets.
    for (let lag = -limit; lag <= limit; lag += coarseLagStep) {
      const score = scoreLag(lag);
      if (score > best) { best = score; bestLag = lag; }
    }
    const boundaryScore = scoreLag(limit);
    if (boundaryScore > best) { best = boundaryScore; bestLag = limit; }
    const coarseBest = bestLag;
    const refineStart = Math.max(-limit, coarseBest - coarseLagStep);
    const refineEnd = Math.min(limit, coarseBest + coarseLagStep);
    for (let lag = refineStart; lag <= refineEnd; lag += stride) {
      const score = scoreLag(lag);
      if (score > best) { best = score; bestLag = lag; }
    }
    return { lagSamples: bestLag };
  }
  return { align, rms };
}

function createZoomScore(rate) {
  const { rms } = createZoomInput(rate);
  function features(samples, start, end) {
    const count = end - start;
    let mean = 0, low = 0, high = 0;
    for (let i = start; i < end; i++) {
      mean += samples[i] * samples[i];
      if ((i - start) % 4 === 0) low += samples[i] * samples[i];
      if ((i - start) % 2 === 0) high += samples[i] * samples[i];
    }
    return [Math.log(Math.max(1e-10, Math.sqrt(mean / Math.max(1,count)))),
      Math.log(Math.max(1e-10, Math.sqrt(low / Math.max(1,Math.ceil(count/4))))),
      Math.log(Math.max(1e-10, Math.sqrt(high / Math.max(1,Math.ceil(count/2)))))];
  }
  function distance(a,b) { return a.reduce((s,x,i)=>s+Math.abs(x-b[i]),0)/a.length; }
  return { rms, features, distance };
}

function compareZoomCaptures(reference, captures, rate) {
  const { align } = createZoomInput(rate);
  const { rms, features, distance } = createZoomScore(rate, { levelWeight: 0, envelopeWeight: 0.17 });
  if (reference.length < rate * 0.5 || rms(reference) < 1e-5) {
    throw new Error("Choose an audible reference of at least half a second.");
  }

  let start = 0, end = reference.length;
  const aligned = captures.map(({ file, samples }) => {
    if (samples.length < rate * 0.5 || rms(samples) < 1e-5) {
      throw new Error(file + " is silent or shorter than half a second.");
    }
    const { lagSamples } = align(reference, samples, 2);
    start = Math.max(start, -lagSamples);
    end = Math.min(end, samples.length - lagSamples);
    return { file, samples, lagSamples };
  });
  const count = end - start;
  if (count < Math.max(rate * 0.5, reference.length * 0.8)) {
    throw new Error("The captures share less than 80% of the reference (or half a second) after alignment. Trim long lead-ins and record the full phrase.");
  }

  const target = reference.subarray(start, end);
  const windows = [];
  for (let offset = 0; offset < count; offset += rate) {
    const stop = Math.min(count, offset + rate);
    if (stop - offset < rate * 0.2 || rms(target, offset, stop) < 1e-5) continue;
    windows.push({ offset, stop, reference: features(target, offset, stop) });
  }
  if (!windows.length) throw new Error("The shared reference interval has no audible comparison windows.");

  const results = aligned.map(({ file, samples, lagSamples }) => {
    const audio = samples.subarray(start + lagSamples, end + lagSamples);
    const level = Math.max(1e-8, rms(audio));
    if (level < 1e-5) throw new Error(file + " is silent in the shared comparison interval.");
    const total = windows.reduce((sum, { offset, stop, reference }) => {
      return sum + distance(features(audio, offset, stop), reference);
    }, 0);
    return {
      capture_file: file,
      lag_samples: lagSamples,
      level_difference_db: 20 * Math.log10(level / rms(target)),
      score: total / windows.length
    };
  });

  return {
    results,
    reference_overlap: { start_sample: start, end_sample: end, samples: count, sample_rate: rate }
  };
}

(() => {
  const form = byId("capture-form");
  const filesInput = byId("capture-files");
  const confirm = byId("capture-confirm");
  const rank = byId("capture-rank");
  const download = byId("capture-export");
  const filenames = byId("capture-filenames");
  const status = byId("capture-status");
  const { sampleRate, maxSeconds, decode, extract, createZip } = zoomBrowserAudio;
  let revision = 0;
  let busy = false;
  let exportFiles;

  function ready() {
    return report && report.backend !== "measured-pedal" && objects.has("reference.wav");
  }

  function possibleCaptures() {
    const candidates = report.candidates.map((candidate) => [safeName(candidate.id + ".wav"), candidate])
      .filter(([name]) => name && !["reference.wav", "dry.wav"].includes(name.toLowerCase()));
    if (!candidates.some(([name]) => name.toLowerCase() === "bypass.wav")) {
      candidates.push(["bypass.wav", { id: "bypass", patch: [] }]);
    }
    return new Map(candidates.map(([name, candidate]) => [name.toLowerCase(), candidate]));
  }

  function update() {
    rank.disabled = busy || !ready() || !filesInput.files.length || !confirm.checked;
    filenames.textContent = ready()
      ? "Name each WAV for its candidate ID. The available names are " + [...possibleCaptures().keys()].join(", ") + "."
      : report.backend === "measured-pedal"
        ? "Reopen the candidate report and reference WAV to compare another set of recordings."
        : "Open a candidate report with its reference.wav, or generate candidates above.";
  }

  document.addEventListener("zoom-report-loaded", () => {
    revision++;
    form.reset();
    exportFiles = null;
    download.hidden = true;
    status.textContent = "";
    update();
  });
  form.addEventListener("change", update);
  update();

  function compareInWorker(reference, captures) {
    const source = [createZoomInput, createZoomScore, compareZoomCaptures].map(String).join("\n") + `
      self.onmessage = ({ data }) => {
        try {
          postMessage(compareZoomCaptures(data.reference, data.captures, data.rate));
        } catch (error) {
          postMessage({ error: error.message || String(error) });
        }
      };
    `;
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    return new Promise((resolve, reject) => {
      let worker;
      const cleanup = () => {
        worker?.terminate();
        URL.revokeObjectURL(url);
      };
      try {
        worker = new Worker(url);
        worker.onmessage = ({ data }) => {
          cleanup();
          data.error ? reject(new Error(data.error)) : resolve(data);
        };
        worker.onerror = (error) => {
          cleanup();
          reject(new Error(error.message || "Could not run the recording comparison."));
        };
        worker.postMessage({ reference, captures, rate: sampleRate },
          [reference.buffer, ...captures.map(({ samples }) => samples.buffer)]);
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (rank.disabled) return;
    const sourceReport = report;
    const sourceName = reportName;
    const sourceRevision = revision;
    const referenceFile = objects.get("reference.wav").file;
    const available = possibleCaptures();
    const files = new Map();
    const clipped = [];
    let context;
    try {
      for (const file of filesInput.files) {
        const name = file.name.toLowerCase();
        if (!available.has(name)) throw new Error(file.name + " does not match an available candidate filename.");
        if (files.has(name)) throw new Error("Choose one recording for " + name + ".");
        files.set(name, file);
      }
      busy = true;
      filesInput.disabled = confirm.disabled = true;
      update();
      status.textContent = "Reading and aligning recordings…";
      context = new AudioContext();
      const target = await decode(context, referenceFile);
      if (target.duration > maxSeconds + 0.001) throw new Error("Use a reference excerpt of 30 seconds or less.");
      const reference = await extract(target, 0, target.duration);
      const captures = [];
      for (const [file, blob] of files) {
        const decoded = await decode(context, blob);
        if (decoded.duration > maxSeconds + 4) throw new Error("Trim excess lead-in and tail from " + file + ".");
        let nearFullScale = false;
        for (let channel = 0; channel < decoded.numberOfChannels && !nearFullScale; channel++) {
          nearFullScale = decoded.getChannelData(channel).some((sample) => Math.abs(sample) >= 0.999);
        }
        if (nearFullScale) clipped.push(file);
        captures.push({ file, samples: await extract(decoded, 0, decoded.duration) });
        if (sourceRevision !== revision) return;
      }

      const { results, reference_overlap } = await compareInWorker(reference, captures);
      if (sourceRevision !== revision) return;
      const candidates = results.map((result) => {
        const { id, patch, candidate_kind } = available.get(result.capture_file);
        return { id, patch, candidate_kind, ...result, near_full_scale: clipped.includes(result.capture_file) };
      }).sort((a, b) => a.score - b.score || a.id.localeCompare(b.id));
      const measured = {
        format_version: 1,
        backend: "measured-pedal",
        engine: "browser",
        capture_source: "user-supplied-analog-recordings",
        input_mode: "reamped-di",
        proposal_input_mode: sourceReport.input_mode,
        source_excerpt_seconds: sourceReport.source_excerpt_seconds,
        score_method: "Spectral balance and relative RMS envelope, with level difference reported separately",
        sample_rate: sampleRate,
        reference_overlap,
        missing_captures: sourceReport.candidates.filter(({ id }) => !files.has((id + ".wav").toLowerCase())).map(({ id }) => id),
        candidates
      };
      const wavs = { "reference.wav": referenceFile, ...Object.fromEntries(files) };
      showLocalResult(measured, wavs, sourceName);
      exportFiles = { ...wavs, "report.json": new Blob([JSON.stringify(measured, null, 2)], { type: "application/json" }) };
      download.hidden = false;
      status.textContent = candidates.length + " pedal recording" + (candidates.length === 1 ? "" : "s") + " compared." +
        (clipped.length ? " Possible clipping in " + clipped.join(", ") + ". Check input gain." : "");
      byId("inspector").scrollIntoView?.({ behavior: "smooth", block: "start" });
    } catch (error) {
      if (sourceRevision === revision) status.textContent = error.message || "Could not compare the recordings.";
    } finally {
      if (context) context.close().catch(() => {});
      busy = false;
      filesInput.disabled = confirm.disabled = false;
      update();
    }
  });

  download.addEventListener("click", async () => {
    if (!exportFiles) return;
    download.disabled = true;
    try {
      const url = URL.createObjectURL(await createZip(exportFiles));
      const link = el("a");
      link.href = url;
      link.download = "zoom-measured-round.zip";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      status.textContent = "Could not package the measured round.";
    } finally {
      download.disabled = false;
    }
  });
})();
