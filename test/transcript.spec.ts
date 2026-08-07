import { describe, expect, it } from 'vitest';
import {
  appendSegment,
  applySpeakerAttribution,
  assignSpeakerIdentity,
  joinTexts,
  nextSegmentId,
  percentile,
  reindexSegments,
  type TranscriptSegment,
} from '../shared/transcript';

function seg(id: number, text: string, startTs: number, endTs: number): TranscriptSegment {
  return { id, text, startTs, endTs };
}

function attributed(
  segment: TranscriptSegment,
  clusterId = 'speaker-a',
  utteranceId = 'utterance-1',
  streamEpoch = 'epoch-1',
): TranscriptSegment {
  return {
    ...segment,
    speakerIdentity: { clusterId, status: 'identified' },
    utteranceId,
    streamEpoch,
  };
}

describe('joinTexts', () => {
  it('joins CJK without space, latin with space', () => {
    expect(joinTexts('你好', '世界')).toBe('你好世界');
    expect(joinTexts('hello', 'world')).toBe('hello world');
    expect(joinTexts('我们用的是 React', '和 TypeScript')).toBe('我们用的是 React和 TypeScript');
    expect(joinTexts('', 'x')).toBe('x');
    expect(joinTexts('x', '')).toBe('x');
  });
});

describe('nextSegmentId / reindexSegments', () => {
  it('derives ids from the session list, not the worker counter', () => {
    expect(nextSegmentId([])).toBe(1);
    expect(nextSegmentId([seg(1, 'a', 0, 1), seg(5, 'b', 10_000, 10_001)])).toBe(6);
    // legacy duplicates (worker counter reset) still yield a unique next id
    expect(nextSegmentId([seg(3, 'a', 0, 1), seg(3, 'b', 10_000, 10_001)])).toBe(4);
  });

  it('reindexSegments heals persisted duplicate ids', () => {
    const healed = reindexSegments([seg(2, 'a', 0, 1), seg(2, 'b', 10_000, 10_001)]);
    expect(healed.map((s) => s.id)).toEqual([1, 2]);
    expect(healed.map((s) => s.text)).toEqual(['a', 'b']);
  });
});

