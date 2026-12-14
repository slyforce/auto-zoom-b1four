# Zoom USB patch transfer

The B1 FOUR and B1X FOUR expose USB MIDI on a Micro-B connector. A data-capable cable lets Zoom Guitar Lab discover the pedal, edit its patches, and back them up on Windows and macOS. The USB specification lists MIDI; use the analog output and an audio interface to record the effect signal for measured matching. [Zoom operation manual, p. 60](https://zoomcorp.com/media/documents/E_B1FOUR.pdf#page=60) · [Guitar Lab guide](https://zoomcorp.com/media/documents/E_GuitarLab_v7.0.pdf) · [Zoom downloads](https://zoomcorp.com/en/ca/multi-effects/bass-effects/b1-four-b1x-four/b1b1x-four-support/)

## Available in this repo

- **Check MIDI ports** in the browser inspector asks for standard Web MIDI access and lists the connected ports visible to that browser. It sends no messages. A supporting browser and secure context are required. If the browser does not see the pedal, check the data cable and try Guitar Lab on the host computer. [Web MIDI specification](https://webaudio.github.io/web-midi-api/)
- The matcher exports readable settings and JSON. Open a spare patch in Guitar Lab, select the listed effects, enter the values, and save it. The JSON is this repo's portable format. Guitar Lab takes Zoom's own patch data.

## Automatic transfer feasibility

An application can implement automatic patch transfer using the pedal's USB MIDI protocol. The community project zoom-zt2 documents reading the current patch and editing effect types and parameter fields with Zoom System Exclusive (SysEx) messages. Its README says it has been tested on the G1 FOUR and lists B1 FOUR and B1X FOUR as expected relatives. Treat that protocol description as a starting point for the bass pedals. The PedalChat project independently lists recognition and patch reading for these models and reports its control path as still in testing. [zoom-zt2 protocol notes](https://github.com/mungewell/zoom-zt2) · [PedalChat support matrix](https://github.com/francescorizzo-cyber/patchpilot)

A browser implementation would request Web MIDI SysEx access after the user selects the pedal. A native MIDI helper is another option. Before writing a saved slot, a transfer feature needs to verify the exact B1 FOUR or B1X FOUR model, preserve a backup, map the effect IDs and each displayed value to the device's encoding, and confirm the result by reading the edited patch back. Check the relationship between visual slots and USB parameter addresses when blocks have more than four controls. Exercise that path on a spare patch with the pedal in hand. No physical pedal was available to verify writes in this workspace. The current matcher provides settings export and discovery; direct upload and native patch-file export are pending.
