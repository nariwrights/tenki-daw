// 画面に出す日本語をつくる。数値 → ことば。
import type { MusicParams } from './mapping';
import { STYLES, styledTempo, type Style } from './styles';
import type { Observation } from './weather';

const KANJI = ['〇', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
export function kanjiNumber(n: number): string {
  if (n <= 10) return KANJI[n];
  if (n < 20) return '十' + KANJI[n - 10];
  const t = Math.floor(n / 10);
  const r = n % 10;
  return KANJI[t] + '十' + (r ? KANJI[r] : '');
}

const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
/** "2026-12-05" → { date: "十二月五日、土曜。", short: "12/5" } */
export function dateWords(date: string) {
  const [y, m, d] = date.split('-').map(Number);
  // 曜日は日付だけから計算（時差の影響を受けない）
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return { date: `${kanjiNumber(m)}月${kanjiNumber(d)}日、${WEEK[wd]}曜。`, short: `${m}/${d}` };
}

const DIRS = ['北', '北北東', '北東', '東北東', '東', '東南東', '南東', '南南東', '南', '南南西', '南西', '西南西', '西', '西北西', '北西', '北北西'];
export function windDirName(deg: number): string {
  return DIRS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

/** WMO 天気コードと雲量 → 「〜の」形のことば */
export function skyWords(o: Observation): string {
  const c = o.weatherCode;
  if (c >= 95) return '雷雨の';
  if (c >= 71 && c <= 77) return '雪の';
  if (c >= 85 && c <= 86) return '雪の';
  if (c >= 61 && c <= 67) return '雨の';
  if (c >= 80 && c <= 82) return 'にわか雨の';
  if (c >= 51 && c <= 57) return '霧雨の';
  if (c === 45 || c === 48) return '霧の';
  if (o.cloudCover < 10) return 'よく晴れた';
  if (o.cloudCover < 50) return '晴れ間の多い';
  if (o.cloudCover < 85) return '雲の多い';
  return '曇り空の';
}

export function headline(o: Observation) {
  const wind = o.windSpeed < 0.5 ? '風のない日。' : `${windDirName(o.windDirection)}の風。`;
  return { line1: dateWords(o.date).date, line2: `${skyWords(o)}、${wind}` };
}

export type DataKey = 'temperature' | 'pressure' | 'humidity' | 'cloud' | 'wind' | 'rain' | 'day' | 'date';

export interface Row {
  key: DataKey;
  data: string;
  sound: string;
  why: string;
}


export function rows(o: Observation, p: MusicParams, s: Style = STYLES.standard): Row[] {
  const d = dateWords(o.date);
  const dayH = Math.floor(p.dayLengthMin / 60);
  const dayM = p.dayLengthMin % 60;
  const tempo = styledTempo(p, s);
  // スタイルの倍率が掛かっているときは「天気のテンポ → 実際のテンポ」を見せる
  const tempoSound = s.tempoMul === 1 ? `テンポ ${p.tempo}` : `テンポ ${p.tempo}→${tempo}`;
  const tempoWhy = s.tempoMul === 1 ? '寒いほどゆっくり' : `寒いほどゆっくり、${s.name}×${s.tempoMul}`;
  return [
    { key: 'temperature', data: `気温 ${o.temperature.toFixed(1)}℃`, sound: tempoSound, why: tempoWhy },
    { key: 'pressure', data: `気圧 ${Math.round(o.pressure)}hPa`, sound: p.keyLabel, why: '高いほど明るい調' },
    { key: 'humidity', data: `湿度 ${Math.round(o.humidity)}%`, sound: `残響 ${p.reverbWet.toFixed(2)}`, why: '湿るほどにじむ' },
    { key: 'cloud', data: `雲量 ${Math.round(o.cloudCover)}%`, sound: `パッド ${p.padVoices}声`, why: '曇るほど厚い' },
    {
      key: 'wind',
      data: o.windSpeed < 0.5 ? `風 ${o.windSpeed.toFixed(1)}m/s` : `${windDirName(o.windDirection)}の風 ${o.windSpeed.toFixed(1)}m/s`,
      sound: `揺れ ${p.windRate.toFixed(1)}Hz`,
      why: '強いほど揺れる',
    },
    { key: 'rain', data: `降水 ${o.precipitation.toFixed(1)}mm`, sound: p.rainPerBar ? `雨粒 1小節に${p.rainPerBar}粒` : '雨粒 なし', why: '降るほど増える' },
    { key: 'day', data: `昼の長さ ${dayH}時間${dayM}分`, sound: `${p.totalBars}小節 5場面`, why: `約${Math.round(p.seconds / s.tempoMul)}秒に縮める` },
    { key: 'date', data: `日付 ${d.short}`, sound: `種 ${p.seed}`, why: '同じ日は同じ曲' },
  ];
}

/** 場面ごとに「今鳴っていること」を1文で。どのデータの話かも返す */
export function sectionLine(i: number, o: Observation, p: MusicParams, s: Style = STYLES.standard): { html: string; key: DataKey } {
  const t = o.temperature.toFixed(1);
  switch (i) {
    case 0: {
      const thin = p.padVoices <= 2;
      return {
        key: 'cloud',
        html: `夜明けの場面。<b>雲量${Math.round(o.cloudCover)}%</b>なので、パッドは${p.padVoices}声${thin ? 'だけで隙間を残しています' : 'で厚く重ねています'}。`,
      };
    }
    case 1: {
      // 実際に鳴っているテンポ（スタイルの倍率込み）で言う
      const tempo = styledTempo(p, s);
      const feel = tempo < 80 ? 'ゆっくりめの' : tempo < 98 ? '落ち着いた' : '軽快な';
      const via = s.tempoMul === 1 ? '' : `（${s.name}で×${s.tempoMul}）`;
      return { key: 'temperature', html: `午前。<b>気温${t}℃</b>で、テンポは${feel}${tempo}${via}。` };
    }
    case 2: {
      const feel = p.mode === 'major' ? '明るく' : p.mode === 'minor' ? '少し翳らせて' : '明るさを半分に';
      return { key: 'pressure', html: `正午。<b>気圧${Math.round(o.pressure)}hPa</b>なので、${p.keyLabel}で${feel}鳴らします。` };
    }
    case 3: {
      const feel = p.reverbWet < 0.3 ? '浅めで、音の輪郭がくっきりしています' : p.reverbWet < 0.5 ? 'やや深めで、音が少しにじみます' : '深く、音が大きくにじみます';
      return { key: 'humidity', html: `午後。<b>湿度${Math.round(o.humidity)}%</b>、残響は${feel}。` };
    }
    default: {
      if (p.rainPerBar > 0) {
        return { key: 'rain', html: `夕暮れ。<b>降水${o.precipitation.toFixed(1)}mm</b>の雨が、高い音の粒になって落ちています。` };
      }
      const calm = o.windSpeed < 0.5;
      return {
        key: 'wind',
        html: calm
          ? `夕暮れ。<b>風${o.windSpeed.toFixed(1)}m/s</b>とほぼ無風なので、和音はほとんど揺れません。`
          : `夕暮れ。<b>${windDirName(o.windDirection)}の風${o.windSpeed.toFixed(1)}m/s</b>が、和音を${p.windRate < 1.5 ? 'ゆっくり' : '細かく'}揺らします。`,
      };
    }
  }
}

/** スタイルが切り替わったときの一文 */
export function styleLine(s: Style, p: MusicParams): { html: string; key: DataKey } {
  const t = styledTempo(p, s);
  const tempo = s.tempoMul === 1 ? `テンポは天気のまま${t}` : `テンポは${p.tempo}→${t}`;
  return { key: 'temperature', html: `<b>${s.name}</b>に切り替えました。${s.desc}で、${tempo}。` };
}

/** なぞって風を起こしている間の一文 */
/** 今日からいくつ前の日か → 呼び名（0：今日、1：昨日、2：一昨日、それ以上：N日前） */
export function dayName(daysAgo: number): string {
  return daysAgo === 0 ? '今日' : daysAgo === 1 ? '昨日' : daysAgo === 2 ? '一昨日' : `${daysAgo}日前`;
}

export function gustLine(o: Observation, day = '今日'): { html: string; key: DataKey } {
  const today = o.windSpeed < 0.5 ? 'ほぼ無風' : `${windDirName(o.windDirection)}の風${o.windSpeed.toFixed(1)}m/s`;
  return { key: 'wind', html: `<b>なぞった風</b>で、粒子と分散和音が増えています。少しずつ${day}の${today}に戻ります。` };
}
