// WAV の中身のテスト：ほかのソフトで開ける形になっているか、音が割れないか
import { describe, expect, it } from 'vitest';
import { encodeWav } from './wav';

describe('WAV に変える', () => {
  const rate = 1000;
  const a = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i / 5) * 0.5);
  const b = Float32Array.from({ length: 1000 }, () => 2); // はみ出した値
  const v = new DataView(encodeWav([a, b], rate));
  const str = (at: number) => String.fromCharCode(...[0, 1, 2, 3].map((k) => v.getUint8(at + k)));

  it('見出し（RIFF/WAVE、2チャンネル、16bit、長さ）が正しい', () => {
    expect(str(0)).toBe('RIFF');
    expect(str(8)).toBe('WAVE');
    expect(v.getUint16(22, true)).toBe(2);
    expect(v.getUint32(24, true)).toBe(rate);
    expect(v.getUint16(34, true)).toBe(16);
    expect(v.getUint32(40, true)).toBe(1000 * 2 * 2);
    expect(v.byteLength).toBe(44 + 4000);
  });

  it('はみ出した値は端で止め、最後は 0 へ向かって消える', () => {
    expect(v.getInt16(44 + 2, true)).toBe(0x7fff); // 1つ目の右チャンネル（2 → 上限）
    expect(Math.abs(v.getInt16(44 + 2 * 2 * 10, true) - Math.sin(10 / 5) * 0.5 * 0x7fff)).toBeLessThanOrEqual(1);
    const last = v.getInt16(44 + 999 * 4 + 2, true);
    expect(Math.abs(last)).toBeLessThan(0x7fff * 0.01);
  });
});
