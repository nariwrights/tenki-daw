// Tone.js で曲を鳴らす。楽譜は score.ts の compose() で先に全部作っておく。
import * as Tone from 'tone';
import type { MusicParams } from './mapping';
import { compose, type NoteEvent, type Track } from './score';

/** 全体の持ち上げ量（dB）。scripts/measure-audio.mjs で実測し、平均 -13 dBFS 前後・ピーク 0 dBFS 未満になるよう合わせた */
const MASTER_GAIN_DB = 3;

export class Engine {
  private nodes: Tone.ToneAudioNode[] = [];
  private loop?: Tone.Loop;
  private synths?: Record<Track, { trigger: (e: NoteEvent, time: number) => void }>;
  private pad?: Tone.PolySynth;
  private meter?: Tone.Meter;
  params?: MusicParams;
  onSection: (i: number) => void = () => {};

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
    const comp = new Tone.Compressor({ threshold: -22, ratio: 3, attack: 0.02, release: 0.25 }).connect(makeup);
    const bus = new Tone.Gain(1).connect(comp);

    // 残響は「足す」方式（センド）。湿度が高いほど響きを多く足す。元の音は薄めない
    const reverb = new Tone.Reverb({ decay: p.reverbDecay, wet: 1 }).connect(bus);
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

    const pad = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'fattriangle', count: 3, spread: 18 },
      envelope: { attack: 0.5, decay: 0.5, sustain: 0.75, release: 2.4 },
      volume: -12,
    }).connect(padFilter);
    // ベースは低すぎてスマホでは聞こえないので、のこぎり波の倍音をフィルターで少し残す
    const bass = out(new Tone.MonoSynth({
      oscillator: { type: 'sawtooth' },
      filter: { Q: 1, type: 'lowpass' },
      filterEnvelope: { attack: 0.01, decay: 0.3, sustain: 0.4, baseFrequency: 220, octaves: 2.5 },
      envelope: { attack: 0.02, decay: 0.3, sustain: 0.6, release: 0.6 },
      volume: -13,
    }), false);
    const melody = new Tone.Synth({
      oscillator: { type: 'triangle' },
      envelope: { attack: 0.02, decay: 0.2, sustain: 0.4, release: 0.9 },
      volume: -7,
    }).connect(vibrato);
    const rain = out(new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'sine' },
      envelope: { attack: 0.001, decay: 0.12, sustain: 0, release: 0.2 },
      volume: -12,
    }));
    const kick = out(new Tone.MembraneSynth({ pitchDecay: 0.04, octaves: 5, envelope: { attack: 0.001, decay: 0.35, sustain: 0 }, volume: -10 }), false);
    const hat = out(new Tone.NoiseSynth({ noise: { type: 'pink' }, envelope: { attack: 0.001, decay: 0.05, sustain: 0 }, volume: -24 }));

    this.pad = pad;
    this.meter = meter;
    this.nodes = [meter, clip, limiter, makeup, comp, bus, reverb, send, padFilter, vibrato, pad, bass, melody, rain, kick, hat];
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
    const ticksPer16 = T.PPQ / 4;
    this.loop = new Tone.Loop((time) => {
      const step = Math.round(T.getTicksAtTime(time) / ticksPer16) % total;
      for (const e of score[step]) this.synths![e.track].trigger(e, time);
      if (step % (p.barsPerSection * 16) === 0) {
        const section = step / (p.barsPerSection * 16);
        Tone.getDraw().schedule(() => this.onSection(section), time);
      }
    }, '16n');
    T.loop = true;
    T.loopStart = 0;
    T.loopEnd = `${p.totalBars}m`;
  }

  start() {
    const T = Tone.getTransport();
    T.position = 0;
    this.loop?.start(0);
    T.start('+0.05');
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

  /** ループ内の進み具合 0〜1 */
  progress(): number {
    const T = Tone.getTransport();
    if (T.state !== 'started' || !this.params) return 0;
    const loopSec = Tone.Time(`${this.params.totalBars}m`).toSeconds();
    return (T.seconds % loopSec) / loopSec;
  }

  dispose() {
    this.stop();
    this.loop?.dispose();
    this.nodes.forEach((n) => n.dispose());
    this.nodes = [];
    this.meter = undefined;
  }
}
