// 録音した波形 → WAV ファイルの中身（16bit 整数）。音は鳴らさないので、テストからも呼べる。

/** 最後の 0.2 秒はなめらかに消す（プツッという音を防ぐ） */
export function encodeWav(channels: Float32Array[], sampleRate: number): ArrayBuffer {
  const n = channels[0].length;
  const ch = channels.length;
  const out = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const text = (at: number, s: string) => [...s].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  out.setUint32(4, 36 + n * ch * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true); // 整数の波形（PCM）
  out.setUint16(22, ch, true);
  out.setUint32(24, sampleRate, true);
  out.setUint32(28, sampleRate * ch * 2, true);
  out.setUint16(32, ch * 2, true);
  out.setUint16(34, 16, true);
  text(36, 'data');
  out.setUint32(40, n * ch * 2, true);
  const fade = Math.min(n, Math.round(sampleRate * 0.2));
  let at = 44;
  for (let i = 0; i < n; i++) {
    const g = i >= n - fade ? (n - i) / fade : 1;
    for (let c = 0; c < ch; c++) {
      const v = Math.max(-1, Math.min(1, channels[c][i] * g));
      out.setInt16(at, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      at += 2;
    }
  }
  return out.buffer;
}
