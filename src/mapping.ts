// 観測データ → 音のパラメータ への対応表。
// ルール：どの値も上限・下限で切ってから使う。音程はすべて音階の段（度数）で決める。
import { Observation, hourlyAt, minutesOf } from './weather';

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** v を [a,b] で 0〜1 にならす（範囲外は端に寄せる） */
export const norm = (v: number, a: number, b: number) => (Number.isFinite(v) ? clamp((v - a) / (b - a), 0, 1) : 0.5);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const round1 = (v: number) => Math.round(v * 10) / 10;

/** 同じ数（種）から毎回同じ並びが出る乱数。日付を種にして「同じ日は同じ曲」にする */
export function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Mode = 'major' | 'dorian' | 'minor';
export const SCALES: Record<Mode, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  minor: [0, 2, 3, 5, 7, 8, 10],
};
const ROOTS = [
  { pc: 0, name: 'ハ' },
  { pc: 2, name: 'ニ' },
  { pc: 4, name: 'ホ' },
  { pc: 5, name: 'ヘ' },
  { pc: 7, name: 'ト' },
  { pc: 9, name: 'イ' },
];
// コード進行（音階の何段目の和音か。0=I, 3=IV, 4=V, 5=VI）
const PROGRESSIONS = [
  [0, 5, 3, 4],
  [0, 3, 5, 4],
  [5, 3, 0, 4],
  [0, 4, 5, 3],
  [0, 2, 3, 4],
];
export const SECTION_NAMES = ['夜明け', '午前', '正午', '午後', '夕暮れ'] as const;

// 上限・下限（ここを変えれば効き方の幅が変わる）
export const RANGES = {
  // 全体に急がない質感にするため、暑い日でも 108 まで
  temperature: { data: [-5, 35], tempo: [66, 108] },
  pressure: { minorBelow: 1005, majorFrom: 1015 },
  humidity: { data: [20, 100], wet: [0.15, 0.7], decay: [2, 8] },
  cloud: { voices: [1, 4] },
  wind: { data: [0, 15], rate: [0.2, 5], depth: [0.03, 0.6] },
  rain: { data: [0, 8], perBar: [0, 12] },
} as const;

export interface MusicParams {
  tempo: number;
  rootPc: number;
  rootName: string;
  mode: Mode;
  keyLabel: string;
  reverbWet: number;
  reverbDecay: number;
  padVoices: number;
  windRate: number; // Hz
  windDepth: number; // 0〜1
  rainPerBar: number;
  barsPerSection: number;
  totalBars: number;
  seconds: number;
  progression: number[];
  /** 場面ごとのメロディの高さ（音階の段をいくつ上げるか 0〜4）。その時刻の気温の上下から */
  sectionLift: number[];
  dayLengthMin: number;
  seed: number;
}

export function toMusicParams(o: Observation): MusicParams {
  const seed = Number(o.date.replace(/-/g, '')) || 1;
  const rnd = seededRandom(seed);

  // 気温 → テンポ（寒いほどゆっくり）
  const tempo = Math.round(lerp(RANGES.temperature.tempo[0], RANGES.temperature.tempo[1],
    norm(o.temperature, RANGES.temperature.data[0], RANGES.temperature.data[1])));

  // 気圧 → 調（高気圧は長調、低気圧は短調、その間はドリア旋法）
  const mode: Mode = o.pressure >= RANGES.pressure.majorFrom ? 'major'
    : o.pressure < RANGES.pressure.minorBelow ? 'minor' : 'dorian';
  const root = ROOTS[Math.floor(rnd() * ROOTS.length)];
  const keyLabel = mode === 'major' ? `${root.name}長調` : mode === 'minor' ? `${root.name}短調` : `${root.name}のドリア旋法`;

  // 湿度 → 残響
  const h = norm(o.humidity, RANGES.humidity.data[0], RANGES.humidity.data[1]);
  const reverbWet = Math.round(lerp(RANGES.humidity.wet[0], RANGES.humidity.wet[1], h) * 100) / 100;
  const reverbDecay = round1(lerp(RANGES.humidity.decay[0], RANGES.humidity.decay[1], h));

  // 雲量 → パッドの声の数
  const padVoices = Math.round(lerp(RANGES.cloud.voices[0], RANGES.cloud.voices[1], norm(o.cloudCover, 0, 100)));

  // 風速 → 揺れの速さと深さ
  const w = norm(o.windSpeed, RANGES.wind.data[0], RANGES.wind.data[1]);
  const windRate = round1(lerp(RANGES.wind.rate[0], RANGES.wind.rate[1], w));
  const windDepth = Math.round(lerp(RANGES.wind.depth[0], RANGES.wind.depth[1], w) * 100) / 100;

  // 降水 → 雨粒の数（1小節あたり）。少しでも降っていれば最低1粒
  const r = norm(o.precipitation, RANGES.rain.data[0], RANGES.rain.data[1]);
  const rainPerBar = o.precipitation > 0 ? Math.max(1, Math.round(lerp(0, RANGES.rain.perBar[1], r))) : 0;

  // 日の出〜日の入 → 5場面の構成。全体がおよそ1分になる小節数にする
  const barSec = (60 / tempo) * 4;
  const barsPerSection = clamp(Math.round(60 / barSec / SECTION_NAMES.length), 2, 6);
  const totalBars = barsPerSection * SECTION_NAMES.length;
  const rise = minutesOf(o.sunrise);
  const set = minutesOf(o.sunset);
  const dayLengthMin = Math.max(0, set - rise);

  // 場面ごとの時刻の気温 → メロディの高さ
  const temps = SECTION_NAMES.map((_, i) => hourlyAt(o.hourly.temperature, rise + ((i + 0.5) / SECTION_NAMES.length) * dayLengthMin));
  const lo = Math.min(...temps);
  const hi = Math.max(...temps);
  const sectionLift = temps.map((t) => (Number.isFinite(t) && hi - lo >= 0.5 ? Math.round(norm(t, lo, hi) * 4) : 2));

  return {
    tempo,
    rootPc: root.pc,
    rootName: root.name,
    mode,
    keyLabel,
    reverbWet,
    reverbDecay,
    padVoices,
    windRate,
    windDepth,
    rainPerBar,
    barsPerSection,
    totalBars,
    seconds: Math.round(totalBars * barSec),
    progression: PROGRESSIONS[Math.floor(rnd() * PROGRESSIONS.length)],
    sectionLift,
    dayLengthMin,
    seed,
  };
}

/** 音階の段（0始まり、7で1オクターブ上）を MIDI 番号に変える。どんな段でも音階内の音になる */
export function degreeToMidi(p: Pick<MusicParams, 'rootPc' | 'mode'>, degree: number, octave: number): number {
  const scale = SCALES[p.mode];
  const idx = ((degree % 7) + 7) % 7;
  const oct = octave + Math.floor(degree / 7);
  return 12 * (oct + 1) + p.rootPc + scale[idx];
}
