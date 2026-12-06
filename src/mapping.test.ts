// 対応表のテスト：極端な値でも上限・下限に収まり、音が音階から外れないことを確かめる
import { describe, expect, it } from 'vitest';
import { RANGES, SCALES, degreeToMidi, toMusicParams } from './mapping';
import type { Observation } from './weather';

const base: Observation = {
  time: '2026-12-05T10:45',
  date: '2026-12-05',
  temperature: 11.9,
  humidity: 71,
  pressure: 1022.7,
  cloudCover: 25,
  windSpeed: 0.4,
  windDirection: 76,
  precipitation: 0,
  weatherCode: 1,
  sunrise: '2026-12-05T06:50',
  sunset: '2026-12-05T16:47',
  kind: 'now',
  hourly: {
    time: [],
    temperature: [7.4, 6.9, 6.9, 6.3, 6.1, 6.1, 6.2, 6.0, 6.9, 8.4, 10.5, 12.4, 13.7, 14.8, 15.6, 15.9, 15.6, 14.3, 13.8, 13.6, 13.4, 12.9, 12.7, 12.7],
    cloudCover: Array(24).fill(20),
  },
};

const extremes: Partial<Observation>[] = [
  { temperature: -40, humidity: 0, pressure: 870, cloudCover: 0, windSpeed: 0, precipitation: 0 },
  { temperature: 60, humidity: 100, pressure: 1090, cloudCover: 100, windSpeed: 80, precipitation: 300 },
  { temperature: NaN as number, hourly: { time: [], temperature: [], cloudCover: [] } },
];

describe('toMusicParams', () => {
  it('ふつうの日の値', () => {
    const p = toMusicParams(base);
    expect(p.tempo).toBeGreaterThanOrEqual(66);
    expect(p.mode).toBe('major');
    expect(p.rainPerBar).toBe(0);
    expect(p.seconds).toBeGreaterThanOrEqual(40);
    expect(p.seconds).toBeLessThanOrEqual(75);
  });

  it('同じ日なら同じ曲（同じ設定）になる', () => {
    expect(toMusicParams(base)).toEqual(toMusicParams({ ...base }));
  });

  for (const ex of extremes) {
    it(`極端な値でも範囲内: ${JSON.stringify(ex).slice(0, 60)}`, () => {
      const p = toMusicParams({ ...base, ...ex });
      const [tLo, tHi] = RANGES.temperature.tempo;
      expect(p.tempo).toBeGreaterThanOrEqual(tLo);
      expect(p.tempo).toBeLessThanOrEqual(tHi);
      expect(Number.isFinite(p.seconds)).toBe(true);
      expect(p.reverbWet).toBeGreaterThanOrEqual(RANGES.humidity.wet[0]);
      expect(p.reverbWet).toBeLessThanOrEqual(RANGES.humidity.wet[1]);
      expect(p.padVoices).toBeGreaterThanOrEqual(1);
      expect(p.padVoices).toBeLessThanOrEqual(4);
      expect(p.windRate).toBeLessThanOrEqual(RANGES.wind.rate[1]);
      expect(p.rainPerBar).toBeLessThanOrEqual(RANGES.rain.perBar[1]);
      expect(p.sectionLift.every((v) => v >= 0 && v <= 4)).toBe(true);
    });
  }
});

describe('degreeToMidi', () => {
  it('どの段を入れても音階内の音になる', () => {
    for (const mode of ['major', 'dorian', 'minor'] as const) {
      const p = { rootPc: 2, mode };
      for (let d = -10; d < 30; d++) {
        const pc = (((degreeToMidi(p, d, 4) - 2) % 12) + 12) % 12;
        expect(SCALES[mode]).toContain(pc);
      }
    }
  });
});
