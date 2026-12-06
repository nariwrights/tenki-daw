// 実際にスピーカーへ出ている音のレベルを測るスクリプト。
// 使い方：開発サーバーを起動した状態で
//   node scripts/measure-audio.mjs [URL] [測る秒数] [天気]
//   天気を付けると、天気APIの返事をにせの値に差し替えて測る：cold / storm / hot
// しくみは scripts/lib.mjs を参照（音の最終出力に測定器を横付けする）。
import { openPage } from './lib.mjs';

const url = process.argv[2] ?? 'http://localhost:5173/';
const seconds = Number(process.argv[3] ?? 20);
const preset = process.argv[4];
const { browser, page } = await openPage({ url, preset });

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
const airs = samples.filter((s) => s.rms > -60).map((s) => s.airShare);
const air = airs.reduce((a, v) => a + v, 0) / (airs.length || 1);
console.log(`5kHz以上（シャリシャリ感のもと）のエネルギー比: ${(air * 100).toFixed(2)}%（${(10 * Math.log10(air || 1e-9)).toFixed(1)} dB）`);
const first = samples.filter((s) => s.sec < 10);
const firstLin = first.map((s) => (Number.isFinite(s.rms) ? 10 ** (s.rms / 20) : 0));
const firstAvg = 20 * Math.log10(Math.sqrt(firstLin.reduce((a, v) => a + v * v, 0) / (firstLin.length || 1)) || 1e-9);
console.log(`押してから最初の10秒の平均: ${firstAvg.toFixed(1)} dBFS`);
const lines = samples.map((s) => s.line).filter((v) => v != null);
console.log(`再生位置の線の太さ（音に連動）: 最小 ${Math.min(...lines).toFixed(2)} 〜 最大 ${Math.max(...lines).toFixed(2)} 倍`);
console.log(`止めて3.5秒後の最大: ${afterStop.toFixed(1)} dBFS ／ もう一度聴いた直後4秒の最大: ${afterReplay.toFixed(1)} dBFS`);
console.log(`画面：ボタン「${ui.label}」 aria-pressed=${ui.pressed}`);
console.log(`画面：一文「${ui.now}」`);
