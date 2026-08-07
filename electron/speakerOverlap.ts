export interface RawSpeakerSegmentation {
  data: Uint8Array;
  numChunks: number;
  numFrames: number;
  numLocalSpeakers: number;
  chunkStarts: Float64Array;
  /** Duration represented by each segmentation window. */
  windowSec: number;
}

export interface SpeakerOverlapInterval {
  startMs: number;
  endMs: number;
}

export interface LocalSpeakerTurn {
  startMs: number;
  endMs: number;
  localSpeaker: string;
  overlap: boolean;
}

export interface OverlapDetectionOptions {
  minDurationOnMs: number;
  minDurationOffMs: number;
}

const DEFAULT_OPTIONS: OverlapDetectionOptions = {
  // Reject isolated model flicker, but keep short conversational interruptions.
  minDurationOnMs: 80,
  minDurationOffMs: 120,
};

/**
 * Aggregate per-window powerset activations into a global instantaneous
 * speaker count. This signal exists before clustering, so two simultaneous
 * voices cannot disappear merely because their embeddings were merged into
 * one final cluster.
 */
export function detectOverlapIntervals(
  segmentation: RawSpeakerSegmentation,
  audioDurationMs: number,
  options: OverlapDetectionOptions = DEFAULT_OPTIONS,
): SpeakerOverlapInterval[] {
  if (
    segmentation.numChunks <= 0 ||
    segmentation.numFrames <= 0 ||
    segmentation.numLocalSpeakers <= 0 ||
    audioDurationMs <= 0
  ) return [];
  const frameMs = (segmentation.windowSec * 1000) / segmentation.numFrames;
  const totalFrames = Math.max(0, Math.ceil(audioDurationMs / frameMs));
  const counts = new Float64Array(totalFrames);
  const weights = new Uint16Array(totalFrames);
  for (let chunk = 0; chunk < segmentation.numChunks; chunk += 1) {
    const startFrame = Math.round((segmentation.chunkStarts[chunk] * 1000) / frameMs);
    for (let frame = 0; frame < segmentation.numFrames; frame += 1) {
      const globalFrame = startFrame + frame;
      if (globalFrame < 0 || globalFrame >= totalFrames) continue;
      let active = 0;
      for (let speaker = 0; speaker < segmentation.numLocalSpeakers; speaker += 1) {
        active += segmentation.data[
          (chunk * segmentation.numFrames + frame) * segmentation.numLocalSpeakers + speaker
        ] ?? 0;
      }
      counts[globalFrame] += active;
      weights[globalFrame] += 1;
    }
  }

  const raw: SpeakerOverlapInterval[] = [];
  let startFrame = -1;
  for (let frame = 0; frame <= totalFrames; frame += 1) {
    const average = frame < totalFrames && weights[frame] > 0
      ? counts[frame] / weights[frame]
      : 0;
    const overlap = Math.round(average) >= 2;
    if (overlap && startFrame < 0) startFrame = frame;
    if (!overlap && startFrame >= 0) {
      raw.push({
        startMs: Math.round(startFrame * frameMs),
        endMs: Math.min(audioDurationMs, Math.round(frame * frameMs)),
      });
      startFrame = -1;
    }
  }
  return mergeOverlapIntervals(raw, options)
    .filter((interval) => interval.endMs - interval.startMs >= options.minDurationOnMs);
}

/** Split diarization turns at OSD boundaries and mark only unsafe slices. */
export function annotateTurnsWithOverlap(
  turns: readonly Omit<LocalSpeakerTurn, 'overlap'>[],
  detected: readonly SpeakerOverlapInterval[],
  options: OverlapDetectionOptions = DEFAULT_OPTIONS,
): LocalSpeakerTurn[] {
  const implicit: SpeakerOverlapInterval[] = [];
  for (let index = 0; index < turns.length; index += 1) {
    for (let otherIndex = index + 1; otherIndex < turns.length; otherIndex += 1) {
      if (turns[index].localSpeaker === turns[otherIndex].localSpeaker) continue;
      const startMs = Math.max(turns[index].startMs, turns[otherIndex].startMs);
      const endMs = Math.min(turns[index].endMs, turns[otherIndex].endMs);
      if (endMs - startMs >= options.minDurationOnMs) implicit.push({ startMs, endMs });
    }
  }
  const overlaps = mergeOverlapIntervals([...detected, ...implicit], options)
    .filter((interval) => interval.endMs - interval.startMs >= options.minDurationOnMs);
  return turns.flatMap((turn) => {
    const boundaries = new Set([turn.startMs, turn.endMs]);
    for (const interval of overlaps) {
      if (interval.endMs <= turn.startMs || interval.startMs >= turn.endMs) continue;
      boundaries.add(Math.max(turn.startMs, interval.startMs));
      boundaries.add(Math.min(turn.endMs, interval.endMs));
    }
    const ordered = [...boundaries].sort((a, b) => a - b);
    return ordered.slice(0, -1).map((startMs, index) => {
      const endMs = ordered[index + 1];
      const midpoint = (startMs + endMs) / 2;
      return {
        ...turn,
        startMs,
        endMs,
        overlap: overlaps.some(
          (interval) => midpoint >= interval.startMs && midpoint < interval.endMs,
        ),
      };
    }).filter((piece) => piece.endMs > piece.startMs);
  });
}

function mergeOverlapIntervals(
  intervals: readonly SpeakerOverlapInterval[],
  options: OverlapDetectionOptions,
): SpeakerOverlapInterval[] {
  const ordered = intervals
    .filter((interval) => interval.endMs > interval.startMs)
    .map((interval) => ({ ...interval }))
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const merged: SpeakerOverlapInterval[] = [];
  for (const interval of ordered) {
    const previous = merged.at(-1);
    if (previous && interval.startMs - previous.endMs <= options.minDurationOffMs) {
      previous.endMs = Math.max(previous.endMs, interval.endMs);
    } else {
      merged.push(interval);
    }
  }
  return merged;
}
