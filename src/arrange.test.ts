// 編曲（arrange.ts）のテスト：曲調は大きく変えても、その日の芯（和音の流れ・場面・主旋律の音）は残すこと。
// どの音も耳に刺さらない高さに収まること。
import { describe, expect, it } from 'vitest';
import { arrange, lofiVoicing } from './arrange';
import { SCALES, toMusicParams, type MusicParams } from './mapping';
import { compose, type NoteEvent } from './score';
import type { Observation } from './weather';

const hz = (m: number) => 440 * 2 ** ((m - 69) / 12);
const obs = (over: Partial<Observation>): Observation =>
  ({
    date: '2026-12-06', time: '2026-12-06T13:00', temperature: 12, humidity: 60, pressure: 1015, cloudCover: 40,
    windSpeed: 2, windDirection: 270, precipitation: 0, weatherCode: 2,
    sunrise: '2026-12-06T06:50', sunset: '2026-12-06T16:46',
    hourly: { time: Array.from({ length: 24 }, (_, h) => `2026-12-06T${String(h).padStart(2, '0')}:00`), temperature: Array.from({ length: 24 }, (_, h) => 8 + Math.sin(h / 4) * 4), cloudCover: Array(24).fill(40) },
    ...over,
  }) as Observation;
// いろいろな天気（寒い・暑い・嵐・高気圧）で確かめる
const days: MusicParams[] = [
  obs({}), obs({ temperature: -4, pressure: 1035, cloudCover: 0 }), obs({ temperature: 33, pressure: 990, humidity: 95, precipitation: 8, weatherCode: 63 }),
  obs({ date: '2026-07-01', pressure: 1002, cloudCover: 100 }),
].map(toMusicParams);

const notes = (sc: NoteEvent[][], track: string) => sc.flatMap((evs, step) => evs.filter((e) => e.track === track).map((e) => ({ step, e })));
const pcs = (p: MusicParams, chord: number, offs: number[]) => offs.map((o) => (p.rootPc + SCALES[p.mode][(((chord + o) % 7) + 7) % 7]) % 12);

describe('編曲：その日の芯は残す', () => {
  for (const id of ['hiphop', 'lofi'] as const)
    it(`${id}：どの小節も頭でその小節の和音の根音をベースが弾く（和音の流れが同じ）`, () => {
      for (const p of days) {
        const sc = arrange(compose(p), p, id);
        expect(sc.length).toBe(p.totalBars * 16);
        for (let bar = 0; bar < p.totalBars; bar++) {
          const chord = p.progression[bar % p.progression.length];
          const b = sc[bar * 16].find((e) => e.track === 'bass');
          expect(b).toBeDefined();
          expect(((b!.midi[0] % 12) + 12) % 12).toBe(pcs(p, chord, [0])[0]);
        }
      }
    });

  for (const id of ['hiphop', 'lofi'] as const)
    it(`${id}：主旋律の音は、その日の主旋律にある音だけ（高さも同じ）で、基音は 2kHz 未満`, () => {
      for (const p of days) {
        const src = compose(p);
        const have = new Set(notes(src, 'melody').map((n) => n.e.midi[0]));
        for (const { e } of notes(arrange(src, p, id), 'melody')) {
          expect(have.has(e.midi[0])).toBe(true);
          expect(hz(e.midi[0])).toBeLessThan(2000);
        }
      }
    });

  for (const id of ['hiphop', 'lofi'] as const)
    it(`${id}：和音・ベースも耳に刺さらない高さ（和音 2kHz 未満、ベース 60Hz〜500Hz）、雨粒はそのまま`, () => {
      for (const p of days) {
        const src = compose(p);
        const sc = arrange(src, p, id);
        for (const { e } of notes(sc, 'pad')) for (const m of e.midi) expect(hz(m)).toBeLessThan(2000);
        for (const { e } of notes(sc, 'bass')) {
          expect(hz(e.midi[0])).toBeGreaterThanOrEqual(60);
          expect(hz(e.midi[0])).toBeLessThan(500);
        }
        expect(notes(sc, 'rain').length).toBe(notes(src, 'rain').length);
      }
    });

  it('同じ日・同じスタイルなら、毎回同じ譜面', () => {
    const p = days[0];
    for (const id of ['hiphop', 'lofi'] as const) expect(JSON.stringify(arrange(compose(p), p, id))).toBe(JSON.stringify(arrange(compose(p), p, id)));
  });

  it('スタンダードは元の楽譜のまま。テクノは和音（パッド）をそのまま残し、四つ打ちとくり返しのフレーズに置き換える', () => {
    const p = days[0];
    const src = compose(p);
    expect(arrange(src, p, 'standard')).toBe(src);
    const te = arrange(src, p, 'techno');
    expect(JSON.stringify(notes(te, 'pad'))).toBe(JSON.stringify(notes(src, 'pad')));
    for (let i = 0; i < te.length; i += 4) expect(te[i].some((e) => e.track === 'kick')).toBe(true);
    for (const { e } of notes(te, 'melody')) expect(hz(e.midi[0])).toBeLessThan(2000);
  });
});

