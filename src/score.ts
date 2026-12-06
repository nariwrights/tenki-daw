// 曲の中身（どの16分音符で何を鳴らすか）を決める。音は鳴らさない（Tone.js を使わない）ので、テストからも呼べる。
// 日付を種にした乱数で最初に全部決めておく → 同じ日は同じ曲になる。
import { MusicParams, degreeToMidi, seededRandom } from './mapping';

export type Track = 'pad' | 'bass' | 'melody' | 'rain' | 'kick' | 'hat' | 'snare';
export interface NoteEvent {
  track: Track;
  midi: number[];
  dur: string;
  vel: number;
  /** 以下は編曲（arrange.ts）で使う。len：長さを16分音符いくつ分かで（dur より優先。テンポが変わっても譜面どおり） */
  len?: number;
  /** グルーヴ：拍からどれだけ後ろへずらすか（16分音符の何割ぶん） */
  shift?: number;
  /** ハイハットの連打：その16分音符を何回に割るか */
  roll?: number;
}

// 場面ごとに鳴る楽器と、メロディの密度（8分音符ごとに鳴る確率）
const ARRANGEMENT: { tracks: Track[]; melody: number }[] = [
  { tracks: ['pad', 'bass', 'melody', 'rain'], melody: 0.35 }, // 夜明け
  { tracks: ['pad', 'bass', 'melody', 'rain'], melody: 0.4 }, // 午前
  { tracks: ['pad', 'bass', 'melody', 'rain', 'kick', 'hat'], melody: 0.55 }, // 正午
  { tracks: ['pad', 'bass', 'melody', 'rain', 'kick'], melody: 0.45 }, // 午後
  { tracks: ['pad', 'bass', 'melody', 'rain'], melody: 0.3 }, // 夕暮れ
];

/** 曲の楽譜を作る。戻り値は 16分音符ごとのイベント一覧 */
export function compose(p: MusicParams): NoteEvent[][] {
  const rnd = seededRandom(p.seed * 7 + 3);
  const steps = p.totalBars * 16;
  const score: NoteEvent[][] = Array.from({ length: steps }, () => []);
  let melodyDeg = 4; // 今のメロディの段（音階の5番目あたりから始める）

  for (let bar = 0; bar < p.totalBars; bar++) {
    const section = Math.min(Math.floor(bar / p.barsPerSection), ARRANGEMENT.length - 1);
    const arr = ARRANGEMENT[section];
    const has = (t: Track) => arr.tracks.includes(t);
    const chord = p.progression[bar % p.progression.length];
    const s0 = bar * 16;

    if (has('pad')) {
      // 声の数：1=根音だけ, 2=根音+5度, 3=三和音, 4=四和音
      const degs = [chord, chord + 4, chord + 2, chord + 6].slice(0, p.padVoices);
      score[s0].push({ track: 'pad', midi: degs.map((d) => degreeToMidi(p, d, 4)), dur: '1m', vel: 0.6 });
    }
    if (has('bass')) {
      score[s0].push({ track: 'bass', midi: [degreeToMidi(p, chord, 2)], dur: '2n', vel: 0.7 });
      score[s0 + 8].push({ track: 'bass', midi: [degreeToMidi(p, chord + (rnd() < 0.5 ? 4 : 0), 2)], dur: '4n', vel: 0.55 });
    }
    if (has('kick')) {
      score[s0].push({ track: 'kick', midi: [36], dur: '8n', vel: 0.7 });
      score[s0 + 8].push({ track: 'kick', midi: [36], dur: '8n', vel: 0.5 });
    }
    if (has('hat')) {
      for (const s of [4, 12]) score[s0 + s].push({ track: 'hat', midi: [0], dur: '16n', vel: 0.3 });
    }
    if (has('melody')) {
      const lift = p.sectionLift[section];
      for (let e = 0; e < 8; e++) {
        if (rnd() >= arr.melody) continue;
        // 拍の頭は和音の音に寄せる、それ以外は隣の段へ歩く
        if (e % 2 === 0 && rnd() < 0.6) {
          const tones = [chord, chord + 2, chord + 4];
          melodyDeg = tones.reduce((a, b) => (Math.abs(b - melodyDeg) < Math.abs(a - melodyDeg) ? b : a));
        } else {
          melodyDeg += [-2, -1, -1, 1, 1, 2][Math.floor(rnd() * 6)];
        }
        melodyDeg = Math.min(Math.max(melodyDeg, 0), 9); // 高さの上限・下限
        // オクターブ4（およそ 260〜1400Hz）。5 にすると基音が 2〜3kHz に届き、イヤホンで耳に刺さった
        score[s0 + e * 2].push({ track: 'melody', midi: [degreeToMidi(p, melodyDeg + lift, 4)], dur: rnd() < 0.3 ? '4n' : '8n', vel: 0.5 + rnd() * 0.3 });
      }
    }
    if (has('rain') && p.rainPerBar > 0) {
      for (let k = 0; k < p.rainPerBar; k++) {
        const s = s0 + Math.floor(rnd() * 16);
        score[s].push({ track: 'rain', midi: [degreeToMidi(p, Math.floor(rnd() * 7), 6)], dur: '32n', vel: 0.2 + rnd() * 0.3 });
      }
    }
  }
  return score;
}

// ---- 空を触ったときの音（フェーズ2）。どれも「その瞬間の和音の音」だけを選ぶので、曲から浮かない ----

/** 楽譜の位置（16分音符の番号）から、その小節の和音（音階の何段目か）を返す */
export function chordAtStep(p: Pick<MusicParams, 'progression'>, step: number): number {
  const bar = Math.floor(Math.max(0, step) / 16);
  return p.progression[bar % p.progression.length];
}

/** 和音の音（根音・3度・5度）を、low〜high 段の範囲で並べる */
export function chordTones(chord: number, low = 0, high = 14): number[] {
  const out: number[] = [];
  for (let d = chord - 7; d <= high + 7; d++) {
    const rel = (((d - chord) % 7) + 7) % 7;
    if ((rel === 0 || rel === 2 || rel === 4) && d >= low && d <= high) out.push(d);
  }
  return out;
}

/** タップの高さ（0=画面の下、1=上）→ チャイムの段。高いところほど高い音、和音の音にだけ吸い付く */
export function chimeDegree(chord: number, height: number): number {
  const target = Math.min(1, Math.max(0, height)) * 14;
  const tones = chordTones(chord, 0, 14);
  return tones.reduce((a, b) => (Math.abs(b - target) < Math.abs(a - target) ? b : a));
}

/** 風のアルペジオ：i 番目の音の段。右になぞると上り、左になぞると下り */
export function arpDegree(chord: number, i: number, dir: 1 | -1): number {
  const tones = chordTones(chord, 0, 11);
  const n = tones.length;
  const k = ((i % n) + n) % n;
  return dir === 1 ? tones[k] : tones[n - 1 - k];
}
