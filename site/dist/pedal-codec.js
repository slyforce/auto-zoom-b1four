"use strict";

// PTCF v1 and 7-bit framing follow zoom-zt2's decode_preset.py and zoomzt2.py.
// Model IDs, value formats and extra slots follow ZoomPedalFun's 2.00 metadata.
// The B1 FOUR 2.00 memory layout was also checked against a live device.
const zoomPedalCodec = (() => {
  const shape = [
    [30n, 12n], [42n, 12n], [54n, 12n], [66n, 12n], [78n, 12n],
    [90n, 8n], [98n, 8n], [106n, 8n]
  ];
  const models = {
    "160 Comp": [0x01800030, ["THRSH", "Ratio", "Knee", "VOL"]],
    "DYN Comp": [0x01800060, ["Sense", "ATTCK", "Tone", "VOL"]],
    "Dark OD": [0x03800090, ["Gain", "ATTCK", "Blend", "VOL"]],
    BassTsDRV: [0x03800080, ["Gain", "Tone", "BAL", "VOL"]],
    Squeak: [0x03000130, ["Gain", "FLTR", "VOL", "DryMx"]],
    BassGEQ: [0x02800051, ["50", "120", "400", "500", "800", "4.5k", "10k", "VOL"]],
    "AMPG SVT": [0x04800011, ["Bass", "MID-F", "MID", "Treble", "Gain", "Ultra", "VOL"]],
    BMAN100: [0x04800021, ["Bass", "MID-F", "MID", "Treble", "Gain", "Deep", "VOL"]],
    SVT8x10: [0x05800010, ["DYN20", "DYN57", "Bottom", "BAL"]],
    "FD-B4x12": [0x05800020, ["DYN20", "DYN57", "Bottom", "BAL"]]
  };
  const ampTone = new Set(["Bass", "MID", "Treble"]);
  const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
    for (let j = 0; j < 8; j++) i = (i >>> 1) ^ ((i & 1) ? 0xedb88320 : 0);
    return i;
  });

  function checksum(bytes) {
    // The device uses the CRC32 state before the final XOR.
    let crc = 0xffffffff;
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    return crc >>> 0;
  }

  const bytesOf = (value) => [value & 127, (value >> 7) & 127];
  const shortAt = (bytes, i) => bytes[i] + (bytes[i + 1] << 7);
  const ascii = (bytes) => String.fromCharCode(...bytes);
  const marker = (name) => [...name].map((c) => c.charCodeAt(0));
  const frame = (...payload) => Uint8Array.of(0xf0, 0x52, 0x00, 0x6e, ...payload, 0xf7);
  const location = (slot, bankSize) => [...bytesOf(Math.floor((slot - 10) / bankSize)), ...bytesOf((slot - 10) % bankSize)];
  const startsWith = (bytes, prefix) => prefix.every((byte, i) => bytes[i] === byte);

  function pack(data) {
    const bytes = [];
    for (let start = 0; start < data.length; start += 7) {
      const flags = bytes.length;
      bytes.push(0);
      for (let i = 0; i < 7 && start + i < data.length; i++) {
        const value = data[start + i];
        bytes[flags] |= ((value >>> 7) << (6 - i));
        bytes.push(value & 127);
      }
    }
    return bytes;
  }

  function unpack(data, length) {
    if (data.length !== length + Math.ceil(length / 7)) throw new Error("Unexpected packed patch length.");
    const result = new Uint8Array(length);
    let at = 0;
    for (let start = 0; start < data.length; start += 8) {
      for (let i = 1; i < 8 && start + i < data.length; i++) {
        result[at++] = data[start + i] | (((data[start] >> (7 - i)) & 1) << 7);
      }
    }
    return result;
  }

  function record(data, index) {
    let value = 0n;
    for (let i = 23; i >= 0; i--) value = (value << 8n) | BigInt(data[index + i]);
    return {
      enabled: Boolean(value & 1n),
      id: Number((value >> 1n) & 0x1fffffffn),
      params: shape.map(([offset, bits]) => Number((value >> offset) & ((1n << bits) - 1n)))
    };
  }

  function parse(data, target) {
    if (!startsWith(data, marker("PTCF")) || data.length < 36) throw new Error("Expected a Zoom PTCF patch.");
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const length = view.getUint32(4, true), version = view.getUint32(8, true);
    const count = view.getUint32(12, true), model = view.getUint32(16, true);
    if (version !== 1 || count < 5 || count > 10 ||
        ![0x40, 0x80].includes(model) || (target != null && target !== model) ||
        length < 36 + 4 * count || length > data.length) {
      throw new Error("The pedal returned an incompatible patch layout.");
    }
    const ids = Array.from({ length: count }, (_, i) => view.getUint32(36 + i * 4, true));
    let blocks = null;
    for (let at = 36 + 4 * count; at + 8 <= length;) {
      const type = ascii(data.subarray(at, at + 4)), size = view.getUint32(at + 4, true);
      at += 8;
      if (at + size > length) throw new Error("Incomplete patch block.");
      if (type === "EDTB") {
        if (size !== count * 24 || blocks) throw new Error("Unexpected effect block layout.");
        blocks = ids.map((id, i) => {
          const value = record(data, at + i * 24);
          if (value.id !== id) throw new Error("Patch effect IDs disagree.");
          return value;
        });
      }
      at += size;
    }
    if (!blocks) throw new Error("The pedal returned a patch without its effects.");
    return {
      name: ascii(data.subarray(26, 36)).replace(/\0/g, "").trim(),
      blocks, raw: data, length, target: model, empty: ids.every((id) => id <= 1)
    };
  }

  function readReply(message, slot, device) {
    if (!startsWith(message, [0xf0, 0x52, 0x00, 0x6e, 0x45, 0, 0, ...location(slot, device.bankSize)])) {
      return null;
    }
    if (message.at(-1) !== 0xf7 || shortAt(message, 11) !== device.patchSize) {
      throw new Error("The pedal returned an incomplete slot.");
    }
    const bytes = unpack(message.subarray(13, -6), device.patchSize);
    const crc = message.subarray(-6, -1).reduce((sum, byte, i) => sum + byte * 2 ** (7 * i), 0);
    if (checksum(bytes) !== crc) throw new Error("Patch checksum did not match.");
    return parse(bytes, device.target);
  }

  function encodeEffect(step, catalog, adjustments) {
    if (!Object.hasOwn(models, step.model) || !Object.hasOwn(catalog, step.category) ||
        !Object.hasOwn(catalog[step.category], step.model)) {
      throw new Error("USB transfer does not support " + step.model + ".");
    }
    const [id, names] = models[step.model];
    const specs = catalog[step.category][step.model].parameters;
    const params = names.map((name) => {
      const spec = specs[name];
      let value = step.params?.[name] ?? spec.default;
      if (spec.range && (typeof value !== "number" || !Number.isFinite(value) ||
          value < spec.range[0] || value > spec.range[1])) {
        throw new Error(step.model + " · " + name + " is out of range.");
      }
      if (name === "MID-F" && !spec.values.includes(value)) {
        const nearest = spec.values.reduce((a, b) => Math.abs(a - value) <= Math.abs(b - value) ? a : b);
        adjustments.push(step.model + " MID-F " + value + " → " + nearest + " Hz");
        value = nearest;
      }
      if (spec.values) {
        const choice = spec.values.indexOf(value);
        if (choice < 0) throw new Error(step.model + " · " + name + " is not a pedal setting.");
        if (name === "Ratio") return (value - 1) * 10;
        if (name !== "Gain") return choice;
      }
      const factor = step.model === "BassGEQ" && name !== "VOL" ||
        step.model === "AMPG SVT" && ampTone.has(name) ? 2 : 1;
      const raw = (value - spec.range[0]) * factor;
      if (!Number.isInteger(raw)) throw new Error(step.model + " · " + name + " is not on the pedal's step grid.");
      return raw;
    });
    if (step.category === "amp") params.push(2); // Hidden final field present on both firmware 2.00 amp models.
    return { id, params, enabled: step.bypass !== true };
  }

  function createPatch(patch, name, device, catalog) {
    if (!/^[\x20-\x7e]{1,10}$/.test(name) || !name.trim()) throw new Error("Enter a name of 1–10 basic characters.");
    if (!Array.isArray(patch) || patch.length > 5) throw new Error("The B1 FOUR accepts up to five effects.");
    const records = [], adjustments = [], empty = { id: 0, enabled: true, params: [] };
    for (const step of patch) {
      const effect = encodeEffect(step, catalog, adjustments);
      records.push(effect);
      if (models[step.model][1].length > 4) records.push({ ...empty, id: 1 });
    }
    for (let i = patch.length; i < 5; i++) records.push(empty);
    const length = 80 + records.length * 28;
    if (length > device.patchSize) throw new Error("Patch exceeds the pedal's size limit.");
    const raw = new Uint8Array(device.patchSize), view = new DataView(raw.buffer);
    raw.set(marker("PTCF"));
    view.setUint32(4, length, true);
    view.setUint32(8, 1, true);
    view.setUint32(12, records.length, true);
    view.setUint32(16, device.target, true);
    raw.set(marker(name.padEnd(10)), 26);
    records.forEach((value, i) => view.setUint32(36 + i * 4, value.id, true));
    let cursor = 36 + records.length * 4;
    function header(tag, size) {
      raw.set(marker(tag), cursor);
      view.setUint32(cursor + 4, size, true);
      cursor += 8;
    }
    header("TXJ1", 0);
    header("TXE1", 0);
    header("EDTB", records.length * 24);
    for (const value of records) {
      let bits = BigInt(value.id) << 1n | BigInt(value.enabled);
      value.params.forEach((param, i) => { bits |= BigInt(param) << shape[i][0]; });
      for (let i = 0; i < 24; i++) raw[cursor++] = Number(bits >> BigInt(i * 8) & 255n);
    }
    header("PPRM", 12);
    raw[cursor + 8] = 0x32; // Default patch volume (100), as on the Empty slots.
    return { ...parse(raw, device.target), adjustments };
  }

  function patchWrite(slot, device, data) {
    const crc = checksum(data);
    return frame(0x45, 0, 0, ...location(slot, device.bankSize), ...bytesOf(data.length),
      ...pack(data), ...Array.from({ length: 5 }, (_, i) => (crc >>> (i * 7)) & 127));
  }

  return { frame, startsWith, shortAt, ascii, location, parse, readReply, createPatch, patchWrite };
})();
