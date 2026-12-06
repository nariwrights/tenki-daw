// Tone.js で曲を鳴らす。楽譜は score.ts の compose() で先に全部作っておく。
import * as Tone from 'tone';
import { degreeToMidi, type MusicParams } from './mapping';
import { arpDegree, chimeDegree, chordAtStep, compose, type NoteEvent, type Track } from './score';
import type { Gust } from './gust';
import { STYLES, STYLE_ORDER, bassHit, motifNote, stepHash, styledTempo, type Style, type StyleId } from './styles';
import { arrange } from './arrange';

/**
 * 全体の持ち上げ量とリミッターの上限（dB）。scripts/measure-audio.mjs で実測して合わせる。
 * 丸め処理を歪みの出ない形に変えた際（以前は小さな音も約2.5dB持ち上げていた）、平均の大きさを保つよう調整
 */
const MASTER_GAIN_DB = 4.7; // 嵐の天気でも瞬間最大に余裕を残すため、リミッターの手前で1dB下げた
const LIMIT_DB = -1.5;

/** チャイムとアルペジオの音量（dB）。scripts/measure-touch.mjs で本編と比べて合わせる */
// 触った音は主旋律と同じか少し上に聞こえるように（主旋律を柔らかくした分、存在感を戻した）
const CHIME_DB = 0;
const ARP_DB = -12;

const mod = (a: number, n: number) => ((a % n) + n) % n;

/** 帯域の区切り（Hz）：低音／中音／中高音／高音（シャリシャリ帯）／超高音 */
export const BANDS = [0, 250, 2000, 5000, 10000, 24001];

/** ミキサーのトラック。layers は音の層（out() に付けた名前）。ドラムはキック・ハイハット・スネアをまとめる */
export const MIX_TRACKS = [
  { id: 'drums', name: 'ドラム', layers: ['kick', 'hat', 'snare'] },
  { id: 'bass', name: 'ベース', layers: ['bass'] },
  { id: 'pad', name: '和音', layers: ['pad'] },
  { id: 'melody', name: '主旋律', layers: ['melody'] },
  { id: 'rain', name: '雨粒', layers: ['rain'] },
] as const;
export type MixId = (typeof MIX_TRACKS)[number]['id'];

/** タップで鳴らしたチャイムの記録（点検用）：鳴った時刻の拍のずれと、音の高さ */
export interface ChimeLog { time: number; tickOffset: number; midi: number; chord: number; quantized: boolean }

export class Engine {
  private nodes: Tone.ToneAudioNode[] = [];
  private loop?: Tone.Loop;
  private synths?: Record<Exclude<Track, 'snare'>, { trigger: (e: NoteEvent, time: number) => void }>;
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
  /** いまのスタイル（味付け層）。再生中に切り替えると、次の小節の頭から変わる */
  style: Style = STYLES.standard;
  private pendingStyle: Style | null = null;
  /** スタイルが実際に切り替わった瞬間に呼ばれる（画面の一文・表示の更新用） */
  onStyle: (s: Style) => void = () => {};
  private applyStyleAt?: (s: Style, time: number) => void;

  constructor(gust?: Gust) {
    this.gust = gust;
  }

