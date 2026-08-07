/**
 * Transcript assembly: pure logic, unit-tested.
 * STT can split one sentence into fragments, but role/source alone cannot
 * prove speaker identity. Merge only inside an explicit speaker + utterance
 * + stream boundary; otherwise preserve atomic segments.
 */

import type { AsrSpeakerPart, AsrWordTiming, AudioSourceRef, SpeakerIdentityRef } from './protocol';

export interface TranscriptAnnotation {
  id: string;
  text: string;
  createdAt: number;
}

/** Opaque recording identity issued by the main process; never a writable path. */
export interface TranscriptArchiveLink {
  runId: string;
  sessionId: string;
}

export interface TranscriptSegment {
  id: number;
  text: string;
  /** Immutable ASR result. `text` may later contain a human revision. */
  originalText?: string;
  revisedAt?: number;
  annotations?: TranscriptAnnotation[];
  /** Present when this segment belongs to a validated local recording run. */
  archive?: TranscriptArchiveLink;
  lang?: string;
  /** 'them' (system audio) | 'me' (microphone); default 'them' */
  speaker?: 'them' | 'me';
  /** source captured with this segment; absent on legacy sessions */
  source?: AudioSourceRef;
  /** diarization cluster + optional human-approved persistent identity */
  speakerIdentity?: SpeakerIdentityRef;
  /** semantic turn identity; required for any automatic text merge */
  utteranceId?: string;
  /** ASR connection/process identity; required for any automatic text merge */
  streamEpoch?: string;
  words?: AsrWordTiming[];
  /** inline Chinese translation (off-session, user-triggered) */
  translation?: string;
  translating?: boolean;
  /** Date.now() of speech start/end (from ASR timings) */
  startTs: number;
  endTs: number;
  /** end-to-end latency (speech end -> rendered), for the HUD */
  e2eMs?: number;
  inferMs?: number;
}

export interface AppendOptions {
  mergeWindowMs: number;
  maxMergedChars: number;
  maxSegments: number;
}

export const DEFAULT_APPEND_OPTIONS: AppendOptions = {
  mergeWindowMs: 2500,
  maxMergedChars: 600,
  maxSegments: 500,
};

const CJK_RE = /[぀-ヿ㐀-鿿豈-﫿]/;

/** Join two texts; no space between CJK boundaries, single space otherwise. */
export function joinTexts(a: string, b: string): string {
  const left = a.trimEnd();
  const right = b.trimStart();
  if (!left) return right;
  if (!right) return left;
  const lc = left[left.length - 1];
  const rc = right[0];
  if (CJK_RE.test(lc) || CJK_RE.test(rc)) return left + right;
  return `${left} ${right}`;
}

/**
 * Append a segment, merging into the previous one when it arrives within
 * mergeWindowMs of the previous end and the merged text stays short enough.
 * Returns a NEW array (react-friendly); drops oldest beyond maxSegments.
 */
export function appendSegment(
  list: readonly TranscriptSegment[],
  seg: TranscriptSegment,
  opts: AppendOptions = DEFAULT_APPEND_OPTIONS,
): TranscriptSegment[] {
  const text = seg.text.trim();
  if (!text) return [...list];

  const last = list[list.length - 1];
  // Only merge fragments with the SAME explicit source + speaker cluster +
  // utterance + ASR epoch. Legacy/unattributed segments intentionally stay
  // atomic: multiple remote people all map to `them`, so role alone is never
  // proof that two pieces belong to the same person.
  // never into a bubble that is translated/translating (译文会与合并后原文错位)
  if (
    last &&
    (last.speaker ?? 'them') === (seg.speaker ?? 'them') &&
    audioSourceKey(last.source) === audioSourceKey(seg.source) &&
    sameExplicitBoundary(last, seg) &&
    archiveKey(last.archive) === archiveKey(seg.archive) &&
    !last.translation &&
    !last.translating &&
    !last.revisedAt &&
    !(last.annotations?.length)
  ) {
    const gap = seg.startTs - last.endTs;
    const merged = joinTexts(last.text, text);
    // small negative gaps happen when pre-roll audio overlaps the previous tail
    if (gap >= -750 && gap <= opts.mergeWindowMs && merged.length <= opts.maxMergedChars) {
      const next = list.slice(0, -1);
      next.push({
        ...last,
        text: merged,
        originalText: joinTexts(last.originalText ?? last.text, seg.originalText ?? text),
        endTs: seg.endTs,
        lang: seg.lang ?? last.lang,
        e2eMs: seg.e2eMs,
        inferMs: seg.inferMs,
      });
      return next;
    }
  }

  const next = [...list, { ...seg, text }];
  if (next.length > opts.maxSegments) next.splice(0, next.length - opts.maxSegments);
  return next;
}

function sameExplicitBoundary(a: TranscriptSegment, b: TranscriptSegment): boolean {
  const aCluster = a.speakerIdentity?.clusterId;
  const bCluster = b.speakerIdentity?.clusterId;
  return !!aCluster &&
    aCluster === bCluster &&
    !!a.utteranceId &&
    a.utteranceId === b.utteranceId &&
    !!a.streamEpoch &&
    a.streamEpoch === b.streamEpoch;
}

