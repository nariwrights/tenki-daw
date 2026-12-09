// 画面のまとめ役：天気を取る → 音の設定に変える → 空を描く → ボタンで再生
import * as Tone from 'tone';
import { LOCATION } from './config';
import { daysBetween, fetchWeek, minutesOf, tokyoToday, type DayRequest, type Observation } from './weather';
import { renderWav } from './export';
import { SECTION_NAMES, toMusicParams, type MusicParams } from './mapping';
import { dateWords, dayName, gustLine, headline, rows, sectionLine, styleLine } from './words';
import { STYLES, STYLE_ORDER, isStyleId, type StyleId } from './styles';
import { Engine, MIX_TRACKS, type MixId } from './music';
import { Sky } from './sky';
import { Gust } from './gust';
import { watchAxis, watchSky } from './touch';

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
  styles: $('styles'),
  mixer: $('mixer'),
  prevDay: $<HTMLButtonElement>('prevDay'),
  nextDay: $<HTMLButtonElement>('nextDay'),
  share: $<HTMLButtonElement>('share'),
  wav: $<HTMLButtonElement>('wav'),
  wavLink: $<HTMLAnchorElement>('wavLink'),
};

const gust = new Gust();
const skyCanvas = $<HTMLCanvasElement>('sky');
const sky = new Sky(skyCanvas);
sky.gust = gust;
sky.start();
const engine = new Engine(gust);
// 耳での確認用：URL に ?solo=melody のように付けると、その層だけが鳴る
// （pad / bass / melody / rain / kick / hat / chime / arp / reverb）
const soloParam = new URLSearchParams(location.search).get('solo');
if (soloParam) engine.solo(soloParam);
sky.beat = () => engine.beatPhase();
// 空のピアノロール：再生位置の線の場所から、いま鳴らしている譜面を流す
sky.roll = {
  x: () => (playing ? playheadX() : null),
  notes: (back, ahead) => engine.rollNotes(back, ahead),
  // 縦の範囲：見出し（ジャンル名の行まで）の下〜一文の上。一文に重ねて読みにくくしないよう、空いている所だけ使う。
  // 狭い画面で空きが少ないときも最低 48px（細い帯の譜面になる。一文にはほとんどかからない）
  band: () => {
    const top = document.querySelector('.head')!.getBoundingClientRect().bottom + 12;
    const r = document.createRange();
    r.selectNodeContents(el.now);
    const textTop = el.now.textContent ? r.getBoundingClientRect().top : el.now.getBoundingClientRect().bottom;
    return { top, bottom: Math.max(textTop - 12, top + 48) };
  },
};
let obs: Observation | null = null;
let params: MusicParams | null = null;
/** どの日の設定で曲を組み立て済みか（日を切り替えると組み立て直す） */
let builtFor: MusicParams | null = null;
/** 取得した日々（古い順、最後が今日）と、いま選んでいる日 */
let week: Observation[] = [];
let dayIdx = 0;
/** その日が今日から何日前か（共有リンクで古い日を開くと、並びの最後が今日とは限らない） */
const daysAgo = (o: Observation | null = obs) => (o ? Math.max(0, daysBetween(o.date, tokyoToday())) : 0);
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
  // 今日は観測時刻、過去の日は「昨日・正午の値」のように何の値かを示す
  // 共有リンクで時刻が指定された日は「その時刻の値」
  const hm = o.time.slice(11, 16);
  el.obsTime.textContent = o.kind === 'now' ? `観測 ${hm}` : o.kind === 'at' ? `${dayName(daysAgo())}・${hm}の値` : `${dayName(daysAgo())}・正午の値`;
  renderDayNav();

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
  if (o.kind !== 'noon' && nowF >= 0 && nowF <= 1) {
    el.axis.insertAdjacentHTML('beforeend', `<i class="nowmark" style="left:${nowF * 100}%"><em>${o.kind === 'now' ? 'いま' : hm}</em></i>`);
  }

  renderRows(o, p);
  renderMixer();

  const from = o.kind === 'now' ? '今日の観測' : o.kind === 'at' ? `${dayName(daysAgo())}（${dateWords(o.date).short}）${hm}の天気` : `${dayName(daysAgo())}（${dateWords(o.date).short}）の天気`;
  el.now.textContent = `再生すると、${from}から作った約${Math.round(p.seconds / engine.style.tempoMul)}秒の曲がくり返し流れます。空をタップすると音が落ち、横になぞると風が起きます。`;
}

