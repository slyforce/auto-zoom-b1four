"use strict";

function runZoomFit(input, progress) {
  const { sampleRate, style, budget } = input;
  const { catalog, render } = createZoomDSP(sampleRate);
  const preparation = createZoomInput(sampleRate);
  const isPaired = input.dry !== null;
  let dry, target, targetLag;
  progress(0, isPaired ? "Aligning the recordings…" : "Estimating bass notes…");
  if (isPaired) {
    ({ dry, target, lagSamples: targetLag } = preparation.align(input.dry, input.target, 0.5));
  } else {
    target = input.target;
    dry = preparation.syntheticDI(target, style);
    targetLag = 0;
  }
  if (dry.length < sampleRate * 0.5 || dry.length !== target.length) {
    throw new Error("Choose at least half a second of overlapping bass audio.");
  }

  function rms(audio, start = 0, end = audio.length) {
    let power = 0;
    for (let i = start; i < end; i++) power += audio[i] ** 2;
    return Math.sqrt(power / Math.max(1, end - start));
  }

  if (Math.min(rms(dry), rms(target)) < 0.00001) {
    throw new Error("The DI or reference is silent in this interval.");
  }

  const edges = [25, 45, 70, 105, 150, 210, 300, 425, 600, 850, 1200, 1700,
    2400, 3400, 4800, 6800, 9600, sampleRate / 2 + 1];
  const transforms = [1024, 4096].map((size) => {
    const reverse = new Uint16Array(size), window = new Float64Array(size);
    const cos = new Float64Array(size / 2), sin = new Float64Array(size / 2);
    const bands = new Uint8Array(size / 2);
    let band = 0;
    for (let i = 0, j = 0; i < size; i++) {
      reverse[i] = j;
      window[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (size - 1));
      let bit = size >> 1;
      while (j & bit) { j ^= bit; bit >>= 1; }
      j ^= bit;
      if (i < size / 2) {
        cos[i] = Math.cos(2 * Math.PI * i / size);
        sin[i] = -Math.sin(2 * Math.PI * i / size);
        while (i * sampleRate / size >= edges[band + 1]) band++;
        bands[i] = band;
      }
    }
    const re = new Float64Array(size), im = new Float64Array(size);
    return function spectrum(audio, center) {
      im.fill(0);
      for (let i = 0; i < size; i++) re[reverse[i]] = (audio[center - size / 2 + i] || 0) * window[i];
      for (let width = 2; width <= size; width *= 2) {
        const half = width / 2, step = size / width;
        for (let start = 0; start < size; start += width) {
          for (let i = 0; i < half; i++) {
            const a = start + i, b = a + half, c = i * step;
            const r = re[b] * cos[c] - im[b] * sin[c];
            const m = re[b] * sin[c] + im[b] * cos[c];
            re[b] = re[a] - r; im[b] = im[a] - m;
            re[a] += r; im[a] += m;
          }
        }
      }
      const result = new Float64Array(edges.length - 1);
      const minBin = Math.ceil(edges[0] * size / sampleRate);
      for (let i = minBin; i < size / 2; i++) result[bands[i]] += (re[i] ** 2 + im[i] ** 2) / size ** 2;
      return result;
    };
  });

  function features(audio, start, end) {
    const count = Math.max(2, Math.min(7, Math.ceil((end - start) / (sampleRate * 0.18))));
    const spectrum = new Float64Array(edges.length - 1), levels = [];
    let power = 0;
    for (let i = 0; i < count; i++) {
      const center = Math.floor(start + (i + 0.5) * (end - start) / count);
      const localRms = rms(audio, Math.max(start, center - 480), Math.min(end, center + 480));
      levels.push(localRms);
      power += localRms ** 2;
      for (const fft of transforms) {
        const bins = fft(audio, center);
        for (let j = 0; j < bins.length; j++) spectrum[j] += bins[j];
      }
    }
    const total = spectrum.reduce((a, b) => a + b, 0);
    const floor = Math.max(total * 0.00001, 1e-10);
    const level = Math.sqrt(power / count);
    return {
      spectral: spectrum.map((p) => Math.log((p + floor) / (total + floor))),
      level: Math.log(level + 0.0005),
      envelope: levels.map((value) => Math.log((value + 0.0005) / (level + 0.0005)))
    };
  }

  function distance(a, b) {
    let spectral = 0, envelope = 0, normalization = 0;
    for (let i = 0; i < a.spectral.length; i++) {
      const weight = i <= 5 ? 1.15 : i <= 12 ? 0.85 : 0.45;
      spectral += weight * Math.abs(a.spectral[i] - b.spectral[i]);
      normalization += weight;
    }
    for (let i = 0; i < a.envelope.length; i++) envelope += Math.abs(a.envelope[i] - b.envelope[i]);
    return 0.72 * spectral / normalization
      + 0.19 * Math.abs(a.level - b.level)
      + (isPaired ? 0.17 : 0.08) * envelope / a.envelope.length;
  }

  const blocks = Math.max(1, Math.ceil(dry.length / (1.25 * sampleRate)));
  const intervals = Array.from({ length: blocks }, (_, i) => {
    const start = Math.floor(dry.length * i / blocks), end = Math.floor(dry.length * (i + 1) / blocks);
    return { start, end, rms: Math.min(rms(dry, start, end), rms(target, start, end)) };
  });
  const peak = Math.max(...intervals.map((pair) => pair.rms));
  const usable = intervals.filter((pair) => pair.rms >= Math.max(1e-5, peak * 0.12));
  if (!usable.length) throw new Error("There are no jointly active bass notes in this interval.");
  const heldout = usable.length >= 3 ? usable.pop() : null;
  const training = [];
  const windowCount = Math.min(3, usable.length);
  for (let i = 0; i < windowCount; i++) {
    const group = usable.slice(Math.floor(i * usable.length / windowCount), Math.floor((i + 1) * usable.length / windowCount));
    training.push(group.reduce((a, b) => a.rms >= b.rms ? a : b));
  }
  function prepareWindow({ start, end }) {
    const warmup = Math.max(0, start - Math.round(0.25 * sampleRate));
    return {
      source: dry.subarray(warmup, end), start: start - warmup, end: end - warmup,
      reference: features(target.subarray(warmup, end), start - warmup, end - warmup)
    };
  }
  const windows = training.map(prepareWindow), holdoutWindows = heldout ? [prepareWindow(heldout)] : [];

  function evaluate(patch, sections) {
    let total = 0;
    for (const section of sections) {
      const rendered = patch.length ? render(section.source, patch) : section.source;
      const actual = features(rendered, section.start, section.end);
      let clipped = 0;
      for (let i = section.start; i < section.end; i++) if (Math.abs(rendered[i]) >= 0.999) clipped++;
      total += distance(actual, section.reference) + 0.15 * clipped / (section.end - section.start);
    }
    return total / sections.length;
  }

  const orders = {
    "eq-before-amp": ["compressor", "distortion", "eq", "amp", "cab"],
    "eq-before-drive": ["compressor", "eq", "distortion", "amp", "cab"],
    "eq-after-amp": ["compressor", "distortion", "amp", "eq", "cab"]
  };
  const orderName = input.assumptions?.order ?? "eq-before-amp";
  if (!Object.hasOwn(orders, orderName)) throw new Error("Choose a supported effect order.");
  const order = orders[orderName];
  const stages = {};
  const options = {};
  for (const kind of order) {
    const option = input.assumptions?.stages?.[kind];
    const mode = option?.mode ?? "required";
    const model = mode === "off" ? null : option?.model ?? null;
    if (!["required", "optional", "off"].includes(mode) ||
        (model !== null && !Object.hasOwn(catalog[kind], model))) {
      throw new Error("Choose a supported model and mode for " + kind + ".");
    }
    stages[kind] = { mode, model };
    const models = model ? [model] : Object.keys(catalog[kind]);
    options[kind] = mode === "off" ? [null] : mode === "optional" ? [null, ...models] : models;
  }
  const matchingCab = { "AMPG SVT": "SVT8x10", BMAN100: "FD-B4x12" };
  if (stages.amp.mode === "off" && stages.cab.mode === "required") {
    throw new Error("A required cabinet needs an amp. Enable the amp or change the cabinet mode.");
  }
  const topologies = new Map();
  for (const compressor of options.compressor) {
    for (const distortion of options.distortion) {
      for (const eq of options.eq) {
        for (const amp of options.amp) {
          for (const cab of options.cab) {
            if (cab && !amp) continue;
            if (cab && !stages.cab.model && cab !== matchingCab[amp]) continue;
            const chosen = { compressor, distortion, eq, amp, cab };
            const chain = order.filter((kind) => chosen[kind]).map((kind) => [kind, chosen[kind]]);
            topologies.set(JSON.stringify(chain), chain);
          }
        }
      }
    }
  }

  function space(topology) {
    const controls = [];
    const template = topology.map(([category, model], slot) => {
      const params = {};
      for (const [name, spec] of Object.entries(catalog[category][model].parameters)) {
        const values = spec.values ?? Array.from({ length: spec.range[1] - spec.range[0] + 1 }, (_, idx) => spec.range[0] + idx);
        params[name] = spec.default;
        controls.push({ name, slot, values, start: values.indexOf(spec.default) });
      }
      return { category, model, params };
    });
    function patch(vector) {
      const copy = template.map((item) => ({ ...item, params: { ...item.params } }));
      controls.forEach(({ name, slot, values }, i) => { copy[slot].params[name] = values[vector[i]]; });
      return copy;
    }
    return { controls, patch, best: null, trials: new Map() };
  }

  let state = 0x564f31, evaluations = 0;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  function evaluateVector(domain, vector) {
    const key = vector.join(",");
    if (domain.trials.has(key) || evaluations >= budget) return false;
    const score = evaluate(domain.patch(vector), windows);
    const trial = { vector, score };
    domain.trials.set(key, trial);
    if (!domain.best || score < domain.best.score) domain.best = trial;
    evaluations++;
    if (evaluations % 15 === 0) progress(8 + 86 * evaluations / budget, "Scored " + evaluations + " settings…");
    return true;
  }
  function perturb(domain, center, width, count) {
    const changed = center.slice();
    for (let i = 0; i < count; i++) {
      const j = Math.floor(random() * changed.length);
      const max = domain.controls[j].values.length - 1;
      const radius = Math.max(1, Math.round(width * max));
      const delta = Math.ceil(random() * radius) * (random() < 0.5 ? -1 : 1);
      changed[j] = Math.max(0, Math.min(max, changed[j] + delta));
    }
    return changed;
  }
  const domains = Array.from(topologies.values(), space);
  if (budget < domains.length) throw new Error("The search budget is too small to try every allowed chain.");
  for (const domain of domains) evaluateVector(domain, domain.controls.map((knob) => knob.start));
  const sorted = () => domains.filter((d) => d.best).sort((a, b) => a.best.score - b.best.score);
  const warmupBudget = Math.min(budget, domains.length * 2);
  for (const domain of sorted()) {
    if (evaluations >= warmupBudget || !domain.controls.length) continue;
    for (let retry = 0; retry < 5; retry++) {
      if (evaluateVector(domain, perturb(domain, domain.best.vector, 0.44, 4))) break;
    }
  }
  let beam = sorted().filter((d) => d.controls.length).slice(0, 12);
  for (let rounds = 0; evaluations < budget && rounds < budget && beam.length; rounds++) {
    const before = evaluations;
    for (const domain of beam) {
      const fraction = evaluations / budget;
      const width = Math.max(0.015, 0.38 * (1 - fraction));
      for (let retry = 0; retry < 12; retry++) {
        const vector = perturb(domain, domain.best.vector, width, fraction > 0.82 ? 1 : 3);
        if (evaluateVector(domain, vector) || evaluations >= budget) break;
      }
      if (evaluations >= budget) break;
    }
    if (evaluations === before) break;
    if (evaluations >= budget * 0.69) beam = beam.sort((a, b) => a.best.score - b.best.score).slice(0, 5);
  }
  progress(96, "Rendering the best candidates…");
  const chains = sorted().slice(0, 5), winner = chains[0];
  const variations = [...winner.trials.values()].filter((trial) => trial !== winner.best)
    .sort((a, b) => a.score - b.score).slice(0, 5);
  const results = [
    ...chains.map((domain) => ({ domain, trial: domain.best, kind: "chain" })),
    ...variations.map((trial) => ({ domain: winner, trial, kind: "variation" }))
  ];
  const audio = { "dry.wav": dry, "reference.wav": target };
  const candidates = results.map(({ domain, trial, kind }, i) => {
    const patch = domain.patch(trial.vector);
    const id = String(i + 1).padStart(2, "0"), file = "preview-" + id + ".wav";
    audio[file] = render(dry, patch);
    return { id, patch, score: trial.score, candidate_kind: kind,
      validation_score: heldout ? evaluate(patch, holdoutWindows) : null, preview_file: file };
  });

  return {
    audio,
    report: {
      format_version: 1, backend: "offline-surrogate", engine: "browser",
      score_method: "Weighted band spectra, RMS level and envelope",
      sample_rate: sampleRate, input_mode: isPaired ? "paired-di" : "synthetic-" + style,
      assumptions: {
        order: orderName, stages, search_budget: budget,
        input: isPaired ? "paired-di" : style, source_range_seconds: input.sourceRange
      },
      target_lag_samples: targetLag, evaluations, chains_screened: domains.length,
      lag_convention: "positive means the target is delayed relative to the DI",
      source_excerpt_seconds: input.sourceRange,
      clean_score: evaluate([], windows),
      clean_validation_score: heldout ? evaluate([], holdoutWindows) : null,
      training_windows_samples: training.map(({ start, end }) => [start, end]),
      validation_window_samples: heldout ? [heldout.start, heldout.end] : null,
      candidates
    }
  };
}
