// 「空を触る」操作の点検：新しい音の大きさが本編と釣り合っているか、拍と音階に合っているか、
// 風が元に戻るか、時間軸で場面を移れるかを、実際の出力と画面から確かめる。
// 使い方：開発サーバーを起動した状態で  node scripts/measure-touch.mjs [URL] [天気]
import { energyAvg, openPage, pct } from './lib.mjs';

const url = process.argv[2] ?? 'http://localhost:5173/';
const preset = process.argv[3];
const W = 1280;
const H = 800;
const { browser, page } = await openPage({ url, preset, viewport: { width: W, height: H } });
const wait = (ms) => page.waitForTimeout(ms);
const label = (l) => page.evaluate((l) => (window.__label = l), l);
const results = [];
const check = (name, ok, detail) => results.push({ name, ok, detail });

// 空のうち、文字に重ならない帯（タップの高さを変えて音程を変える）
const skyY = (h) => Math.round(560 - h * 300); // h=0 → y560（低い音）, h=1 → y260（高い音）
const tapAt = async (h, x = 200 + Math.random() * 880) => page.mouse.click(x, skyY(h));
const swipe = async (dir = 1) => {
  const [a, b] = dir > 0 ? [80, W - 80] : [W - 80, 80];
  await page.mouse.move(a, 420);
  await page.mouse.down();
  for (let i = 1; i <= 24; i++) {
    await page.mouse.move(a + ((b - a) * i) / 24, 420 + Math.sin(i / 3) * 10);
    await wait(16);
  }
  await page.mouse.up();
};

// ---- 1. 止まっている時のチャイム単体の大きさ ----
for (let i = 0; i < 6; i++) {
  await label(`chime-alone-${i}`);
  await tapAt(i / 5);
  await wait(1400);
}
await label(null);
await wait(1500);

// ---- 2. 再生：本編だけ → タップしながら → 本編だけ ----
await page.click('#play');
await wait(1500);
// 楽器ごとの大きさも 50ms ごとに記録
await page.evaluate(() => {
  window.__vrec = [];
  setInterval(() => window.__label && window.__vrec.push({ label: window.__label, ...window.__tenki.engine.voiceLevels() }), 50);
});
await label('song-a');
await wait(6000);
await label('song+tap');
const tapStart = await page.evaluate(() => window.__tenki.engine.chimes.length);
for (let i = 0; i < 10; i++) {
  await tapAt(Math.random());
  await wait(600);
}
await label('song-b');
await wait(6000);

// ---- 3. 風：横になぞる ----
await label('song+wind');
const arp0 = await page.evaluate(() => window.__tenki.engine.arpCount);
for (let i = 0; i < 3; i++) {
  await swipe(i % 2 ? -1 : 1);
  await wait(1200);
}
const gustPeak = await page.evaluate(() => window.__tenki.gust.value());
const windLine = await page.evaluate(() => document.querySelector('#now').textContent);
await wait(1500);
const arp1 = await page.evaluate(() => window.__tenki.engine.arpCount);
await label('wind-settle');
await wait(12000);
const gustAfter = await page.evaluate(() => window.__tenki.gust.value());
const lineAfter = await page.evaluate(() => document.querySelector('#now').textContent);
const arp2 = await page.evaluate(() => window.__tenki.engine.arpCount);
await wait(3000);
const arp3 = await page.evaluate(() => window.__tenki.engine.arpCount);
await label('song-c');
await wait(5000);
await label(null);

// ---- 4. タップの拍と音階 ----
const chimeCheck = await page.evaluate((from) => {
  const e = window.__tenki.engine;
  const p = e.params;
  const SC = { major: [0, 2, 4, 5, 7, 9, 11], dorian: [0, 2, 3, 5, 7, 9, 10], minor: [0, 2, 3, 5, 7, 8, 10] }[p.mode];
  const pcOf = (deg) => (p.rootPc + SC[((deg % 7) + 7) % 7]) % 12;
  return e.chimes.slice(from).map((c) => {
    const pc = ((c.midi % 12) + 12) % 12;
    const chordPcs = [0, 2, 4].map((k) => pcOf(c.chord + k));
    return { q: c.quantized, off: c.tickOffset, inScale: SC.map((s) => (p.rootPc + s) % 12).includes(pc), inChord: chordPcs.includes(pc), midi: c.midi };
  });
}, tapStart);

