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

  it('和音に足す音（ローファイの7度・9度）も 250Hz〜4.5kHz に収まる', () => {
    for (const id of STYLE_ORDER)
      for (const x of STYLES[id].padExt)
        for (const k of keys)
          for (let chord = 0; chord < 7; chord++) {
            const f = hz(degreeToMidi(k, chord + x, 4));
            expect(f).toBeGreaterThanOrEqual(250);
            expect(f).toBeLessThan(4500);
          }
  });

  it('ベースのパターン（808 を含む）は 60Hz 以上・500Hz 未満', () => {
    for (const kind of ['offbeat', '808'] as const)
      for (const k of keys)
        for (let chord = 0; chord < 7; chord++)
          for (let bar = 0; bar < 4; bar++)
            for (let s = 0; s < 16; s++) {
              const b = bassHit(kind, 2, s, chord, bar);
              if (!b) continue;
              expect(hz(degreeToMidi(k, b.deg, 2))).toBeGreaterThanOrEqual(60);
              expect(hz(degreeToMidi(k, b.deg, 2))).toBeLessThan(500);
            }
  });

  it('ヒップホップは遅く感じさせない（スタンダード以上のテンポ）、ハイハットは連打を含み 16分で刻む', () => {
    expect(STYLES.hiphop.tempoMul).toBeGreaterThanOrEqual(1);
    const d = STYLES.hiphop.drums;
    if (d === 'score') throw new Error('パターンがない');
    let rolls = 0;
    for (let bar = 0; bar < 4; bar++)
      for (let s = 0; s < 16; s++) {
        const hats = d(2, s, bar).filter((h) => h.kind === 'hat');
        expect(hats.length).toBe(1);
        rolls += hats.filter((h) => (h.roll ?? 1) > 1).length;
      }
    expect(rolls).toBeGreaterThanOrEqual(3);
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
