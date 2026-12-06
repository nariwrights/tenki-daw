// 主旋律（メロディ）のシャリシャリ感を調べる。
// 1) 実際の再生で主旋律だけ（?solo と同じ仕組み）と全体を鳴らし、帯域ごとの大きさ・高音の雑音っぽさを測る
// 2) 主旋律の音を1音だけブラウザ内で書き出し（Tone.Offline）、倍音の並び・2〜8kHz・立ち上がり・倍音以外の雑音を測る。
//    音色の候補もここで同じ条件で比べる
// 使い方：開発サーバーを起動した状態で  node scripts/measure-melody.mjs [URL]
import { openPage } from './lib.mjs';

const url = process.argv[2] ?? 'http://localhost:5173/';
const { browser, page } = await openPage({ url, viewport: { width: 1280, height: 800 } });
const wait = (ms) => page.waitForTimeout(ms);

// ---------- 1) 実際の再生 ----------
await page.evaluate(() => {
  // 出口の測定器から：帯域ごとの大きさ（dB）と、2〜8kHz の平坦さ（1に近いほど雑音っぽい）
  window.__bandSample = () => {
    const m = window.__meters.filter((x) => x.ctx.state !== 'closed').at(-1);
    const an = m.an;
    const spec = new Float32Array(an.frequencyBinCount);
    an.getFloatFrequencyData(spec);
    const hz = m.ctx.sampleRate / an.fftSize;
    const edges = [250, 2000, 5000, 8000, 24001];
    const e = [0, 0, 0, 0];
    let lnSum = 0;
    let lin = 0;
    let n = 0;
    spec.forEach((d, i) => {
      const f = i * hz;
      const p = 10 ** (d / 10);
      for (let b = 0; b < 4; b++) if (f >= edges[b] && f < edges[b + 1]) e[b] += p;
      if (f >= 2000 && f < 8000) {
        lnSum += Math.log(p + 1e-30);
        lin += p;
        n++;
      }
    });
    return { e, flat: Math.exp(lnSum / n) / (lin / n) };
  };
  window.__brec = [];
  window.__blabel = null;
  setInterval(() => window.__blabel && window.__brec.push({ label: window.__blabel, ...window.__bandSample() }), 100);
});
await page.click('#play');
await wait(800);
const range = await page.evaluate(() => window.__tenki.engine.noteRange.melody);
await page.evaluate(() => window.__tenki.engine.solo('melody'));
await page.evaluate(() => (window.__blabel = 'melody'));
await wait(30000);
await page.evaluate(() => {
  window.__tenki.engine.solo(null);
  window.__blabel = 'all';
});
await wait(30000);
await page.evaluate(() => (window.__blabel = null));
const brec = await page.evaluate(() => window.__brec);

// ---------- 2) 1音を書き出して分析 ----------
const CANDIDATES = JSON.parse(process.env.CANDIDATES ?? 'null') ?? [
  {
    name: 'A 現行のFM',
    kind: 'fm',
    opts: { harmonicity: 1, modulationIndex: 1.3, oscillator: { type: 'sine' }, modulation: { type: 'sine' }, envelope: { attack: 0.035, decay: 0.7, sustain: 0.35, release: 1.4 }, modulationEnvelope: { attack: 0.02, decay: 0.35, sustain: 0.04, release: 0.6 } },
  },
  {
    name: 'B 浅いFM＋遅い立ち上がり',
    kind: 'fm',
    opts: { harmonicity: 1, modulationIndex: 0.5, oscillator: { type: 'sine' }, modulation: { type: 'sine' }, envelope: { attack: 0.06, decay: 0.8, sustain: 0.35, release: 1.4 }, modulationEnvelope: { attack: 0.04, decay: 0.3, sustain: 0, release: 0.5 } },
  },
  {
    name: 'C 倍音少なめの正弦',
    kind: 'synth',
    opts: { oscillator: { partials: [1, 0.2, 0.05] }, envelope: { attack: 0.06, decay: 0.8, sustain: 0.35, release: 1.4 } },
  },
];
const vib = await page.evaluate(() => ({ rate: window.__tenki.engine.params.windRate, depth: window.__tenki.engine.params.windDepth * 0.35 }));
const notes = [range[1], range[1] - 12, Math.round((range[0] + range[1]) / 2)];

