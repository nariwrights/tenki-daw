// Tone.js で曲を鳴らす。曲の中身（どの16分音符で何を鳴らすか）は
// 日付を種にした乱数で最初に全部決めておく → 同じ日は同じ曲になる。
import * as Tone from 'tone';
import { MusicParams, degreeToMidi, seededRandom } from './mapping';

type Track = 'pad' | 'bass' | 'melody' | 'rain' | 'kick' | 'hat';
interface NoteEvent {
  track: Track;
  midi: number[];
  dur: string;
  vel: number;
}

// 場面ごとに鳴る楽器と、メロディの密度（8分音符ごとに鳴る確率）
const ARRANGEMENT: { tracks: Track[]; melody: number }[] = [
  { tracks: ['pad', 'melody', 'rain'], melody: 0.22 }, // 夜明け
  { tracks: ['pad', 'bass', 'melody', 'rain'], melody: 0.4 }, // 午前
  { tracks: ['pad', 'bass', 'melody', 'rain', 'kick', 'hat'], melody: 0.55 }, // 正午
  { tracks: ['pad', 'bass', 'melody', 'rain', 'kick'], melody: 0.45 }, // 午後
  { tracks: ['pad', 'bass', 'melody', 'rain'], melody: 0.22 }, // 夕暮れ
];

/** 曲の楽譜を作る。戻り値は 16分音符ごとのイベント一覧 */
export function compose(p: MusicParams): NoteEvent[][] {
  const rnd = seededRandom(p.seed * 7 + 3);
  const steps = p.totalBars * 16;
  const score: NoteEvent[][] = Array.from({ length: steps }, () => []);
  let melodyDeg = 4; // 今のメロディの段（音階の5番目あたりから始める）

  for (let bar = 0; bar < p.totalBars; bar++) {
    const section = Math.min(Math.floor(bar / p.barsPerSection), ARRANGEMENT.length - 1);
    const arr = ARRANGEMENT[section];
    const has = (t: Track) => arr.tracks.includes(t);
    const chord = p.progression[bar % p.progression.length];
    const s0 = bar * 16;

    if (has('pad')) {
      // 声の数：1=根音だけ, 2=根音+5度, 3=三和音, 4=四和音
      const degs = [chord, chord + 4, chord + 2, chord + 6].slice(0, p.padVoices);
      score[s0].push({ track: 'pad', midi: degs.map((d) => degreeToMidi(p, d, 3)), dur: '1m', vel: 0.5 });
    }
    if (has('bass')) {
      score[s0].push({ track: 'bass', midi: [degreeToMidi(p, chord, 2)], dur: '2n', vel: 0.7 });
      score[s0 + 8].push({ track: 'bass', midi: [degreeToMidi(p, chord + (rnd() < 0.5 ? 4 : 0), 2)], dur: '4n', vel: 0.55 });
    }
    if (has('kick')) {
      score[s0].push({ track: 'kick', midi: [36], dur: '8n', vel: 0.7 });
      score[s0 + 8].push({ track: 'kick', midi: [36], dur: '8n', vel: 0.5 });
    }
    if (has('hat')) {
      for (const s of [4, 12]) score[s0 + s].push({ track: 'hat', midi: [0], dur: '16n', vel: 0.3 });
    }
    if (has('melody')) {
      const lift = p.sectionLift[section];
      for (let e = 0; e < 8; e++) {
        if (rnd() >= arr.melody) continue;
        // 拍の頭は和音の音に寄せる、それ以外は隣の段へ歩く
        if (e % 2 === 0 && rnd() < 0.6) {
          const tones = [chord, chord + 2, chord + 4];
          melodyDeg = tones.reduce((a, b) => (Math.abs(b - melodyDeg) < Math.abs(a - melodyDeg) ? b : a));
        } else {
          melodyDeg += [-2, -1, -1, 1, 1, 2][Math.floor(rnd() * 6)];
        }
        melodyDeg = Math.min(Math.max(melodyDeg, 0), 9); // 高さの上限・下限
        score[s0 + e * 2].push({ track: 'melody', midi: [degreeToMidi(p, melodyDeg + lift, 4)], dur: rnd() < 0.3 ? '4n' : '8n', vel: 0.5 + rnd() * 0.3 });
      }
    }
    if (has('rain') && p.rainPerBar > 0) {
      for (let k = 0; k < p.rainPerBar; k++) {
        const s = s0 + Math.floor(rnd() * 16);
        score[s].push({ track: 'rain', midi: [degreeToMidi(p, Math.floor(rnd() * 7), 6)], dur: '32n', vel: 0.2 + rnd() * 0.3 });
      }
    }
  }
  return score;
}

