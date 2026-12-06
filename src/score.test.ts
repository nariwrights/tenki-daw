// 楽譜のテスト：どんな天気でも、音の高さが聞こえる範囲に収まり、無音の小節がないことを確かめる
import { describe, expect, it } from 'vitest';
import { toMusicParams } from './mapping';
import { compose } from './score';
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
  hourly: { time: [], temperature: Array.from({ length: 24 }, (_, h) => 6 + Math.sin(h / 4) * 5), cloudCover: Array(24).fill(20) },
};

const hz = (m: number) => 440 * 2 ** ((m - 69) / 12);

// 気温・気圧・雲量・降水・日付をいろいろ組み合わせた天気
const weathers: Observation[] = [];
for (const temperature of [-10, 5, 20, 38])
  for (const pressure of [985, 1010, 1030])
    for (const cloudCover of [0, 60, 100])
      for (const precipitation of [0, 0.3, 20])
        for (const date of ['2026-01-01', '2026-06-21', '2026-12-05'])
          weathers.push({ ...base, temperature, pressure, cloudCover, precipitation, date, time: `${date}T10:00` });

describe('compose（どんな天気でも聞こえる楽譜になる）', () => {
  it(`${weathers.length}通りの天気で、音の高さが範囲内`, () => {
    for (const o of weathers) {
      const score = compose(toMusicParams(o));
      for (const step of score)
        for (const e of step) {
          if (e.track === 'kick' || e.track === 'hat') continue;
          for (const m of e.midi) {
            const f = hz(m);
            // 低すぎ（スピーカーで鳴らない）・高すぎ（耳に痛い）を防ぐ
            expect(f).toBeGreaterThanOrEqual(60);
            expect(f).toBeLessThanOrEqual(4500);
            // 和音とメロディは、スマホやノートPCのスピーカーでも聞こえる 250Hz 以上に置く
            if (e.track === 'pad' || e.track === 'melody') expect(f).toBeGreaterThanOrEqual(250);
            // メロディの基音は、イヤホンで耳に刺さる 2kHz 以上に上げない
            if (e.track === 'melody') expect(f).toBeLessThan(2000);
          }
          expect(e.vel).toBeGreaterThan(0.15);
          expect(e.vel).toBeLessThanOrEqual(1);
        }
    }
  });

  it('どの小節にも和音かベースが鳴っている（無音の小節がない）', () => {
    for (const o of weathers) {
      const p = toMusicParams(o);
      const score = compose(p);
      for (let bar = 0; bar < p.totalBars; bar++) {
        const events = score.slice(bar * 16, bar * 16 + 16).flat();
        expect(events.some((e) => e.track === 'pad' || e.track === 'bass')).toBe(true);
      }
      // 押した瞬間（最初の16分音符）から音が出る
      expect(score[0].length).toBeGreaterThan(0);
    }
  });
});
