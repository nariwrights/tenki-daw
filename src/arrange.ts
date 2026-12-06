// 編曲（フェーズ3.5）：鳴らす前に、天気から作った楽譜をスタイルの曲調へ書き換える。
// 着せ替え（音色・テンポ）だけでなく、譜面そのもの＝フレーズ・ベースライン・和音の響き・グルーヴを変える。
//
// 天気の同一性として残すもの：
// - 小節ごとの和音の流れ（progression）。ベースは各小節の頭で必ずその和音の根音を弾く
// - 場面構成（5場面・小節数）。主旋律は「その日の主旋律」の音から選び、高さは変えない
// - 雨粒（降水）はそのまま
// 音は鳴らさない（Tone.js を使わない）ので、テストからも呼べる。同じ日・同じスタイルなら毎回同じ譜面。
//
// 耳に刺さらない規律：主旋律の音は元の楽譜の音そのもの（オクターブ4・2kHz 未満）。
// 和音の音・ローファイで主旋律の下に重ねる音は、どれも主旋律より低いか、オクターブ4の範囲（2kHz 未満）に収める。
import { degreeToMidi, type MusicParams } from './mapping';
import type { NoteEvent } from './score';
import { STYLES, bassHit, motifNote, type DrumHit, type StyleId } from './styles';

type P = Pick<MusicParams, 'rootPc' | 'mode' | 'progression' | 'barsPerSection'>;

const SECTIONS = 5;

/** スタイルに合わせて楽譜を編曲する。スタンダードは元の楽譜のまま。
 *  鳴らす音はすべてここで先に決まるので、空に描く譜面（ピアノロール）も同じものを読む */
export function arrange(score: NoteEvent[][], p: P, id: StyleId): NoteEvent[][] {
  if (id === 'hiphop') return arrangeBars(score, p, trapBar);
  if (id === 'lofi') return arrangeBars(score, p, lofiBar);
  if (id === 'techno') return arrangeBars(score, p, technoBar);
  return score;
}

interface Bar {
  bar: number;
  section: number;
  chord: number;
  next: number; // 次の小節の和音
  src: NoteEvent[][]; // この小節の元の楽譜（16個）
  melody: { s: number; e: NoteEvent }[]; // 元の主旋律
  out: (s: number, e: NoteEvent) => void;
}

