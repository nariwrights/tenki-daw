// Tone.js で曲を鳴らす。楽譜は score.ts の compose() で先に全部作っておく。
import * as Tone from 'tone';
import { degreeToMidi, type MusicParams } from './mapping';
import { arpDegree, chimeDegree, chordAtStep, compose, type NoteEvent, type Track } from './score';
import type { Gust } from './gust';

/** 全体の持ち上げ量（dB）。scripts/measure-audio.mjs で実測し、平均 -13 dBFS 前後・ピーク 0 dBFS 未満になるよう合わせた */
const MASTER_GAIN_DB = 3;

/** チャイムとアルペジオの音量（dB）。scripts/measure-touch.mjs で本編と比べて合わせる */
const CHIME_DB = -3;
const ARP_DB = -16;

const mod = (a: number, n: number) => ((a % n) + n) % n;

/** タップで鳴らしたチャイムの記録（点検用）：鳴った時刻の拍のずれと、音の高さ */
export interface ChimeLog { time: number; tickOffset: number; midi: number; chord: number; quantized: boolean }

export class Engine {
  private nodes: Tone.ToneAudioNode[] = [];
  private loop?: Tone.Loop;
  private synths?: Record<Track, { trigger: (e: NoteEvent, time: number) => void }>;
  private pad?: Tone.PolySynth;
  private meter?: Tone.Meter;
  private chimeSynth?: Tone.PolySynth<Tone.FMSynth>;
  private total = 1;
  /** 楽譜の読み位置のずらし量（16分音符いくつ分）。時間軸をなぞると変わる */
  private offset = 0;
  private pendingJump: number | null = null;
  private announce = false;
  private arpIndex = 0;
  params?: MusicParams;
  onSection: (i: number) => void = () => {};
  /** なぞった風。強いほどアルペジオが増える */
  gust?: Gust;
  readonly chimes: ChimeLog[] = [];
  /** 楽器ごとの大きさの測定器（メロディ・チャイム・アルペジオの釣り合いの点検用） */
  private voiceMeters: Record<'melody' | 'chime' | 'arp', Tone.Meter> | null = null;
  arpCount = 0;

  constructor(gust?: Gust) {
    this.gust = gust;
  }

