// 空を触ったときの音のテスト：チャイムとアルペジオが必ず「その小節の和音の音」になること、風が元に戻ること
import { describe, expect, it } from 'vitest';
import { SCALES, degreeToMidi } from './mapping';
import { arpDegree, chimeDegree, chordAtStep, chordTones } from './score';
import { Gust } from './gust';

const isChordTone = (deg: number, chord: number) => [0, 2, 4].includes((((deg - chord) % 7) + 7) % 7);

describe('チャイム（タップ）', () => {
  it('どの高さ・どの和音でも、和音の音になる', () => {
    for (const chord of [0, 1, 2, 3, 4, 5, 6])
      for (let h = 0; h <= 1; h += 0.01) {
        const d = chimeDegree(chord, h);
        expect(isChordTone(d, chord)).toBe(true);
        expect(d).toBeGreaterThanOrEqual(0);
        expect(d).toBeLessThanOrEqual(14);
      }
  });
  it('高いところをタップするほど高い音（下がらない）', () => {
    let prev = -1;
    for (let h = 0; h <= 1; h += 0.02) {
      const d = chimeDegree(3, h);
      expect(d).toBeGreaterThanOrEqual(prev);
      prev = d;
    }
    expect(chimeDegree(0, 1)).toBeGreaterThan(chimeDegree(0, 0) + 7);
  });
  it('音階から外れない', () => {
    for (const mode of ['major', 'dorian', 'minor'] as const)
      for (let h = 0; h <= 1; h += 0.05) {
        const m = degreeToMidi({ rootPc: 9, mode }, chimeDegree(5, h), 4);
        expect(SCALES[mode]).toContain((((m - 9) % 12) + 12) % 12);
      }
  });
  it('小節ごとにコード進行の和音を返す', () => {
    const p = { progression: [0, 5, 3, 4] };
    expect([0, 15, 16, 47, 48, 64].map((s) => chordAtStep(p, s))).toEqual([0, 0, 5, 3, 4, 0]);
  });
});

describe('風のアルペジオ', () => {
  it('和音の音だけを、上り・下りで順に鳴らす', () => {
    for (const chord of [0, 3, 4, 5]) {
      const up = Array.from({ length: chordTones(chord, 0, 11).length }, (_, i) => arpDegree(chord, i, 1));
      const down = Array.from({ length: up.length }, (_, i) => arpDegree(chord, i, -1));
      expect(up.every((d) => isChordTone(d, chord))).toBe(true);
      expect([...up].sort((a, b) => a - b)).toEqual(up);
      expect(down).toEqual([...up].reverse());
    }
  });
});

describe('なぞった風', () => {
  it('強まったあと、時間とともに0に戻る', () => {
    let now = 0;
    const g = new Gust(() => now);
    g.add(0.8, -1);
    expect(g.value()).toBeCloseTo(0.8);
    now = 3000;
    expect(g.value()).toBeLessThan(0.5);
    now = 16000;
    expect(g.value()).toBe(0);
    g.add(5, 1);
    expect(g.value()).toBe(1); // 上限は1
  });
});
