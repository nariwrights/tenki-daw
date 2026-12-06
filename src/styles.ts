// スタイル（ジャンル）＝天気から作った曲の上に重ねる「味付け層」。
// 天気の変換ルール（mapping.ts）と楽譜（score.ts）はそのまま。ここでは
//   リズムのパターン／音色のセット／テンポの倍率／エフェクト
// の組み合わせだけを決める。Tone.js を使わないので、テストからも呼べる。
//
// 全スタイル共通の規律（イヤホンで刺さらない）：
// - 主旋律の音色とオクターブは共通（基音は 2kHz 未満）。テクノの反復フレーズも同じ範囲に収める
// - ドラムの雑音は高音を丸めてから鳴らす。こもらせるフィルターは曲の層だけにかけ、触った音にはかけない
import { degreeToMidi, type MusicParams } from './mapping';

export type StyleId = 'standard' | 'techno' | 'hiphop' | 'lofi';
export type DrumKind = 'kick' | 'snare' | 'hat';
export interface DrumHit { kind: DrumKind; vel: number }

export interface Style {
  id: StyleId;
  name: string;
  /** 切り替えたときの一文で使う説明 */
  desc: string;
  /** 天気から決めたテンポに掛ける倍率 */
  tempoMul: number;
  /** 裏の8分（各拍の3つ目の16分音符）を、16分音符の何割ぶん遅らせるか（跳ねる感じ） */
  swing: number;
  /** 主旋律：楽譜どおり／テクノの反復フレーズ */
  melody: 'score' | 'motif';
  /** 楽譜の主旋律のうち鳴らす割合（すき間を作る。同じ日なら同じ音が残る） */
  melodyKeep: number;
  /** 主旋律の音量（dB）。触った音の存在感（主旋律と同じか少し上）を保つため、上げる方向には使わない */
  melodyDb: number;
  /** ベース：楽譜どおり／裏打ちの8分（テクノ）／ブーンバップの跳ね（ヒップホップ） */
  bass: 'score' | 'offbeat' | 'boom';
  /** 和音に7度を足す（ローファイのジャジーな響き） */
  pad7th: boolean;
  /** 曲の層だけにかけるこもらせフィルター（Hz）。触った音にはかけない */
  colourHz: number;
  /** こもらせフィルターの傾き（-24 は急にこもる） */
  colourRolloff: -12 | -24;
  /** テープの揺れ（0〜1）と、その速さ（Hz）・深さ（0〜1） */
  wobble: number;
  wobbleHz: number;
  wobbleDepth: number;
  /** 曲の層を軽く歪ませて輪郭を崩す量（0〜1）。高い倍音はこもらせフィルターで落とす */
  drive: number;
  /** レコードの針の音（サーッという床のノイズとプツプツ）の量（0〜1） */
  vinyl: number;
  /** 主旋律の音ごとの音程のよれ（セント）。テープの伸びのような不安定さ */
  detune: number;
  /** スネアとハイハットの音量（dB）・スネアの余韻（秒） */
  snare: { noiseDb: number; bodyDb: number; decay: number };
  hatDb: number;
  /** 主旋律のこだま（付点8分）の量 0〜1 */
  echo: number;
  /** パッドのフィルターの下限（Hz） */
  padFilterHz: number;
  /** 音色のセット（Tone.js の set() にそのまま渡す） */
  pad: Record<string, unknown>;
  bassSynth: Record<string, unknown>;
  kick: Record<string, unknown>;
  /** ドラム：楽譜どおり（スタンダード）／スタイルのパターン */
  drums: 'score' | ((section: number, stepInBar: number, bar: number) => DrumHit[]);
}

const at = (steps: number[], s: number) => steps.includes(s);

/** テクノ：四つ打ち。夜明けはキックだけ、昼に向けて裏打ちのハイハットとクラップが重なる */
function technoDrums(section: number, s: number): DrumHit[] {
  const out: DrumHit[] = [];
  if (at([0, 4, 8, 12], s)) out.push({ kind: 'kick', vel: section === 0 ? 0.6 : 0.9 });
  if (section >= 1 && at([2, 6, 10, 14], s)) out.push({ kind: 'hat', vel: 0.55 });
  if ((section === 2 || section === 3) && at([4, 12], s)) out.push({ kind: 'snare', vel: 0.45 });
  return out;
}

/** ヒップホップ（ブーンバップ）：ドラムが主役。夜明けから最初の拍で鳴る。
 *  ドン（1拍目）・タッ（2拍目）・ドッドン（2拍目の裏の裏＋3拍目の裏）・タッ（4拍目）。
 *  奇数小節はキックが1つ増え、小節の終わりに小さな「ゴースト」スネアが入る */