let currentSection = 0;
let gustShown = false;
function showLine(line: { html: string; key: string }) {
  el.now.innerHTML = line.html;
  el.rows.querySelectorAll<HTMLElement>('[data-key]').forEach((d) => d.classList.toggle('active', d.dataset.key === line.key));
}
function showSection(i: number) {
  currentSection = i;
  el.axis.setAttribute('aria-valuenow', String(i));
  el.axis.setAttribute('aria-valuetext', SECTION_NAMES[i] ?? '');
  // 風を起こしている間は風の一文を優先し、収まったら場面の一文に戻す
  if (!obs || !params || gustShown) return;
  showLine(sectionLine(i, obs, params, engine.style));
}
engine.onSection = showSection;

// データ→音の一覧。スタイルでテンポが変わるので、切り替わるたびに描き直す（いま効いている印は残す）
function renderRows(o: Observation, p: MusicParams) {
  const active = el.rows.querySelector<HTMLElement>('.active')?.dataset.key;
  el.rows.innerHTML = rows(o, p, engine.style)
    .map((r) => `<div data-key="${r.key}"${r.key === active ? ' class="active"' : ''}><dt>${escape(r.data)}</dt><dd>${escape(r.sound)}<small>${escape(r.why)}</small></dd></div>`)
    .join('');
}

// ---- スタイル（ジャンル）：下の端に名前を並べ、タップで切り替える ----
const STYLE_KEY = 'tenki-daw:style';
const urlStyle = new URLSearchParams(location.search).get('style');
let savedStyle: string | null = null;
try {
  savedStyle = localStorage.getItem(STYLE_KEY);
} catch {
  /* 保存できない環境でも動く */
}
engine.setStyle(isStyleId(urlStyle) ? urlStyle : isStyleId(savedStyle) ? savedStyle : 'standard');

function renderStyles() {
  el.styles.innerHTML = STYLE_ORDER.map((id) => {
    const on = id === chosenStyle;
    return `<button type="button" role="radio" aria-checked="${on}" data-style="${id}">${STYLES[id].name}</button>`;
  }).join('');
}
let chosenStyle: StyleId = engine.style.id;
renderStyles();
el.styles.addEventListener('click', (e) => {
  const id = (e.target as HTMLElement).closest<HTMLElement>('[data-style]')?.dataset.style;
  if (!isStyleId(id) || id === chosenStyle || exporting) return;
  chosenStyle = id;
  resetWav();
  renderStyles();
  try {
    localStorage.setItem(STYLE_KEY, id);
  } catch {
    /* 保存できなくても切り替えはする */
  }
  // 再生中なら次の小節の頭から、止まっていればすぐ
  engine.setStyle(id);
  // まだ一度も再生していないと、切り替わりの知らせ（onStyle）が来ないので、ここで一覧と説明を描き直す
  if (!playing && obs && params) render(obs, params);
});
// ---- ミキサー：トラックごとの細い縦線。タップで消音、長押しでその楽器だけ（ソロ） ----
const muted = new Set<MixId>();
let soloTrack: MixId | null = null;
const LONG_PRESS_MS = 450;

