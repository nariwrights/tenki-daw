// 実際にスピーカーへ出ている音のレベルを測るスクリプト。
// 使い方：開発サーバーを起動した状態で
//   node scripts/measure-audio.mjs [URL] [測る秒数] [天気]
//   天気を付けると、天気APIの返事をにせの値に差し替えて測る：cold / storm / hot
// しくみ：ページが読み込まれる前に、ブラウザの「最終出力（destination）」へ
// つながる線を横取りして測定器（AnalyserNode）にも分岐させる。
// アプリ本体には手を入れないので、修正前後を同じ方法で比べられる。
import { chromium } from 'playwright-core';

const url = process.argv[2] ?? 'http://localhost:5173/';
const seconds = Number(process.argv[3] ?? 20);
const preset = process.argv[4];
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  // 実際のブラウザと同じ「操作がないと音を出せない」制限をかけたまま試す
  args: ['--autoplay-policy=user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width: 375, height: 760 } });
page.on('pageerror', (e) => console.log('[ページのエラー]', e.message));
page.on('console', (m) => m.type() === 'error' && console.log('[console.error]', m.text()));

await page.addInitScript(() => {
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
    spec.forEach((d, i) => {
      const p = 10 ** (d / 10);
      if (i * hz < 250) low += p;
      else high += p;
    });
    const share = high / (low + high || 1);
    return { rms: db(Math.sqrt(sum / buf.length)), peak: db(peak), share, state: m.ctx.state, t: m.ctx.currentTime };
  };
});

// 極端な天気の見本（Open-Meteo と同じ形の返事を作る）
const PRESETS = {
  cold: { temperature_2m: -5, relative_humidity_2m: 25, pressure_msl: 1036, cloud_cover: 0, wind_speed_10m: 0, wind_direction_10m: 0, precipitation: 0, weather_code: 0 },
  storm: { temperature_2m: 8, relative_humidity_2m: 99, pressure_msl: 982, cloud_cover: 100, wind_speed_10m: 16, wind_direction_10m: 200, precipitation: 14, weather_code: 65 },
  hot: { temperature_2m: 37, relative_humidity_2m: 85, pressure_msl: 1008, cloud_cover: 45, wind_speed_10m: 4, wind_direction_10m: 230, precipitation: 0, weather_code: 2 },
};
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
const info = await page.evaluate(() => ({
  headline: document.querySelector('#headline')?.textContent,
  rows: [...document.querySelectorAll('#rows > div')].map((d) => d.textContent?.replace(/\s+/g, ' ')),
}));
console.log('見出し:', info.headline);
for (const r of info.rows) console.log('  ', r);

await page.click('#play');
const t0 = Date.now();
const samples = [];
while (Date.now() - t0 < seconds * 1000) {
  await page.waitForTimeout(250);
  const s = await page.evaluate(() => {
    const r = window.__sample?.();
    const m = /scaleX\(([\d.]+)\)/.exec(document.querySelector('#playhead')?.style.transform ?? '');
    return r && { ...r, line: m ? Number(m[1]) : null };
  });
  if (s) samples.push({ ...s, sec: (Date.now() - t0) / 1000 });
}
// 止める → 3秒後は静か → もう一度聴く → また音が出る、を確かめる
const avgOf = async (ms) => {
  const v = [];
  const t = Date.now();
  while (Date.now() - t < ms) {
    await page.waitForTimeout(200);
    v.push(await page.evaluate(() => window.__sample?.().rms));
  }
  return Math.max(...v);
};
await page.click('#play');
await page.waitForTimeout(3500);
const afterStop = await avgOf(1500);
await page.click('#play');
const afterReplay = await avgOf(4000);
const ui = await page.evaluate(() => ({
  label: document.querySelector('#playLabel')?.textContent,
  now: document.querySelector('#now')?.textContent,
  pressed: document.querySelector('#play')?.getAttribute('aria-pressed'),
}));
await browser.close();

if (samples.length === 0) {
  console.log('測定器がつながりませんでした（音の出口が作られていない）');
  process.exit(1);
}
const fmt = (v) => (Number.isFinite(v) ? v.toFixed(1).padStart(6) : '  -inf');
console.log('\n秒   RMS(dBFS) ピーク  状態');
for (const s of samples.filter((_, i) => i % 4 === 0)) {
  const bar = '#'.repeat(Math.max(0, Math.round((s.rms + 60) / 2)));
  console.log(`${s.sec.toFixed(1).padStart(5)} ${fmt(s.rms)} ${fmt(s.peak)}  ${s.state.padEnd(9)} ${bar}`);
}
const rmsLin = samples.map((s) => (Number.isFinite(s.rms) ? 10 ** (s.rms / 20) : 0));
const avg = 20 * Math.log10(Math.sqrt(rmsLin.reduce((a, v) => a + v * v, 0) / rmsLin.length) || 1e-9);
const maxPeak = Math.max(...samples.map((s) => s.peak));
const silent = samples.filter((s) => !(s.rms > -50)).length / samples.length;
console.log('\n--- まとめ ---');
console.log(`AudioContext の状態: ${samples.at(-1).state}`);
console.log(`平均の大きさ（RMS）: ${avg.toFixed(1)} dBFS`);
console.log(`最大ピーク: ${maxPeak.toFixed(1)} dBFS`);
console.log(`ほぼ無音（-50 dBFS 未満）の時間: ${(silent * 100).toFixed(0)}%`);
const shares = samples.filter((s) => s.rms > -60).map((s) => s.share);
const share = shares.reduce((a, v) => a + v, 0) / (shares.length || 1);
console.log(`250Hz以上（小さなスピーカーで聞こえる帯域）のエネルギー比: ${(share * 100).toFixed(0)}%`);
console.log(`  → 小さなスピーカーで実際に聞こえる大きさの目安: ${(avg + 10 * Math.log10(share || 1e-9)).toFixed(1)} dBFS`);
const first = samples.filter((s) => s.sec < 10);
const firstLin = first.map((s) => (Number.isFinite(s.rms) ? 10 ** (s.rms / 20) : 0));
const firstAvg = 20 * Math.log10(Math.sqrt(firstLin.reduce((a, v) => a + v * v, 0) / (firstLin.length || 1)) || 1e-9);
console.log(`押してから最初の10秒の平均: ${firstAvg.toFixed(1)} dBFS`);
const lines = samples.map((s) => s.line).filter((v) => v != null);
console.log(`再生位置の線の太さ（音に連動）: 最小 ${Math.min(...lines).toFixed(2)} 〜 最大 ${Math.max(...lines).toFixed(2)} 倍`);
console.log(`止めて3.5秒後の最大: ${afterStop.toFixed(1)} dBFS ／ もう一度聴いた直後4秒の最大: ${afterReplay.toFixed(1)} dBFS`);
console.log(`画面：ボタン「${ui.label}」 aria-pressed=${ui.pressed}`);
console.log(`画面：一文「${ui.now}」`);