function hiphopDrums(section: number, s: number, bar: number): DrumHit[] {
  const out: DrumHit[] = [];
  const odd = bar % 2 === 1;
  if (s === 0) out.push({ kind: 'kick', vel: 1 });
  if (s === 10) out.push({ kind: 'kick', vel: 0.85 });
  if (s === 7 && odd) out.push({ kind: 'kick', vel: 0.6 });
  if (s === 3 && !odd && section >= 1) out.push({ kind: 'kick', vel: 0.4 });
  if (at([4, 12], s)) out.push({ kind: 'snare', vel: 1 });
  if (s === 15 && odd) out.push({ kind: 'snare', vel: 0.22 });
  if (s % 2 === 0) out.push({ kind: 'hat', vel: s % 4 === 0 ? 0.5 : 0.32 });
  return out;
}

/** ローファイ：やわらかいキックと、乾いた軽いスネア。夜明けから鳴る。ハイハットはごく小さく */
function lofiDrums(_section: number, s: number, bar: number): DrumHit[] {
  const out: DrumHit[] = [];
  if (s === 0 || s === 10 || (bar % 2 === 1 && s === 7)) out.push({ kind: 'kick', vel: s === 0 ? 0.85 : 0.55 });
  if (at([4, 12], s)) out.push({ kind: 'snare', vel: 0.75 });
  if (s % 2 === 0) out.push({ kind: 'hat', vel: s % 4 === 0 ? 0.35 : 0.2 });
  return out;
}

const PAD_STANDARD = { envelope: { attack: 0.8, decay: 0.6, sustain: 0.8, release: 3 }, volume: -11 };
const BASS_STANDARD = { oscillator: { type: 'square' }, envelope: { attack: 0.04, decay: 0.4, sustain: 0.6, release: 0.8 }, filterEnvelope: { baseFrequency: 180, octaves: 1.8, decay: 0.4 }, volume: -14 };
const KICK_STANDARD = { pitchDecay: 0.06, octaves: 4, envelope: { decay: 0.4 }, volume: -10 };
const SNARE_STANDARD = { noiseDb: -15, bodyDb: -16, decay: 0.16 };
// 味付けを足さないときの値（スタンダードとテクノ）
const PLAIN = { colourRolloff: -12 as const, wobble: 0, wobbleHz: 0.55, wobbleDepth: 0.12, drive: 0, vinyl: 0, detune: 0, snare: SNARE_STANDARD, hatDb: -22 };

