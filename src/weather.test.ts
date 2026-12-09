// 天気の読み取り（parseWeek）のテスト：今日は現在値、過去の日は正午の値で代表させること
import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, parseWeek, pinFrom, tokyoToday } from './weather';

const DATES = ['2026-12-04', '2026-12-05', '2026-12-06'];
const hours = DATES.flatMap((d) => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00`));
const fill = (f: (i: number) => number) => hours.map((_, i) => f(i));
const reply = (over: Record<string, unknown> = {}) => ({
  current: {
    time: '2026-12-06T13:45', temperature_2m: 15, relative_humidity_2m: 60, pressure_msl: 1015, cloud_cover: 30,
    wind_speed_10m: 2, wind_direction_10m: 90, precipitation: 0.3, weather_code: 61,
  },
  hourly: {
    time: hours,
    temperature_2m: fill((i) => i), // 時刻の番号そのもの（どの時刻を読んだか分かる）
    relative_humidity_2m: fill(() => 70),
    pressure_msl: fill(() => 1010),
    cloud_cover: fill(() => 50),
    wind_speed_10m: fill(() => 3),
    wind_direction_10m: fill(() => 180),
    // 12/5 は朝8時に 2.0mm、夜22時に 9.0mm（夜は日の入後なので数えない）
    precipitation: fill((i) => (i === 24 + 8 ? 2 : i === 24 + 22 ? 9 : 0)),
    weather_code: fill(() => 3),
  },
  daily: {
    time: DATES,
    sunrise: DATES.map((d) => `${d}T06:50`),
    sunset: DATES.map((d) => `${d}T16:46`),
    weather_code: [1, 63, 61],
  },
  ...over,
});

describe('天気の読み取り', () => {
  it('古い順に並び、最後が今日（現在値）', () => {
    const w = parseWeek(reply());
    expect(w.map((o) => o.date)).toEqual(DATES);
    const today = w[2];
    expect(today.kind).toBe('now');
    expect(today.temperature).toBe(15);
    expect(today.precipitation).toBe(0.3);
    expect(today.time).toBe('2026-12-06T13:45');
  });

  it('過去の日は正午の値。毎時データはその日の24時間ぶんだけ', () => {
    const y = parseWeek(reply())[1];
    expect(y.kind).toBe('noon');
    expect(y.time).toBe('2026-12-05T12:00');
    expect(y.temperature).toBe(24 + 12);
    expect(y.hourly.temperature.length).toBe(24);
    expect(y.hourly.temperature[0]).toBe(24);
  });

  it('過去の日の降水は、日中いちばん強い1時間を15分あたりに直す（日の入後は数えない）。天気コードは日ごとの値', () => {
    const y = parseWeek(reply())[1];
    expect(y.precipitation).toBe(0.5);
    expect(y.weatherCode).toBe(63);
    expect(parseWeek(reply())[0].precipitation).toBe(0);
  });

  it('値が欠けている過去の日は外す。今日が欠けていればエラー', () => {
    const r = reply();
    (r.hourly as { pressure_msl: (number | null)[] }).pressure_msl[12] = null;
    expect(parseWeek(r).map((o) => o.date)).toEqual(['2026-12-05', '2026-12-06']);
    expect(() => parseWeek(reply({ current: { time: '2026-12-06T13:45' } }))).toThrow();
  });

  it('共有リンクの時刻指定：その日のその時刻の15分ごとの値を使う（今日でも「いま」より優先）', () => {
    const m = { minutely_15: { time: ['2026-12-05T13:30', '2026-12-05T13:45'], temperature_2m: [9, 9.5], relative_humidity_2m: [55, 56], pressure_msl: [1020, 1021], cloud_cover: [10, 12], wind_speed_10m: [1, 1.2], wind_direction_10m: [0, 10], precipitation: [0, 0.1], weather_code: [1, 2] } };
    const pin = pinFrom(m, '2026-12-05', '13:45');
    const y = parseWeek(reply(), pin)[1];
    expect(y.kind).toBe('at');
    expect(y.time).toBe('2026-12-05T13:45');
    expect(y.temperature).toBe(9.5);
    expect(y.precipitation).toBe(0.1);
    expect(pinFrom(m, '2026-12-05', '14:00')).toBeUndefined(); // ない時刻は使わない（正午の値に戻る）
  });

  it('「いま」を含まない返事（古い日だけ）も読める', () => {
    const w = parseWeek({ ...reply(), current: undefined });
    expect(w.map((o) => o.kind)).toEqual(['noon', 'noon', 'noon']);
  });

  it('日付の計算（日本時間の今日・n日後・何日離れているか）', () => {
    expect(tokyoToday(new Date('2026-12-08T15:30:00Z'))).toBe('2026-12-09'); // 日本時間では翌日の0:30
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(daysBetween('2026-11-29', '2026-12-06')).toBe(7);
  });

  it('日ごとの列がない返事（今日だけ）も読める', () => {
    const w = parseWeek({ ...reply(), daily: { sunrise: ['2026-12-06T06:50'], sunset: ['2026-12-06T16:46'] }, hourly: { time: [], temperature_2m: Array(24).fill(10), cloud_cover: Array(24).fill(20) } });
    expect(w.length).toBe(1);
    expect(w[0].kind).toBe('now');
    expect(w[0].hourly.temperature.length).toBe(24);
  });
});
