"use strict";

// Documented hardware parameter constraints used for patch export.
"use strict";
const range = (lo, hi, defaultValue, values) => ({range: [lo, hi], default: defaultValue, ...(values ? {values} : {})});
const choices = (values, defaultValue) => ({values, default: defaultValue});
globalThis.zoomHardwareCatalog = {
    compressor: {
      "160 Comp": {parameters: {
        THRSH: range(-60,0,-24), Ratio: range(1,10,4,Array.from({length: 10}, (_, i) => i + 1)),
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
        Bass: range(-20,20,0), "MID-F": range(32,6300,800,[32,40,50,63,70,80,100,120,140,150,160,180,200,220,250,300,350,400,450,500,630,800,1000,1200,1600,2000,2500,3000,3600,4000,4500,6300]), MID: range(-20,20,0),
        Treble: range(-20,20,0), Gain: range(0,100,35),
        Ultra: choices(["OFF","LOW","HI","BOTH","CUT"],"OFF"), VOL: range(0,100,50)
      }},
      BMAN100: {parameters: {
        Bass: range(10,100,55), "MID-F": range(32,6300,800,[32,40,50,63,70,80,100,120,140,150,160,180,200,220,250,300,350,400,450,500,630,800,1000,1200,1600,2000,2500,3000,3600,4000,4500,6300]), MID: range(10,100,55),
        Treble: range(10,100,55), Gain: range(10,100,35),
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