export const STYLES: Record<StyleId, Style> = {
  standard: {
    id: 'standard', name: 'スタンダード', desc: '天気の変換ルールそのままの音',
    tempoMul: 1, swing: 0, melody: 'score', melodyKeep: 1, melodyDb: -2, bass: 'score', pad7th: false,
    colourHz: 18000, echo: 0, padFilterHz: 700, ...PLAIN,
    pad: PAD_STANDARD, bassSynth: BASS_STANDARD, kick: KICK_STANDARD, drums: 'score',
  },
  techno: {
    id: 'techno', name: 'テクノ', desc: '四つ打ちと、同じ形をくり返す短いフレーズ',
    tempoMul: 1.25, swing: 0, melody: 'motif', melodyKeep: 1, melodyDb: -2, bass: 'offbeat', pad7th: false,
    colourHz: 9000, echo: 0.28, padFilterHz: 520, ...PLAIN,
    pad: { envelope: { attack: 0.02, decay: 0.35, sustain: 0.25, release: 0.7 }, volume: -13 },
    bassSynth: { oscillator: { type: 'square' }, envelope: { attack: 0.01, decay: 0.18, sustain: 0.2, release: 0.15 }, filterEnvelope: { baseFrequency: 150, octaves: 2.2, decay: 0.15 }, volume: -13 },
    kick: { pitchDecay: 0.05, octaves: 5, envelope: { decay: 0.45 }, volume: -8 },
    drums: technoDrums,
  },
  // ヒップホップ：ドラムが主役。太く長いキック、胴の鳴るスネア、強い跳ね。ベースは三角波で低く丸く、キックに寄りそう
  hiphop: {
    id: 'hiphop', name: 'ヒップホップ', desc: 'ドラムが主役の、重く跳ねるブーンバップ',
    tempoMul: 0.88, swing: 0.5, melody: 'score', melodyKeep: 0.45, melodyDb: -2.5, bass: 'boom', pad7th: false,
    colourHz: 3600, colourRolloff: -12, echo: 0, padFilterHz: 600,
    wobble: 0, wobbleHz: 0.55, wobbleDepth: 0.12, drive: 0.2, vinyl: 0, detune: 0,
    snare: { noiseDb: -10, bodyDb: -8, decay: 0.24 }, hatDb: -19,
    pad: { envelope: { attack: 0.02, decay: 0.9, sustain: 0.3, release: 0.9 }, volume: -14 },
    bassSynth: { oscillator: { type: 'triangle' }, envelope: { attack: 0.01, decay: 0.7, sustain: 0.6, release: 0.5 }, filterEnvelope: { baseFrequency: 220, octaves: 0.6, decay: 0.3 }, volume: -6 },
    kick: { pitchDecay: 0.09, octaves: 6, envelope: { decay: 0.75 }, volume: -3 },
    drums: hiphopDrums,
  },
  // ローファイ：針のサーッ・プツプツ、よれるテープ、軽い歪み、急にこもる上の帯域。音の輪郭が少し崩れる
  lofi: {
    id: 'lofi', name: 'ローファイ', desc: 'レコードの針の音と、よれるテープの、くぐもった音',
    tempoMul: 0.78, swing: 0.33, melody: 'score', melodyKeep: 0.5, melodyDb: -1.5, bass: 'score', pad7th: true,
    colourHz: 1700, colourRolloff: -24, echo: 0, padFilterHz: 450,
    wobble: 1, wobbleHz: 0.6, wobbleDepth: 0.8, drive: 0.5, vinyl: 1, detune: 14,
    snare: { noiseDb: -14, bodyDb: -12, decay: 0.12 }, hatDb: -23,
    pad: { envelope: { attack: 0.3, decay: 0.8, sustain: 0.7, release: 2.5 }, volume: -11 },
    bassSynth: { oscillator: { type: 'triangle' }, envelope: { attack: 0.04, decay: 0.5, sustain: 0.7, release: 0.6 }, filterEnvelope: { baseFrequency: 130, octaves: 1, decay: 0.4 }, volume: -10 },
    kick: { pitchDecay: 0.06, octaves: 3, envelope: { decay: 0.45 }, volume: -7 },
    drums: lofiDrums,
  },
};
export const STYLE_ORDER: StyleId[] = ['standard', 'techno', 'hiphop', 'lofi'];
export const isStyleId = (v: unknown): v is StyleId => typeof v === 'string' && v in STYLES;

/** スタイルを掛けたテンポ（BPM） */
export const styledTempo = (p: Pick<MusicParams, 'tempo'>, s: Style) => Math.round(p.tempo * s.tempoMul);

/** 同じ位置なら毎回同じ値になる 0〜1（主旋律を間引くときに使う。同じ日は同じ曲のまま） */
export function stepHash(step: number): number {
  const x = Math.sin(step * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

// テクノの反復フレーズ：1小節の中の位置と、和音の根音からの段。小節ごとに和音に沿って高さが動く
const MOTIF: { s: number; o: number }[] = [
  { s: 0, o: 0 }, { s: 3, o: 4 }, { s: 6, o: 2 }, { s: 10, o: 4 }, { s: 12, o: 7 },
];
/** テクノのフレーズの音（なければ null）。主旋律と同じオクターブ4・段の上限9で、基音は 2kHz 未満 */
export function motifNote(p: Pick<MusicParams, 'rootPc' | 'mode'>, chord: number, stepInBar: number): number | null {
  const m = MOTIF.find((x) => x.s === stepInBar);
  if (!m) return null;
  let deg = chord + m.o;
  while (deg > 9) deg -= 7;
  return degreeToMidi(p, deg, 4);
}

/** ベースのパターン（その16分音符で鳴らす段・長さ・強さ。なければ null） */
export function bassHit(kind: Style['bass'], section: number, stepInBar: number, chord: number): { deg: number; dur: string; vel: number } | null {
  if (kind === 'offbeat') return section >= 1 && stepInBar % 4 === 2 ? { deg: chord, dur: '16n', vel: 0.7 } : null;
  // ブーンバップのベース：キックと同じ位置で、根音を長く太く。3拍目の裏だけ5度へ
  if (kind === 'boom') {
    if (stepInBar === 0) return { deg: chord, dur: '4n.', vel: 0.95 };
    if (stepInBar === 7) return { deg: chord, dur: '16n', vel: 0.55 };
    if (stepInBar === 10) return { deg: chord + 4, dur: '4n', vel: 0.8 };
  }
  return null;
}
