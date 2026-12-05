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

function showSection(i: number) {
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

function trackPlayhead() {
  if (!playing) return;
  const pad = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--pad')) || 32;
  const x = pad + engine.progress() * (innerWidth - pad * 2);
  el.playhead.style.transform = `translateX(${x}px)`;
  requestAnimationFrame(trackPlayhead);
}

el.play.addEventListener('click', async () => {
  if (!params) return;
  if (playing) {
    engine.stop();
    setPlaying(false);
    return;
  }
  // ブラウザは操作なしで音を出せないので、このタップで音の準備を始める
  await Tone.start();
  if (!built) {
    el.play.disabled = true;
    el.playLabel.textContent = '準備中';
    await engine.build(params);
    built = true;
    el.play.disabled = false;
  }
  engine.start();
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