describe('appendSegment', () => {
  it('never merges into a translated or translating bubble', () => {
    const translated: TranscriptSegment = { ...seg(1, 'How can we live', 0, 1000), translation: '我们如何生活' };
    let list = appendSegment([translated], seg(2, 'more meaningfully', 1500, 2500));
    expect(list).toHaveLength(2); // 译文不与合并后原文错位

    const translating: TranscriptSegment = { ...seg(1, 'How can we live', 0, 1000), translating: true };
    list = appendSegment([translating], seg(2, 'more meaningfully', 1500, 2500));
    expect(list).toHaveLength(2);
  });

  it('appends distinct segments', () => {
    let list: TranscriptSegment[] = [];
    list = appendSegment(list, seg(1, '第一句', 0, 1000));
    list = appendSegment(list, seg(2, '第二句', 10_000, 11_000));
    expect(list).toHaveLength(2);
  });

  it('merges fragments arriving within the merge window', () => {
    let list: TranscriptSegment[] = [];
    list = appendSegment(list, attributed(seg(1, '这句话被', 0, 1000)));
    list = appendSegment(list, attributed(seg(2, '拆成了两半', 2000, 3000))); // gap 1000ms < 2500
    expect(list).toHaveLength(1);
    expect(list[0].text).toBe('这句话被拆成了两半');
    expect(list[0].endTs).toBe(3000);
  });

  it('does not merge beyond the window or past max length', () => {
    let list: TranscriptSegment[] = [];
    list = appendSegment(list, seg(1, 'a', 0, 1000));
    list = appendSegment(list, seg(2, 'b', 5000, 6000)); // gap 4000 > 2500
    expect(list).toHaveLength(2);

    const long = 'x'.repeat(590);
    let l2: TranscriptSegment[] = [];
    l2 = appendSegment(l2, seg(1, long, 0, 1000));
    l2 = appendSegment(l2, seg(2, 'y'.repeat(20), 1500, 2000)); // merged would exceed 600
    expect(l2).toHaveLength(2);
  });

  it('ignores empty/whitespace text', () => {
    let list: TranscriptSegment[] = [];
    list = appendSegment(list, seg(1, '   ', 0, 1000));
    expect(list).toHaveLength(0);
  });

  it('caps the list at maxSegments dropping oldest', () => {
    let list: TranscriptSegment[] = [];
    for (let i = 0; i < 30; i++) {
      list = appendSegment(list, seg(i, `s${i}`, i * 10_000, i * 10_000 + 1000), {
        mergeWindowMs: 2500,
        maxMergedChars: 600,
        maxSegments: 10,
      });
    }
    expect(list).toHaveLength(10);
    expect(list[0].text).toBe('s20');
  });

  it('never merges fragments from different speakers (dual-channel)', () => {
    let list: TranscriptSegment[] = [];
    list = appendSegment(list, { id: 1, text: '对方说的', startTs: 0, endTs: 1000, speaker: 'them' });
    // arrives within the merge window but from the mic — must stay separate
    list = appendSegment(list, { id: 2, text: '我说的', startTs: 1500, endTs: 2000, speaker: 'me' });
    expect(list).toHaveLength(2);
    expect(list[0].speaker).toBe('them');
    expect(list[1].speaker).toBe('me');
  });

  it('merges same-speaker fragments', () => {
    let list: TranscriptSegment[] = [];
    list = appendSegment(list, attributed({ id: 1, text: '前半', startTs: 0, endTs: 1000, speaker: 'me' }));
    list = appendSegment(list, attributed({ id: 2, text: '后半', startTs: 2000, endTs: 3000, speaker: 'me' }));
    expect(list).toHaveLength(1);
    expect(list[0].speaker).toBe('me');
  });

  it('never merges fragments from different remote audio sources', () => {
    let list: TranscriptSegment[] = [];
    list = appendSegment(list, {
      id: 1,
      text: 'Chrome question',
      startTs: 0,
      endTs: 1000,
      speaker: 'them',
      source: { kind: 'application', label: 'Chrome' },
    });
    list = appendSegment(list, {
      id: 2,
      text: 'QQ question',
      startTs: 1200,
      endTs: 2000,
      speaker: 'them',
      source: { kind: 'application', label: 'QQ' },
    });
    expect(list).toHaveLength(2);
    expect(list.map((s) => s.source?.label)).toEqual(['Chrome', 'QQ']);
  });

  it('never merges transcript bubbles across recording archives', () => {
    const first = { ...seg(1, '第一场', 0, 1000), archive: { runId: 'r1', sessionId: 's1' } };
    const second = { ...seg(2, '第二场', 1200, 2000), archive: { runId: 'r2', sessionId: 's1' } };
    expect(appendSegment([first], second)).toHaveLength(2);
    const linked = { ...seg(2, '开始录音', 1200, 2000), archive: { runId: 'r1', sessionId: 's1' } };
    expect(appendSegment([seg(1, '未录音', 0, 1000)], linked)).toHaveLength(2);
  });

  it('does not mutate the input array', () => {
    const list = [attributed(seg(1, 'a', 0, 1000))];
    const out = appendSegment(list, attributed(seg(2, 'b', 1500, 2000)));
    expect(list).toHaveLength(1);
    expect(out).toHaveLength(1); // merged
    expect(list[0].text).toBe('a');
  });

  it('preserves the immutable ASR text while merging untouched finals', () => {
    const first = attributed({ ...seg(1, '原始', 0, 1000), originalText: '原始' });
    const second = attributed({ ...seg(2, '文本', 1500, 2000), originalText: '文本' });
    const out = appendSegment([first], second);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ text: '原始文本', originalText: '原始文本' });
  });

  it('never merges a new ASR final into a human-revised or annotated bubble', () => {
    const revised = attributed({ ...seg(1, '人工文本', 0, 1000), originalText: '识别文本', revisedAt: 1200 });
    expect(appendSegment([revised], attributed(seg(2, '下一句', 1500, 2000)))).toHaveLength(2);
    const annotated = attributed({
      ...seg(1, '识别文本', 0, 1000),
      annotations: [{ id: 'n1', text: '重点', createdAt: 1200 }],
    });
    expect(appendSegment([annotated], attributed(seg(2, '下一句', 1500, 2000)))).toHaveLength(2);
  });

  it('keeps legacy or unattributed finals atomic', () => {
    const out = appendSegment([seg(1, '远端甲', 0, 1000)], seg(2, '远端乙', 1200, 2000));
    expect(out).toHaveLength(2);
    expect(out.map((item) => item.text)).toEqual(['远端甲', '远端乙']);
  });

  it('never merges different speaker clusters even for the same remote source', () => {
    const source = { kind: 'application' as const, inputId: 'meeting', label: 'Meeting' };
    const first = attributed({ ...seg(1, '甲说话', 0, 1400), speaker: 'them', source }, 'speaker-a');
    const second = attributed({ ...seg(2, '乙说话', 1000, 2100), speaker: 'them', source }, 'speaker-b');
    const out = appendSegment([first], second);
    expect(out).toHaveLength(2);
    expect(out[0].endTs).toBe(1400); // overlapping speech remains two atomic segments
    expect(out[1].startTs).toBe(1000);
  });

  it('never merges across utterances or ASR epochs', () => {
    const first = attributed(seg(1, '第一轮', 0, 1000));
    const nextUtterance = attributed(seg(2, '第二轮', 1200, 2000), 'speaker-a', 'utterance-2');
    expect(appendSegment([first], nextUtterance)).toHaveLength(2);

    const nextEpoch = attributed(seg(2, '重连后', 1200, 2000), 'speaker-a', 'utterance-1', 'epoch-2');
    expect(appendSegment([first], nextEpoch)).toHaveLength(2);
  });
});

