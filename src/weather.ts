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
  /**
   * now：今日の現在値。noon：過去の日（その日の正午の値で代表させる）。
   * at：共有リンクで時刻が指定された日（その時刻の15分ごとの値。送った人が聴いた「いま」と同じ数値）
   */
  kind: 'now' | 'noon' | 'at';
}

/** 何日前まで遡れるか */
export const PAST_DAYS = 7;
/** ふだんの天気APIで読める過去の日数（これより古い日はもう1つの「過去の予報」APIから読む） */
const FORECAST_API_DAYS = 85;

/** 日本時間の今日 "YYYY-MM-DD"（端末の時差設定に左右されない） */
export function tokyoToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
/** "YYYY-MM-DD" に n 日足す */
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
/** b は a の何日後か */
export function daysBetween(a: string, b: string): number {
  const t = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
  return Math.round((t(b) - t(a)) / 86400000);
}

/** 共有リンクで指定された日（と時刻 "HH:MM"） */
export interface DayRequest {
  date: string;
  at?: string;
}
/** 15分ごとの値から読んだ、指定時刻の観測 */
interface Pin {
  date: string;
  time: string;
  values: Record<string, number>;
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

/**
 * 今日と、過去 PAST_DAYS 日ぶんの天気を1回で取ってくる。戻り値は古い順（最後が今日）。
 * 過去の日には「いま」がないので、その日の正午の値で代表させる。ただし：
 * - 降水は、日中（日の出〜日の入）でいちばん強く降った1時間の量を 15分あたりに直す（今日の「直近15分」と同じ尺度）
 * - 天気コードは、その日全体を表すもの（日ごとの値）
 * 欠けている値がある日は、選べないように外す。
 *
 * 共有リンク（req）で日付が指定されたとき：
 * - 1週間より前の日なら、その日から今日までを読む（その日から「次の日」で今日へ進める）
 * - 3か月ほどより前の日は、過去の予報のAPIから、その日とその前の1週間だけを読む
 * - 時刻 at があれば、その日のその時刻の15分ごとの値を使う（送った人が聴いた「いま」と同じ数値）
 */
export async function fetchWeek(req?: DayRequest): Promise<Observation[]> {
  const today = tokyoToday();
  const want = req && req.date <= today ? req : undefined;
  const old = want && daysBetween(want.date, today) > FORECAST_API_DAYS;
  const start = old ? addDays(want.date, -PAST_DAYS) : want && want.date < addDays(today, -PAST_DAYS) ? want.date : addDays(today, -PAST_DAYS);
  const end = old ? want.date : today;
  const host = old ? 'https://historical-forecast-api.open-meteo.com' : 'https://api.open-meteo.com';
  const base = { latitude: String(LOCATION.latitude), longitude: String(LOCATION.longitude), timezone: LOCATION.timezone, wind_speed_unit: 'ms' };
  const get = async (q: Record<string, string>) => {
    const res = await fetch(`${host}/v1/forecast?${new URLSearchParams({ ...base, ...q })}`);
    if (!res.ok) throw new Error(`天気データの取得に失敗しました（${res.status}）`);
    return res.json();
  };
  const [j, m] = await Promise.all([
    get({
      ...(old ? {} : { current: CURRENT.join(',') }),
      hourly: CURRENT.join(','),
      daily: 'sunrise,sunset,weather_code',
      start_date: start,
      end_date: end,
    }),
    want?.at ? get({ minutely_15: CURRENT.join(','), start_date: want.date, end_date: want.date }).catch(() => null) : null,
  ]);
  return parseWeek(j, want?.at && m ? pinFrom(m, want.date, want.at) : undefined);
}

/** 15分ごとの値の返事から、date の at（"HH:MM"）の値を取り出す。なければ undefined（正午の値などに戻る） */
export function pinFrom(m: any, date: string, at: string): Pin | undefined {
  const time = `${date}T${at}`;
  const i = (m?.minutely_15?.time ?? []).indexOf(time);
  if (i < 0) return undefined;
  const values: Record<string, number> = {};
  for (const k of CURRENT) {
    const v = m.minutely_15[k]?.[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
    values[k] = v;
  }
  return { date, time, values };
}

/** Open-Meteo の返事 → 日ごとの観測（古い順）。通信を切り離してテストできるよう分けておく */
export function parseWeek(j: any, pin?: Pin): Observation[] {
  const c = j.current;
  // 「いま」の値は、返事に含まれているときだけ使う（古い日だけを読んだときは含まれない）
  if (c) {
    for (const k of CURRENT) {
      if (typeof c[k] !== 'number') throw new Error(`天気データに「${k}」がありません`);
    }
  }
  const today = c ? String(c.time).slice(0, 10) : '';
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
    if (pin && date === pin.date) {
      const v = pin.values;
      out.push({
        time: pin.time, date, temperature: v.temperature_2m, humidity: v.relative_humidity_2m, pressure: v.pressure_msl,
        cloudCover: v.cloud_cover, windSpeed: v.wind_speed_10m, windDirection: v.wind_direction_10m,
        precipitation: v.precipitation, weatherCode: v.weather_code, sunrise, sunset, hourly, kind: 'at',
      });
      return;
    }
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
  if (c && !out.some((o) => o.kind === 'now' || o.date === today)) throw new Error('今日の天気データがありません');
  if (!out.length) throw new Error('この日の天気データがありません');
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