  async build(p: MusicParams) {
    this.dispose();
    this.params = p;
    const score = compose(p);
    const T = Tone.getTransport();
    T.bpm.value = p.tempo;

    // 出口の流れ：各楽器 → bus → コンプレッサー（大小の差をならす）→ 持ち上げ → リミッター（割れ防止）→ スピーカー
    // 出口の手前に測定器（Meter）を付け、実際に出ている音の大きさを画面と点検に使う
    const meter = new Tone.Meter({ smoothing: 0.7, normalRange: true });
    // 最後の砦：リミッターをすり抜けた瞬間的なはみ出しを、なめらかに丸めて 0 dBFS を超えないようにする
    const clip = new Tone.WaveShaper((x) => Math.tanh(x * 1.1) / Math.tanh(1.1), 2048).toDestination();
    clip.connect(meter);
    const limiter = new Tone.Limiter(-3).connect(clip);
    const makeup = new Tone.Gain(Tone.dbToGain(MASTER_GAIN_DB)).connect(limiter);
    const comp = new Tone.Compressor({ threshold: -22, ratio: 3, attack: 0.03, release: 0.3 }).connect(makeup);
    // 音像の方針：丸く温かく、高音の角を落とす。全体の出口の手前で、高い倍音をなだらかに丸める
    const warmth = new Tone.Filter({ type: 'lowpass', frequency: 4200, rolloff: -12, Q: 0.5 }).connect(comp);
    const bus = new Tone.Gain(1).connect(warmth);

    // 残響は「足す」方式（センド）。湿度が高いほど響きを多く足す。元の音は薄めない
    // 残響の高音はさらに削る（シャリシャリした響きにしない）
    const reverbTone = new Tone.Filter({ type: 'lowpass', frequency: 2600, rolloff: -12, Q: 0.5 }).connect(bus);
    const reverb = new Tone.Reverb({ decay: p.reverbDecay, wet: 1, preDelay: 0.03 }).connect(reverbTone);
    await reverb.ready;
    const send = new Tone.Gain(p.reverbWet * 1.4).connect(reverb);
    const out = <N extends Tone.ToneAudioNode>(n: N, reverbToo = true): N => {
      n.connect(bus);
      if (reverbToo) n.connect(send);
      return n;
    };

    // 風：パッドはフィルターがゆっくり開閉、メロディはビブラート
    // フィルターの下限は 700Hz。小さなスピーカーでも和音が聞こえる高さに保つ
    const padFilter = out(new Tone.AutoFilter({ frequency: p.windRate / 4, depth: p.windDepth, baseFrequency: 700, octaves: 2.5 }).start());
    const vibrato = out(new Tone.Vibrato({ frequency: p.windRate, depth: p.windDepth * 0.35 }));

    // パッド：ふくらむように立ち上がる柔らかい和音（声の広がりは控えめに）
    const pad = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'fattriangle', count: 3, spread: 12 },
      envelope: { attack: 0.8, decay: 0.6, sustain: 0.8, release: 3 },
      volume: -11,
    }).connect(padFilter);
    // ベース：スマホでも聞こえるよう倍音は残すが、角の立たない四角波＋低めのフィルターで丸く
    const bass = out(new Tone.MonoSynth({
      oscillator: { type: 'square' },
      filter: { Q: 0.6, type: 'lowpass', rolloff: -24 },
      filterEnvelope: { attack: 0.04, decay: 0.4, sustain: 0.5, baseFrequency: 180, octaves: 1.8 },
      envelope: { attack: 0.04, decay: 0.4, sustain: 0.6, release: 0.8 },
      volume: -14,
    }), false);
    // メロディ：丸い電子ピアノのような音（FM）。音と音のあいだを少しすべらせ、急がない歌い方に
    const melody = new Tone.FMSynth({
      harmonicity: 1,
      modulationIndex: 1.6,
      oscillator: { type: 'sine' },
      modulation: { type: 'sine' },
      envelope: { attack: 0.035, decay: 0.7, sustain: 0.35, release: 1.4 },
      modulationEnvelope: { attack: 0.02, decay: 0.5, sustain: 0.15, release: 0.8 },
      portamento: 0.05,
      volume: -2,
    }).connect(vibrato);
    // 雨粒：澄んだ正弦波。立ち上がりのプチッという角だけ落とす
    const rain = out(new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'sine' },
      envelope: { attack: 0.006, decay: 0.18, sustain: 0, release: 0.3 },
      volume: -12,
    }));
    const kick = out(new Tone.MembraneSynth({ pitchDecay: 0.06, octaves: 4, envelope: { attack: 0.002, decay: 0.4, sustain: 0 }, volume: -10 }), false);
    // ハイハット：シャリシャリさせない。高音を落とした柔らかいノイズを小さく
    const hatTone = out(new Tone.Filter({ type: 'lowpass', frequency: 3200, rolloff: -12 }));
    const hat = new Tone.NoiseSynth({ noise: { type: 'pink' }, envelope: { attack: 0.003, decay: 0.07, sustain: 0 }, volume: -22 }).connect(hatTone);

    // 空をタップしたときのチャイム：鐘のような音。8分音符の間隔で2〜3回こだまする（こだまも拍に乗る）
    const echo = out(new Tone.FeedbackDelay({ delayTime: '8n', feedback: 0.28, wet: 0.3 }));
    // 金属的な響きを抑えた、丸い鐘（倍音比を2に、変調を浅く短く）
    const chimeSynth = new Tone.PolySynth(Tone.FMSynth, {
      harmonicity: 2,
      modulationIndex: 2.5,
      oscillator: { type: 'sine' },
      modulation: { type: 'sine' },
      envelope: { attack: 0.008, decay: 1.6, sustain: 0, release: 1.4 },
      modulationEnvelope: { attack: 0.005, decay: 0.25, sustain: 0, release: 0.4 },
      volume: CHIME_DB,
    }).connect(echo);
    chimeSynth.maxPolyphony = 12;
    // なぞった風のアルペジオ：やわらかくはじく音
    const arpSynth = out(new Tone.Synth({
      oscillator: { type: 'sine' },
      envelope: { attack: 0.012, decay: 0.24, sustain: 0, release: 0.3 },
      volume: ARP_DB,
    }));

    const vm = () => new Tone.Meter({ smoothing: 0.6 });
    this.voiceMeters = { melody: vm(), chime: vm(), arp: vm() };
    melody.connect(this.voiceMeters.melody);
    chimeSynth.connect(this.voiceMeters.chime);
    arpSynth.connect(this.voiceMeters.arp);

    this.pad = pad;
    this.meter = meter;
    this.chimeSynth = chimeSynth;
    this.nodes = [meter, clip, limiter, makeup, comp, warmth, bus, reverbTone, reverb, send, hatTone, padFilter, vibrato, pad, bass, melody, rain, kick, hat, echo, chimeSynth, arpSynth, ...Object.values(this.voiceMeters)];
    const freq = (m: number) => Tone.Frequency(m, 'midi').toFrequency();
    this.synths = {
      pad: { trigger: (e, t) => pad.triggerAttackRelease(e.midi.map(freq), e.dur, t, e.vel) },
      bass: { trigger: (e, t) => bass.triggerAttackRelease(freq(e.midi[0]), e.dur, t, e.vel) },
      melody: { trigger: (e, t) => melody.triggerAttackRelease(freq(e.midi[0]), e.dur, t, e.vel) },
      rain: { trigger: (e, t) => rain.triggerAttackRelease(freq(e.midi[0]), e.dur, t, e.vel) },
      kick: { trigger: (e, t) => kick.triggerAttackRelease('A1', e.dur, t, e.vel) },
      hat: { trigger: (e, t) => hat.triggerAttackRelease(e.dur, t, e.vel) },
    };

    const total = score.length;
    this.total = total;
    const ticksPer16 = T.PPQ / 4;
    const sectionLen = p.barsPerSection * 16;
    this.loop = new Tone.Loop((time) => {
      const tStep = Math.round(T.getTicksAtTime(time) / ticksPer16);
      // 時間軸で選ばれた場所へ、次の拍の頭で移る（リズムを途切れさせない）
      let announce = this.announce;
      if (this.pendingJump !== null && tStep % 4 === 0) {
        this.offset = mod(this.pendingJump - tStep, total);
        this.pendingJump = null;
        announce = true;
      }
      this.announce = false;
      const step = mod(tStep + this.offset, total);
      for (const e of score[step]) this.synths![e.track].trigger(e, time);
      if (announce || step % sectionLen === 0) {
        const section = Math.floor(step / sectionLen);
        Tone.getDraw().schedule(() => this.onSection(section), time);
      }
      // なぞった風：強いほど16分音符ごとにアルペジオが鳴りやすく、少し大きくなる
      const g = this.gust?.value() ?? 0;
      if (g > 0.04 && Math.random() < 0.25 + g * 0.75) {
        const deg = arpDegree(chordAtStep(p, step), this.arpIndex++, this.gust!.dir);
        arpSynth.triggerAttackRelease(freq(degreeToMidi(p, deg, 5)), '16n', time, 0.35 + g * 0.5);
        this.arpCount++;
      }
    }, '16n');
    T.loop = true;
    T.loopStart = 0;
    T.loopEnd = `${p.totalBars}m`;
  }

  /** 再生する。fromStep を渡すとその位置（16分音符の番号）から始める */
  start(fromStep = 0) {
    const T = Tone.getTransport();
    T.position = 0;
    this.offset = mod(fromStep, this.total);
    this.pendingJump = null;
    this.announce = true;
    this.loop?.start(0);
    T.start('+0.05');
  }

  get playing(): boolean {
    return Tone.getTransport().state === 'started';
  }

  /** 時間軸の位置 f（0=日の出, 1=日の入）へ移る。次の拍の頭で切り替わる */
  jumpTo(f: number) {
    this.pendingJump = this.stepAt(f);
  }

  /** 時間軸の位置 f → その小節の頭（16分音符の番号） */
  stepAt(f: number): number {
    const p = this.params;
    if (!p) return 0;
    const bar = Math.min(p.totalBars - 1, Math.max(0, Math.floor(f * p.totalBars)));
    return bar * 16;
  }

  /** f の位置が何番目の場面か（0〜4） */
  sectionAt(f: number): number {
    const p = this.params;
    return p ? Math.floor(this.stepAt(f) / (p.barsPerSection * 16)) : 0;
  }

  /**
   * 空のタップ → チャイム。height は 0（下）〜1（上）。
   * 再生中は次の16分音符の頭まで待って鳴らし（クオンタイズ）、その瞬間の和音の音だけを使う。
   * 戻り値の time に鳴る（画面の波紋もこの時刻に合わせる）。
   */
  chime(height: number): ChimeLog | null {
    const p = this.params;
    if (!p || !this.chimeSynth) return null;
    const T = Tone.getTransport();
    const ticksPer16 = T.PPQ / 4;
    const quantized = this.playing;
    const time = quantized ? T.nextSubdivision('16n') : Tone.now();
    const tStep = quantized ? Math.round(T.getTicksAtTime(time) / ticksPer16) : 0;
    const step = mod(tStep + (this.pendingJump ?? this.offset), this.total);
    const chord = chordAtStep(p, step);
    const midi = degreeToMidi(p, chimeDegree(chord, height), 4);
    const vel = 0.55 + Math.min(1, Math.max(0, height)) * 0.25;
    this.chimeSynth.triggerAttackRelease(Tone.Frequency(midi, 'midi').toFrequency(), '8n', time, vel);
    const tickOffset = quantized ? mod(T.getTicksAtTime(time), ticksPer16) : 0;
    const log = { time, tickOffset: Math.round(Math.min(tickOffset, ticksPer16 - tickOffset) * 1000) / 1000, midi, chord, quantized };
    this.chimes.push(log);
    if (this.chimes.length > 200) this.chimes.shift();
    return log;
  }

  stop() {
    const T = Tone.getTransport();
    T.stop();
    this.loop?.stop();
    this.pad?.releaseAll();
  }

  /** いまスピーカーへ出ている音の大きさ（0〜1 の振幅）。無音なら 0 */
  level(): number {
    const v = this.meter?.getValue();
    return typeof v === 'number' && Number.isFinite(v) ? v : 0;
  }

  /** 拍の中のいまの位置（0=拍の頭〜1）。止まっていれば null */
  beatPhase(): number | null {
    const T = Tone.getTransport();
    if (T.state !== 'started') return null;
    return (T.ticks % T.PPQ) / T.PPQ;
  }

  /** 楽器ごとのいまの大きさ（dB） */
  voiceLevels(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [k, m] of Object.entries(this.voiceMeters ?? {})) out[k] = m.getValue() as number;
    return out;
  }

  /** 曲の中の進み具合 0〜1（＝日の出〜日の入のどこを鳴らしているか） */
  progress(): number {
    const T = Tone.getTransport();
    if (T.state !== 'started' || !this.params) return 0;
    const tStep = T.ticks / (T.PPQ / 4);
    return mod(tStep + this.offset, this.total) / this.total;
  }

  dispose() {
    this.stop();
    this.loop?.dispose();
    this.nodes.forEach((n) => n.dispose());
    this.nodes = [];
    this.meter = undefined;
  }
}