function renderMixer() {
  const noRain = params ? params.rainPerBar === 0 : false;
  el.mixer.innerHTML = MIX_TRACKS.map((t) => {
    const empty = t.id === 'rain' && noRain;
    const state = soloTrack === t.id ? 'その楽器だけ鳴らしています' : muted.has(t.id) ? '消しています' : '鳴っています';
    return `<button type="button" class="strip" data-track="${t.id}" aria-pressed="${muted.has(t.id)}" aria-label="${t.name}（${empty ? '今日は雨なし、' : ''}${state}）。タップで消す、長押しでこの楽器だけ"${empty ? ' title="今日は雨が降っていないので鳴りません"' : ''}>
      <span class="meter" aria-hidden="true"><i></i></span><span class="name">${t.name}</span></button>`;
  }).join('');
  updateMixerState();
}
function updateMixerState() {
  el.mixer.classList.toggle('soloing', soloTrack !== null);
  el.mixer.querySelectorAll<HTMLElement>('.strip').forEach((b) => {
    const id = b.dataset.track as MixId;
    b.classList.toggle('muted', muted.has(id) && soloTrack === null);
    b.classList.toggle('solo', soloTrack === id);
    b.classList.toggle('empty', id === 'rain' && params?.rainPerBar === 0);
    b.setAttribute('aria-pressed', String(muted.has(id)));
  });
}
const trackName = (id: MixId) => MIX_TRACKS.find((t) => t.id === id)!.name;
function applyMix(line: string) {
  engine.setMix(muted, soloTrack);
  updateMixerState();
  resetWav(); // 書き出したファイルは前の鳴らし方なので作り直す
  if (playing && !warned) {
    gustShown = false;
    showLine({ key: '', html: line });
  }
}
function toggleMute(id: MixId) {
  // ソロ中にタップしたら、まずソロを解く
  if (soloTrack) {
    soloTrack = null;
    return applyMix('すべての楽器に戻しました。');
  }
  if (muted.has(id)) muted.delete(id);
  else muted.add(id);
  applyMix(muted.has(id) ? `<b>${trackName(id)}</b>を消しました。もう一度タップで戻ります。` : `<b>${trackName(id)}</b>を戻しました。`);
}
function toggleSolo(id: MixId) {
  soloTrack = soloTrack === id ? null : id;
  applyMix(soloTrack ? `<b>${trackName(id)}</b>だけを鳴らしています。どれかをタップすると全部に戻ります。` : 'すべての楽器に戻しました。');
}

// 指・マウス：押してすぐ離せば消音、長押しでソロ
let press: { id: MixId; timer: number; long: boolean; el: HTMLElement } | null = null;
el.mixer.addEventListener('pointerdown', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('.strip');
  if (!b || e.button > 0) return;
  const id = b.dataset.track as MixId;
  b.classList.add('pressing');
  press = {
    id,
    el: b,
    long: false,
    timer: window.setTimeout(() => {
      if (!press) return;
      press.long = true;
      b.classList.remove('pressing');
      toggleSolo(id);
    }, LONG_PRESS_MS),
  };
});
const endPress = (commit: boolean) => {
  if (!press) return;
  clearTimeout(press.timer);
  press.el.classList.remove('pressing');
  if (commit && !press.long) toggleMute(press.id);
  press = null;
};
el.mixer.addEventListener('pointerup', () => endPress(true));
el.mixer.addEventListener('pointercancel', () => endPress(false));
el.mixer.addEventListener('pointerleave', () => endPress(false));
// 長押しで出るメニュー（画像の保存など）を出さない
el.mixer.addEventListener('contextmenu', (e) => e.preventDefault());
// キーボード：Enter / Space で消音、Shift を押しながらでソロ
el.mixer.addEventListener('click', (e) => {
  if ((e as MouseEvent).detail !== 0) return; // 指・マウスは pointer の方で処理済み
  const b = (e.target as HTMLElement).closest<HTMLElement>('.strip');
  if (!b) return;
  const id = b.dataset.track as MixId;
  if ((e as MouseEvent).shiftKey) toggleSolo(id);
  else toggleMute(id);
});

/** 再生中、毎フレーム：トラックごとの大きさを縦線の帯に映す */
function drawMixer() {
  const lv = playing ? engine.trackLevels() : null;
  el.mixer.querySelectorAll<HTMLElement>('.strip').forEach((b) => {
    const db = lv?.[b.dataset.track as MixId] ?? -Infinity;
    // -54dB〜-6dB を 0〜1 に
    const v = Number.isFinite(db) ? Math.min(1, Math.max(0, (db + 54) / 48)) : 0;
    b.querySelector('i')!.style.setProperty('--lv', v.toFixed(3));
  });
}

