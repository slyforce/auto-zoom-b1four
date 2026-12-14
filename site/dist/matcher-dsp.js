/* Standalone browser implementation of zoom_match.models.
 * Keep all helpers inside the factory: callers serialize createZoomDSP with
 * Function#toString() into a file://-safe Blob worker.
 */
function createZoomDSP(sampleRate) {
  "use strict";
  const sr = Number(sampleRate);
  if (!Number.isFinite(sr) || sr <= 0) throw new RangeError("sampleRate must be positive");

  const midF = [32,40,50,63,70,80,100,120,140,150,160,180,200,220,250,300,350,400,450,500,630,800,1000,1200,1600,2000,2500,3000,3600,4000,4500,6300];
  const intRange = (lo, hi) => Array.from({length: hi - lo + 1}, (_, i) => lo + i);
  const range = (lo, hi, defaultValue, values) => {
    const p = {range: [lo, hi], default: defaultValue};
    if (values) p.values = values;
    return p;
  };
  const choices = (values, defaultValue) => ({values, default: defaultValue});

  // Same categories, exact Zoom effect names, parameter labels and inferred
  // starts as zoom_match.models.MODEL. Numeric MID-F steps / integer control
  // subsets are represented explicitly in values, where the repo does so.
  const catalog = {
    compressor: {
      "160 Comp": {parameters: {
        THRSH: range(-60,0,-24), Ratio: range(1,10,4,intRange(1,10)),
        Knee: choices(["SOFT","HARD"],"SOFT"), VOL: range(0,100,50)
      }},
      "DYN Comp": {parameters: {
        Sense: range(0,10,5), ATTCK: choices(["SLOW","FAST"],"FAST"),
        Tone: range(0,100,50), VOL: range(0,100,50)
      }}
    },
    distortion: {
      "Dark OD": {parameters: {
        Gain: range(0,100,35), ATTCK: choices(["CUT","FLAT","BOOST"],"FLAT"),
        Blend: range(0,100,70), VOL: range(0,100,50)
      }},
      BassTsDRV: {parameters: {
        Gain: range(0,100,35), Tone: range(0,100,50), BAL: range(0,100,70), VOL: range(0,100,50)
      }},
      Squeak: {parameters: {
        Gain: range(0,100,35), FLTR: range(0,100,50), VOL: range(0,100,50), DryMx: range(0,100,40)
      }}
    },
    eq: {
      BassGEQ: {parameters: {
        "50": range(-12,12,0), "120": range(-12,12,0), "400": range(-12,12,0),
        "500": range(-12,12,0), "800": range(-12,12,0), "4.5k": range(-12,12,0),
        "10k": range(-12,12,0), VOL: range(0,100,50)
      }}
    },
    amp: {
      "AMPG SVT": {parameters: {
        Bass: range(-20,20,0), "MID-F": range(32,6300,800,midF), MID: range(-20,20,0),
        Treble: range(-20,20,0), Gain: range(0,100,35,intRange(0,100)),
        Ultra: choices(["OFF","LOW","HI","BOTH","CUT"],"OFF"), VOL: range(0,100,50)
      }},
      BMAN100: {parameters: {
        Bass: range(10,100,55), "MID-F": range(32,6300,800,midF), MID: range(10,100,55),
        Treble: range(10,100,55), Gain: range(10,100,35,intRange(10,100)),
        Deep: choices(["OFF","ON"],"OFF"), VOL: range(10,100,50)
      }}
    },
    cab: {
      SVT8x10: {parameters: {
        DYN20: range(0,100,50), DYN57: range(0,100,50), Bottom: range(0,100,50), BAL: range(0,100,100)
      }},
      "FD-B4x12": {parameters: {
        DYN20: range(0,100,50), DYN57: range(0,100,50), Bottom: range(0,100,50), BAL: range(0,100,100)
      }}
    }
  };

  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const norm = (v, lo, hi) => clamp((Number(v) - lo) / (hi - lo), 0, 1);
  const param = (p, key, fallback) => Object.prototype.hasOwnProperty.call(p, key) ? p[key] : fallback;

  function filter(x, kind, frequency, gainDb, q) {
    const f = clamp(Number(frequency), 20, sr * 0.475);
    const w0 = 2 * Math.PI * f / sr;
    const cos = Math.cos(w0), sin = Math.sin(w0);
    let b0, b1, b2, a0, a1, a2;
    if (kind === "peak") {
      // scipy.signal.iirpeak's second-order peak design.
      const bandwidth = w0 / q;
      const beta = Math.tan(bandwidth / 2);
      const poleScale = 1 / (1 + beta);
      b0 = 1 - poleScale; b1 = 0; b2 = -b0;
      a0 = 1; a1 = -2 * poleScale * cos; a2 = 2 * poleScale - 1;
      const scale = Math.pow(10, Number(gainDb) / 20) - 1;
      const y = new Float64Array(x.length);
      let x1 = 0, x2 = 0, z1 = 0, z2 = 0;
      for (let i = 0; i < x.length; i++) {
        const v = x[i];
        const bp = b0 * v + b1 * x1 + b2 * x2 - a1 * z1 - a2 * z2;
        y[i] = v + scale * bp;
        x2 = x1; x1 = v; z2 = z1; z1 = bp;
      }
      return y;
    }
    // SciPy butter(2, f, fs=sr) uses a bilinear transform and prewarped cutoff.
    const k = Math.tan(Math.PI * f / sr), k2 = k * k, sqrt2 = Math.SQRT2;
    const den = 1 + sqrt2 * k + k2;
    if (kind === "lowpass") {
      b0 = k2 / den; b1 = 2 * b0; b2 = b0;
    } else if (kind === "highpass") {
      b0 = 1 / den; b1 = -2 * b0; b2 = b0;
    } else {
      throw new TypeError("Unsupported filter kind: " + kind);
    }
    a1 = 2 * (k2 - 1) / den;
    a2 = (1 - sqrt2 * k + k2) / den;
    const y = new Float64Array(x.length);
    let x1 = 0, x2 = 0, z1 = 0, z2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = x[i];
      const out = b0 * v + b1 * x1 + b2 * x2 - a1 * z1 - a2 * z2;
      y[i] = out;
      x2 = x1; x1 = v; z2 = z1; z1 = out;
    }
    return y;
  }

  function eqBand(x, freq, db) {
    return db === 0 ? x : filter(x, "peak", freq, db, 0.72);
  }

  function compress(x, thresholdDb, ratio, attack, release) {
    const n = x.length;
    if (n === 0) return new Float64Array(0);
    const eps = 1e-10;
    const aa = Math.exp(-1 / Math.max(1, attack * sr));
    const ar = Math.exp(-1 / Math.max(1, release * sr));
    const target = new Float64Array(n);
    let env2 = 0;
    for (let i = 0; i < n; i++) {
      env2 = (1 - aa) * x[i] * x[i] + aa * env2;
      const env = Math.sqrt(Math.max(env2, eps));
      const level = 20 * Math.log10(env + eps);
      const over = Math.max(0, level - thresholdDb);
      const gainDb = -over * (1 - 1 / Math.max(1, ratio));
      target[i] = Math.pow(10, gainDb / 20);
    }
    const y = new Float64Array(n);
    let gain = target[0]; // scipy lfilter's initial condition zi=ar*gain[0]
    for (let i = 0; i < n; i++) {
      gain = (1 - ar) * target[i] + ar * gain;
      y[i] = x[i] * gain;
    }
    return y;
  }

  function drive(x, gain, tone, flavor) {
    const g = 1 + 24 * gain * gain;
    const shaped = new Float64Array(x.length);
    for (let i = 0; i < x.length; i++) {
      const v = x[i];
      if (flavor === "rat") shaped[i] = Math.atan(g * v) * (2 / Math.PI);
      else if (flavor === "ts") shaped[i] = Math.tanh(g * v) / Math.tanh(g);
      else shaped[i] = Math.tanh(g * v + 0.12 * g * v * v) / Math.tanh(g);
    }
    return filter(shaped, "lowpass", 600 + 9000 * tone, 0, 0.8);
  }

  const volume = value => Math.pow(10, (Number(value) - 50) / 40);
  function apply(category, model, p, x) {
    let y;
    if (category === "compressor") {
      if (model === "160 Comp") {
        const thr = Number(param(p, "THRSH", -24)), ratio = Number(param(p, "Ratio", 4));
        y = compress(x, thr, ratio, 0.012, 0.11);
        if (param(p, "Knee", "SOFT") === "SOFT") {
          const y2 = compress(x, thr + 4, Math.max(1, ratio * 0.65), 0.012, 0.11);
          for (let i = 0; i < y.length; i++) y[i] = 0.65 * y[i] + 0.35 * y2[i];
        }
        const v = volume(param(p, "VOL", 50));
        for (let i = 0; i < y.length; i++) y[i] *= v;
        return y;
      }
      const sense = norm(param(p, "Sense", 5), 0, 10);
      y = compress(x, -34 + 28 * (1 - sense), 1 + sense * 5,
        param(p, "ATTCK", "FAST") === "FAST" ? 0.003 : 0.025, 0.16);
      const tone = norm(param(p, "Tone", 50), 0, 100);
      y = filter(y, "lowpass", 1800 + tone * 15000, 0, 0.8);
      const v = volume(param(p, "VOL", 50));
      for (let i = 0; i < y.length; i++) y[i] *= v;
      return y;
    }

    if (category === "distortion") {
      const gain = norm(param(p, "Gain", 35), 0, 100);
      let wet, mix;
      if (model === "BassTsDRV") {
        wet = drive(x, gain, norm(param(p, "Tone", 50), 0, 100), "ts");
        mix = norm(param(p, "BAL", 70), 0, 100);
      } else if (model === "Squeak") {
        wet = drive(x, gain, 1 - norm(param(p, "FLTR", 50), 0, 100), "rat");
        mix = 1 - norm(param(p, "DryMx", 40), 0, 100);
      } else {
        const tone = ({CUT: 0.28, FLAT: 0.58, BOOST: 0.88})[param(p, "ATTCK", "FLAT")] ?? 0.58;
        wet = drive(x, gain, tone, "bass");
        mix = norm(param(p, "Blend", 70), 0, 100);
      }
      y = new Float64Array(x.length);
      const v = volume(param(p, "VOL", 50));
      for (let i = 0; i < x.length; i++) y[i] = (x[i] * (1 - mix) + wet[i] * mix) * v;
      return y;
    }

    if (category === "eq") {
      y = x;
      for (const [key, freq] of [["50",50],["120",120],["400",400],["500",500],["800",800],["4.5k",4500],["10k",10000]]) {
        y = eqBand(y, freq, Number(param(p, key, 0)));
      }
      y = new Float64Array(y);
      const v = volume(param(p, "VOL", 50));
      for (let i = 0; i < y.length; i++) y[i] *= v;
      return y;
    }

    if (category === "amp") {
      if (model === "BMAN100") {
        const bass = (Number(param(p, "Bass", 55)) - 55) * 0.18;
        const mid = (Number(param(p, "MID", 55)) - 55) * 0.18;
        const treble = (Number(param(p, "Treble", 55)) - 55) * 0.18;
        const gain = norm(param(p, "Gain", 35), 10, 100);
        y = eqBand(x, 100, bass);
        y = eqBand(y, Number(param(p, "MID-F", 800)), mid);
        y = eqBand(y, 4000, treble);
        y = drive(y, gain * 0.65, 0.65, "bass");
        if (param(p, "Deep", "OFF") === "ON") y = eqBand(y, 75, 4);
      } else {
        y = eqBand(x, 100, Number(param(p, "Bass", 0)));
        y = eqBand(y, Number(param(p, "MID-F", 800)), Number(param(p, "MID", 0)));
        y = eqBand(y, 4500, Number(param(p, "Treble", 0)));
        const gain = norm(param(p, "Gain", 35), 0, 100);
        if (gain > 0.04) y = drive(y, gain * 0.72, 0.68, "bass");
        const ultra = param(p, "Ultra", "OFF");
        if (ultra === "LOW" || ultra === "BOTH") y = eqBand(y, 80, 3.5);
        if (ultra === "HI" || ultra === "BOTH") y = eqBand(y, 3500, 3.5);
        if (ultra === "CUT") y = eqBand(y, 800, -4);
      }
      y = new Float64Array(y);
      const v = volume(param(p, "VOL", 50));
      for (let i = 0; i < y.length; i++) y[i] *= v;
      return y;
    }

    if (category === "cab") {
      y = filter(x, "highpass", model === "SVT8x10" ? 32 : 38, 0, 0.8);
      y = filter(y, "lowpass", model === "SVT8x10" ? 8500 : 7000, 0, 0.8);
      const bottom = norm(param(p, "Bottom", 50), 0, 100);
      y = eqBand(y, 95, (bottom - 0.5) * 8);
      const mic20 = norm(param(p, "DYN20", 50), 0, 100);
      const mic57 = norm(param(p, "DYN57", 50), 0, 100);
      y = eqBand(y, 2500, (mic57 - 0.5) * 5);
      y = eqBand(y, 180, (mic20 - 0.5) * 2);
      const mix = norm(param(p, "BAL", 100), 0, 100);
      const out = new Float64Array(x.length);
      for (let i = 0; i < x.length; i++) out[i] = x[i] * (1 - mix) + y[i] * mix;
      return out;
    }
    throw new RangeError("Unsupported model category: " + category);
  }

  function render(audio, patch) {
    if (!(audio instanceof Float32Array) && !(audio instanceof Float64Array)) {
      throw new TypeError("audio must be a Float32Array or Float64Array");
    }
    if (!Array.isArray(patch)) throw new TypeError("patch must be an ordered array of effect objects");
    // Keep intermediate DSP in float64 like models.py; cast once at the output.
    let out = new Float64Array(audio);
    for (let i = 0; i < out.length; i++) {
      if (!Number.isFinite(out[i])) throw new TypeError("audio must contain only finite samples");
    }
    for (const step of patch) {
      if (step.bypass === true) continue;
      const specs = catalog[step.category];
      const modelSpec = specs && specs[step.model];
      if (!modelSpec) throw new RangeError("Unknown model: " + step.category + "/" + step.model);
      const params = step.params || {};
      const allowed = modelSpec.parameters;
      for (const [key, value] of Object.entries(params)) {
        const meta = allowed[key];
        if (!meta) throw new RangeError("Unknown parameter: " + step.model + "." + key);
        // Older reports may contain MID-F values from the previous search grid.
        if (meta.values && key !== "MID-F" && !meta.values.includes(value)) {
          throw new RangeError(step.model + "." + key + " must be one of " + meta.values.join(", "));
        }
        if (meta.range && (typeof value !== "number" || !Number.isFinite(value) || value < meta.range[0] || value > meta.range[1])) {
          throw new RangeError(step.model + "." + key + " is outside [" + meta.range.join(", ") + "]");
        }
      }
      out = apply(step.category, step.model, params, out);
    }
    return new audio.constructor(out);
  }

  return {catalog, render};
}
