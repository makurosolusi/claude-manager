// Sound as the model makes it (-1..1) into a WAV file: mono, 16 bit.
const HEADER = 44;
const LOUDEST = 32767;

export function wavOf(samples: Float32Array, rate: number): Uint8Array<ArrayBuffer> {
  const wav = new Uint8Array(HEADER + samples.length * 2);
  const view = new DataView(wav.buffer);
  const tag = (at: number, text: string) => wav.set(new TextEncoder().encode(text), at);
  tag(0, "RIFF");
  view.setUint32(4, wav.length - 8, true);
  tag(8, "WAVEfmt ");
  view.setUint32(16, 16, true); // size of the format part
  view.setUint16(20, 1, true); // plain PCM
  view.setUint16(22, 1, true); // one channel
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, samples.length * 2, true);
  // setInt16 writes NaN as 0 by itself; louder than full scale would wrap around, so it is held at the edge.
  for (let i = 0; i < samples.length; i++) view.setInt16(HEADER + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i]!)) * LOUDEST), true);
  return wav;
}
