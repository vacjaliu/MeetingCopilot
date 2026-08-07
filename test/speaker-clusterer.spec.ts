import { describe, expect, it } from 'vitest';
import { OnlineSpeakerClusterer } from '../electron/speakerClusterer';

function ids(): () => string {
  let value = 0;
  return () => String(++value);
}

describe('OnlineSpeakerClusterer', () => {
  it('creates stable clusters for clearly similar voices', () => {
    const clusterer = new OnlineSpeakerClusterer(undefined, ids());
    const first = clusterer.assign({ embedding: [1, 0, 0], speechMs: 2_000 });
    const second = clusterer.assign({ embedding: [0.99, 0.02, 0], speechMs: 1_800 });
    expect(first).toMatchObject({ clusterId: 'speaker:1', status: 'new', learnable: true });
    expect(second).toMatchObject({ clusterId: 'speaker:1', status: 'clustered', reason: 'matched' });
    expect(clusterer.size).toBe(1);
  });

  it('creates a different cluster for a clearly different voice', () => {
    const clusterer = new OnlineSpeakerClusterer(undefined, ids());
    const first = clusterer.assign({ embedding: [1, 0], speechMs: 2_000 });
    const second = clusterer.assign({ embedding: [0, 1], speechMs: 2_000 });
    expect(first.clusterId).toBe('speaker:1');
    expect(second.clusterId).toBe('speaker:2');
    expect(clusterer.size).toBe(2);
  });

  it('isolates short and overlapped samples instead of contaminating centroids', () => {
    const clusterer = new OnlineSpeakerClusterer(undefined, ids());
    expect(clusterer.assign({ embedding: [1, 0], speechMs: 300 })).toMatchObject({
      clusterId: 'unknown:1', reason: 'too_short', learnable: false,
    });
    expect(clusterer.assign({ embedding: [1, 0], speechMs: 2_000, overlap: true })).toMatchObject({
      clusterId: 'unknown:2', reason: 'overlap', learnable: false,
    });
    expect(clusterer.size).toBe(0);
  });

  it('does not force an embedding into either of two ambiguous clusters', () => {
    const clusterer = new OnlineSpeakerClusterer({
      minSpeechMs: 100,
      matchThreshold: 0.5,
      updateThreshold: 0.9,
      minMargin: 0.1,
      maxClusters: 10,
    }, ids());
    clusterer.assign({ embedding: [1, 0], speechMs: 1_000 });
    clusterer.assign({ embedding: [0, 1], speechMs: 1_000 });
    const ambiguous = clusterer.assign({ embedding: [0.71, 0.70], speechMs: 1_000 });
    expect(ambiguous).toMatchObject({
      clusterId: 'unknown:3', status: 'unknown', reason: 'ambiguous', learnable: false,
    });
    expect(clusterer.size).toBe(2);
  });

  it('does not force new voices into an existing cluster after the cap', () => {
    const clusterer = new OnlineSpeakerClusterer({
      minSpeechMs: 100,
      matchThreshold: 0.8,
      updateThreshold: 0.9,
      minMargin: 0.05,
      maxClusters: 1,
    }, ids());
    clusterer.assign({ embedding: [1, 0], speechMs: 1_000 });
    expect(clusterer.assign({ embedding: [0, 1], speechMs: 1_000 })).toMatchObject({
      clusterId: 'unknown:2', status: 'unknown', reason: 'new_voice', learnable: false,
    });
    expect(clusterer.size).toBe(1);
  });
});
