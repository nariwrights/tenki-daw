// なぞって起こした風の強さ（0〜1）。なぞると強まり、時間とともに今日の実際の風に戻っていく。
// 音（アルペジオ）と空（粒子）の両方がこの値を読む。

/** 強さが 1/e（約37%）まで弱まる時間（秒）。10秒ほどでほぼ元に戻る */
const SETTLE_SEC = 2.8;

export class Gust {
  private v = 0;
  private at = 0;
  /** 風の向き：1 = 右へ、-1 = 左へ */
  dir: 1 | -1 = 1;

  constructor(private clock: () => number = () => performance.now()) {}

  /** なぞった量を足す（画面幅いっぱいなぞると約1） */
  add(amount: number, dir: 1 | -1) {
    this.v = Math.min(1, this.value() + Math.max(0, amount));
    this.at = this.clock();
    this.dir = dir;
  }

  value(): number {
    if (this.v <= 0) return 0;
    const v = this.v * Math.exp(-(this.clock() - this.at) / 1000 / SETTLE_SEC);
    return v < 0.02 ? 0 : v;
  }
}