  async build(p: MusicParams) {
    this.dispose();
    this.params = p;
    const score = compose(p);
    // スタイルごとに編曲した譜面を先に作っておく（ヒップホップ・ローファイ。ほかは元の楽譜のまま）
    const arranged = Object.fromEntries(STYLE_ORDER.map((id) => [id, arrange(score, p, id)])) as Record<StyleId, NoteEvent[][]>;
    const T = Tone.getTransport();
    T.bpm.value = p.tempo;

    // 出口の流れ：各楽器 → bus → コンプレッサー（大小の差をならす）→ 持ち上げ → リミッター（割れ防止）→ スピーカー
    // 出口の手前に測定器（Meter）を付け、実際に出ている音の大きさを画面と点検に使う
    const meter = new Tone.Meter({ smoothing: 0.7, normalRange: true });
    // 最後の砦：リミッターをすり抜けた瞬間的なはみ出しだけを丸めて、0 dBFS を超えないようにする。
    // 振幅 0.8 までは一切手を加えない（以前の tanh は小さな音まで歪ませ、イヤホンで聞こえる高い倍音を作っていた）。
    // 上限は約 -0.4 dBFS。4倍の細かさで処理して、折り返し雑音も出さない
    const KNEE = 0.8;
    const clip = new Tone.WaveShaper((x) => {
      const a = Math.abs(x);
      return a <= KNEE ? x : Math.sign(x) * (KNEE + (1 - KNEE) * Math.tanh((a - KNEE) / (1 - KNEE)));
    }, 4096).toDestination();
    clip.oversample = '4x';
    clip.connect(meter);
    const limiter = new Tone.Limiter(LIMIT_DB).connect(clip);
    const makeup = new Tone.Gain(Tone.dbToGain(MASTER_GAIN_DB)).connect(limiter);
    const comp = new Tone.Compressor({ threshold: -22, ratio: 3, attack: 0.03, release: 0.3 }).connect(makeup);
    // 音像の方針：丸く温かく、高音の角を落とす。全体の出口の手前で、高い倍音をなだらかに丸める
    const warmth = new Tone.Filter({ type: 'lowpass', frequency: 4200, rolloff: -12, Q: 0.5 }).connect(comp);
    const bus = new Tone.Gain(1).connect(warmth);

    // 残響は「足す」方式（センド）。湿度が高いほど響きを多く足す。元の音は薄めない
    // 残響の高音はさらに削る（シャリシャリした響きにしない）
    // 雑音から作る残響は 2〜5kHz がザラつきやすいので、1.8kHz から上を落とす
    // 層ごとの音量つまみ（元の音／残響へ送る分）。ソロ確認（?solo=melody など）で使う
    this.dry = {};
    this.wet = {};
    // スタイルの味付け：曲の層だけが通る道。こもらせフィルター → テープの揺れ → bus。
    // 触った音（チャイム・アルペジオ）はここを通さず bus へ直接送り、どのスタイルでも埋もれないようにする
    const wobble = new Tone.Vibrato({ frequency: 0.55, depth: 0.12, wet: 0 }).connect(bus);
    const colour = new Tone.Filter({ type: 'lowpass', frequency: 18000, rolloff: -12, Q: 0.5 }).connect(wobble);
    // 軽い歪み（ローファイ・ヒップホップ）：輪郭を少し崩す。生まれた高い倍音はすぐ後ろの colour で落とす
    const drive = new Tone.Distortion({ distortion: 0.4, oversample: '2x', wet: 0 }).connect(colour);
    // ダッキング（ローファイ）：キックのたびに曲全体を少し沈めて戻す。音がゆっくりうねる
    const duck = new Tone.Gain(1).connect(drive);
    const songBus = new Tone.Gain(1).connect(duck);
    // レコードの針の音（ローファイ）：サーッという床のノイズ＋プツプツ。どちらも 1.5kHz から上を急に落とし、
    // さらに colour（ローファイでは 1.7kHz・急な傾き）を通るので、イヤホンで刺さる帯域にはほとんど残らない
    const vinylGain = new Tone.Gain(0).connect(songBus);
    const vinylTone = new Tone.Filter({ type: 'lowpass', frequency: 1500, rolloff: -24, Q: 0.4 }).connect(vinylGain);
    const vinylBed = new Tone.Noise({ type: 'pink', volume: -40 }).connect(vinylTone);
    vinylBed.sync().start(0);
    const crackle = new Tone.NoiseSynth({ noise: { type: 'white' }, envelope: { attack: 0.0005, decay: 0.012, sustain: 0 }, volume: -20 }).connect(vinylTone);
    const reverbReturn = new Tone.Gain(1).connect(songBus);
    this.dry.reverb = reverbReturn;
    const reverbTone = new Tone.Filter({ type: 'lowpass', frequency: 1800, rolloff: -12, Q: 0.5 }).connect(reverbReturn);
    const reverb = new Tone.Reverb({ decay: p.reverbDecay, wet: 1, preDelay: 0.03 }).connect(reverbTone);
    await reverb.ready;
    const send = new Tone.Gain(p.reverbWet * 1.4).connect(reverb);
    const layerNodes: Tone.ToneAudioNode[] = [reverbReturn];
    const out = <N extends Tone.ToneAudioNode>(n: N, name: string, reverbToo = true, to: Tone.ToneAudioNode = songBus): N => {
      const d = new Tone.Gain(1).connect(to);
      n.connect(d);
      this.dry[name] = d;
      layerNodes.push(d);
      if (reverbToo) {
        const w = new Tone.Gain(1).connect(send);
        n.connect(w);
        this.wet[name] = w;
        layerNodes.push(w);
      }
      return n;
    };

    // 風：パッドはフィルターがゆっくり開閉、メロディはビブラート
    // フィルターの下限は 700Hz。小さなスピーカーでも和音が聞こえる高さに保つ
    const padFilter = out(new Tone.AutoFilter({ frequency: p.windRate / 4, depth: p.windDepth, baseFrequency: 700, octaves: 2.5 }).start(), 'pad');
    const vibrato = out(new Tone.Vibrato({ frequency: p.windRate, depth: p.windDepth * 0.35 }), 'melody');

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
    }), 'bass', false);
    // メロディ：丸い電子ピアノのような音（浅いFM）。音と音のあいだを少しすべらせ、急がない歌い方に。
    // 以前は変調が深く（1.3）立ち上がりも速かったため、1音ごとに 2〜8kHz が一瞬強く出て、
    // イヤホンでチリチリ（シャリシャリ）と聞こえていた（scripts/measure-melody.mjs で確認）
    // スタイルのこだま（テクノ）：付点8分で拍に乗る。ふだんは0
    const styleEcho = new Tone.FeedbackDelay({ delayTime: '8n.', feedback: 0.3, wet: 0 }).connect(vibrato);
    const melodyTone = new Tone.Filter({ type: 'lowpass', frequency: 2400, rolloff: -12, Q: 0.5 }).connect(styleEcho);
    const melody = new Tone.FMSynth({
      harmonicity: 1,
      modulationIndex: 0.5,
      oscillator: { type: 'sine' },
      modulation: { type: 'sine' },
      envelope: { attack: 0.06, decay: 0.8, sustain: 0.35, release: 1.4 },
      modulationEnvelope: { attack: 0.04, decay: 0.3, sustain: 0, release: 0.5 },
      portamento: 0.05,
      volume: -2,
    }).connect(melodyTone);
    // 雨粒：澄んだ正弦波。立ち上がりのプチッという角だけ落とす
    const rain = out(new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'sine' },
      envelope: { attack: 0.006, decay: 0.18, sustain: 0, release: 0.3 },
      volume: -12,
    }), 'rain');
    const kick = out(new Tone.MembraneSynth({ pitchDecay: 0.06, octaves: 4, envelope: { attack: 0.002, decay: 0.4, sustain: 0 }, volume: -10 }), 'kick', false);
    // ハイハット：シャリシャリさせない。高音を落とした柔らかいノイズを小さく
    const hatTone = out(new Tone.Filter({ type: 'lowpass', frequency: 3200, rolloff: -12 }), 'hat');
    const hat = new Tone.NoiseSynth({ noise: { type: 'pink' }, envelope: { attack: 0.003, decay: 0.07, sustain: 0 }, volume: -22 }).connect(hatTone);
    // スネア（スタイル用）：短い胴鳴り＋高音を丸めた雑音。シャリシャリさせないよう 2.4kHz から上を落とす
    const snareTone = out(new Tone.Filter({ type: 'lowpass', frequency: 2400, rolloff: -12, Q: 0.5 }), 'snare');
    const snareNoise = new Tone.NoiseSynth({ noise: { type: 'pink' }, envelope: { attack: 0.002, decay: 0.16, sustain: 0 }, volume: -15 }).connect(snareTone);
    const snareBody = new Tone.MembraneSynth({ pitchDecay: 0.02, octaves: 2, envelope: { attack: 0.002, decay: 0.12, sustain: 0 }, volume: -16 }).connect(snareTone);

    // 空をタップしたときのチャイム：鐘のような音。8分音符の間隔で2〜3回こだまする（こだまも拍に乗る）
    // 触った音はスタイルの味付けを通さない（bus へ直接）
    const echo = out(new Tone.FeedbackDelay({ delayTime: '8n', feedback: 0.28, wet: 0.3 }), 'chime', true, bus);
    // 金属的な響きを抑えた、丸い鐘（倍音比を2に、変調を浅く短く）
    const chimeSynth = new Tone.PolySynth(Tone.FMSynth, {
      harmonicity: 2,
      modulationIndex: 2.5,
      oscillator: { type: 'sine' },
      modulation: { type: 'sine' },
      // 立ち上がりは 4ms：音色は丸いまま、輪郭だけはっきりさせる
      envelope: { attack: 0.004, decay: 1.6, sustain: 0, release: 1.4 },
      modulationEnvelope: { attack: 0.005, decay: 0.25, sustain: 0, release: 0.4 },
      volume: CHIME_DB,
    }).connect(echo);
    chimeSynth.maxPolyphony = 12;
    // なぞった風のアルペジオ：やわらかくはじく音
    const arpSynth = out(new Tone.Synth({
      oscillator: { type: 'sine' },
      envelope: { attack: 0.008, decay: 0.26, sustain: 0, release: 0.3 },
      volume: ARP_DB,
    }), 'arp', true, bus);

    const vm = () => new Tone.Meter({ smoothing: 0.6 });
    this.voiceMeters = { melody: vm(), chime: vm(), arp: vm() };
    melody.connect(this.voiceMeters.melody);
    chimeSynth.connect(this.voiceMeters.chime);
    arpSynth.connect(this.voiceMeters.arp);

    this.pad = pad;
    this.meter = meter;
    this.chimeSynth = chimeSynth;
    this.nodes = [meter, clip, limiter, makeup, comp, warmth, bus, wobble, colour, drive, duck, vinylGain, vinylTone, vinylBed, crackle, songBus, styleEcho, snareTone, snareNoise, snareBody, reverbTone, reverb, send, hatTone, melodyTone, padFilter, vibrato, pad, bass, melody, rain, kick, hat, echo, chimeSynth, arpSynth, ...Object.values(this.voiceMeters), ...layerNodes];
    // 鳴らした音の高さの範囲（点検用）
    this.noteRange = {};
    for (const step of score)
      for (const e of step) {
        const r = (this.noteRange[e.track] ??= [Infinity, -Infinity]);
        for (const m of e.midi) {
          r[0] = Math.min(r[0], m);
          r[1] = Math.max(r[1], m);
        }
      }
    // ミキサー：トラックごとの大きさの測定器。消音のつまみ（dry）の後ろで測るので、消すと針も落ちる
    this.trackMeters = {};
    for (const t of MIX_TRACKS) {
      const m = new Tone.Meter({ smoothing: 0.75 });
      for (const l of t.layers) this.dry[l]?.connect(m);
      this.trackMeters[t.id] = m;
      this.nodes.push(m);
    }
    this.applyMix();
    if (this.soloName) this.solo(this.soloName);

    // 開発中だけ：層ごと・出口の段ごとに帯域の測定器を付ける（scripts/measure-bands.mjs が読む）
    if (import.meta.env.DEV) {
      const probe = (n: Tone.ToneAudioNode) => {
        const a = new Tone.Analyser({ type: 'fft', size: 2048, smoothing: 0 });
        n.connect(a);
        this.nodes.push(a);
        return a;
      };
      this.probes = {
        pad: probe(padFilter), bass: probe(bass), melody: probe(vibrato), rain: probe(rain), kick: probe(kick), hat: probe(hatTone),
        chime: probe(echo), arp: probe(arpSynth), reverb: probe(reverbTone),
        'mix(丸め前)': probe(warmth), 'limiter後': probe(limiter), '出口': probe(clip),
      };
    }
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

    // スタイルを掛ける：テンポ・音色・エフェクト。time（再生中は次の小節の頭）に効かせる
    this.applyStyleAt = (s, time) => {
      this.style = s;
      T.bpm.setValueAtTime(styledTempo(p, s), time);
      colour.frequency.setValueAtTime(s.colourHz, time);
      colour.rolloff = s.colourRolloff;
      wobble.wet.setValueAtTime(s.wobble, time);
      wobble.frequency.setValueAtTime(s.wobbleHz, time);
      wobble.depth.setValueAtTime(s.wobbleDepth, time);
      drive.wet.setValueAtTime(s.drive, time);
      vinylGain.gain.setValueAtTime(s.vinyl, time);
      snareNoise.volume.setValueAtTime(s.snare.noiseDb, time);
      snareBody.volume.setValueAtTime(s.snare.bodyDb, time);
      snareNoise.envelope.decay = s.snare.decay;
      hat.volume.setValueAtTime(s.hatDb, time);
      hatTone.frequency.setValueAtTime(s.hatHz, time);
      if (!s.detune) melody.detune.setValueAtTime(0, time);
      styleEcho.wet.setValueAtTime(s.echo, time);
      melody.volume.setValueAtTime(s.melodyDb, time);
      melody.set(s.melodySynth as never);
      padFilter.baseFrequency = s.padFilterHz;
      pad.set(s.pad as never);
      bass.set(s.bassSynth as never);
      kick.set(s.kick as never);
      Tone.getDraw().schedule(() => this.onStyle(s), time);
    };
    this.applyStyleAt(this.style, Tone.now());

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
      const sib = step % 16;
      // スタイルの切り替えは、次の小節の頭から
      if (this.pendingStyle && sib === 0) {
        this.applyStyleAt!(this.pendingStyle, time);
        this.pendingStyle = null;
      }
      const st = this.style;
      const section = Math.floor(step / sectionLen);
      const chord = chordAtStep(p, step);
      // 跳ね：裏の8分を少し遅らせる（編曲するスタイルは、音ごとのずらし量で全パートに付ける）
      const sixteenth = 15 / T.bpm.getValueAtTime(time);
      const t = !st.arranged && sib % 4 === 2 && st.swing > 0 ? time + st.swing * sixteenth : time;
      const bar = Math.floor(step / 16);
      const hits = (n: number, at: number, vel: number) => {
        // 連打（ロール）：16分音符の中を等分して、だんだん弱く。1打ごとの長さも短くする
        for (let k = 0; k < n; k++) hat.triggerAttackRelease(n > 1 ? 0.03 : '16n', at + (k * sixteenth) / n, vel * (1 - k * 0.12));
      };
      const snareHit = (at: number, vel: number) => {
        snareNoise.triggerAttackRelease('16n', at, vel);
        snareBody.triggerAttackRelease('G2', '16n', at, vel);
      };

      if (st.arranged) {
        // 編曲した譜面で鳴らす（ヒップホップ・ローファイ）
        for (const e of arranged[st.id][step]) {
          const at = time + (e.shift ?? 0) * sixteenth;
          const dur = e.len ? e.len * sixteenth : e.dur;
          switch (e.track) {
            case 'kick':
              kick.triggerAttackRelease('A1', '8n', at, e.vel);
              // ダッキング：キックの直後に沈め、拍の長さほどかけて戻す
              if (st.duck > 0) {
                duck.gain.cancelScheduledValues(at);
                duck.gain.setValueAtTime(1, at);
                duck.gain.linearRampToValueAtTime(1 - st.duck, at + 0.04);
                duck.gain.linearRampToValueAtTime(1, at + sixteenth * 3.5);
              }
              break;
            case 'snare':
              snareHit(at, e.vel);
              break;
            case 'hat':
              hits(e.roll ?? 1, at, e.vel);
              break;
            case 'melody':
              if (st.detune) melody.detune.setValueAtTime((stepHash(step + 7) * 2 - 1) * st.detune, at);
              melody.triggerAttackRelease(freq(e.midi[0]), dur, at, e.vel);
              break;
            case 'bass':
              bass.triggerAttackRelease(freq(e.midi[0]), dur, at, e.vel);
              break;
            case 'pad':
              pad.triggerAttackRelease(e.midi.map(freq), dur, at, e.vel);
              break;
            default:
              this.synths![e.track].trigger(e, at);
          }
        }
      } else for (const e of score[step]) {
        // 土台の楽譜（天気から作った曲）に、スタイルの味付けを重ねて鳴らす（スタンダード・テクノ）
        if (e.track === 'kick' || e.track === 'hat') {
          if (st.drums === 'score') this.synths![e.track].trigger(e, t);
        } else if (e.track === 'bass') {
          if (st.bass === 'score') this.synths!.bass.trigger(e, t);
        } else if (e.track === 'melody') {
          if (st.melody === 'score' && stepHash(step) < st.melodyKeep) {
            // ローファイ：音ごとに少しだけ音程がよれる（伸びたテープ）
            if (st.detune) melody.detune.setValueAtTime((stepHash(step + 7) * 2 - 1) * st.detune, t);
            this.synths!.melody.trigger(e, t);
          }
        } else if (e.track === 'pad' && st.padExt.length) {
          // 和音の色づけ（ローファイ：7度と9度）。楽譜の和音はそのままに、上に重ねる
          this.synths!.pad.trigger({ ...e, midi: [...e.midi, ...st.padExt.map((x) => degreeToMidi(p, chord + x, 4))] }, t);
        } else if (e.track !== 'snare') this.synths![e.track].trigger(e, t);
      }
      if (!st.arranged) {
        if (st.melody === 'motif') {
          const m = motifNote(p, chord, sib);
          if (m !== null) melody.triggerAttackRelease(freq(m), '16n', t, sib === 0 ? 0.7 : 0.55);
        }
        const bh = bassHit(st.bass, section, sib, chord, bar);
        if (bh) bass.triggerAttackRelease(freq(degreeToMidi(p, bh.deg, 2)), bh.dur, t, bh.vel);
        if (st.drums !== 'score')
          for (const h of st.drums(section, sib, bar)) {
            if (h.kind === 'kick') kick.triggerAttackRelease('A1', '8n', t, h.vel);
            else if (h.kind === 'hat') hits(h.roll ?? 1, t, h.vel);
            else snareHit(t, h.vel);
          }
      }
      // 針のプツプツ：16分音符の中のばらばらな位置に、ばらばらな強さで（拍に揃わないのが本物らしい）
      if (st.vinyl > 0 && Math.random() < 0.45 * st.vinyl) {
        const r = Math.random();
        crackle.triggerAttackRelease(0.01, time + r * (15 / T.bpm.getValueAtTime(time)), 0.15 + 0.85 * Math.random() ** 2);
      }
      if (announce || step % sectionLen === 0) {
        const section = Math.floor(step / sectionLen);
        Tone.getDraw().schedule(() => this.onSection(section), time);
      }
      // なぞった風：強いほど16分音符ごとにアルペジオが鳴りやすく、少し大きくなる
      const g = this.gust?.value() ?? 0;
      // 空の粒子は風の強さに比例して増える（sky.ts）。音も同じく、風の強さに比例して鳴る確率と強さが増す
      if (g > 0.04 && Math.random() < Math.min(1, g * 1.2)) {
        const deg = arpDegree(chord, this.arpIndex++, this.gust!.dir);
        arpSynth.triggerAttackRelease(freq(degreeToMidi(p, deg, 5)), '16n', t, 0.3 + g * 0.7);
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

  /** スタイルを選ぶ。再生中なら次の小節の頭から、止まっていればすぐに変わる */
  setStyle(id: StyleId) {
    const s = STYLES[id];
    if (this.playing && this.applyStyleAt) {
      this.pendingStyle = s;
    } else {
      this.pendingStyle = null;
      this.style = s;
      this.applyStyleAt?.(s, Tone.now());
    }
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

  private probes: Record<string, Tone.Analyser> = {};
  private dry: Record<string, Tone.Gain> = {};
  private wet: Record<string, Tone.Gain> = {};
  private soloName: string | null = null;
  /** 層ごとに鳴らした音の高さ（MIDI番号）の最小・最大 */
  noteRange: Record<string, [number, number]> = {};

  /**
   * 1つの層だけを鳴らす（耳と測定での確認用）。null で全部に戻す。
   * 'reverb' は残響だけ（元の音は消し、全層の響きを聴く）。それ以外は残響なしの元の音だけ。
   */
  solo(name: string | null) {
    this.soloName = name;
    for (const [k, g] of Object.entries(this.dry)) g.gain.value = !name || k === name ? 1 : 0;
    for (const g of Object.values(this.wet)) g.gain.value = !name || name === 'reverb' ? 1 : 0;
  }

  /** 開発用：各測定点の帯域ごとのエネルギー（線形の和）。帯域は BANDS の区切り */
  probeBands(): Record<string, number[]> {
    const binHz = Tone.getContext().sampleRate / (2 * 2048);
    const out: Record<string, number[]> = {};
    for (const [k, a] of Object.entries(this.probes)) {
      const v = a.getValue() as Float32Array;
      const e = BANDS.slice(0, -1).map(() => 0);
      v.forEach((d, i) => {
        const f = i * binHz;
        const b = BANDS.findIndex((edge, j) => f >= edge && f < BANDS[j + 1]);
        if (b >= 0 && Number.isFinite(d)) e[b] += 10 ** (d / 10);
      });
      out[k] = e;
    }
    return out;
  }

  /** 拍の中のいまの位置（0=拍の頭〜1）。止まっていれば null */
  beatPhase(): number | null {
    const T = Tone.getTransport();
    if (T.state !== 'started') return null;
    return (T.ticks % T.PPQ) / T.PPQ;
  }

  // ---- ミキサー（トラックごとの消音・ソロ） ----
  private muted = new Set<MixId>();
  private soloTrack: MixId | null = null;
  private trackMeters: Partial<Record<MixId, Tone.Meter>> = {};

  /** 消音するトラックと、ソロにするトラック（null で解除）を決める。触った音（チャイム・アルペジオ）は対象外 */
  setMix(muted: Iterable<MixId>, solo: MixId | null) {
    this.muted = new Set(muted);
    this.soloTrack = solo;
    this.applyMix();
  }

  /** 鳴っているはずのトラックが1つでもあるか（全部消したときに「音が出ていない」と誤って知らせないため） */
  anyTrackOn(): boolean {
    return this.soloTrack !== null || MIX_TRACKS.some((t) => !this.muted.has(t.id));
  }

  private applyMix() {
    if (this.soloName) return; // 確認用の ?solo= が優先
    const now = Tone.now();
    for (const t of MIX_TRACKS) {
      const on = this.soloTrack ? t.id === this.soloTrack : !this.muted.has(t.id);
      // 30ms かけて動かす（プツッという音を出さない）
      for (const l of t.layers) for (const g of [this.dry[l], this.wet[l]]) g?.gain.setTargetAtTime(on ? 1 : 0, now, 0.01);
    }
  }

  /** トラックごとのいまの大きさ（dB）。止まっていれば -Infinity */
  trackLevels(): Record<MixId, number> {
    const out = {} as Record<MixId, number>;
    for (const t of MIX_TRACKS) {
      const v = this.trackMeters[t.id]?.getValue();
      out[t.id] = typeof v === 'number' ? v : -Infinity;
    }
    return out;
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
