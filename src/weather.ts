// Open-Meteo から観測データ（実際は数値予報の現在値）を取ってくる。
// 時刻はすべて日本時間の文字列（例 "2026-12-05T06:49"）のまま扱い、
// ブラウザの時差設定に左右されないようにする。
import { LOCATION } from './config';

export interface Observation {
  time: string; // 観測時刻 "YYYY-MM-DDTHH:mm"
  date: string; // "YYYY-MM-DD"
  temperature: number; // ℃
  humidity: number; // %
  pressure: number; // 海面気圧 hPa（天気図と同じ基準）
  cloudCover: number; // %
  windSpeed: number; // m/s
  windDirection: number; // 度（風が吹いてくる方角。0=北, 90=東）
  precipitation: number; // mm（15分あたり。今日は直近15分、過去の日は日中いちばん強く降った1時間を15分あたりに直した値）
  weatherCode: number; // WMO 天気コード
  sunrise: string;
  sunset: string;
  hourly: { time: string[]; temperature: number[]; cloudCover: number[] };
  /** now：今日の現在値。noon：過去の日（その日の正午の値で代表させる） */
  kind: 'now' | 'noon';
}

/** 何日前まで遡れるか */
export const PAST_DAYS = 7;

const CURRENT = [
  'temperature_2m',
  'relative_humidity_2m',
  'pressure_msl',
  'cloud_cover',
  'wind_speed_10m',
  'wind_direction_10m',
  'precipitation',
  'weather_code',
] as const;

/**
 * 今日と、過去 PAST_DAYS 日ぶんの天気を1回で取ってくる。戻り値は古い順（最後が今日）。
 * 過去の日には「いま」がないので、その日の正午の値で代表させる。ただし：
 * - 降水は、日中（日の出〜日の入）でいちばん強く降った1時間の量を 15分あたりに直す（今日の「直近15分」と同じ尺度）
 * - 天気コードは、その日全体を表すもの（日ごとの値）
 * 欠けている値がある日は、選べないように外す。
 */
export async function fetchWeek(): Promise<Observation[]> {
  const params = new URLSearchParams({
    latitude: String(LOCATION.latitude),
    longitude: String(LOCATION.longitude),
    timezone: LOCATION.timezone,
    current: CURRENT.join(','),
    hourly: CURRENT.join(','),
    daily: 'sunrise,sunset,weather_code',
    past_days: String(PAST_DAYS),
    forecast_days: '1',
    wind_speed_unit: 'ms',
  });
  const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`);
  if (!res.ok) throw new Error(`天気データの取得に失敗しました（${res.status}）`);
  return parseWeek(await res.json());
}

/** Open-Meteo の返事 → 日ごとの観測（古い順）。通信を切り離してテストできるよう分けておく */
export function parseWeek(j: any): Observation[] {
  const c = j.current;
  for (const k of CURRENT) {
    if (typeof c?.[k] !== 'number') throw new Error(`天気データに「${k}」がありません`);
  }
  const today = String(c.time).slice(0, 10);
  const h = j.hourly ?? {};
  const htime: string[] = h.time ?? [];
  const col = (k: string): number[] => h[k] ?? [];
  // その日の毎時データの位置（時刻の列がないときは、全部を今日のものとみなす）
  const hoursOf = (date: string) => (htime.length ? htime.map((t, i) => (t.startsWith(date) ? i : -1)).filter((i) => i >= 0) : col('temperature_2m').map((_, i) => i));
  const dates: string[] = j.daily?.time ?? [today];

  const out: Observation[] = [];
  dates.forEach((date, d) => {
    const sunrise: string | undefined = j.daily?.sunrise?.[d];
    const sunset: string | undefined = j.daily?.sunset?.[d];
    if (!sunrise || !sunset) {
      if (date === today) throw new Error('日の出・日の入の時刻がありません');
      return;
    }
    const idx = hoursOf(date);
    const hourly = { time: idx.map((i) => htime[i]), temperature: idx.map((i) => col('temperature_2m')[i]), cloudCover: idx.map((i) => col('cloud_cover')[i]) };
    if (date === today) {
      out.push({
        time: c.time, date, temperature: c.temperature_2m, humidity: c.relative_humidity_2m, pressure: c.pressure_msl,
        cloudCover: c.cloud_cover, windSpeed: c.wind_speed_10m, windDirection: c.wind_direction_10m,
        precipitation: c.precipitation, weatherCode: c.weather_code, sunrise, sunset, hourly, kind: 'now',
      });
      return;
    }
    const noon = htime.indexOf(`${date}T12:00`);
    const at = (k: string) => col(k)[noon];
    // 日中にいちばん強く降った1時間（mm）→ 15分あたり
    const rise = minutesOf(sunrise) / 60;
    const set = minutesOf(sunset) / 60;
    const rainHours = idx.filter((i) => {
      const hr = Number(htime[i].slice(11, 13));
      return hr >= Math.floor(rise) && hr <= Math.ceil(set);
    });
    const rainMax = Math.max(0, ...rainHours.map((i) => col('precipitation')[i]).filter((v) => typeof v === 'number'));
    const o: Observation = {
      time: `${date}T12:00`, date, temperature: at('temperature_2m'), humidity: at('relative_humidity_2m'), pressure: at('pressure_msl'),
      cloudCover: at('cloud_cover'), windSpeed: at('wind_speed_10m'), windDirection: at('wind_direction_10m'),
      precipitation: Math.round((rainMax / 4) * 100) / 100, weatherCode: j.daily?.weather_code?.[d] ?? at('weather_code'),
      sunrise, sunset, hourly, kind: 'noon',
    };
    const nums = [o.temperature, o.humidity, o.pressure, o.cloudCover, o.windSpeed, o.windDirection, o.weatherCode];
    if (noon >= 0 && nums.every((v) => typeof v === 'number' && Number.isFinite(v))) out.push(o);
  });
  if (!out.some((o) => o.kind === 'now')) throw new Error('今日の天気データがありません');
  return out;
}

/** "YYYY-MM-DDTHH:mm" → その日の0時からの分数 */
export function minutesOf(t: string): number {
  const hh = Number(t.slice(11, 13));
  const mm = Number(t.slice(14, 16));
  return hh * 60 + mm;
}

/** 毎時データを、0時からの分数 m の位置で直線補間して読む */
export function hourlyAt(values: number[], m: number): number {
  if (values.length === 0) return NaN;
  const h = Math.min(Math.max(m / 60, 0), values.length - 1);
  const i = Math.floor(h);
  const f = h - i;
  const a = values[i];
  const b = values[Math.min(i + 1, values.length - 1)];
  return a + (b - a) * f;
}
