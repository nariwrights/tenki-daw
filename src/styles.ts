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
  /** テープの揺れ（0〜1） */
  wobble: number;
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

/** ヒップホップ（ブーンバップ）：1拍目と3拍目の裏でキック、2・4拍目にスネア、8分のハイハットが跳ねる */
function hiphopDrums(section: number, s: number, bar: number): DrumHit[] {
  const out: DrumHit[] = [];
  const edge = section === 0 || section === 4;
  if (!(section === 0) && (at([0, 10], s) || (bar % 2 === 1 && s === 7))) out.push({ kind: 'kick', vel: s === 0 ? 0.9 : 0.7 });
  if (at([4, 12], s)) out.push({ kind: 'snare', vel: edge ? 0.5 : 0.85 });
  if (section !== 4 && s % 2 === 0) out.push({ kind: 'hat', vel: s % 4 === 0 ? 0.45 : 0.28 });
  return out;
}

/** ローファイ：やわらかいキックと、軽く当てるスネア。ハイハットはごく小さく */
function lofiDrums(section: number, s: number, bar: number): DrumHit[] {
  const out: DrumHit[] = [];
  if (section !== 0 && (s === 0 || s === 10 || (bar % 2 === 1 && s === 7))) out.push({ kind: 'kick', vel: s === 0 ? 0.75 : 0.5 });
  if (section !== 0 && at([4, 12], s)) out.push({ kind: 'snare', vel: 0.5 });
  if (section !== 4 && s % 2 === 0) out.push({ kind: 'hat', vel: s % 4 === 0 ? 0.3 : 0.18 });
  return out;
}

const PAD_STANDARD = { envelope: { attack: 0.8, decay: 0.6, sustain: 0.8, release: 3 }, volume: -11 };
const BASS_STANDARD = { envelope: { attack: 0.04, decay: 0.4, sustain: 0.6, release: 0.8 }, filterEnvelope: { baseFrequency: 180, octaves: 1.8, decay: 0.4 }, volume: -14 };
const KICK_STANDARD = { pitchDecay: 0.06, octaves: 4, envelope: { decay: 0.4 }, volume: -10 };

export const STYLES: Record<StyleId, Style> = {
  standard: {
    id: 'standard', name: 'スタンダード', desc: '天気の変換ルールそのままの音',
    tempoMul: 1, swing: 0, melody: 'score', melodyKeep: 1, melodyDb: -2, bass: 'score', pad7th: false,
    colourHz: 18000, wobble: 0, echo: 0, padFilterHz: 700,
    pad: PAD_STANDARD, bassSynth: BASS_STANDARD, kick: KICK_STANDARD, drums: 'score',
  },
  techno: {
    id: 'techno', name: 'テクノ', desc: '四つ打ちと、同じ形をくり返す短いフレーズ',
    tempoMul: 1.25, swing: 0, melody: 'motif', melodyKeep: 1, melodyDb: -2, bass: 'offbeat', pad7th: false,
    colourHz: 9000, wobble: 0, echo: 0.28, padFilterHz: 520,
    pad: { envelope: { attack: 0.02, decay: 0.35, sustain: 0.25, release: 0.7 }, volume: -13 },
    bassSynth: { envelope: { attack: 0.01, decay: 0.18, sustain: 0.2, release: 0.15 }, filterEnvelope: { baseFrequency: 150, octaves: 2.2, decay: 0.15 }, volume: -13 },
    kick: { pitchDecay: 0.05, octaves: 5, envelope: { decay: 0.45 }, volume: -8 },
    drums: technoDrums,
  },
  hiphop: {
    id: 'hiphop', name: 'ヒップホップ', desc: 'ゆったり跳ねるブーンバップのビート',
    tempoMul: 0.92, swing: 0.3, melody: 'score', melodyKeep: 0.6, melodyDb: -2.5, bass: 'boom', pad7th: false,
    colourHz: 3600, wobble: 0, echo: 0, padFilterHz: 600,
    pad: { envelope: { attack: 0.05, decay: 1.2, sustain: 0.45, release: 1.2 }, volume: -12 },
    bassSynth: { envelope: { attack: 0.02, decay: 0.5, sustain: 0.8, release: 0.4 }, filterEnvelope: { baseFrequency: 140, octaves: 1.2, decay: 0.3 }, volume: -12 },
    kick: { pitchDecay: 0.07, octaves: 4, envelope: { decay: 0.5 }, volume: -8 },
    drums: hiphopDrums,
  },
  lofi: {
    id: 'lofi', name: 'ローファイ', desc: 'くぐもった温かい音と、テープのゆるい揺れ',
    tempoMul: 0.8, swing: 0.2, melody: 'score', melodyKeep: 0.5, melodyDb: -1.5, bass: 'score', pad7th: true,
    colourHz: 2000, wobble: 1, echo: 0, padFilterHz: 450,
    pad: { envelope: { attack: 0.3, decay: 0.8, sustain: 0.7, release: 2.5 }, volume: -11 },
    bassSynth: { envelope: { attack: 0.04, decay: 0.5, sustain: 0.7, release: 0.6 }, filterEnvelope: { baseFrequency: 130, octaves: 1, decay: 0.4 }, volume: -13 },
    kick: { pitchDecay: 0.06, octaves: 3, envelope: { decay: 0.35 }, volume: -11 },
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
  if (kind === 'boom') {
    if (stepInBar === 0) return { deg: chord, dur: '4n', vel: 0.8 };
    if (stepInBar === 7) return { deg: chord, dur: '16n', vel: 0.5 };
    if (stepInBar === 10) return { deg: chord + 4, dur: '8n', vel: 0.65 };
  }
  return null;
}
