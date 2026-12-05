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
  precipitation: number; // mm（直近15分）
  weatherCode: number; // WMO 天気コード
  sunrise: string;
  sunset: string;
  hourly: { time: string[]; temperature: number[]; cloudCover: number[] };
}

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

export async function fetchObservation(): Promise<Observation> {
  const params = new URLSearchParams({
    latitude: String(LOCATION.latitude),
    longitude: String(LOCATION.longitude),
    timezone: LOCATION.timezone,
    current: CURRENT.join(','),
    hourly: 'temperature_2m,cloud_cover',
    daily: 'sunrise,sunset',
    forecast_days: '1',
    wind_speed_unit: 'ms',
  });
  const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`);
  if (!res.ok) throw new Error(`天気データの取得に失敗しました（${res.status}）`);
  const j = await res.json();

  const c = j.current;
  for (const k of CURRENT) {
    if (typeof c?.[k] !== 'number') throw new Error(`天気データに「${k}」がありません`);
  }
  const sunrise: string | undefined = j.daily?.sunrise?.[0];
  const sunset: string | undefined = j.daily?.sunset?.[0];
  if (!sunrise || !sunset) throw new Error('日の出・日の入の時刻がありません');

  return {
    time: c.time,
    date: String(c.time).slice(0, 10),
    temperature: c.temperature_2m,
    humidity: c.relative_humidity_2m,
    pressure: c.pressure_msl,
    cloudCover: c.cloud_cover,
    windSpeed: c.wind_speed_10m,
    windDirection: c.wind_direction_10m,
    precipitation: c.precipitation,
    weatherCode: c.weather_code,
    sunrise,
    sunset,
    hourly: {
      time: j.hourly?.time ?? [],
      temperature: j.hourly?.temperature_2m ?? [],
      cloudCover: j.hourly?.cloud_cover ?? [],
    },
  };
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
