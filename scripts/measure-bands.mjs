// シャリシャリ感の発生源を探す：層ごと・出口の段ごとに、帯域別のエネルギーを測る。
// 使い方：開発サーバーを起動した状態で  node scripts/measure-bands.mjs [URL] [天気]
// 本編を約36秒（全場面の大半）＋タップと横なぞりを約8秒。100msごとに記録して平均する。
import { openPage } from './lib.mjs';

const url = process.argv[2] ?? 'http://localhost:5173/';
const preset = process.argv[3];
const { browser, page } = await openPage({ url, preset, viewport: { width: 1280, height: 800 } });
const wait = (ms) => page.waitForTimeout(ms);
const BANDS = ['〜250', '250〜2k', '2k〜5k', '5k〜10k', '10k〜'];

await page.click('#play');
await page.evaluate(() => {
  window.__brec = [];
  window.__blabel = 'song';
  setInterval(() => window.__brec.push({ label: window.__blabel, b: window.__tenki.engine.probeBands() }), 100);
});
await wait(36000);
await page.evaluate(() => (window.__blabel = 'touch'));
for (let i = 0; i < 6; i++) {
  await page.mouse.click(300 + i * 120, 300 + (i % 3) * 80);
  await wait(400);
  await page.mouse.move(100, 450);
  await page.mouse.down();
  await page.mouse.move(1180, 450, { steps: 12 });
  await page.mouse.up();
  await wait(500);
}
const rec = await page.evaluate(() => window.__brec);
await browser.close();

const avg = (label, key) => {
  const rs = rec.filter((r) => r.label === label && r.b[key]);
  return BANDS.map((_, i) => rs.reduce((a, r) => a + r.b[key][i], 0) / (rs.length || 1));
};
const db = (v) => (v > 0 ? 10 * Math.log10(v) : -Infinity);
const f = (v) => (Number.isFinite(v) ? v.toFixed(1) : '-inf').padStart(7);
const keys = Object.keys(rec[0].b);

console.log(`\n層ごとの帯域エネルギー（dB、同じ物差し。大きいほど強い）`);
console.log(`${'層'.padEnd(12)}${BANDS.map((b) => b.padStart(7)).join('')}   5k以上の割合`);
const rows = [];
for (const k of keys) {
  const e = avg(k === 'chime' || k === 'arp' ? 'touch' : 'song', k);
  const tot = e.reduce((a, v) => a + v, 0);
  const hi = e[3] + e[4];
  rows.push({ k, e, hi });
  console.log(`${k.padEnd(12)}${e.map((v) => f(db(v))).join('')}   ${((hi / (tot || 1)) * 100).toFixed(2).padStart(6)}%`);
}
// 出口の帯域の割合（本編のみ）
const outE = avg('song', '出口');
const tot = outE.reduce((a, v) => a + v, 0);
console.log(`\n出口（本編）の帯域の割合: ${BANDS.map((b, i) => `${b} ${((outE[i] / tot) * 100).toFixed(2)}%`).join(' ／ ')}`);
const mix = avg('song', 'mix(丸め前)');
const mixHi = (mix[3] + mix[4]) / mix.reduce((a, v) => a + v, 0);
const outHi = (outE[3] + outE[4]) / tot;
console.log(`5k以上の割合：丸め前のミックス ${(mixHi * 100).toFixed(3)}% → 出口 ${(outHi * 100).toFixed(3)}%（差 ${(10 * Math.log10(outHi / mixHi)).toFixed(1)} dB：プラスなら出口の段で高音が生まれている）`);
const layers = rows.filter((r) => !['mix(丸め前)', 'limiter後', '出口'].includes(r.k)).sort((a, b) => b.hi - a.hi);
console.log(`\n5k以上を多く出している層（順）: ${layers.map((r) => `${r.k} ${f(db(r.hi)).trim()}dB`).join(' ／ ')}`);