describe('assignSpeakerIdentity', () => {
  it('relabels complete segments without changing text, timing, or boundaries', () => {
    const list = [seg(1, '第一段', 0, 1000), seg(2, '第二段', 900, 1800)];
    const out = assignSpeakerIdentity(list, [1, 2], {
      clusterId: 'speaker-a',
      profileId: 'profile-zhang',
      displayName: '张三',
      status: 'manual',
    });

    expect(out).toHaveLength(2);
    expect(out.map((item) => item.text)).toEqual(['第一段', '第二段']);
    expect(out.map((item) => [item.startTs, item.endTs])).toEqual([[0, 1000], [900, 1800]]);
    expect(out.every((item) => item.speakerIdentity?.displayName === '张三')).toBe(true);
    expect(list.every((item) => item.speakerIdentity === undefined)).toBe(true);
  });
});

describe('applySpeakerAttribution', () => {
  const timed: TranscriptSegment = {
    ...seg(1, '你好，我回答。', 100, 900),
    utteranceId: 'u1',
    streamEpoch: 'e1',
    words: [
      { text: '你', startTs: 100, endTs: 180 },
      { text: '好', startTs: 190, endTs: 270 },
      { text: '，', startTs: 300, endTs: 300 },
      { text: '我', startTs: 510, endTs: 590 },
      { text: '回', startTs: 610, endTs: 690 },
      { text: '答', startTs: 710, endTs: 790 },
      { text: '。', startTs: 820, endTs: 820 },
    ],
  };
  const alice = { clusterId: 'alice', clusterOrdinal: 1, status: 'unknown' as const };
  const bob = { clusterId: 'bob', clusterOrdinal: 2, status: 'unknown' as const };

  it('splits exact timed tokens at a speaker boundary without changing text', () => {
    const list = [timed, seg(5, '既有内容', 1_000, 1_200)];
    const out = applySpeakerAttribution(list, 'u1', 'e1', {
      clusterId: 'mixed', status: 'unknown',
    }, [
      { startTs: 50, endTs: 400, identity: alice },
      { startTs: 500, endTs: 900, identity: bob },
    ]);
    expect(out).toHaveLength(3);
    expect(out.slice(0, 2).map((item) => item.text)).toEqual(['你好，', '我回答。']);
    expect(out.slice(0, 2).map((item) => item.id)).toEqual([1, 6]);
    expect(out.slice(0, 2).map((item) => item.speakerIdentity?.clusterId)).toEqual(['alice', 'bob']);
    expect(out.slice(0, 2).map((item) => item.utteranceId)).toEqual([
      'u1:speaker-part:1', 'u1:speaker-part:2',
    ]);
    expect(out.slice(0, 2).map((item) => item.text).join('')).toBe(timed.text);
  });

  it('preserves the atomic text when even one token cannot be uniquely aligned', () => {
    const out = applySpeakerAttribution([timed], 'u1', 'e1', {
      clusterId: 'mixed', status: 'unknown', overlap: true,
    }, [
      { startTs: 50, endTs: 400, identity: alice },
      // the word “我” at 550 ms is intentionally uncovered
      { startTs: 600, endTs: 900, identity: bob },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].text).toBe(timed.text);
    expect(out[0].speakerIdentity).toMatchObject({ clusterId: 'mixed', overlap: true });
  });

  it('never overwrites a human-approved identity with a late model result', () => {
    const manual = { ...timed, speakerIdentity: { clusterId: 'alice', displayName: '张三', status: 'manual' as const } };
    const out = applySpeakerAttribution([manual], 'u1', 'e1', bob, [
      { startTs: 50, endTs: 900, identity: bob },
    ]);
    expect(out[0]).toEqual(manual);
  });
});

describe('percentile', () => {
  it('computes p50/p95', () => {
    const vals = Array.from({ length: 100 }, (_, i) => i + 1); // 1..100
    expect(percentile(vals, 50)).toBe(50);
    expect(percentile(vals, 95)).toBe(95);
    expect(percentile([], 50)).toBeUndefined();
    expect(percentile([7], 95)).toBe(7);
  });
});
