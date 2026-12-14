# Zoom USB patch transfer

The B1 FOUR and B1X FOUR expose USB MIDI on a Micro-B connector. Connect the pedal with a data-capable cable. To record the audio for a measured comparison, use the pedal's analog output and an audio interface. [Zoom operation manual, p. 60](https://zoomcorp.com/media/documents/E_B1FOUR.pdf#page=60)

## Read and write from Bass Match Lab

1. Open the app from localhost in Chrome or Edge on the Windows host. Close Guitar Lab or another MIDI editor if it already holds the Zoom port.
2. Open **USB pedal** and choose **Read my Zoom**. Grant MIDI device access. The panel shows slots 10–59, their saved names, and the effects in the chosen slot.
3. Select a candidate in the inspector and a destination in the pedal panel. **Review transfer** shows the destination name, the new patch name, and any frequency adjustment for an older report. **Back up slot** downloads the original patch separately.
4. Choose **Write to slot** to make the change. The app checks that the destination still matches the patch you reviewed, downloads its backup, and attempts the write. It reads the slot back and confirms the stored name, effect types, enabled states, and parameters before reporting success.

The write button is available for the B1 FOUR and B1X FOUR on firmware 2.00 with the expected PTCF v1 layout. Saved patch listing was checked on a B1 FOUR 2.00. The browser sends the B1 FOUR series SysEx commands through Windows Web MIDI, so WSL does not need to own the USB device. The device's temporary PC mode is exited after each layout query or write. The separate **Check MIDI ports** control remains an enumeration-only diagnostic. [Web MIDI specification](https://webaudio.github.io/web-midi-api/)

The transfer uses effects already installed on the pedal. Install any missing models with Guitar Lab. If the pedal shows **PROCESS OVERFLOW**, reduce the chain's DSP load. The parser accepts additional saved effect names for display, while writing is limited to the effect catalog implemented by the matcher. The original slot backup is a Zoom-format `.zptc` file. [Zoom downloads](https://zoomcorp.com/en/ca/multi-effects/bass-effects/b1-four-b1x-four/b1b1x-four-support/) · [Guitar Lab guide](https://zoomcorp.com/media/documents/E_GuitarLab_v7.0.pdf)

## Protocol references

The codec uses SysEx 7-bit packing and CRC from [zoom-zt2](https://github.com/mungewell/zoom-zt2/tree/d9685f8631e34f9546e57993eb1d2903e6ffedbc), including the PTCF v1 header and EDTB layout from its preset decoder. Effect IDs, wide-block continuation slots, and dial positions were checked against [ZoomPedalFun's 2.00 B1X FOUR data](https://github.com/shooking/ZoomPedalFun/tree/9e6f04ac608688d75c8a6717ffe36765cb3bbecb/B1XFour/DerivedData/2.00) and patches read from the B1 FOUR. The catalog contains only names and numeric IDs, with no effect binaries.