function arrangeBars(score: NoteEvent[][], p: P, fn: (b: Bar, p: P) => void): NoteEvent[][] {
  const out: NoteEvent[][] = score.map(() => []);
  const bars = score.length / 16;
  for (let bar = 0; bar < bars; bar++) {
    const s0 = bar * 16;
    const src = score.slice(s0, s0 + 16);
    const melody: Bar['melody'] = [];
    src.forEach((evs, s) => {
      for (const e of evs) {
        if (e.track === 'melody') melody.push({ s, e });
        // 雨粒はその日のしるしなので、どのスタイルでもそのまま
        if (e.track === 'rain') out[s0 + s].push(e);
      }
    });
    fn(
      {
        bar,
        section: Math.min(Math.floor(bar / p.barsPerSection), SECTIONS - 1),
        chord: p.progression[bar % p.progression.length],
        next: p.progression[(bar + 1) % p.progression.length],
        src,
        melody,
        out: (s, e) => {
          // 小節をまたぐ「食い込み」は前の小節の最後に置く
          const i = s0 + s;
          if (i >= 0 && i < out.length) out[i].push(e);
        },
      },
      p,
    );
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// テクノ：和音（パッド）は天気の楽譜のまま。主旋律は同じ形をくり返す短いフレーズに、ベースは裏打ちの8分に、
// ドラムは四つ打ちに置き換える（跳ねはなし）
// ---------------------------------------------------------------------------------------------
function technoBar(b: Bar, p: P) {
  const drums = STYLES.techno.drums;
  if (drums === 'score') return;
  b.src.forEach((evs, s) => evs.forEach((e) => e.track === 'pad' && b.out(s, e)));
  for (let s = 0; s < 16; s++) {
    for (const h of drums(b.section, s, b.bar)) b.out(s, drumEvent(h, 0));
    const m = motifNote(p, b.chord, s);
    if (m !== null) b.out(s, { track: 'melody', midi: [m], dur: '16n', vel: s === 0 ? 0.7 : 0.55 });
    const bh = bassHit('offbeat', b.section, s, b.chord);
    if (bh) b.out(s, { track: 'bass', midi: [degreeToMidi(p, bh.deg, 2)], dur: bh.dur, vel: bh.vel });
  }
}

const drumEvent = (h: DrumHit, shift: number): NoteEvent => ({ track: h.kind, midi: [0], dur: '16n', vel: h.vel, shift, ...(h.roll ? { roll: h.roll } : {}) });

// ---------------------------------------------------------------------------------------------
// ヒップホップ（日本の現行トラップ＋弾むノリ）
// - 主旋律：その小節の元の主旋律から1〜2音だけ拾い、食い込んだ位置に短いプラックとして置く。4小節に1度は丸ごと休む
// - 808：キックのリズムから作る。キックと同じ位置で鳴らし、次のキックまで伸ばしてすべらせる。
//        跳ねる食い込み（7）ではオクターブ上へ跳ね、4小節目の終わりは5度へ上がって次の頭へ
// - 和音：根音・5度・7度だけの冷たい短いスタブ。小節の頭と、奇数小節は3拍目の裏にも
// - グルーヴ：裏の8分をわずかに後ろへ（弾む）。推進力はハイハットの連打
// ---------------------------------------------------------------------------------------------
const trapGroove = (s: number) => (s % 4 === 2 ? 0.12 : s % 2 === 1 ? 0.06 : 0);

function trapBar(b: Bar, p: P) {
  const drums = STYLES.hiphop.drums;
  if (drums === 'score') return;
  const b4 = b.bar % 4;
  const kicks: number[] = [];
  for (let s = 0; s < 16; s++)
    for (const h of drums(b.section, s, b.bar)) {
      b.out(s, drumEvent(h, h.kind === 'hat' ? 0 : trapGroove(s)));
      if (h.kind === 'kick') kicks.push(s);
    }

  // 808：キックのリズムから
  kicks.forEach((s, i) => {
    const next = kicks[i + 1] ?? 16;
    const deg = s === 7 ? b.chord + 7 : s >= 12 ? b.chord + 4 : b.chord;
    const len = s === 7 ? 2.5 : next - s - 0.25;
    b.out(s, { track: 'bass', midi: [degreeToMidi(p, deg, 2)], dur: '16n', len, vel: s === 0 ? 1 : 0.8, shift: trapGroove(s) });
  });

  // 和音のスタブ
  const stab = [b.chord, b.chord + 4, b.chord + 6].map((d) => degreeToMidi(p, d, 4));
  b.out(0, { track: 'pad', midi: stab, dur: '16n', len: 1.5, vel: 0.6 });
  if (b4 % 2 === 1 && b.section > 0) b.out(10, { track: 'pad', midi: stab, dur: '16n', len: 1, vel: 0.42, shift: trapGroove(10) });

  // 主旋律：まばらなプラック
  if (b4 === 3 || b.melody.length === 0) return; // 大きな休符
  const slots = b4 % 2 === 0 ? [3, 10] : [0, 11];
  const picks = b.section === 0 || b.melody.length === 1 ? [b.melody[0]] : [b.melody[0], b.melody[b.melody.length - 1]];
  picks.forEach((m, i) => {
    const s = slots[i];
    // まばらで短いぶん、1音は少し強く（触った音とメロディの釣り合いを保つ）
    b.out(s, { track: 'melody', midi: m.e.midi, dur: '16n', len: 1, vel: 0.85, shift: trapGroove(s) });
    // 装飾：2小節目は同じ音をすぐ後ろで小さく弾き直す（ピコッと弾む）
    if (b4 === 1 && i === picks.length - 1 && s < 15) b.out(s + 1, { track: 'melody', midi: m.e.midi, dur: '16n', len: 0.6, vel: 0.42, shift: trapGroove(s + 1) });
  });
}

// ---------------------------------------------------------------------------------------------
// ローファイ（都会の夜のチル）
// - 和音：3度・5度・7度・9度のボイシング（根音はベースに任せる）を、エレピのように少しずらして（ストラム）弾く。
//         奇数小節の最後には、次の小節の和音を先取りして小さく弾く（食い込み）
// - 主旋律：元の主旋律から最大3音を拾い、その下に和音の音（7度・9度を含む）を2つ重ねる＝コードメロディ。
//           主旋律が一番上の声。高さは元の音のまま、下の声はそれより低い
// - ベース：根音 → 5度 → 根音 → 次の和音へ向かう経過音（ウォーキング風）
// - グルーヴ：全パートに気だるい跳ね。スネアと主旋律はさらに少し後ろへ（もたれる）
// ---------------------------------------------------------------------------------------------
const lofiGroove = (s: number) => (s % 4 === 2 ? 0.3 : s % 2 === 1 ? 0.15 : 0);

/** 和音の響き：3度・5度・7度・9度（オクターブ3〜4の中ほど）。低すぎる声は1オクターブ上げてにごりを避ける */
export function lofiVoicing(p: Pick<MusicParams, 'rootPc' | 'mode'>, chord: number): number[] {
  return [2, 4, 6, 8].map((x) => {
    const m = degreeToMidi(p, chord + x, 3);
    return m < 52 ? m + 12 : m;
  });
}

function strum(b: Bar, s: number, notes: number[], len: number, vel: number, base: number) {
  notes.forEach((m, k) => b.out(s, { track: 'pad', midi: [m], dur: '8n', len, vel: vel * (1 - k * 0.06), shift: base + k * 0.07 }));
}

function lofiBar(b: Bar, p: P) {
  const drums = STYLES.lofi.drums;
  if (drums === 'score') return;
  for (let s = 0; s < 16; s++)
    for (const h of drums(b.section, s, b.bar)) b.out(s, drumEvent(h, lofiGroove(s) + (h.kind === 'snare' ? 0.1 : 0)));

  // ベース（ウォーキング風）
  const bass = (s: number, deg: number, len: number, vel: number) => b.out(s, { track: 'bass', midi: [degreeToMidi(p, deg, 2)], dur: '8n', len, vel, shift: lofiGroove(s) });
  bass(0, b.chord, 5.5, 0.8);
  bass(6, b.chord + 4, 3.5, 0.6);
  bass(10, b.chord, 3, 0.65);
  bass(14, b.next + 1, 1.8, 0.5);

  // コードメロディで鳴らす主旋律（最大3音）
  const keep = b.melody.filter((_, i) => i % 2 === 0).slice(0, 3);
  // 主旋律と同時に弾く和音は、主旋律より上に出る声を1オクターブ下げる（主旋律がいつもいちばん上。7度・9度の色は残す）
  const below = (s: number, notes: number[]) => {
    const top = keep.find((m) => m.s === s)?.e.midi[0];
    return top === undefined ? notes : notes.map((x) => (x >= top - 1 ? x - 12 : x));
  };

  // 和音のボイシング
  const voicing = lofiVoicing(p, b.chord);
  strum(b, 0, below(0, voicing), b.bar % 2 === 1 ? 13 : 9, 0.5, 0);
  if (b.bar % 2 === 0) strum(b, 10, below(10, voicing.slice(0, 3)), 4, 0.3, lofiGroove(10));
  else strum(b, 14, below(14, lofiVoicing(p, b.next).slice(1)), 2, 0.3, lofiGroove(14));

  // 下に重ねる候補：和音の 3・5・7・9度（オクターブ4）
  const tones = [2, 4, 6, 8].map((x) => degreeToMidi(p, b.chord + x, 4)).flatMap((m) => [m - 12, m]);
  for (const m of keep) {
    const top = m.e.midi[0];
    const sh = lofiGroove(m.s) + 0.08;
    const len = m.e.dur === '4n' ? 4 : 2.5;
    b.out(m.s, { track: 'melody', midi: [top], dur: '8n', len, vel: 0.62, shift: sh });
    const under = tones.filter((x) => x < top - 1 && x >= top - 10).sort((a, c) => c - a).slice(0, 2);
    if (under.length) b.out(m.s, { track: 'pad', midi: under, dur: '8n', len: len * 0.8, vel: 0.28, shift: sh + 0.03 });
  }
}
