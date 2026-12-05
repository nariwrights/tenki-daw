// 画面のまとめ役：天気を取る → 音の設定に変える → 空を描く → ボタンで再生
import * as Tone from 'tone';
import { LOCATION } from './config';
import { fetchObservation, minutesOf, type Observation } from './weather';
import { toMusicParams, type MusicParams } from './mapping';
import { headline, rows, sectionLine } from './words';
import { Engine } from './music';
import { Sky } from './sky';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const el = {
  place: $('place'),
  obsTime: $('obsTime'),
  headline: $('headline'),
  play: $<HTMLButtonElement>('play'),
  playLabel: $('playLabel'),
  playIcon: $('playIcon'),
  now: $('now'),
  axis: $('axis'),
  rows: $('rows'),
  playhead: $('playhead'),
};

const sky = new Sky($<HTMLCanvasElement>('sky'));
sky.start();
const engine = new Engine();
let obs: Observation | null = null;
let params: MusicParams | null = null;
let built = false;
let playing = false;

el.place.textContent = LOCATION.name;

const PLAY_ICON = '<path d="M5 3l12 7-12 7z" />';
const STOP_ICON = '<rect x="4" y="4" width="12" height="12" />';
const hhmm = (m: number) => `${Math.floor(m / 60)}:${String(Math.round(m % 60)).padStart(2, '0')}`;
const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

function render(o: Observation, p: MusicParams) {
  const h = headline(o);
  // 読点（、）の後ろでだけ折り返す（「風のな／い日」のような切れ方を防ぐ）
  const phrases = (line: string) => line.split(/(?<=、)/).map((t) => `<span class="nw">${escape(t)}</span>`).join('');
  el.headline.innerHTML = `<span>${phrases(h.line1)}</span><br><span>${phrases(h.line2)}</span>`;
  el.obsTime.textContent = `観測 ${o.time.slice(11, 16)}`;

  // 時間軸：日の出〜日の入を4等分
  const rise = minutesOf(o.sunrise);
  const span = minutesOf(o.sunset) - rise;
  el.axis.innerHTML = [0, 0.25, 0.5, 0.75, 1]
    .map((f, i) => {
      const t = hhmm(rise + f * span);
      const label = i === 0 ? `${t} 日の出` : i === 4 ? `日の入 ${t}` : t;
      return `<span class="${i === 0 || i === 4 ? '' : 'mid'}" style="left:${f * 100}%">${label}</span>`;
    })
    .join('');
  // いま（観測時刻）の印：横方向が1日の時刻であることを示す
  const nowF = (minutesOf(o.time) - rise) / span;
  if (nowF >= 0 && nowF <= 1) {
    el.axis.insertAdjacentHTML('beforeend', `<i class="nowmark" style="left:${nowF * 100}%"><em>いま</em></i>`);
  }

  el.rows.innerHTML = rows(o, p)
    .map((r) => `<div data-key="${r.key}"><dt>${escape(r.data)}</dt><dd>${escape(r.sound)}<small>${escape(r.why)}</small></dd></div>`)
    .join('');

  el.now.textContent = `再生すると、今日の観測から作った約${p.seconds}秒の曲がくり返し流れます。`;
}

let currentSection = 0;
function showSection(i: number) {
  currentSection = i;
  if (!obs || !params) return;
  const line = sectionLine(i, obs, params);
  el.now.innerHTML = line.html;
  el.rows.querySelectorAll<HTMLElement>('[data-key]').forEach((d) => d.classList.toggle('active', d.dataset.key === line.key));
}
engine.onSection = showSection;