const offline = await page.evaluate(
  async ({ cands, notes, vib }) => {
    const { Tone } = window.__tenki;
    const SR = 48000;
    // 素朴な FFT（2のべき乗の長さ）
    const fft = (re) => {
      const n = re.length;
      const im = new Float64Array(n);
      for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) [re[i], re[j]] = [re[j], re[i]];
      }
      for (let len = 2; len <= n; len <<= 1) {
        const a = (-2 * Math.PI) / len;
        for (let i = 0; i < n; i += len)
          for (let k = 0; k < len / 2; k++) {
            const c = Math.cos(a * k), s = Math.sin(a * k);
            const ur = re[i + k], ui = im[i + k];
            const vr = re[i + k + len / 2] * c - im[i + k + len / 2] * s;
            const vi = re[i + k + len / 2] * s + im[i + k + len / 2] * c;
            re[i + k] = ur + vr; im[i + k] = ui + vi;
            re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
          }
      }
      const p = new Float64Array(n / 2);
      for (let i = 0; i < n / 2; i++) p[i] = re[i] * re[i] + im[i] * im[i];
      return p;
    };
    const spectrum = (x, start, N) => {
      const re = new Float64Array(N);
      for (let i = 0; i < N; i++) re[i] = (x[start + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
      return fft(re);
    };
    const db = (v) => (v > 0 ? 10 * Math.log10(v) : -Infinity);
    const analyse = (x, f0) => {
      const onset = Math.round(0.05 * SR);
      // 立ち上がり：振幅の包絡が最大の90%に届くまで
      let peak = 0;
      for (let i = onset; i < onset + SR * 0.5; i++) peak = Math.max(peak, Math.abs(x[i]));
      let t90 = 0;
      for (let i = onset; i < onset + SR * 0.5; i++) if (Math.abs(x[i]) >= 0.9 * peak) { t90 = (i - onset) / SR; break; }
      const N = 8192;
      const hz = SR / N;
      const band = (p, lo, hi) => { let s = 0; for (let i = Math.ceil(lo / hz); i < Math.min(p.length, hi / hz); i++) s += p[i]; return s; };
      const total = (p) => band(p, 20, 24000);
      // 立ち上がりの瞬間（最初の約40ms）と、伸びている間（150ms〜）
      const pa = spectrum(x, onset, 2048);
      const hzA = SR / 2048;
      let aHi = 0, aTot = 0;
      pa.forEach((v, i) => { aTot += v; if (i * hzA >= 2000 && i * hzA < 8000) aHi += v; });
      const ps = spectrum(x, onset + Math.round(0.15 * SR), N);
      // 倍音：f0 の k 倍のまわり ±2 ビンの和
      const harm = [];
      let harmSum = 0;
      for (let k = 1; k <= 8; k++) {
        const c = Math.round((k * f0) / hz);
        let s = 0;
        for (let i = c - 2; i <= c + 2; i++) s += ps[i] ?? 0;
        harm.push(s);
        harmSum += s;
      }
      const tot = total(ps);
      return {
        attackMs: Math.round(t90 * 1000),
        hiAttack: db(aHi / aTot),
        hiSteady: db(band(ps, 2000, 8000) / tot),
        harm: harm.map((h) => +(db(h) - db(harm[0])).toFixed(1)),
        noise: db(Math.max(tot - harmSum, 1e-30) / tot),
      };
    };
    const out = [];
    for (const c of cands)
      for (const withVib of [false, true])
        for (const midi of notes) {
          const f0 = 440 * 2 ** ((midi - 69) / 12);
          const buf = await Tone.Offline(() => {
            let dest = Tone.getDestination();
            if (withVib) dest = new Tone.Vibrato({ frequency: vib.rate, depth: vib.depth }).toDestination();
            const s = c.kind === 'fm' ? new Tone.FMSynth(c.opts) : new Tone.Synth(c.opts);
            s.connect(dest);
            s.triggerAttackRelease(f0, 0.6, 0.05, 0.8);
          }, 0.9, 1, SR);
          out.push({ name: c.name, withVib, midi, f0: Math.round(f0), ...analyse(buf.getChannelData(0), f0) });
        }
    return out;
  },
  { cands: CANDIDATES, notes, vib },
);
await browser.close();

// ---------- 表示 ----------
const db = (v) => (v > 0 ? 10 * Math.log10(v) : -Infinity);
const f = (v, w = 7) => (Number.isFinite(v) ? v.toFixed(1) : '-inf').padStart(w);
const hzOf = (m) => Math.round(440 * 2 ** ((m - 69) / 12));
console.log(`主旋律の音の高さ：MIDI ${range[0]}〜${range[1]}（${hzOf(range[0])}〜${hzOf(range[1])} Hz）`);
console.log(`\n実際の再生（出口で測定、30秒ずつ）    250〜2k  2k〜5k  5k〜8k   8k〜  2〜8kHzの雑音っぽさ`);
for (const l of ['melody', 'all']) {
  const rs = brec.filter((r) => r.label === l);
  const e = [0, 1, 2, 3].map((b) => rs.reduce((a, r) => a + r.e[b], 0) / rs.length);
  const flat = rs.map((r) => r.flat).sort((a, b) => a - b)[Math.floor(rs.length / 2)];
  console.log(`${(l === 'melody' ? '主旋律だけ' : '全体').padEnd(30)}${e.map((v) => f(db(v), 8)).join('')}   ${flat.toFixed(3)}`);
}
console.log(`\n1音の分析（${notes.map(hzOf).join(' / ')} Hz）`);
console.log('候補                        ﾋﾞﾌﾞﾗｰﾄ   Hz  立上り  2-8k(立上り) 2-8k(伸び)  倍音以外  倍音 2〜6倍（基音比 dB）');
for (const r of offline) {
  console.log(`${r.name.padEnd(26)}${(r.withVib ? 'あり' : 'なし').padStart(5)} ${String(r.f0).padStart(5)} ${String(r.attackMs).padStart(5)}ms ${f(r.hiAttack, 9)}dB ${f(r.hiSteady, 9)}dB ${f(r.noise, 8)}dB   ${r.harm.slice(1, 6).map((h) => f(h, 6)).join('')}`);
}