/**
 * Apply a manual/automatic identity assignment without touching transcript
 * text, timing, ids, or segment boundaries. This is deliberately separate
 * from append/merge so relabeling a voice can never mix two people's words.
 */
export function assignSpeakerIdentity(
  list: readonly TranscriptSegment[],
  segmentIds: readonly number[],
  identity: SpeakerIdentityRef,
): TranscriptSegment[] {
  const ids = new Set(segmentIds);
  return list.map((segment) =>
    ids.has(segment.id)
      ? { ...segment, speakerIdentity: { ...identity } }
      : segment,
  );
}

/**
 * Apply an asynchronous frame-level attribution. A multi-speaker utterance is
 * split only when every timed token can be mapped back to the exact transcript
 * text and to exactly one diarization identity. Any uncertainty preserves the
 * original atomic text and labels it mixed/unknown instead of guessing.
 */
export function applySpeakerAttribution(
  list: readonly TranscriptSegment[],
  utteranceId: string,
  streamEpoch: string,
  identity: SpeakerIdentityRef,
  parts?: readonly AsrSpeakerPart[],
): TranscriptSegment[] {
  let nextId = nextSegmentId(list);
  return list.flatMap((segment) => {
    if (
      segment.utteranceId !== utteranceId ||
      segment.streamEpoch !== streamEpoch ||
      segment.speakerIdentity?.status === 'manual'
    ) {
      return [segment];
    }
    const split = parts?.length ? splitTimedSegment(segment, parts, () => nextId++) : null;
    return split ?? [{ ...segment, speakerIdentity: { ...identity } }];
  });
}

interface AlignedWord {
  word: AsrWordTiming;
  text: string;
  identity: SpeakerIdentityRef;
}

export function splitTimedSegment(
  segment: TranscriptSegment,
  parts: readonly AsrSpeakerPart[],
  allocateId: () => number,
): TranscriptSegment[] | null {
  if (!segment.words?.length || parts.length === 0) return null;
  const aligned: AlignedWord[] = [];
  let cursor = 0;
  for (const [index, word] of segment.words.entries()) {
    let token = word.text;
    if (index === 0) token = token.trimStart();
    if (!token) return null;
    const found = segment.text.indexOf(token, cursor);
    if (found < 0) return null;
    const midpoint = (word.startTs + word.endTs) / 2;
    const covering = parts.filter((part) => midpoint >= part.startTs && midpoint <= part.endTs);
    let selected: AsrSpeakerPart | undefined;
    if (covering.length === 1) selected = covering[0];
    else if (covering.length > 1) selected = covering.find((part) => part.identity.overlap);
    if (!selected) return null;
    aligned.push({
      word,
      text: segment.text.slice(cursor, found + token.length),
      identity: selected.identity,
    });
    cursor = found + token.length;
  }
  if (cursor < segment.text.length) {
    if (aligned.length === 0) return null;
    aligned[aligned.length - 1].text += segment.text.slice(cursor);
  }

  const groups: AlignedWord[][] = [];
  for (const item of aligned) {
    const last = groups.at(-1);
    if (last?.[0].identity.clusterId === item.identity.clusterId) last.push(item);
    else groups.push([item]);
  }
  if (groups.length === 0) return null;
  if (groups.length === 1) {
    return [{ ...segment, speakerIdentity: { ...groups[0][0].identity } }];
  }
  return groups.map((group, index) => ({
    ...segment,
    id: index === 0 ? segment.id : allocateId(),
    text: group.map((item) => item.text).join(''),
    originalText: group.map((item) => item.text).join(''),
    speakerIdentity: { ...group[0].identity },
    utteranceId: `${segment.utteranceId}:speaker-part:${index + 1}`,
    startTs: group[0].word.startTs,
    endTs: group.at(-1)!.word.endTs,
    words: group.map((item) => item.word),
    translation: undefined,
    translating: false,
  }));
}

function audioSourceKey(source: AudioSourceRef | undefined): string {
  if (!source) return '';
  return `${source.inputId ?? ''}:${source.kind}:${source.id ?? ''}:${source.label ?? ''}`;
}

function archiveKey(archive: TranscriptArchiveLink | undefined): string {
  return archive ? `${archive.runId}:${archive.sessionId}` : '';
}

/**
 * Next UI-unique segment id for a session's list. The worker's own segment
 * counter resets on every engine rebuild, so its ids DUPLICATE across the
 * lifetime of a persisted session — translations keyed by id then land on
 * every bubble sharing it (and React keys collide). Always derive the id
 * from what the session already holds.
 */
export function nextSegmentId(list: readonly TranscriptSegment[]): number {
  let max = 0;
  for (const s of list) if (s.id > max) max = s.id;
  return max + 1;
}

/** re-id a legacy list sequentially (heals persisted duplicate ids). */
export function reindexSegments(list: readonly TranscriptSegment[]): TranscriptSegment[] {
  return list.map((s, i) => ({ ...s, id: i + 1 }));
}

/** p50/p95 helper for the latency HUD. */
export function percentile(values: readonly number[], p: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((x, y) => x - y);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}
