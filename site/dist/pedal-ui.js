"use strict";

(() => {
  const codec = zoomPedalCodec;
  const connect = byId("pedal-connect"), disconnect = byId("pedal-disconnect");
  const chooser = byId("pedal-slot"), name = byId("pedal-name"), details = byId("pedal-slot-details");
  const backup = byId("pedal-backup"), review = byId("pedal-review"), write = byId("pedal-write");
  const status = byId("pedal-status");
  let session = null, slots = new Map(), busy = false, plan = null;

  const label = (device) => device.target === 0x40 ? "B1 FOUR" : "B1X FOUR";
  const shortDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const destination = () => slots.get(Number(chooser.value));
  const patchName = () => "Lab " + selected.id;
  const sameBytes = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);
  const firmwareVerified = (device) => device?.firmware === "2.00";

  function clearPlan() {
    plan = null;
    byId("pedal-plan").hidden = true;
  }

  function controls() {
    const slot = destination();
    connect.textContent = session ? "Refresh patches" : "Read my Zoom";
    connect.disabled = busy;
    disconnect.hidden = !session;
    disconnect.disabled = busy;
    byId("pedal-slot-label").hidden = slots.size === 0;
    chooser.disabled = busy;
    byId("pedal-name-label").hidden = !slot || !firmwareVerified(session?.device);
    name.disabled = busy;
    details.hidden = !slot;
    backup.hidden = !slot;
    review.hidden = !slot || !firmwareVerified(session?.device);
    backup.disabled = review.disabled = write.disabled = busy;
    if (slot) {
      const blocks = slot.blocks.filter((block) => block.id > 1).map((block) => {
        const name = zoomPedalEffectNames[block.id] || "Effect 0x" + block.id.toString(16);
        return name + (block.enabled ? "" : " (off)");
      });
      details.textContent = blocks.length ? blocks.join(" → ") : "No effects saved in this slot.";
    }
  }

  function refreshChooser(preserve = chooser.value) {
    chooser.replaceChildren(new Option("Choose a slot", ""));
    for (const [number, slot] of slots) {
      const title = slot.name || (slot.empty ? "Empty" : "Untitled");
      chooser.append(new Option(number + " · " + title, String(number)));
    }
    chooser.value = slots.has(Number(preserve)) ? preserve : "";
    controls();
  }

  function ask(conn, request, match, timeout = 1200) {
    return new Promise((resolve, reject) => {
      if (conn.input.state === "disconnected" || conn.output.state === "disconnected") {
        reject(new Error("The pedal disconnected."));
        return;
      }
      const finish = (error, value) => {
        clearTimeout(timer);
        conn.input.removeEventListener("midimessage", receive);
        if (error) reject(error);
        else resolve(value);
      };
      const receive = (event) => {
        try {
          const value = match(event.data);
          if (value != null) finish(null, value);
        } catch (error) {
          finish(error);
        }
      };
      const timer = setTimeout(() => finish(new Error("The pedal did not reply. Close Guitar Lab and reconnect.")), timeout);
      conn.input.addEventListener("midimessage", receive);
      try {
        conn.output.send(request);
      } catch (error) {
        finish(error);
      }
    });
  }

  async function pcMode(conn, work) {
    conn.output.send(codec.frame(0x52));
    try {
      await shortDelay(90);
      return await work();
    } finally {
      if (conn.output.state === "connected") conn.output.send(codec.frame(0x53));
    }
  }

  function readSlot(conn, slot) {
    const request = codec.frame(0x46, 0, 0, ...codec.location(slot, conn.device.bankSize));
    return ask(conn, request, (data) => codec.readReply(data, slot, conn.device));
  }

  async function closeSession() {
    const previous = session;
    session = null;
    slots = new Map();
    clearPlan();
    refreshChooser("");
    if (previous) await Promise.allSettled([previous.input.close(), previous.output.close()]);
  }

  async function openZoom() {
    if (typeof navigator.requestMIDIAccess !== "function") {
      throw new Error("Open this localhost page in Chrome or Edge on Windows to use USB MIDI.");
    }
    const midi = await navigator.requestMIDIAccess({ sysex: true });
    const connectedZoom = (ports) => [...ports.values()].filter((port) =>
      port.state === "connected" && /zoom|b1x?\s*four/i.test([port.name, port.manufacturer].join(" ")));
    const inputs = connectedZoom(midi.inputs), outputs = connectedZoom(midi.outputs);
    if (!inputs.length || !outputs.length) throw new Error("No Zoom MIDI port found. Check the USB data cable and close Guitar Lab.");
    if (inputs.length !== 1 || outputs.length !== 1) throw new Error("Connect just one Zoom pedal and try again.");
    const conn = { input: inputs[0], output: outputs[0], device: null };
    try {
      await Promise.all([conn.input.open(), conn.output.open()]);
      const identity = await ask(conn, Uint8Array.of(0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7), (data) =>
        data.length >= 15 && data[0] === 0xf0 && data[1] === 0x7e &&
        codec.startsWith(data.subarray(3), [0x06, 0x02, 0x52, 0x6e, 0x00]) ? data : null);
      const firmware = codec.ascii(identity.subarray(10, 14));
      conn.device = await pcMode(conn, () => ask(conn, codec.frame(0x44), (data) => {
        if (data.length < 14 || !codec.startsWith(data, [0xf0, 0x52, 0, 0x6e, 0x43])) return null;
        return { firmware, count: codec.shortAt(data, 5), patchSize: codec.shortAt(data, 7),
          bankSize: codec.shortAt(data, 11), target: null };
      }));
      if (conn.device.count !== 50 || conn.device.bankSize !== 10 || conn.device.patchSize !== 760) {
        throw new Error("This device's patch memory does not match the B1 FOUR series.");
      }
      return conn;
    } catch (error) {
      await Promise.allSettled([conn.input.close(), conn.output.close()]);
      throw error;
    }
  }

  connect.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    clearPlan();
    controls();
    try {
      if (!session) {
        status.textContent = "Waiting for MIDI access…";
        session = await openZoom();
      }
      const incoming = new Map();
      for (let slot = 10; slot < 10 + session.device.count; slot++) {
        if (slot % 5 === 0) status.textContent = "Reading saved patches · " + (slot - 9) + " of " + session.device.count;
        const patch = await readSlot(session, slot);
        session.device.target = patch.target;
        incoming.set(slot, patch);
      }
      slots = incoming;
      name.value = patchName();
      status.textContent = label(session.device) + " · Firmware " + session.device.firmware +
        " · " + slots.size + " saved slots" + (firmwareVerified(session.device) ? "" : " · Read only");
      refreshChooser();
    } catch (error) {
      await closeSession();
      status.textContent = error.message || "Could not read the pedal.";
    } finally {
      busy = false;
      controls();
    }
  });

  disconnect.addEventListener("click", async () => {
    if (busy) return;
    await closeSession();
    status.textContent = "Pedal disconnected from the app.";
  });

  function downloadSlot(number, slot) {
    const blob = new Blob([slot.raw.subarray(0, slot.length)], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const link = el("a");
    link.href = url;
    link.download = "zoom-slot-" + number + "-" + (slot.name || "untitled").replace(/[^a-z0-9_-]/gi, "_") + ".zptc";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  backup.addEventListener("click", () => {
    if (destination() && !busy) downloadSlot(chooser.value, destination());
  });

  review.addEventListener("click", () => {
    if (busy || !destination() || !firmwareVerified(session?.device)) return;
    clearPlan();
    try {
      const number = Number(chooser.value), before = destination();
      const built = codec.createPatch(selected.patch, name.value.trim(), session.device, createZoomDSP(24000).catalog);
      plan = { number, before, built };
      const change = before.empty ? "Use empty slot " : "Replace slot ";
      byId("pedal-plan-text").textContent = change + number + " · " + (before.name || "Untitled") +
        " → " + built.name + (built.adjustments.length ? " · " + built.adjustments.join(", ") : "");
      write.textContent = "Write to slot " + number;
      byId("pedal-plan").hidden = false;
    } catch (error) {
      status.textContent = error.message;
    }
  });

  write.addEventListener("click", async () => {
    if (busy || !plan || !firmwareVerified(session?.device)) return;
    const { number, before, built } = plan;
    const original = session;
    busy = true;
    controls();
    try {
      await pcMode(original, async () => {
        status.textContent = "Checking the destination…";
        const fresh = await readSlot(original, number);
        if (!sameBytes(fresh.raw.subarray(0, fresh.length), before.raw.subarray(0, before.length))) {
          slots.set(number, fresh);
          throw new Error("This slot changed after you read it. Review the current slot before writing.");
        }
        downloadSlot(number, fresh);
        status.textContent = "Writing slot " + number + "…";
        original.output.send(codec.patchWrite(number, original.device, built.raw));
        await shortDelay(300);
        status.textContent = "Reading back slot " + number + "…";
        const actual = await readSlot(original, number);
        slots.set(number, actual);
        if (actual.name !== built.name || JSON.stringify(actual.blocks) !== JSON.stringify(built.blocks)) {
          throw new Error("The slot read back differently. Check it on the pedal before trying again.");
        }
      });
      status.textContent = "Saved and verified · " + number + " · " + built.name;
    } catch (error) {
      status.textContent = error.message || "Could not verify the write. Refresh the patch list.";
    } finally {
      clearPlan();
      busy = false;
      refreshChooser(String(number));
    }
  });

  chooser.addEventListener("change", () => { clearPlan(); controls(); });
  name.addEventListener("input", clearPlan);
  document.addEventListener("zoom-patch-selected", () => {
    name.value = patchName();
    clearPlan();
  });
  controls();
})();
