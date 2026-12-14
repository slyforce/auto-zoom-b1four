/* Standalone browser helpers for the Zoom matcher input workflow. */
globalThis.createZoomInput = function createZoomInput(sampleRate) {
  "use strict";
  const sr = Number(sampleRate);
  if (!Number.isFinite(sr) || sr <= 0) throw new Error("sampleRate must be positive");

  function asFloat(input, label) {
    if (!(input instanceof Float32Array)) throw new TypeError(label + " must be a Float32Array");
    const out = new Float32Array(input.length);
    for (let i = 0; i < input.length; i++) out[i] = Number.isFinite(input[i]) ? input[i] : 0;
    return out;
  }

  function smoothEnvelope(x, hop) {
    const frame = Math.max(1, hop * 2);
    const count = Math.ceil(x.length / hop);
    const env = new Float64Array(count);
    let sum = 0;
    const squares = new Float64Array(x.length + 1);
    for (let i = 0; i < x.length; i++) squares[i + 1] = squares[i] + x[i] * x[i];
    for (let j = 0; j < count; j++) {
      const center = j * hop;
      const lo = Math.max(0, center - (frame >> 1));
      const hi = Math.min(x.length, lo + frame);
      env[j] = Math.sqrt((squares[hi] - squares[lo]) / Math.max(1, hi - lo));
      sum += env[j];
    }
    return { env, mean: sum / Math.max(1, count) };
  }

  function normalizedAbs(a, b, startA, startB, count, stride) {
    let dot = 0, aa = 0, bb = 0, meanA = 0, meanB = 0;
    let used = 0;
    for (let k = 0; k < count; k += stride) {
      const av = a[startA + k], bv = b[startB + k];
      meanA += av; meanB += bv; used++;
    }
    if (!used) return 0;
    meanA /= used; meanB /= used;
    for (let k = 0; k < count; k += stride) {
      const av = a[startA + k] - meanA, bv = b[startB + k] - meanB;
      dot += av * bv; aa += av * av; bb += bv * bv;
    }
    return aa > 1e-18 && bb > 1e-18 ? Math.abs(dot) / Math.sqrt(aa * bb) : 0;
  }

  function align(dryInput, targetInput, maxShiftSeconds) {
    const dry = asFloat(dryInput, "dry");
    const target = asFloat(targetInput, "target");
    if (!dry.length || !target.length) throw new Error("Cannot align empty audio");
    const dryPeak = dry.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    const targetPeak = target.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    if (dryPeak < 1e-7 || targetPeak < 1e-7) throw new Error("Cannot align silent audio");
    const maxShift = Math.max(0, Math.round((maxShiftSeconds == null ? 0.5 : maxShiftSeconds) * sr));
    const hop = Math.max(1, Math.round(sr * 0.005));
    const de = smoothEnvelope(dry, hop).env;
    const te = smoothEnvelope(target, hop).env;
    const maxEnvLag = Math.min(Math.ceil(maxShift / hop), de.length - 1, te.length - 1);
    let coarseLag = 0, coarseScore = -1;
    for (let lag = -maxEnvLag; lag <= maxEnvLag; lag++) {
      // Positive lag means target is delayed relative to dry.
      const ds = Math.max(0, -lag), ts = Math.max(0, lag);
      const count = Math.min(de.length - ds, te.length - ts);
      if (count < 3) continue;
      const score = normalizedAbs(de, te, ds, ts, count, 1);
      if (score > coarseScore) { coarseScore = score; coarseLag = lag; }
    }

    // Refine from a target passage with useful energy. Work on a decimated
    // excerpt to keep the exhaustive local search practical in a worker.
    const excerpt = Math.min(target.length, Math.max(Math.round(sr * 0.65), hop * 16));
    let targetStart = 0, bestEnergy = -1;
    const energyStep = Math.max(1, Math.round(sr * 0.02));
    for (let start = 0; start + Math.min(excerpt, Math.round(sr * 0.08)) <= target.length; start += energyStep) {
      const end = Math.min(target.length, start + excerpt);
      let energy = 0;
      for (let i = start; i < end; i += Math.max(1, Math.floor(sr / 4000))) energy += target[i] * target[i];
      if (energy > bestEnergy) { bestEnergy = energy; targetStart = start; }
    }
    const radius = Math.max(hop * 3, Math.round(sr * 0.02));
    const loLag = Math.max(-maxShift, coarseLag * hop - radius);
    const hiLag = Math.min(maxShift, coarseLag * hop + radius);
    let bestLag = coarseLag * hop, bestWave = -1;
    const decim = Math.max(1, Math.floor(sr / 12000));
    for (let lag = loLag; lag <= hiLag; lag += decim) {
      const dryStart = targetStart - lag;
      const d0 = Math.max(0, dryStart), t0 = Math.max(0, targetStart);
      const count = Math.min(dry.length - d0, target.length - t0, excerpt);
      if (count < Math.min(excerpt / 4, sr * 0.08)) continue;
      const score = normalizedAbs(dry, target, d0, t0, count, decim);
      if (score > bestWave) { bestWave = score; bestLag = lag; }
    }
    // Sample-accurate local refinement around the decimated maximum.
    const refineRadius = decim + 1;
    for (let lag = Math.max(-maxShift, bestLag - refineRadius); lag <= Math.min(maxShift, bestLag + refineRadius); lag++) {
      const d0 = Math.max(0, targetStart - lag), t0 = Math.max(0, targetStart);
      const count = Math.min(dry.length - d0, target.length - t0, excerpt);
      if (count < Math.min(excerpt / 4, sr * 0.08)) continue;
      const score = normalizedAbs(dry, target, d0, t0, count, Math.max(1, Math.floor(sr / 12000)));
      if (score > bestWave) { bestWave = score; bestLag = lag; }
    }
    if (bestWave < 0 || !Number.isFinite(bestWave)) throw new Error("Could not find an overlapping active passage");
    const dryStart = Math.max(0, -bestLag);
    const targetStartAligned = Math.max(0, bestLag);
    const length = Math.max(0, Math.min(dry.length - dryStart, target.length - targetStartAligned));
    return {
      dry: dry.slice(dryStart, dryStart + length),
      target: target.slice(targetStartAligned, targetStartAligned + length),
      lagSamples: bestLag
    };
  }

  function syntheticDI(targetInput, style) {
    const target = asFloat(targetInput, "target");
    const mode = style == null ? "finger" : style;
    if (mode !== "finger" && mode !== "pick") throw new Error("style must be 'finger' or 'pick'");
    const n = target.length;
    if (!n) throw new Error("Cannot synthesize DI from empty audio");
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(target[i]));
    if (peak < 1e-7) throw new Error("Cannot estimate notes from silent audio");

    // 10 ms RMS gate, with a threshold relative to the recording's active
    // envelope. Only note timing is reused; DI dynamics are standardized.
    const hop = Math.max(1, Math.round(sr * 0.01));
    const frame = Math.max(32, Math.round(sr * 0.02));
    const frames = Math.ceil(n / hop);
    const env = new Float64Array(frames);
    for (let f = 0; f < frames; f++) {
      const lo = f * hop, hi = Math.min(n, lo + frame);
      let e = 0;
      for (let i = lo; i < hi; i++) e += target[i] * target[i];
      env[f] = Math.sqrt(e / Math.max(1, hi - lo));
    }
    let maxEnv = 0;
    for (let f = 0; f < frames; f++) maxEnv = Math.max(maxEnv, env[f]);
    if (maxEnv < 1e-7) throw new Error("Cannot estimate notes from silent audio");
    const gateLevel = Math.max(maxEnv * 0.055, 2e-6);
    const active = new Uint8Array(frames);
    const pitches = new Float64Array(frames);
    for (let f = 0; f < frames; f++) active[f] = env[f] > gateLevel ? 1 : 0;

    // YIN-style difference estimate on a 12 kHz decimated signal. The pitch
    // floor reaches low B/E bass fundamentals while keeping the calculation
    // short enough for browser workers.
    const decim = Math.max(1, Math.round(sr / 12000));
    const pitchRate = sr / decim;
    const lowHz = 30, highHz = Math.min(500, pitchRate * 0.45);
    const tauMin = Math.max(2, Math.floor(pitchRate / highHz));
    const tauMax = Math.min(Math.floor(pitchRate * 0.065), Math.floor(pitchRate / lowHz));
    const pitchWindow = Math.max(Math.round(pitchRate * 0.052), tauMax * 2 + 8);
    function pitchAt(center) {
      const start = Math.max(0, Math.min(Math.floor(n / decim) - pitchWindow,
        Math.floor(center / decim - pitchWindow / 2)));
      const length = Math.min(pitchWindow, Math.floor((n - 1) / decim) - start + 1);
      if (length <= tauMax + 2) return 0;
      const data = new Float64Array(length);
      let mean = 0;
      for (let i = 0; i < length; i++) { data[i] = target[(start + i) * decim]; mean += data[i]; }
      mean /= length;
      let power = 0;
      for (let i = 0; i < length; i++) { data[i] -= mean; power += data[i] * data[i]; }
      if (power < 1e-9) return 0;
      const diff = new Float64Array(tauMax + 1);
      const cmnd = new Float64Array(tauMax + 1);
      let running = 0, bestTau = 0, bestValue = Infinity;
      for (let tau = 1; tau <= tauMax; tau++) {
        let sum = 0;
        for (let i = 0; i < length - tau; i++) { const d = data[i] - data[i + tau]; sum += d * d; }
        diff[tau] = sum;
        running += sum;
        cmnd[tau] = sum * tau / Math.max(running, 1e-15);
        if (tau >= tauMin) {
          const value = cmnd[tau];
          if (value < bestValue) { bestValue = value; bestTau = tau; }
          // Prefer the first credible minimum to avoid octave-down errors.
          if (value < 0.16) { bestTau = tau; bestValue = value; break; }
        }
      }
      if (!bestTau || bestValue > 0.58) return 0;
      let tau = bestTau;
      if (tau > tauMin && tau < tauMax) {
        const left = cmnd[tau - 1], mid = cmnd[tau], right = cmnd[tau + 1];
        const den = left - 2 * mid + right;
        if (Math.abs(den) > 1e-9) tau += 0.5 * (left - right) / den;
      }
      return tau > 0 ? pitchRate / tau : 0;
    }
    const pitchHopFrames = Math.max(1, Math.round(0.02 * sr / hop));
    for (let f = 0; f < frames; f += pitchHopFrames) {
      if (!active[f]) continue;
      const p = pitchAt(f * hop + frame / 2);
      pitches[f] = p;
      // Interpolate this estimate through the pitch-hop interval.
      const next = Math.min(frames, f + pitchHopFrames);
      for (let j = f + 1; j < next; j++) pitches[j] = p;
    }
    // Carry nearest credible pitch into active frames that had a YIN dropout.
    const valid = [];
    for (let f = 0; f < frames; f++) if (pitches[f] > 0) valid.push(f);
    if (!valid.length) throw new Error("Could not estimate a bass pitch from the target");
    for (let f = 0; f < frames; f++) {
      if (!active[f] || pitches[f] > 0) continue;
      let nearest = valid[0];
      for (let k = 1; k < valid.length; k++) {
        if (Math.abs(valid[k] - f) < Math.abs(nearest - f)) nearest = valid[k];
        else if (valid[k] > f) break;
      }
      pitches[f] = pitches[nearest];
    }
    for (let f = 0; f < frames; f++) if (pitches[f] <= 0) pitches[f] = pitches[Math.max(0, f - 1)] || pitches[valid[0]];

    const out = new Float32Array(n);
    const harmonicCount = mode === "pick" ? 14 : 10;
    const weights = new Float64Array(harmonicCount);
    const power = mode === "pick" ? 1.15 : 1.5;
    let weightSum = 0;
    for (let h = 0; h < harmonicCount; h++) { weights[h] = 1 / Math.pow(h + 1, power); weightSum += weights[h]; }
    for (let h = 0; h < harmonicCount; h++) weights[h] /= weightSum;
    const phase = new Float64Array(harmonicCount);
    let outPeak = 0;
    for (let i = 0; i < n; i++) {
      const frameIndex = Math.min(frames - 1, Math.floor(i / hop));
      const nextIndex = Math.min(frames - 1, frameIndex + 1);
      const frac = (i - frameIndex * hop) / hop;
      const hz = pitches[frameIndex] * (1 - frac) + pitches[nextIndex] * frac;
      let value = 0;
      for (let h = 0; h < harmonicCount; h++) {
        value += weights[h] * Math.sin(phase[h]);
        phase[h] += 2 * Math.PI * hz * (h + 1) / sr;
        if (phase[h] > Math.PI * 2) phase[h] %= Math.PI * 2;
      }
      const a = Math.max(0, Math.min(frames - 1, Math.floor(i / hop)));
      const gate = active[a] ? 1 : 0;
      out[i] = value * gate;
      outPeak = Math.max(outPeak, Math.abs(out[i]));
    }
    // Smooth only gate transitions, then set a fixed pluck level independent
    // of the processed target's loudness contour.
    const fade = Math.max(1, Math.round(sr * 0.006));
    let gateGain = 0;
    for (let i = 0; i < n; i++) {
      const on = active[Math.min(frames - 1, Math.floor(i / hop))] !== 0;
      gateGain = on ? Math.min(1, gateGain + 1 / fade) : Math.max(0, gateGain - 1 / fade);
      out[i] *= gateGain;
    }
    outPeak = 0;
    for (let i = 0; i < n; i++) outPeak = Math.max(outPeak, Math.abs(out[i]));
    if (outPeak < 1e-9) throw new Error("Could not synthesize a pitched DI");
    const scale = 0.55 / outPeak;
    for (let i = 0; i < n; i++) out[i] *= scale;
    return out;
  }

  return { syntheticDI, align };
};