// ---- 5. 時間軸のスクラブ ----
const axis = await page.locator('#axis').boundingBox();
const axisY = axis.y + 4;
const scrubTo = async (f) => {
  await page.mouse.move(axis.x + axis.width * 0.1, axisY);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(axis.x + axis.width * (0.1 + ((f - 0.1) * i) / 10), axisY);
  await page.mouse.up();
  await wait(1500);
  return page.evaluate(() => ({ now: document.querySelector('#now').textContent, prog: window.__tenki.engine.progress(), aria: document.querySelector('#axis').getAttribute('aria-valuetext') }));
};
const scrubNoon = await scrubTo(0.5);
const scrubDusk = await scrubTo(0.92);
await page.focus('#axis');
await page.keyboard.press('Home');
await wait(1500);
const keyFirst = await page.evaluate(() => ({ prog: window.__tenki.engine.progress(), aria: document.querySelector('#axis').getAttribute('aria-valuetext') }));
// 止まっている時にスクラブ → その場所から鳴り始める
await page.click('#play');
await wait(800);
const stoppedScrub = await scrubTo(0.7);
const playingAfter = await page.evaluate(() => document.querySelector('#play').getAttribute('aria-pressed'));
await label('after-scrub');
await wait(3000);
await label(null);

const rec = await page.evaluate(() => window.__rec);
const vrec = await page.evaluate(() => window.__vrec);
await browser.close();

// ---- 集計 ----
const by = (l) => rec.filter((r) => r.label === l);
const fmt = (v) => (Number.isFinite(v) ? `${v.toFixed(1)} dBFS` : '-inf');
const songRms = [...by('song-a'), ...by('song-b'), ...by('song-c')].map((r) => r.rms);
const songAvg = energyAvg(songRms);
const songP90 = pct(songRms, 0.9);
const chimeAlone = Array.from({ length: 6 }, (_, i) => by(`chime-alone-${i}`));
const chimeMax = chimeAlone.map((rs) => Math.max(...rs.map((r) => r.rms)));
const chimePeak = Math.max(...chimeAlone.flat().map((r) => r.peak));
const tapAvg = energyAvg(by('song+tap').map((r) => r.rms));
const songAround = energyAvg([...by('song-a'), ...by('song-b')].map((r) => r.rms));
const windAvg = energyAvg(by('song+wind').map((r) => r.rms));
const allPeak = Math.max(...rec.map((r) => r.peak));

console.log('\n--- 大きさ ---');
console.log(`本編の平均: ${fmt(songAvg)}（よく鳴っている瞬間＝上位10%: ${fmt(songP90)}）`);
console.log(`チャイム単体（止めた状態）の最大: ${chimeMax.map((v) => v.toFixed(1)).join(' / ')} dBFS、瞬間最大 ${fmt(chimePeak)}`);
const cMed = pct(chimeMax, 0.5);
console.log(`  → 本編の平均との差: ${(cMed - songAvg).toFixed(1)} dB（中央値）`);
console.log(`本編のみ: ${fmt(songAround)} ／ タップしながら: ${fmt(tapAvg)}（差 ${(tapAvg - songAround).toFixed(1)} dB）`);
console.log(`本編のみ: ${fmt(songAround)} ／ 風を起こしながら: ${fmt(windAvg)}（差 ${(windAvg - songAround).toFixed(1)} dB）`);
console.log(`全区間の瞬間最大: ${fmt(allPeak)}`);
// 2〜5kHz が全体に占める割合（dB）。本編だけの区間で
const songRecs = [...by('song-a'), ...by('song-b'), ...by('song-c')].filter((r) => r.rms > -60);
const midDb = 10 * Math.log10(songRecs.reduce((a, r) => a + r.midShare, 0) / songRecs.length);
console.log(`本編の 2〜5kHz の割合: ${midDb.toFixed(1)} dB（全体比。低いほど刺さらない）`);
// 基準：シャリシャリを直したあとのスタンダード（-23.6 dB）より刺さらないこと
check('本編の 2〜5kHz は全体比 -23 dB 以下（スタンダードの水準）', midDb <= -23, `${midDb.toFixed(1)} dB`);
check('チャイム単体は本編の平均から -6〜+3 dB の範囲', cMed - songAvg >= -6 && cMed - songAvg <= 3, `${(cMed - songAvg).toFixed(1)} dB`);
check('タップしても全体は +4 dB 以内（本編を食わない）', tapAvg - songAround <= 4, `${(tapAvg - songAround).toFixed(1)} dB`);
check('風のアルペジオも全体は +4 dB 以内', windAvg - songAround <= 4, `${(windAvg - songAround).toFixed(1)} dB`);
check('どの操作でも瞬間最大が 0 dBFS 未満（音割れなし）', allPeak < 0, fmt(allPeak));

