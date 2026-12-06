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
/** roll：その16分音符の中を何回に割って連打するか（2＝32分、3＝3連） */
export interface DrumHit { kind: DrumKind; vel: number; roll?: number }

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
  /** ベース：楽譜どおり／裏打ちの8分（テクノ）／長く伸びてすべる 808（ヒップホップ） */
  bass: 'score' | 'offbeat' | '808';
  /** 和音に足す音（根音から数えた段。6＝7度、8＝9度）。ローファイの都会的なジャズの響き */
  padExt: number[];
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
  /** ハイハットの高音を丸めるフィルター（Hz）。連打が増えるスタイルほど低くして、刺さらないようにする */
  hatHz: number;
  /** 主旋律のこだま（付点8分）の量 0〜1 */
  echo: number;
  /** パッドのフィルターの下限（Hz） */
  padFilterHz: number;
  /** 鳴らす前に楽譜そのものを編曲するか（arrange.ts）。true のスタイルは主旋律・ベース・和音・ドラムを編曲した譜面で鳴らす */
  arranged: boolean;
  /** キックが鳴るたびに曲全体を少しだけ沈ませる量（0〜1）。音がうねる（ダッキング） */
  duck: number;
  /** 音色のセット（Tone.js の set() にそのまま渡す） */
  melodySynth: Record<string, unknown>;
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

/** ヒップホップ（日本の現行トラップ寄り）：16分で刻み続けるハイハットと、ところどころの連打（ロール）で前に進む。
 *  キックは 808 ベースと同じ位置で短く、スネア（クラップ寄り）は2・4拍目。夜明けの最初の拍から鳴る。
 *  遊び心のある跳ね：キックとハットの強弱を裏に寄せ、2小節目は裏から食い込む。
 *  連打の位置は小節ごとに変える（4小節でひと回り）。強さで刻みに抑揚を付け、機械的な連打にしない */
function hiphopDrums(section: number, s: number, bar: number): DrumHit[] {
  const out: DrumHit[] = [];
  const b4 = bar % 4;
  // キック：1拍目、2拍目の最後の16分（跳ねる食い込み）、3拍目の裏。偶数・奇数の小節と4小節目で形を変える
  if (s === 0) out.push({ kind: 'kick', vel: 1 });
  if (s === 7 && b4 !== 3) out.push({ kind: 'kick', vel: 0.65 });
  if (s === 10 && b4 % 2 === 0) out.push({ kind: 'kick', vel: 0.8 });
  if (s === 11 && b4 % 2 === 1) out.push({ kind: 'kick', vel: 0.8 });
  if (s === 14 && b4 === 3) out.push({ kind: 'kick', vel: 0.6 });
  if (at([4, 12], s)) out.push({ kind: 'snare', vel: 1 });
  // ハイハット：16分で刻む。拍の頭は強く、裏の16分は弱く（ちょこちょこ弾む）
  const roll = (b4 === 1 && s === 14) ? 3 : (b4 === 3 && (s === 13 || s === 15)) ? 2 : (b4 === 2 && s === 6) ? 2 : 0;
  // 夕暮れは少しだけ落ち着かせる（連打を減らす）
  const r = section === 4 && roll === 3 ? 2 : roll;
  out.push({ kind: 'hat', vel: s % 4 === 0 ? 0.55 : s % 2 === 0 ? 0.4 : 0.26, ...(r ? { roll: r } : {}) });
  return out;
}

/** ローファイ（都会の夜のチル）：やわらかいキック、軽く当てるリムショット、ゆるく跳ねる小さなハイハット */
function lofiDrums(_section: number, s: number, bar: number): DrumHit[] {
  const out: DrumHit[] = [];
  if (s === 0 || (bar % 2 === 0 && s === 10) || (bar % 2 === 1 && s === 9)) out.push({ kind: 'kick', vel: s === 0 ? 0.8 : 0.5 });
  if (at([4, 12], s)) out.push({ kind: 'snare', vel: 0.6 });
  if (s % 2 === 0) out.push({ kind: 'hat', vel: s % 4 === 0 ? 0.3 : 0.18 });
  return out;
}

