// 主役：画面全体の空。
// 横軸 = 日の出（左端）から日の入（右端）。各時刻の色は「太陽の高さ」と「その時刻の雲量」で決める。
// 風の粒子は実際の風向・風速で流れ、雲は雲量の多い時刻ほど多く置く。
import { seededRandom, norm, clamp } from './mapping';
import { Observation, hourlyAt, minutesOf } from './weather';
import type { Gust } from './gust';

type RGB = [number, number, number];
const hex = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
const mix = (a: RGB, b: RGB, t: number): RGB => a.map((v, i) => v + (b[i] - v) * t) as RGB;
const css = (c: RGB) => `rgb(${c.map(Math.round).join(',')})`;

// 晴れた空の基準色（DESIGN.md C案）
const DAWN = hex('#E9A98B');
const DUSK = hex('#D9A273');
const HORIZON_DUSK = hex('#7E6E78');
const DAY = hex('#6E9AC4');
const PALE = hex('#B9C3CF');
const OVERCAST = hex('#97A1AC');
const RAINY = hex('#5F6B78');

/** x = 0（日の出）〜1（日の入）の晴れた空の色 */
function clearSky(x: number): RGB {
  if (x < 0.12) return mix(DAWN, PALE, x / 0.12);
  if (x < 0.4) return mix(PALE, DAY, (x - 0.12) / 0.28);
  if (x < 0.75) return DAY;
  if (x < 0.9) return mix(DAY, DUSK, (x - 0.75) / 0.15);
  return mix(DUSK, HORIZON_DUSK, (x - 0.9) / 0.1);
}

interface Particle { x: number; y: number; life: number }
interface Drop { x: number; y: number; t0: number }
interface Cloud { x: number; y: number; r: number; puffs: { dx: number; dy: number; r: number }[] }

