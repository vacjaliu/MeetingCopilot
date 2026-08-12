import { describe, expect, it } from 'vitest';
import type { ASRResponse } from '@ziuchen/doubaoime-asr';
import {
  doubaoImeResponseRange,
  doubaoImeTimeMs,
  doubaoImeWordTimings,
} from '../electron/asr/doubaoImeEngine';

function response(): ASRResponse {
  return {
    type: 'FinalResult' as ASRResponse['type'],
    text: '你好。',
    isFinal: true,
    vadStart: false,
    vadFinished: true,
    packetNumber: 1,
    errorMsg: '',
    results: [{
      text: '你好。',
      startTime: 0.12,
      endTime: 12.34,
      confidence: 0.9,
      isInterim: false,
      isVadFinished: true,
      index: 0,
      alternatives: [{
        text: '你好。',
        startTime: 0.12,
        endTime: 12.34,
        words: [{ word: '你好', startTime: 0.12, endTime: 0.68 }],
      }],
    }],
  };
}

describe('unofficial Doubao Input Method result mapping', () => {
  it('converts the provider seconds into the common millisecond timeline', () => {
    expect(doubaoImeTimeMs(12.34)).toBe(12_340);
    expect(doubaoImeResponseRange(response(), 99_999)).toEqual({ beginMs: 120, endMs: 12_340 });
    expect(doubaoImeWordTimings(response())).toEqual([
      { text: '你好', startMs: 120, endMs: 680 },
    ]);
  });

  it('falls back to pushed-audio duration when the service omits result times', () => {
    const empty = { ...response(), results: [] };
    expect(doubaoImeResponseRange(empty, 4_200)).toEqual({ beginMs: 0, endMs: 4_200 });
  });
});
