// WAV で書き出す。画面の再生とは別に、ブラウザの中で「音を出さずに録音する場所」（OfflineAudioContext）を作り、
// そこで同じ組み立ての曲を頭から1周だけ鳴らして録る。実時間より速く終わる。
import * as Tone from 'tone';
import type { MusicParams } from './mapping';
import { Engine, type MixId } from './music';
import { STYLES, styledTempo, type StyleId } from './styles';
import { encodeWav } from './wav';

const RATE = 44100;

/**
 * 曲を1周録音して WAV ファイル（16bit・ステレオ）にする。ミキサーの消音・ソロもそのまま反映する。
 * 録音は画面で鳴らす音と同じ組み立てなので、パソコンでも曲の長さの半分ほどの時間がかかる
 * （重いのは残響。音を変えないよう軽くはしない）。進み具合を onProgress（0〜1）で知らせる
 */
export async function renderWav(p: MusicParams, style: StyleId, muted: Iterable<MixId>, solo: MixId | null, onProgress?: (f: number) => void): Promise<Blob> {
  const song = (p.totalBars * 4 * 60) / styledTempo(p, STYLES[style]);
  // 最後の和音とリバーブの余韻が消えるまで（湿った日ほど長い）
  const tail = Math.min(p.reverbDecay, 6) + 1.5;
  const total = song + tail;
  const buf = await Tone.Offline(
    async () => {
      const e = new Engine();
      e.setStyle(style);
      await e.build(p);
      e.setMix(muted, solo);
      e.startOnce();
      // 録音を2秒ごとに一瞬止めて、どこまで進んだかを知らせる（止められないブラウザでは知らせない）。
      // Tone.js の包み（standardized-audio-context）には一時停止がないので、中のブラウザ本来の録音場所を使う
      const wrap = Tone.getContext().rawContext as unknown as { _nativeContext?: OfflineAudioContext };
      const raw = wrap._nativeContext;
      if (onProgress && raw && typeof raw.suspend === 'function') {
        for (let t = 2; t < total; t += 2) {
          raw.suspend(t).then(() => {
            onProgress(t / total);
            void raw.resume();
          }, () => {});
        }
      }
    },
    total,
    2,
    RATE,
  );
  const ab = buf.get();
  if (!ab) throw new Error('録音できませんでした');
  return new Blob([encodeWav([ab.getChannelData(0), ab.getChannelData(ab.numberOfChannels > 1 ? 1 : 0)], ab.sampleRate)], { type: 'audio/wav' });
}