export class Sky {
  private ctx: CanvasRenderingContext2D;
  private W = 0;
  private H = 0;
  private dpr = 1;
  private obs: Observation | null = null;
  private parts: Particle[] = [];
  /** なぞった風で一時的に増える粒子（ふだんは描かない） */
  private extra: Particle[] = [];
  private drops: Drop[] = [];
  /** なぞった風。強いほど粒子が増え、なぞった向きに速く流れる */
  gust?: Gust;
  private clouds: Cloud[] = [];
  private gradientStops: [number, string][] = [];
  /** 横位置ごとの空の色（カーソルの輪をその場所の色に馴染ませるため） */
  private skyColors: RGB[] = [];
  private flow = { x: 0.7, y: 0.7, speed: 0.3 };
  private reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private running = false;
  /** マウスの位置に出す波紋リング（タッチでは出さない） */
  private cursor = { x: 0, y: 0, on: false, down: false, downAt: -1e9, upAt: -1e9 };
  /** 再生中の拍の位置（0〜1、拍の頭で0）。止まっていれば null。輪がゆるく脈打つ */
  beat?: () => number | null;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    addEventListener('resize', () => this.resize());
    this.resize();
    this.watchCursor();
  }

  private watchCursor() {
    const c = this.cursor;
    const move = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      c.x = e.clientX * this.dpr;
      c.y = e.clientY * this.dpr;
      c.on = true;
      if (this.reduce) this.draw();
    };
    this.canvas.addEventListener('pointerenter', move);
    this.canvas.addEventListener('pointermove', move);
    this.canvas.addEventListener('pointerleave', () => {
      c.on = false;
      if (this.reduce) this.draw();
    });
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse') return;
      c.down = true;
      c.downAt = performance.now();
    });
    addEventListener('pointerup', () => {
      if (!c.down) return;
      c.down = false;
      c.upAt = performance.now();
    });
  }

  /** 横位置 x（0〜1）の空の色 */
  private skyAt(x: number): RGB {
    const n = this.skyColors.length;
    if (!n) return [125, 140, 158];
    const f = Math.min(1, Math.max(0, x)) * (n - 1);
    const i = Math.min(n - 2, Math.floor(f));
    return mix(this.skyColors[i], this.skyColors[i + 1], f - i);
  }

  /**
   * 波紋リング：呼吸のようにゆっくり膨らんで縮む（約3.4秒で1往復）。再生中は拍の頭で少しだけ脈打つ。
   * 押すと、すっと点まで縮み → そこへ雨粒が落ちて既存の波紋が広がる。離すと、ゆっくり戻ってくる。
   */
  private drawCursor() {
    const c = this.cursor;
    if (!c.on) return;
    const now = performance.now();
    const breath = this.reduce ? 0.5 : 0.5 - 0.5 * Math.cos(((now / 1000) * Math.PI * 2) / 3.4);
    let r = 10 + breath * 5;
    let a = 0.3 + breath * 0.12;
    const ph = this.reduce ? null : this.beat?.();
    if (ph != null) {
      const k = Math.exp(-ph * 6);
      r += k * 2.2;
      a += k * 0.08;
    }
    const SHRINK = 160;
    const since = now - c.downAt;
    if (since < SHRINK) {
      const t = since / SHRINK;
      const e = 1 - (1 - t) * (1 - t); // すっと縮む（最初が速い）
      r = r + (2.5 - r) * e;
      a = a * (1 - e * 0.3);
    } else if (c.down || now - Math.max(c.upAt, c.downAt + 450) < 0) {
      return; // 押している間（なぞっている間）と、波紋が広がる間は隠す
    } else {
      const back = Math.min(1, (now - Math.max(c.upAt, c.downAt + 450)) / 500);
      r = 2.5 + (r - 2.5) * back;
      a *= back;
    }
    // その場所の空の色を白に寄せた淡い色（空から浮かない）
    const col = mix(this.skyAt(c.x / (this.W || 1)), [255, 255, 255], 0.62).map(Math.round);
    const { ctx } = this;
    ctx.strokeStyle = `rgba(${col.join(',')},${a.toFixed(3)})`;
    ctx.lineWidth = 1.2 * this.dpr;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r * this.dpr, 0, Math.PI * 2);
    ctx.stroke();
  }

  setData(o: Observation) {
    this.obs = o;
    this.computeColors();
    this.computeFlow();
    this.layoutClouds();
    if (this.reduce) this.draw();
  }

  start() {
    if (this.running) return;
    this.running = true;
    const tick = () => {
      this.draw();
      if (!this.reduce) requestAnimationFrame(tick);
    };
    tick();
  }

  /** チャイムが鳴った場所に、雨粒が落ちて広がる波紋を描く（x, y は画面上の位置 px） */
  drop(x: number, y: number) {
    if (this.reduce) return;
    this.drops.push({ x: x * this.dpr, y: y * this.dpr, t0: performance.now() });
    if (this.drops.length > 40) this.drops.shift();
  }

  private resize() {
    this.dpr = Math.min(devicePixelRatio || 1, 2);
    this.W = this.canvas.width = Math.round(innerWidth * this.dpr);
    this.H = this.canvas.height = Math.round(innerHeight * this.dpr);
    this.parts = Array.from({ length: Math.round((innerWidth * innerHeight) / 4500) }, () => this.newParticle(true));
    this.extra = Array.from({ length: this.parts.length * 2 }, () => this.newParticle(true));
    this.layoutClouds();
    if (this.reduce) this.draw();
  }

  private computeColors() {
    const o = this.obs;
    if (!o) return;
    const rise = minutesOf(o.sunrise);
    const span = Math.max(1, minutesOf(o.sunset) - rise);
    const raining = o.precipitation > 0;
    this.skyColors = Array.from({ length: 25 }, (_, i) => {
      const x = i / 24;
      const cloud = hourlyAt(o.hourly.cloudCover, rise + x * span);
      const c = Number.isFinite(cloud) ? cloud : o.cloudCover;
      let col = mix(clearSky(x), OVERCAST, norm(c, 0, 100) * 0.75);
      if (raining) col = mix(col, RAINY, 0.45);
      return col;
    });
    this.gradientStops = this.skyColors.map((col, i) => [i / 24, css(col)]);
  }

  private computeFlow() {
    const o = this.obs!;
    // 風向は「吹いてくる方角」なので、流れる向きはその反対
    const to = ((o.windDirection + 180) * Math.PI) / 180;
    const sp = clamp(o.windSpeed, 0, 15);
    this.flow = { x: Math.sin(to), y: -Math.cos(to), speed: 0.15 + (sp / 15) * 3.2 };
  }

  private layoutClouds() {
    const o = this.obs;
    if (!o || !this.W) return;
    const rnd = seededRandom(Number(o.date.replace(/-/g, '')));
    const rise = minutesOf(o.sunrise);
    const span = Math.max(1, minutesOf(o.sunset) - rise);
    const target = Math.round(norm(o.cloudCover, 0, 100) * 14);
    this.clouds = [];
    // 雲量の多い時刻（横位置）ほど雲が置かれやすい
    for (let tries = 0; this.clouds.length < target && tries < 400; tries++) {
      const x = rnd();
      const c = hourlyAt(o.hourly.cloudCover, rise + x * span);
      if (rnd() * 100 > (Number.isFinite(c) ? c : o.cloudCover) + 10) continue;
      const r = this.W * (0.05 + rnd() * 0.1);
      // 1つの雲を3〜5個のかたまりで作る（形が毎回少しずつ違う）
      const n = 3 + Math.floor(rnd() * 3);
      const puffs = Array.from({ length: n }, (_, k) => ({
        dx: (k / (n - 1) - 0.5) * r * 2.4 + (rnd() - 0.5) * r * 0.4,
        dy: (rnd() - 0.6) * r * 0.35,
        r: r * (0.45 + rnd() * 0.5),
      }));
      this.clouds.push({ x: x * this.W, y: this.H * (0.06 + rnd() * 0.5), r, puffs });
    }
  }

  private newParticle(anywhere: boolean): Particle {
    const life = 60 + Math.random() * 120;
    if (anywhere) return { x: Math.random() * this.W, y: Math.random() * this.H, life };
    // 風上側の端から入ってくる
    const fromSide = Math.random() < Math.abs(this.flow.x) / (Math.abs(this.flow.x) + Math.abs(this.flow.y) + 1e-6);
    return fromSide
      ? { x: this.flow.x > 0 ? 0 : this.W, y: Math.random() * this.H, life }
      : { x: Math.random() * this.W, y: this.flow.y > 0 ? 0 : this.H, life };
  }

  private draw() {
    const { ctx, W, H } = this;
    // 空（横方向：時刻）
    const g = ctx.createLinearGradient(0, 0, W, 0);
    if (this.gradientStops.length) this.gradientStops.forEach(([o, c]) => g.addColorStop(o, c));
    else { g.addColorStop(0, '#8E9BAA'); g.addColorStop(1, '#7D8C9E'); }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    // 下に向かってわずかに沈める（文字を読みやすくするため）
    const v = ctx.createLinearGradient(0, 0, 0, H);
    v.addColorStop(0, 'rgba(23,32,43,0)');
    v.addColorStop(0.6, 'rgba(23,32,43,0.05)');
    v.addColorStop(1, 'rgba(23,32,43,0.32)');
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, W, H);

    if (!this.obs) return;
    // なぞった風を、今日の風に重ねる（強いほど、なぞった向きへ速く流れる）
    const gu = this.gust?.value() ?? 0;
    let fx = this.flow.x * (1 - gu) + (this.gust?.dir ?? 1) * gu;
    let fy = this.flow.y * (1 - gu);
    const fl = Math.hypot(fx, fy) || 1;
    fx /= fl;
    fy /= fl;
    const speed = this.flow.speed * (1 + gu * 2) + gu * 5;
    const sp = speed * this.dpr;

    // 雲
    for (const c of this.clouds) {
      // 横長の雲：円形のぼかしを横に伸ばして描く（輪郭が切れないように）
      for (const p of c.puffs) {
        ctx.save();
        ctx.translate(c.x + p.dx, c.y + p.dy);
        ctx.scale(1.5, 0.6);
        const rg = ctx.createRadialGradient(0, 0, 0, 0, 0, p.r);
        rg.addColorStop(0, 'rgba(255,255,255,0.16)');
        rg.addColorStop(0.6, 'rgba(255,255,255,0.08)');
        rg.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = rg;
        ctx.fillRect(-p.r, -p.r, p.r * 2, p.r * 2);
        ctx.restore();
      }
      if (!this.reduce) {
        c.x += fx * sp * 0.08;
        if (c.x - c.r * 1.8 > W) c.x = -c.r * 1.8;
        if (c.x + c.r * 1.8 < 0) c.x = W + c.r * 1.8;
      }
    }

    // 雨
    if (this.obs.precipitation > 0) {
      const n = Math.round(clamp(this.obs.precipitation, 0, 8) * 40) + 20;
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = this.dpr;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const x = Math.random() * W;
        const y = Math.random() * H;
        ctx.moveTo(x, y);
        ctx.lineTo(x + fx * 6 * this.dpr, y + 18 * this.dpr);
      }
      ctx.stroke();
    }

    // 風の粒子（短い線。長さ＝風の強さ）
    ctx.strokeStyle = 'rgba(255,255,255,0.42)';
    ctx.lineWidth = 1.2 * this.dpr;
    ctx.beginPath();
    const len = (4 + speed * 6) * this.dpr;
    const live = gu > 0 ? this.parts.concat(this.extra.slice(0, Math.round(this.extra.length * gu))) : this.parts;
    for (const p of live) {
      const wob = Math.sin((p.x + p.y) * 0.004 + p.life * 0.02) * 0.25;
      const dx = fx + wob * fy;
      const dy = fy - wob * fx;
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x + dx * len, p.y + dy * len);
      if (!this.reduce) {
        p.x += dx * sp;
        p.y += dy * sp;
        p.life -= 1;
        if (p.life < 0 || p.x < -20 || p.y < -20 || p.x > W + 20 || p.y > H + 20) Object.assign(p, this.newParticle(p.life >= 0 ? false : true));
      }
    }
    ctx.stroke();

    // チャイムの雨粒：押した点（カーソルの輪が縮んだ所）へ短い線が落ち、そこから輪が広がって消える
    const now = performance.now();
    this.drops = this.drops.filter((d) => now - d.t0 < 1500);
    ctx.lineWidth = 1.2 * this.dpr;
    for (const d of this.drops) {
      const age = (now - d.t0) / 1000;
      if (age < 0.2) {
        const k = age / 0.2;
        ctx.strokeStyle = `rgba(255,255,255,${0.8 * (1 - k * 0.4)})`;
        ctx.beginPath();
        ctx.moveTo(d.x, d.y + (k * 22 - 26) * this.dpr);
        ctx.lineTo(d.x, d.y + (k * 22 - 18) * this.dpr);
        ctx.stroke();
      }
      const ring = Math.max(0, age - 0.17) / 1.3;
      if (ring > 0 && ring < 1) {
        ctx.strokeStyle = `rgba(255,255,255,${0.7 * (1 - ring)})`;
        ctx.beginPath();
        ctx.ellipse(d.x, d.y, (3 + ring * 46) * this.dpr, (2.5 + ring * 14) * this.dpr, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    this.drawCursor();
  }
}
