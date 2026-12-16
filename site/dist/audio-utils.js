"use strict";

// Browser-local audio handling for capture analysis and DI preparation.
// Effect rendering is provided only by the local Ziddle service.
const zoomBrowserAudio = (() => {
  const sampleRate = 24000;
  const maxSeconds = 30;

  async function decode(context, file) {
    const data = await file.arrayBuffer();
    return context.decodeAudioData(data.slice(0));
  }

  async function extract(buffer, start, end) {
    const rate = buffer.sampleRate;
    const first = Math.max(0, Math.floor(start * rate));
    const last = Math.min(buffer.length, Math.ceil(end * rate));
    if (last <= first) return new Float32Array(0);
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
    const mono = new Float32Array(last - first);
    for (let i = first; i < last; i++) {
      let value = 0;
      for (const channel of channels) value += channel[i];
      mono[i - first] = value / channels.length;
    }
    if (rate === sampleRate) return mono;
    const length = Math.max(1, Math.round(mono.length * sampleRate / rate));
    const output = new Float32Array(length);
    const ratio = rate / sampleRate;
    for (let i = 0; i < length; i++) {
      const position = i * ratio, base = Math.floor(position), fraction = position - base;
      const a = mono[Math.min(base, mono.length - 1)];
      const b = mono[Math.min(base + 1, mono.length - 1)];
      output[i] = a + (b - a) * fraction;
    }
    return output;
  }

  function encodeWav(samples, rate = sampleRate) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const write = (offset, value) => { for (let i=0;i<value.length;i++) view.setUint8(offset+i,value.charCodeAt(i)); };
    write(0,"RIFF"); view.setUint32(4,36+samples.length*2,true); write(8,"WAVE"); write(12,"fmt ");
    view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,1,true);
    view.setUint32(24,rate,true); view.setUint32(28,rate*2,true); view.setUint16(32,2,true);
    view.setUint16(34,16,true); write(36,"data"); view.setUint32(40,samples.length*2,true);
    for (let i=0;i<samples.length;i++) view.setInt16(44+i*2,Math.max(-32768,Math.min(32767,Math.round(samples[i]*32767))),true);
    return new Blob([buffer],{type:"audio/wav"});
  }

  async function createZip(files) {
    if (!window.CompressionStream) throw new Error("This browser cannot create ZIP exports.");
    // Store-only ZIP writer keeps this utility dependency-free.
    const entries = [];
    for (const [name, file] of Object.entries(files)) entries.push([name, new Uint8Array(await file.arrayBuffer())]);
    const chunks = [], central = [];
    let offset = 0;
    const u16=(v)=>[v&255,(v>>>8)&255], u32=(v)=>[v&255,(v>>>8)&255,(v>>>16)&255,(v>>>24)&255];
    for (const [name,data] of entries) {
      const n=new TextEncoder().encode(name); let crc=0xffffffff;
      for(const b of data){crc^=b;for(let k=0;k<8;k++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
      crc=(crc^0xffffffff)>>>0;
      const local=new Uint8Array([...u32(0x04034b50),...u16(20),...u16(0),...u16(0),...u16(0),...u16(0),...u32(crc),...u32(data.length),...u32(data.length),...u16(n.length),...u16(0),...n,...data]); chunks.push(local);
      central.push(new Uint8Array([...u32(0x02014b50),...u16(20),...u16(20),...u16(0),...u16(0),...u16(0),...u16(0),...u32(crc),...u32(data.length),...u32(data.length),...u16(n.length),...u16(0),...u16(0),...u16(0),...u16(0),...u32(0),...u32(offset),...n]));
      offset+=local.length;
    }
    const centralSize=central.reduce((n,x)=>n+x.length,0);
    return new Blob([...chunks,...central,new Uint8Array([...u32(0x06054b50),...u16(0),...u16(0),...u16(entries.length),...u16(entries.length),...u32(centralSize),...u32(offset),...u16(0)])],{type:"application/zip"});
  }
  return { sampleRate, maxSeconds, decode, extract, encodeWav, createZip };
})();
