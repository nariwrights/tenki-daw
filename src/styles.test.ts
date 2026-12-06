// スタイル（味付け層）のテスト：どのスタイルでも、耳に刺さらない規律と、聞こえる範囲を守ること
import { describe, expect, it } from 'vitest';
import { RANGES, degreeToMidi } from './mapping';
import { STYLES, STYLE_ORDER, bassHit, motifNote, stepHash, styledTempo } from './styles';

const hz = (m: number) => 440 * 2 ** ((m - 69) / 12);
const keys = [0, 2, 4, 5, 7, 9].flatMap((rootPc) => (['major', 'dorian', 'minor'] as const).map((mode) => ({ rootPc, mode })));

describe('スタイル共通の規律', () => {
  it('テクノの反復フレーズは主旋律と同じく 250Hz 以上・2kHz 未満', () => {
    for (const k of keys)
      for (let chord = 0; chord < 7; chord++)
        for (let s = 0; s < 16; s++) {
          const m = motifNote(k, chord, s);
          if (m === null) continue;
          expect(hz(m)).toBeGreaterThanOrEqual(250);
          expect(hz(m)).toBeLessThan(2000);
        }
  });

  it('ローファイで足す7度の音も 250Hz〜4.5kHz に収まる', () => {
    for (const k of keys)
      for (let chord = 0; chord < 7; chord++) {
        const f = hz(degreeToMidi(k, chord + 6, 4));
        expect(f).toBeGreaterThanOrEqual(250);
        expect(f).toBeLessThan(4500);
      }
  });

  it('ベースのパターンは 60Hz 以上（スピーカーで鳴る高さ）', () => {
    for (const kind of ['offbeat', 'boom'] as const)
      for (const k of keys)
        for (let chord = 0; chord < 7; chord++)
          for (let s = 0; s < 16; s++) {
            const b = bassHit(kind, 2, s, chord);
            if (b) expect(hz(degreeToMidi(k, b.deg, 2))).toBeGreaterThanOrEqual(60);
          }
  });

  it('テンポは天気の幅のどこでも 50〜140 BPM', () => {
    const [lo, hi] = RANGES.temperature.tempo;
    for (const id of STYLE_ORDER)
      for (const tempo of [lo, hi]) {
        const t = styledTempo({ tempo }, STYLES[id]);
        expect(t).toBeGreaterThanOrEqual(50);
        expect(t).toBeLessThanOrEqual(140);
      }
  });

  it('主旋律はスタンダードより大きく上げない（触った音の存在感を保つ）、こもらせは 18kHz 以下', () => {
    for (const id of STYLE_ORDER) {
      // ローファイは上をこもらせて聞こえが下がる分だけ、0.5dB まで足してよい
      expect(STYLES[id].melodyDb).toBeLessThanOrEqual(-1.5);
      expect(STYLES[id].colourHz).toBeLessThanOrEqual(18000);
    }
  });
});

describe('リズムのパターン', () => {
  it('テクノは四つ打ち（どの場面でも拍の頭にキック）', () => {
    const d = STYLES.techno.drums;
    if (d === 'score') throw new Error('パターンがない');
    for (let section = 0; section < 5; section++)
      for (const s of [0, 4, 8, 12]) expect(d(section, s, 0).some((h) => h.kind === 'kick')).toBe(true);
  });

  it('ヒップホップとローファイは 2・4拍目にスネア（正午）', () => {
    for (const id of ['hiphop', 'lofi'] as const) {
      const d = STYLES[id].drums;
      if (d === 'score') throw new Error('パターンがない');
      for (const s of [4, 12]) expect(d(2, s, 0).some((h) => h.kind === 'snare')).toBe(true);
    }
  });

  it('強さは 0〜1、種類は3つだけ', () => {
    for (const id of STYLE_ORDER) {
      const d = STYLES[id].drums;
      if (d === 'score') continue;
      for (let section = 0; section < 5; section++)
        for (let s = 0; s < 16; s++)
          for (const h of d(section, s, s % 3)) {
            expect(['kick', 'snare', 'hat']).toContain(h.kind);
            expect(h.vel).toBeGreaterThan(0);
            expect(h.vel).toBeLessThanOrEqual(1);
          }
    }
  });

  it('主旋律の間引きは、同じ位置なら毎回同じ（同じ日は同じ曲）', () => {
    for (let s = 0; s < 400; s++) {
      expect(stepHash(s)).toBe(stepHash(s));
      expect(stepHash(s)).toBeGreaterThanOrEqual(0);
      expect(stepHash(s)).toBeLessThan(1);
    }
  });
});