function setPlaying(on: boolean) {
  playing = on;
  el.play.setAttribute('aria-pressed', String(on));
  el.playLabel.textContent = on ? '止める' : '聴く';
  el.play.setAttribute('aria-label', on ? '曲を止める' : '今日の曲を聴く');
  el.playIcon.innerHTML = on ? STOP_ICON : PLAY_ICON;
  el.playhead.hidden = !on;
  el.rows.classList.toggle('playing', on);
  if (!on) el.rows.querySelectorAll('.active').forEach((d) => d.classList.remove('active'));
}

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
let startedAt = 0;
let silentSince = 0;
let warned = false;
let lastClock = { t: -1, at: 0 };

/** 音の出口が実際に動いているか（止まると測定器は直前の値を返し続けるので、内部時計で確かめる） */
function audioAlive(): boolean {
  const ctx = Tone.getContext();
  const now = performance.now();
  if (ctx.currentTime !== lastClock.t) lastClock = { t: ctx.currentTime, at: now };
  return ctx.state === 'running' && now - lastClock.at < 500;
}

function trackPlayhead() {
  if (!playing) return;
  const pad = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--pad')) || 32;
  const x = pad + engine.progress() * (innerWidth - pad * 2);
  // 実際に出ている音の大きさで、再生位置の線の太さが変わる（音が出ていれば拍に合わせて脈打つ）
  const level = audioAlive() ? engine.level() : 0;
  const w = reduceMotion.matches ? 1 : 1 + Math.min(level * 2.2, 1) * 3;
  el.playhead.style.transform = `translateX(${x}px) scaleX(${w.toFixed(2)})`;
  el.playhead.style.opacity = String(0.55 + Math.min(level * 2, 1) * 0.45);
  watchSilence(level);
  requestAnimationFrame(trackPlayhead);
}

// 再生中なのに出力が3秒以上ゼロのままなら、確認のお願いを一文の場所に出す
function watchSilence(level: number) {
  const now = performance.now();
  if (level > 0.001) {
    silentSince = 0;
    if (warned) {
      warned = false;
      showSection(currentSection);
    }
    return;
  }
  if (now - startedAt < 2000) return;
  if (!silentSince) silentSince = now;
  if (!warned && now - silentSince > 3000) {
    warned = true;
    void resumeAudio();
    el.now.textContent = '音が出ていないようです。端末の音量と消音モードを確かめて、もう一度「聴く」を押してください。';
  }
}

/** 止まっている音の出口（AudioContext）を動かし直す。タブ切り替えや着信で止まることがある */
async function resumeAudio() {
  const ctx = Tone.getContext();
  if (ctx.state !== 'running') {
    try {
      await ctx.resume();
    } catch {
      /* 再開できなくても次のタップで再挑戦する */
    }
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && playing) void resumeAudio();
});

el.play.addEventListener('click', async () => {
  if (!params) return;
  if (playing) {
    engine.stop();
    setPlaying(false);
    return;
  }
  // iPhone の Safari：消音スイッチがオンでも、音楽再生として鳴らせるようにする（対応ブラウザのみ）
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  if (session) session.type = 'playback';
  // ブラウザは操作なしで音を出せないので、このタップで音の出口を開ける（await より前に呼ぶ）
  await Tone.start();
  await resumeAudio();
  if (!built) {
    el.play.disabled = true;
    el.playLabel.textContent = '準備中';
    await engine.build(params);
    built = true;
    el.play.disabled = false;
  }
  engine.start();
  startedAt = performance.now();
  silentSince = 0;
  warned = false;
  setPlaying(true);
  requestAnimationFrame(trackPlayhead);
});

async function load() {
  try {
    obs = await fetchObservation();
    params = toMusicParams(obs);
    render(obs, params);
    sky.setData(obs);
    el.play.disabled = false;
    el.playLabel.textContent = '聴く';
    el.play.setAttribute('aria-label', '今日の曲を聴く');
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    el.headline.innerHTML = `<span class="nw-off">天気データを取得できませんでした。</span><span class="err">${escape(msg)}。通信を確認して、ページを再読み込みしてください。</span>`;
    el.playLabel.textContent = '再生不可';
  }
}
load();
