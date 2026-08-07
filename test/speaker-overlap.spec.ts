import { describe, expect, it } from 'vitest';
import {
  annotateTurnsWithOverlap,
  detectOverlapIntervals,
} from '../electron/speakerOverlap';

describe('speaker overlap safety gate', () => {
  it('detects two active local speakers before clustering', () => {
    // 10 x 100 ms frames, three local speaker channels. Frames 2..5 contain
    // two simultaneous activations even if downstream clustering merges them.
    const data = new Uint8Array(10 * 3);
    for (let frame = 0; frame < 10; frame += 1) {
      data[frame * 3] = 1;
      if (frame >= 2 && frame <= 5) data[frame * 3 + 1] = 1;
    }
    expect(detectOverlapIntervals({
      data,
      numChunks: 1,
      numFrames: 10,
      numLocalSpeakers: 3,
      chunkStarts: new Float64Array([0]),
      windowSec: 1,
    }, 1_000)).toEqual([{ startMs: 200, endMs: 600 }]);
  });

  it('bridges brief OSD gaps but rejects isolated flicker', () => {
    const data = new Uint8Array(20 * 3);
    for (const frame of [2, 3, 5, 6, 12]) {
      data[frame * 3] = 1;
      data[frame * 3 + 1] = 1;
    }
    expect(detectOverlapIntervals({
      data,
      numChunks: 1,
      numFrames: 20,
      numLocalSpeakers: 3,
      chunkStarts: new Float64Array([0]),
      windowSec: 1,
    }, 1_000)).toEqual([{ startMs: 100, endMs: 350 }]);
  });

  it('splits a single clustered turn around independently detected overlap', () => {
    expect(annotateTurnsWithOverlap(
      [{ startMs: 0, endMs: 1_000, localSpeaker: 'A' }],
      [{ startMs: 300, endMs: 550 }],
    )).toEqual([
      { startMs: 0, endMs: 300, localSpeaker: 'A', overlap: false },
      { startMs: 300, endMs: 550, localSpeaker: 'A', overlap: true },
      { startMs: 550, endMs: 1_000, localSpeaker: 'A', overlap: false },
    ]);
  });

  it('also detects overlap preserved by two final diarization turns', () => {
    const turns = annotateTurnsWithOverlap([
      { startMs: 0, endMs: 700, localSpeaker: 'A' },
      { startMs: 500, endMs: 1_000, localSpeaker: 'B' },
    ], []);
    expect(turns.filter((turn) => turn.overlap)).toEqual([
      { startMs: 500, endMs: 700, localSpeaker: 'A', overlap: true },
      { startMs: 500, endMs: 700, localSpeaker: 'B', overlap: true },
    ]);
  });
});