const PAD_STANDARD = { oscillator: { type: 'fattriangle', count: 3, spread: 12 }, envelope: { attack: 0.8, decay: 0.6, sustain: 0.8, release: 3 }, volume: -11 };
const BASS_STANDARD = { oscillator: { type: 'square' }, portamento: 0, envelope: { attack: 0.04, decay: 0.4, sustain: 0.6, release: 0.8 }, filterEnvelope: { baseFrequency: 180, octaves: 1.8, decay: 0.4 }, volume: -14 };
const KICK_STANDARD = { pitchDecay: 0.06, octaves: 4, envelope: { decay: 0.4 }, volume: -10 };
const SNARE_STANDARD = { noiseDb: -15, bodyDb: -16, decay: 0.16 };
// 味付けを足さないときの値（スタンダードとテクノ）
// 主旋律の音色（エンベロープ）。スタンダードの柔らかい歌い方
const MELODY_STANDARD = { envelope: { attack: 0.06, decay: 0.8, sustain: 0.35, release: 1.4 } };
const PLAIN = { colourRolloff: -12 as const, wobble: 0, wobbleHz: 0.55, wobbleDepth: 0.12, drive: 0, vinyl: 0, detune: 0, snare: SNARE_STANDARD, hatDb: -22, hatHz: 3200, padExt: [], arranged: false, duck: 0, melodySynth: MELODY_STANDARD };

