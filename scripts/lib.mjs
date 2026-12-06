// 測定スクリプトの共通部分：Chrome を開き、音の最終出力に測定器（AnalyserNode）を付ける。
// しくみ：ページが読み込まれる前に、ブラウザの「最終出力（destination）」へつながる線を横取りして
// 測定器にも分岐させる。アプリ本体には手を入れないので、修正前後を同じ方法で比べられる。
import { chromium } from 'playwright-core';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// 極端な天気の見本（Open-Meteo と同じ形の返事を作る）
export const PRESETS = {
  cold: { temperature_2m: -5, relative_humidity_2m: 25, pressure_msl: 1036, cloud_cover: 0, wind_speed_10m: 0, wind_direction_10m: 0, precipitation: 0, weather_code: 0 },
  storm: { temperature_2m: 8, relative_humidity_2m: 99, pressure_msl: 982, cloud_cover: 100, wind_speed_10m: 16, wind_direction_10m: 200, precipitation: 14, weather_code: 65 },
  hot: { temperature_2m: 37, relative_humidity_2m: 85, pressure_msl: 1008, cloud_cover: 45, wind_speed_10m: 4, wind_direction_10m: 230, precipitation: 0, weather_code: 2 },
};

export async function openPage({ url = 'http://localhost:5173/', preset, viewport = { width: 375, height: 760 } } = {}) {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    // 実際のブラウザと同じ「操作がないと音を出せない」制限をかけたまま試す
    args: ['--autoplay-policy=user-gesture-required'],
  });
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (e) => console.log('[ページのエラー]', e.message));
  page.on('console', (m) => m.type() === 'error' && console.log('[console.error]', m.text()));
  await page.addInitScript(installMeter);
  if (preset) {
    const cur = PRESETS[preset];
    if (!cur) throw new Error(`天気の名前が違います: ${preset}`);
    await page.route('https://api.open-meteo.com/**', (route) =>
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          current: { time: '2026-12-05T12:00', ...cur },
          hourly: { time: [], temperature_2m: Array.from({ length: 24 }, (_, h) => cur.temperature_2m - 4 + Math.sin((h - 6) / 4) * 4), cloud_cover: Array(24).fill(cur.cloud_cover) },
          daily: { sunrise: ['2026-12-05T06:50'], sunset: ['2026-12-05T16:47'] },
        }),
      }),
    );
    console.log(`天気を「${preset}」に差し替えて測ります`);
  }
  await page.goto(url);
  await page.waitForFunction(() => !document.querySelector('#play')?.disabled, null, { timeout: 20000 });
  return { browser, page };
}

// ページの中で動く部分
function installMeter() {
  const orig = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (dest, ...rest) {
    if (dest instanceof AudioDestinationNode) {
      const ctx = this.context;
      if (!ctx.__meter) {
        const an = ctx.createAnalyser();
        an.fftSize = 4096;
        ctx.__meter = an;
        (window.__meters ??= []).push({ an, ctx });
      }
      orig.call(this, ctx.__meter);
    }
    return orig.call(this, dest, ...rest);
  };
  // 1回測る：RMS（平均的な大きさ）とピーク（瞬間最大）を dBFS で返す。0 dBFS が上限
  window.__sample = () => {
    // 使い捨ての確認用コンテキストは除き、閉じていない最新のものを測る
    const m = (window.__meters ?? []).filter((x) => x.ctx.state !== 'closed').at(-1) ?? window.__meters?.at(-1);
    if (!m) return null;
    const an = m.an;
    const buf = new Float32Array(an.fftSize);
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    let peak = 0;
    for (const v of buf) {
      sum += v * v;
      peak = Math.max(peak, Math.abs(v));
    }
    const db = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity);
    // 帯域ごとのエネルギー：スマホ・ノートPCのスピーカーは 250Hz 未満をほとんど鳴らせない
    const spec = new Float32Array(an.frequencyBinCount);
    an.getFloatFrequencyData(spec);
    const hz = m.ctx.sampleRate / an.fftSize;
    let low = 0;
    let high = 0;
    let air = 0;
    let mid = 0;
    spec.forEach((d, i) => {
      const p = 10 ** (d / 10);
      if (i * hz < 250) low += p;
      else high += p;
      if (i * hz >= 5000) air += p; // 5kHz 以上：シャリシャリ感のもと
      if (i * hz >= 2000 && i * hz < 5000) mid += p; // 2〜5kHz：耳が一番敏感な帯（イヤホンで刺さる）
    });
    const share = high / (low + high || 1);
    const airShare = air / (low + high || 1);
    const midShare = mid / (low + high || 1);
    return { rms: db(Math.sqrt(sum / buf.length)), peak: db(peak), share, airShare, midShare, state: m.ctx.state, t: m.ctx.currentTime };
  };
  // 名札つきで 50ms ごとに記録し続ける（window.__label を変えると区間が変わる）
  window.__rec = [];
  window.__label = null;
  setInterval(() => {
    if (!window.__label) return;
    const s = window.__sample();
    if (s) window.__rec.push({ label: window.__label, rms: s.rms, peak: s.peak, midShare: s.midShare, at: performance.now() });
  }, 50);
}

/** dB の並びの「エネルギーとしての平均」 */
export function energyAvg(dbs) {
  const lin = dbs.map((d) => (Number.isFinite(d) ? 10 ** (d / 10) : 0));
  const m = lin.reduce((a, v) => a + v, 0) / (lin.length || 1);
  return m > 0 ? 10 * Math.log10(m) : -Infinity;
}
export const pct = (arr, q) => {
  const s = [...arr].filter(Number.isFinite).sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};