// 楽器同士の釣り合い：鳴っている瞬間（-60dB より大きい）の上位10%で比べる
const vp = (key, labels) => pct(vrec.filter((r) => labels.includes(r.label) && r[key] > -60).map((r) => r[key]), 0.9);
const mel = vp('melody', ['song-a', 'song+tap', 'song-b', 'song+wind', 'wind-settle', 'song-c']);
const chi = vp('chime', ['song+tap']);
const arp = vp('arp', ['song+wind']);
console.log(`楽器ごと（よく鳴っている瞬間）：メロディ ${fmt(mel)} ／ チャイム ${fmt(chi)} ／ アルペジオ ${fmt(arp)}`);
check('チャイムはメロディと同じか少し上（0〜+4 dB）', chi - mel >= 0 && chi - mel <= 4, `${(chi - mel).toFixed(1)} dB`);
check('風が強いあいだのアルペジオはメロディと -3〜+3 dB（増えたと分かる）', Math.abs(arp - mel) <= 3, `${(arp - mel).toFixed(1)} dB`);
console.log('\n--- 拍と音階 ---');
const q = chimeCheck.filter((c) => c.q);
console.log(`再生中のタップ ${q.length} 回：16分音符の頭からのずれ 最大 ${Math.max(...q.map((c) => c.off))} tick（0 なら拍ぴったり）`);
console.log(`音階の音: ${q.filter((c) => c.inScale).length}/${q.length}、その時の和音の音: ${q.filter((c) => c.inChord).length}/${q.length}`);
check('タップ音は16分音符の頭に揃う', q.length >= 8 && q.every((c) => c.off === 0), `${q.length}回`);
check('タップ音は音階内かつ和音の音', q.every((c) => c.inScale && c.inChord), '');

console.log('\n--- 風 ---');
console.log(`なぞった直後の風の強さ: ${gustPeak.toFixed(2)}、一文「${windLine}」`);
console.log(`アルペジオの数：なぞっている間 ${arp1 - arp0} 音 ／ 12秒後からの3秒間 ${arp3 - arp2} 音`);
console.log(`12秒後の風の強さ: ${gustAfter.toFixed(2)}、一文「${lineAfter}」`);
check('なぞるとアルペジオが増える', arp1 - arp0 >= 8, `${arp1 - arp0}音`);
check('時間がたつと元の天気に戻る（風0・アルペジオ0・場面の一文）', gustAfter === 0 && arp3 === arp2 && !lineAfter.includes('なぞった風'), '');

console.log('\n--- 時間軸 ---');
for (const [n, r] of [['50%へ', scrubNoon], ['92%へ', scrubDusk], ['止めた状態で70%へ', stoppedScrub]]) console.log(`${n}: 位置 ${(r.prog * 100).toFixed(0)}% 「${r.now}」`);
console.log(`キーボード Home: 位置 ${(keyFirst.prog * 100).toFixed(0)}% ${keyFirst.aria}`);
check('50% へなぞると正午へ移る', scrubNoon.now.startsWith('正午') && scrubNoon.prog > 0.4 && scrubNoon.prog < 0.65, '');
check('92% へなぞると夕暮れへ移る', scrubDusk.now.startsWith('夕暮れ') && scrubDusk.prog > 0.8, '');
check('Home キーで夜明けへ', keyFirst.aria === '夜明け' && keyFirst.prog < 0.2, '');
check('止めた状態でなぞると、その場面から鳴り始める', playingAfter === 'true' && stoppedScrub.now.startsWith('午後') && energyAvg(by('after-scrub').map((r) => r.rms)) > -30, fmt(energyAvg(by('after-scrub').map((r) => r.rms))));

console.log('\n--- 判定 ---');
for (const r of results) console.log(`${r.ok ? '○' : '×'} ${r.name}${r.detail ? `（${r.detail}）` : ''}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