describe('編曲：ヒップホップ（トラップ）', () => {
  it('主旋律はまばら（1小節に最大3音）で、4小節に1度は丸ごと休む', () => {
    for (const p of days) {
      const sc = arrange(compose(p), p, 'hiphop');
      for (let bar = 0; bar < p.totalBars; bar++) {
        const n = sc.slice(bar * 16, bar * 16 + 16).flat().filter((e) => e.track === 'melody').length;
        expect(n).toBeLessThanOrEqual(3);
        if (bar % 4 === 3) expect(n).toBe(0);
      }
      // 元の主旋律より、はっきり少ない
      expect(notes(sc, 'melody').length).toBeLessThan(notes(compose(p), 'melody').length * 0.6);
    }
  });

  it('808 はキックと同じ位置で鳴り、次のキックまで伸びる。和音は短いスタブ', () => {
    for (const p of days) {
      const sc = arrange(compose(p), p, 'hiphop');
      sc.forEach((evs) => {
        const kick = evs.some((e) => e.track === 'kick');
        const bass = evs.some((e) => e.track === 'bass');
        expect(bass).toBe(kick);
      });
      for (const { e } of notes(sc, 'pad')) expect(e.len!).toBeLessThanOrEqual(2);
      expect(notes(sc, 'hat').filter(({ e }) => (e.roll ?? 1) > 1).length).toBeGreaterThan(p.totalBars / 2);
    }
  });
});

describe('編曲：ローファイ（都会の夜）', () => {
  it('和音は 3・5・7・9度を実際に鳴らす（7度と9度の音が和音の中にある）', () => {
    for (const p of days) {
      const sc = arrange(compose(p), p, 'lofi');
      for (let bar = 0; bar < p.totalBars; bar++) {
        const chord = p.progression[bar % p.progression.length];
        const at0 = sc[bar * 16].filter((e) => e.track === 'pad').flatMap((e) => e.midi.map((m) => ((m % 12) + 12) % 12));
        for (const pc of pcs(p, chord, [6, 8])) expect(at0).toContain(pc);
      }
      for (let c = 0; c < 7; c++) for (const m of lofiVoicing(p, c)) expect(hz(m)).toBeLessThan(800);
    }
  });

  it('コードメロディ：主旋律の下に和音の音を重ね、主旋律がいちばん上の声', () => {
    for (const p of days) {
      const sc = arrange(compose(p), p, 'lofi');
      let stacked = 0;
      sc.forEach((evs) => {
        for (const m of evs.filter((e) => e.track === 'melody')) {
          const under = evs.filter((e) => e.track === 'pad' && e.vel < 0.3);
          for (const u of under) for (const x of u.midi) expect(x).toBeLessThan(m.midi[0]);
          if (under.length) stacked++;
        }
      });
      expect(stacked).toBeGreaterThan(0);
    }
  });

  it('全パートに跳ね：裏の8分の音は後ろへずれる（スネアはさらにもたれる）', () => {
    const p = days[0];
    const sc = arrange(compose(p), p, 'lofi');
    for (let i = 0; i < sc.length; i++)
      for (const e of sc[i]) if (i % 4 === 2 && e.track !== 'rain') expect(e.shift ?? 0).toBeGreaterThanOrEqual(0.3);
  });
});