export class Engine {
  private nodes: Tone.ToneAudioNode[] = [];
  private loop?: Tone.Loop;
  private synths?: Record<Track, { trigger: (e: NoteEvent, time: number) => void }>;
  private pad?: Tone.PolySynth;
  params?: MusicParams;
  onSection: (i: number) => void = () => {};

  async build(p: MusicParams) {
    this.dispose();
    this.params = p;
    const score = compose(p);
    const T = Tone.getTransport();
    T.bpm.value = p.tempo;

    const limiter = new Tone.Limiter(-1).toDestination();
    const master = new Tone.Volume(-4).connect(limiter);
    const reverb = new Tone.Reverb({ decay: p.reverbDecay, wet: p.reverbWet }).connect(master);
    await reverb.ready;

    // 風：パッドはフィルターがゆっくり開閉、メロディはビブラート
    const padFilter = new Tone.AutoFilter({ frequency: p.windRate / 4, depth: p.windDepth, baseFrequency: 400, octaves: 3 }).connect(reverb).start();
    const vibrato = new Tone.Vibrato({ frequency: p.windRate, depth: p.windDepth * 0.35 }).connect(reverb);

    const pad = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'fattriangle', count: 3, spread: 18 },
      envelope: { attack: 1.2, decay: 0.5, sustain: 0.7, release: 2.4 },
      volume: -17,
    }).connect(padFilter);
    const bass = new Tone.MonoSynth({
      oscillator: { type: 'triangle' },
      filter: { Q: 1, type: 'lowpass' },
      filterEnvelope: { attack: 0.01, decay: 0.3, sustain: 0.3, baseFrequency: 120, octaves: 2 },
      envelope: { attack: 0.02, decay: 0.3, sustain: 0.6, release: 0.6 },
      volume: -11,
    }).connect(master);
    const melody = new Tone.Synth({
      oscillator: { type: 'triangle' },
      envelope: { attack: 0.02, decay: 0.2, sustain: 0.4, release: 0.9 },
      volume: -13,
    }).connect(vibrato);
    const rain = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'sine' },
      envelope: { attack: 0.001, decay: 0.12, sustain: 0, release: 0.2 },
      volume: -19,
    }).connect(reverb);
    const kick = new Tone.MembraneSynth({ pitchDecay: 0.04, octaves: 4, envelope: { attack: 0.001, decay: 0.35, sustain: 0 }, volume: -12 }).connect(master);
    const hat = new Tone.NoiseSynth({ noise: { type: 'pink' }, envelope: { attack: 0.001, decay: 0.05, sustain: 0 }, volume: -32 }).connect(reverb);

    this.pad = pad;
    this.nodes = [limiter, master, reverb, padFilter, vibrato, pad, bass, melody, rain, kick, hat];
    const freq = (m: number) => Tone.Frequency(m, 'midi').toFrequency();
    this.synths = {
      pad: { trigger: (e, t) => pad.triggerAttackRelease(e.midi.map(freq), e.dur, t, e.vel) },
      bass: { trigger: (e, t) => bass.triggerAttackRelease(freq(e.midi[0]), e.dur, t, e.vel) },
      melody: { trigger: (e, t) => melody.triggerAttackRelease(freq(e.midi[0]), e.dur, t, e.vel) },
      rain: { trigger: (e, t) => rain.triggerAttackRelease(freq(e.midi[0]), e.dur, t, e.vel) },
      kick: { trigger: (e, t) => kick.triggerAttackRelease('C1', e.dur, t, e.vel) },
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
  }
}
