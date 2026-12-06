// 空と時間軸を「触る」ための指の動きの読み分け。
// 空：動かさずに離す＝タップ／横になぞる＝風。縦の動きはスクロールに任せる。
// 時間軸：押してなぞる＝スクラブ（日の出〜日の入のどこへ移るか）。

export interface SkyHandlers {
  /** x, y は画面上の位置（px） */
  tap: (x: number, y: number) => void;
  /** amount：今回なぞった量（画面幅いっぱいで約1.3）、dir：1=右へ、-1=左へ */
  wind: (amount: number, dir: 1 | -1) => void;
}

const TAP_SLOP = 10; // これ以下の動きならタップ
const WIND_START = 14; // 横にこれ以上動いたら風

export function watchSky(target: HTMLElement, h: SkyHandlers) {
  let g: { id: number; x0: number; y0: number; t0: number; lastX: number; mode: 'undecided' | 'wind' | 'none' } | null = null;

  target.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    g = { id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: performance.now(), lastX: e.clientX, mode: 'undecided' };
  });
  target.addEventListener('pointermove', (e) => {
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x0;
    const dy = e.clientY - g.y0;
    if (g.mode === 'undecided') {
      if (Math.abs(dx) > WIND_START && Math.abs(dx) > Math.abs(dy) * 1.2) {
        g.mode = 'wind';
        target.setPointerCapture?.(e.pointerId);
      } else if (Math.abs(dy) > TAP_SLOP * 2) g.mode = 'none';
    }
    if (g.mode === 'wind') {
      const step = e.clientX - g.lastX;
      if (step !== 0) h.wind((Math.abs(step) / innerWidth) * 1.3, step > 0 ? 1 : -1);
    }
    g.lastX = e.clientX;
  });
  target.addEventListener('pointerup', (e) => {
    if (!g || e.pointerId !== g.id) return;
    const moved = Math.hypot(e.clientX - g.x0, e.clientY - g.y0);
    if (g.mode === 'undecided' && moved <= TAP_SLOP && performance.now() - g.t0 < 700) h.tap(e.clientX, e.clientY);
    g = null;
  });
  target.addEventListener('pointercancel', () => (g = null));
}

export interface ScrubHandlers {
  /** f：0=日の出, 1=日の入。phase：押した／動かした／離した */
  scrub: (f: number, phase: 'start' | 'move' | 'end') => void;
  /** キーボードの矢印：場面を1つ前後へ */
  step: (delta: number | 'first' | 'last') => void;
}

export function watchAxis(axis: HTMLElement, h: ScrubHandlers) {
  let id: number | null = null;
  const fOf = (x: number) => {
    const r = axis.getBoundingClientRect();
    return Math.min(1, Math.max(0, (x - r.left) / r.width));
  };
  axis.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    id = e.pointerId;
    axis.setPointerCapture?.(e.pointerId);
    axis.classList.add('scrubbing');
    h.scrub(fOf(e.clientX), 'start');
    e.preventDefault();
  });
  axis.addEventListener('pointermove', (e) => {
    if (e.pointerId === id) h.scrub(fOf(e.clientX), 'move');
  });
  const end = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    id = null;
    axis.classList.remove('scrubbing');
    h.scrub(fOf(e.clientX), 'end');
  };
  axis.addEventListener('pointerup', end);
  axis.addEventListener('pointercancel', end);
  axis.addEventListener('keydown', (e) => {
    const map: Record<string, number | 'first' | 'last'> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, Home: 'first', End: 'last' };
    if (e.key in map) {
      e.preventDefault();
      h.step(map[e.key]);
    }
  });
}