export const STYLES: Record<StyleId, Style> = {
  standard: {
    id: 'standard', name: 'スタンダード', desc: '天気の変換ルールそのままの音',
    tempoMul: 1, swing: 0, melody: 'score', melodyKeep: 1, melodyDb: -2, bass: 'score',
    colourHz: 18000, echo: 0, padFilterHz: 700, ...PLAIN,
    pad: PAD_STANDARD, bassSynth: BASS_STANDARD, kick: KICK_STANDARD, drums: 'score',
  },
  techno: {
    id: 'techno', name: 'テクノ', desc: '四つ打ちと、同じ形をくり返す短いフレーズ',
    tempoMul: 1.25, swing: 0, melody: 'motif', melodyKeep: 1, melodyDb: -2, bass: 'offbeat',
    colourHz: 9000, echo: 0.28, padFilterHz: 520, ...PLAIN,
    pad: { ...PAD_STANDARD, envelope: { attack: 0.02, decay: 0.35, sustain: 0.25, release: 0.7 }, volume: -13 },
    bassSynth: { ...BASS_STANDARD, envelope: { attack: 0.01, decay: 0.18, sustain: 0.2, release: 0.15 }, filterEnvelope: { baseFrequency: 150, octaves: 2.2, decay: 0.15 }, volume: -13 },
    kick: { pitchDecay: 0.05, octaves: 5, envelope: { decay: 0.45 }, volume: -8 },
    drums: technoDrums,
  },
  // ヒップホップ（日本の現行トラップ寄り＋遊び心のある弾み）：
  // 音程を持って長く伸び、音と音のあいだをすべる 808 ベース。16分のハイハットと連打で前に進む（テンポは少し速め）。
  // 上物は暗く少なく冷たく：主旋律は大きく間引き、パッドは短く小さく。こだまで隙間に冷たい奥行きを出す。
  // 連打で増えるハイハットは高音をいつもより低く（2.6kHz）丸め、イヤホンで刺さらないようにする
  hiphop: {
    id: 'hiphop', name: 'ヒップホップ', desc: 'ハイハットの連打と、長く伸びてすべる808ベースのトラップ',
    tempoMul: 1.08, swing: 0.14, melody: 'score', melodyKeep: 0.35, melodyDb: -2.5, bass: '808',
    colourHz: 6000, colourRolloff: -12, echo: 0.22, padFilterHz: 420,
    wobble: 0, wobbleHz: 0.55, wobbleDepth: 0.12, drive: 0.25, vinyl: 0, detune: 0,
    snare: { noiseDb: -11, bodyDb: -15, decay: 0.15 }, hatDb: -19, hatHz: 2600, padExt: [],
    arranged: true, duck: 0,
    // まばらなプラック：短くはじいてすぐ消える。立ち上がりは 12ms（角を立てすぎない）
    melodySynth: { envelope: { attack: 0.012, decay: 0.35, sustain: 0, release: 0.5 } },
    pad: { oscillator: { type: 'fatsine', count: 2, spread: 10 }, envelope: { attack: 0.01, decay: 0.6, sustain: 0.15, release: 0.8 }, volume: -17 },
    // 808：正弦波に近い三角波＋軽い歪みで、小さなスピーカーでも音程が分かる。長く伸ばし、次の音へすべる
    bassSynth: { oscillator: { type: 'triangle' }, portamento: 0.07, envelope: { attack: 0.005, decay: 1.4, sustain: 0.55, release: 0.6 }, filterEnvelope: { baseFrequency: 260, octaves: 0.5, decay: 0.3 }, volume: -5 },
    kick: { pitchDecay: 0.04, octaves: 5, envelope: { decay: 0.22 }, volume: -6 },
    drums: hiphopDrums,
  },
  // ローファイ（都会の夜のチル）：和音に7度と9度を足したジャズ寄りの響きを、エレピのような丸い音で。
  // 針の音とテープのよれは「ほのかに」まで下げ、こもらせすぎない（古さより、夜の静けさ）。
  // テンポはゆったり、跳ねは気だるく。主旋律にこだまを薄く掛け、夜の街の奥行きを出す
  lofi: {
    id: 'lofi', name: 'ローファイ', desc: '都会の夜の、ジャズ寄りの和音とチルな質感',
    tempoMul: 0.86, swing: 0.28, melody: 'score', melodyKeep: 0.55, melodyDb: -1.5, bass: 'score',
    colourHz: 3200, colourRolloff: -12, echo: 0.16, padFilterHz: 520,
    wobble: 1, wobbleHz: 0.4, wobbleDepth: 0.3, drive: 0.15, vinyl: 0.45, detune: 5,
    snare: { noiseDb: -19, bodyDb: -13, decay: 0.07 }, hatDb: -24, hatHz: 2800, padExt: [6, 8],
    arranged: true, duck: 0.16,
    // コードメロディの一番上の声：エレピのように、はじいてからゆっくり減る
    melodySynth: { envelope: { attack: 0.02, decay: 1.4, sustain: 0.2, release: 1.2 } },
    // エレピ寄りの和音：立ち上がりは速く、ゆっくり減衰する。声の広がりは小さく
    pad: { oscillator: { type: 'fatsine', count: 2, spread: 6 }, envelope: { attack: 0.015, decay: 1.8, sustain: 0.35, release: 2 }, volume: -10 },
    bassSynth: { oscillator: { type: 'triangle' }, portamento: 0, envelope: { attack: 0.03, decay: 0.6, sustain: 0.6, release: 0.6 }, filterEnvelope: { baseFrequency: 150, octaves: 1, decay: 0.4 }, volume: -11 },
    kick: { pitchDecay: 0.05, octaves: 3, envelope: { decay: 0.4 }, volume: -9 },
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
export function bassHit(kind: Style['bass'], section: number, stepInBar: number, chord: number, bar = 0): { deg: number; dur: string; vel: number } | null {
  if (kind === 'offbeat') return section >= 1 && stepInBar % 4 === 2 ? { deg: chord, dur: '16n', vel: 0.7 } : null;
  // 808：キックと同じ位置で根音を長く伸ばす。跳ねる食い込み（7）ではオクターブ上へすべり上がって戻る（弾む遊び）。
  // 4小節目の終わりは5度へすべって、次の小節の頭へつなぐ
  if (kind === '808') {
    const b4 = bar % 4;
    if (stepInBar === 0) return { deg: chord, dur: '4n.', vel: 1 };
    if (stepInBar === 7 && b4 !== 3) return { deg: chord + 7, dur: '16n', vel: 0.6 };
    if ((stepInBar === 10 && b4 % 2 === 0) || (stepInBar === 11 && b4 % 2 === 1)) return { deg: chord, dur: '4n', vel: 0.85 };
    if (stepInBar === 14 && b4 === 3) return { deg: chord + 4, dur: '8n', vel: 0.75 };
  }
  return null;
}