// 実際に切り替わった瞬間：一覧を描き直し、再生中なら一文でそのスタイルを説明する
engine.onStyle = (s) => {
  if (!obs || !params) return;
  renderRows(obs, params);
  if (playing && !gustShown && !warned) showLine(styleLine(s, params));
};

function setPlaying(on: boolean) {
  playing = on;
  el.play.setAttribute('aria-pressed', String(on));
  el.playLabel.textContent = on ? '止める' : '聴く';
  el.play.setAttribute('aria-label', on ? '曲を止める' : `${dayName(daysAgo())}の曲を聴く`);
  el.playIcon.innerHTML = on ? STOP_ICON : PLAY_ICON;
  el.playhead.hidden = !on;
  el.rows.classList.toggle('playing', on);
  if (!on) el.rows.querySelectorAll('.active').forEach((d) => d.classList.remove('active'));
  if (!on) drawMixer();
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

/** 再生位置の線の横位置（CSS px）。時間軸をなぞっている間は指の位置（実際の移動は次の拍の頭） */
function playheadX(): number {
  const pad = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--pad')) || 32;
  return pad + (scrubF ?? engine.progress()) * (innerWidth - pad * 2);
}

function trackPlayhead() {
  if (!playing) return;
  const x = playheadX();
  // 実際に出ている音の大きさで、再生位置の線の太さが変わる（音が出ていれば拍に合わせて脈打つ）
  const level = audioAlive() ? engine.level() : 0;
  const w = reduceMotion.matches ? 1 : 1 + Math.min(level * 2.2, 1) * 3;
  el.playhead.style.transform = `translateX(${x}px) scaleX(${w.toFixed(2)})`;
  el.playhead.style.opacity = String(0.55 + Math.min(level * 2, 1) * 0.45);
  watchSilence(level);
  watchGust();
  drawMixer();
  requestAnimationFrame(trackPlayhead);
}

// 風の一文は「なぞっている時」に出し（wind の処理）、風が収まったら場面の一文に戻す
function watchGust() {
  if (gustShown && gust.value() < 0.05) {
    gustShown = false;
    showSection(currentSection);
  }
}

// 再生中なのに出力が3秒以上ゼロのままなら、確認のお願いを一文の場所に出す
function watchSilence(level: number) {
  const now = performance.now();
  // ミキサーで全部消しているときは、音が出なくて当然なので知らせない
  if (level > 0.001 || !engine.anyTrackOn()) {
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

/** 音の出口を開け、曲の準備をする。タップなどの操作の中で呼ぶ（ブラウザは操作なしで音を出せない） */
let preparing: Promise<void> | null = null;
function ensureAudio(): Promise<void> {
  // iPhone の Safari：消音スイッチがオンでも、音楽再生として鳴らせるようにする（対応ブラウザのみ）
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  if (session) session.type = 'playback';
  const unlock = Tone.start(); // await より前に呼ぶ
  preparing ??= (async () => {
    await unlock;
    await resumeAudio();
    // 選んでいる日の曲がまだ準備できていなければ作る（準備中に日を切り替えたら、その日の分を作り直す）
    while (params && builtFor !== params) {
      const target = params;
      el.play.disabled = true;
      el.playLabel.textContent = '準備中';
      await engine.build(target);
      builtFor = target;
      el.play.disabled = false;
      el.playLabel.textContent = playing ? '止める' : '聴く';
    }
  })().finally(() => (preparing = null));
  return preparing;
}

async function play(fromStep = 0) {
  await ensureAudio();
  if (playing) return;
  engine.start(fromStep);
  startedAt = performance.now();
  silentSince = 0;
  warned = false;
  setPlaying(true);
  requestAnimationFrame(trackPlayhead);
}

el.play.addEventListener('click', async () => {
  if (!params || exporting) return;
  if (playing) {
    engine.stop();
    setPlaying(false);
    return;
  }
  await play();
});

// ---- 空を触る（フェーズ2） ----
watchSky(skyCanvas, {
  // タップ：その高さの音程のチャイム。再生中は次の16分音符の頭で、その時の和音の音で鳴る
  tap: async (x, y) => {
    if (!params || exporting) return;
    await ensureAudio();
    const log = engine.chime(1 - y / innerHeight);
    if (log) Tone.getDraw().schedule(() => sky.drop(x, y), log.time);
  },
  // 横になぞる：風。粒子とアルペジオが増え、時間とともに今日の風に戻る
  wind: (amount, dir) => {
    if (!params || !obs) return;
    gust.add(amount, dir);
    if (playing && !warned && !gustShown && gust.value() > 0.15) {
      showLine(gustLine(obs, dayName(daysAgo())));
      gustShown = true;
    }
  },
});

// 時間軸をなぞる：5つの場面の間を移動する。止まっていれば、その場所から再生を始める
let scrubF: number | null = null;
watchAxis(el.axis, {
  scrub: async (f, phase) => {
    if (!params || !obs || exporting) return;
    scrubF = phase === 'end' ? null : f;
    // 時間軸の操作ははっきりした意思なので、風の一文より場面の一文を優先する
    gustShown = false;
    showSection(engine.sectionAt(f));
    if (!playing) {
      if (phase === 'start') await play(engine.stepAt(f));
      return;
    }
    engine.jumpTo(f);
  },
  step: async (delta) => {
    if (!params || exporting) return;
    const n = SECTION_NAMES.length;
    const target = delta === 'first' ? 0 : delta === 'last' ? n - 1 : Math.min(n - 1, Math.max(0, currentSection + delta));
    const f = (target + 0.001) / n;
    gustShown = false;
    showSection(target);
    if (!playing) await play(engine.stepAt(f));
    else engine.jumpTo(f);
  },
});

if (import.meta.env.DEV) Object.assign(window, { __tenki: { engine, gust, Tone } });

// ---- 日を選ぶ：今日から最大 PAST_DAYS 日前まで ----
function renderDayNav() {
  el.prevDay.disabled = dayIdx <= 0;
  el.nextDay.disabled = dayIdx >= week.length - 1;
  el.prevDay.setAttribute('aria-label', dayIdx > 0 ? `${dayName(daysAgo(week[dayIdx - 1]))}の天気の曲にする` : 'これより前の日はありません');
  el.nextDay.setAttribute('aria-label', dayIdx < week.length - 1 ? `${dayName(daysAgo(week[dayIdx + 1]))}の天気の曲にする` : 'これより後の日はありません');
}

/** i 番目の日（古い順）に切り替える。再生中なら、その日の曲を頭から鳴らし直す */
async function selectDay(i: number) {
  if (i < 0 || i >= week.length || exporting) return;
  resetWav();
  const wasPlaying = playing;
  if (playing) {
    engine.stop();
    setPlaying(false);
  }
  dayIdx = i;
  obs = week[i];
  params = toMusicParams(obs);
  gustShown = false;
  render(obs, params);
  sky.setData(obs);
  el.play.setAttribute('aria-label', `${dayName(daysAgo())}の曲を聴く`);
  if (wasPlaying) await play();
}
el.prevDay.addEventListener('click', () => selectDay(dayIdx - 1));
el.nextDay.addEventListener('click', () => selectDay(dayIdx + 1));

// ---- この日のこの曲をリンクで送る ----
// リンクには日付・ジャンル、今日の曲なら観測時刻も入れる。開いた人は同じ数値から同じ曲を組み立てる
// （日付が乱数の種なので、数値が同じなら旋律も同じになる）
function shareUrl(): string {
  const q = new URLSearchParams();
  if (obs) {
    q.set('date', obs.date);
    if (obs.kind !== 'noon') q.set('at', obs.time.slice(11, 16));
  }
  q.set('style', chosenStyle);
  return `${location.origin}${location.pathname}?${q}`;
}
function linkRequest(): DayRequest | undefined {
  const q = new URLSearchParams(location.search);
  const date = q.get('date') ?? '';
  const at = q.get('at') ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
  return { date, ...(/^\d{2}:\d{2}$/.test(at) ? { at } : {}) };
}
let shareTimer = 0;
el.share.addEventListener('click', async () => {
  if (!obs) return;
  const url = shareUrl();
  const title = `${LOCATION.name}・${dateWords(obs.date).short}の天気から作った曲（${STYLES[chosenStyle].name}）`;
  // スマホは共有の画面（LINE・メッセージなど）を開く。パソコンはリンクをコピーする
  if (matchMedia('(pointer: coarse)').matches && navigator.share) {
    try {
      await navigator.share({ title, text: title, url });
    } catch {
      /* 閉じただけ */
    }
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    el.share.textContent = 'リンクをコピーしました';
    clearTimeout(shareTimer);
    shareTimer = window.setTimeout(() => (el.share.textContent = 'リンクを送る'), 2200);
  } catch {
    prompt('このリンクをコピーしてください', url);
  }
});

// ---- WAV で書き出す ----
// 1回目のタップで録音（数秒〜十数秒）、できたら「保存する」に変わる。
// スマホは時間のかかる処理のあとに自動で保存させてもらえないことがあるので、保存は必ずもう1回のタップで行う
let exporting = false;
let wavToken = 0;
function resetWav() {
  wavToken++;
  if (el.wavLink.href) URL.revokeObjectURL(el.wavLink.href);
  el.wavLink.removeAttribute('href');
  el.wavLink.hidden = true;
  el.wav.hidden = false;
}
el.wav.addEventListener('click', async () => {
  if (!params || !obs || exporting) return;
  // 書き出しの間は、画面の再生を止める（音の出口を一時的に録音用に切り替えるため）
  if (playing) {
    engine.stop();
    setPlaying(false);
  }
  exporting = true;
  const token = ++wavToken;
  el.wav.disabled = true;
  el.play.disabled = true;
  el.wav.textContent = '書き出し中…';
  el.now.textContent = `約${Math.round(params.seconds / engine.style.tempoMul)}秒の曲を、音を出さずに頭から1周録音しています。曲の長さの半分〜同じくらいの時間がかかります。`;
  try {
    const blob = await renderWav(params, chosenStyle, muted, soloTrack, (f) => {
      if (token === wavToken) el.wav.textContent = `書き出し中 ${Math.round(f * 100)}%`;
    });
    if (token !== wavToken) return;
    el.wavLink.href = URL.createObjectURL(blob);
    el.wavLink.download = `tenki-daw_${obs.date}${obs.kind === 'noon' ? '' : `_${obs.time.slice(11, 16).replace(':', '')}`}_${chosenStyle}.wav`;
    el.wavLink.textContent = `保存する（${(blob.size / 1e6).toFixed(1)}MB）`;
    el.wavLink.hidden = false;
    el.wav.hidden = true;
    el.now.textContent = 'できました。「保存する」で WAV ファイルを保存できます。';
  } catch (e) {
    el.now.textContent = `書き出しに失敗しました（${e instanceof Error ? e.message : String(e)}）。もう一度お試しください。`;
  } finally {
    exporting = false;
    el.wav.disabled = false;
    el.wav.textContent = 'WAVで書き出す';
    el.play.disabled = false;
  }
});

async function load() {
  try {
    const req = linkRequest();
    week = await fetchWeek(req);
    const linked = req ? week.findIndex((o) => o.date === req.date) : -1;
    await selectDay(linked >= 0 ? linked : week.length - 1);
    el.play.disabled = false;
    el.playLabel.textContent = '聴く';
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    el.headline.innerHTML = `<span class="nw-off">天気データを取得できませんでした。</span><span class="err">${escape(msg)}。通信を確認して、ページを再読み込みしてください。</span>`;
    el.playLabel.textContent = '再生不可';
  }
}
load();
