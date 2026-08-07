import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SpeakerAttributionService, type SpeakerAttributionResult } from '../electron/speakerAttribution';
import type { SpeakerEmbeddingHost, SpeakerEmbeddingResult } from '../electron/speakerEmbeddingHost';
import { SpeakerProfileStore } from '../electron/speakerProfiles';
import type { SecretCipher } from '../electron/settings';

const cipher: SecretCipher = {
  available: () => true,
  encrypt: (plain) => Buffer.from(plain).toString('base64'),
  decrypt: (value) => Buffer.from(value, 'base64').toString(),
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mc-speaker-attribution-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function embeddingHost(result: Omit<SpeakerEmbeddingResult, 'turns' | 'voices' | 'diarizationComplete'> & Partial<Pick<SpeakerEmbeddingResult, 'turns' | 'voices' | 'diarizationComplete'>>): SpeakerEmbeddingHost {
  return { embed: async () => ({ turns: [], voices: [], diarizationComplete: true, ...result }) } as unknown as SpeakerEmbeddingHost;
}

function sample(utteranceId: string) {
  return {
    speaker: 'them' as const,
    source: { kind: 'system' as const, inputId: 'system' },
    utteranceId,
    streamEpoch: 'epoch',
    speechMs: 2_000,
    speechStartTs: 10_000,
    pcm: new Float32Array(32_000),
  };
}

describe('SpeakerAttributionService', () => {
  it('assigns a stable session ordinal to the same voice', async () => {
    const outputs: SpeakerAttributionResult[] = [];
    const store = new SpeakerProfileStore(join(dir, 'profiles.json'), cipher);
    const host = embeddingHost({ embedding: [1, 0], modelId: 'm', modelVersion: '1' });
    const service = new SpeakerAttributionService(host, store, (output) => outputs.push(output));

    service.process(sample('u1'));
    service.process(sample('u2'));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(outputs).toHaveLength(2);
    expect(outputs[0].identity.clusterId).toBe(outputs[1].identity.clusterId);
    expect(outputs[0].identity.clusterOrdinal).toBe(1);
    expect(outputs[1].identity.clusterOrdinal).toBe(1);
  });

  it('learns only after manual enrollment and identifies in a later capture', async () => {
    let resolveOutput!: (output: SpeakerAttributionResult) => void;
    let nextOutput = new Promise<SpeakerAttributionResult>((resolve) => { resolveOutput = resolve; });
    const store = new SpeakerProfileStore(join(dir, 'profiles.json'), cipher);
    const host = embeddingHost({ embedding: [1, 0], modelId: 'm', modelVersion: '1' });
    const service = new SpeakerAttributionService(host, store, (output) => resolveOutput(output));

    const profile = store.saveName({ displayName: '王老师' });
    service.process(sample('u1'));
    const unknown = await nextOutput;
    expect(unknown.identity.status).toBe('unknown');
    expect(service.enrollCluster(profile.id, unknown.identity.clusterId)).toBe(true);

    service.reset();
    nextOutput = new Promise<SpeakerAttributionResult>((resolve) => { resolveOutput = resolve; });
    service.process({ ...sample('u2'), streamEpoch: 'epoch-2' });
    const known = await nextOutput;
    expect(known.identity).toMatchObject({
      profileId: profile.id,
      displayName: '王老师',
      status: 'identified',
      clusterOrdinal: 1,
    });
  });

  it('returns independently clustered absolute-time parts for a speaker change', async () => {
    const store = new SpeakerProfileStore(join(dir, 'profiles.json'), cipher);
    const host = embeddingHost({
      embedding: [0.7, 0.7],
      modelId: 'm',
      modelVersion: '1',
      turns: [
        { startMs: 0, endMs: 900, localSpeaker: 'A', overlap: false },
        { startMs: 900, endMs: 2_000, localSpeaker: 'B', overlap: false },
      ],
      voices: [
        { localSpeaker: 'A', speechMs: 1_200, embedding: [1, 0] },
        { localSpeaker: 'B', speechMs: 1_200, embedding: [0, 1] },
      ],
    });
    const output = new Promise<SpeakerAttributionResult>((resolve) => {
      const service = new SpeakerAttributionService(host, store, resolve);
      service.process(sample('multi'));
    });
    await expect(output).resolves.toMatchObject({
      identity: { status: 'unknown' },
      parts: [
        { startTs: 10_000, endTs: 10_900, identity: { clusterOrdinal: 1 } },
        { startTs: 10_900, endTs: 12_000, identity: { clusterOrdinal: 2 } },
      ],
    });
  });

  it('keeps a one-cluster utterance mixed when independent OSD finds overlap', async () => {
    const store = new SpeakerProfileStore(join(dir, 'profiles.json'), cipher);
    const host = embeddingHost({
      embedding: [1, 0],
      modelId: 'm',
      modelVersion: '1',
      turns: [
        { startMs: 0, endMs: 700, localSpeaker: 'A', overlap: false },
        { startMs: 700, endMs: 1_100, localSpeaker: 'A', overlap: true },
        { startMs: 1_100, endMs: 2_000, localSpeaker: 'A', overlap: false },
      ],
      voices: [{ localSpeaker: 'A', speechMs: 1_600, embedding: [1, 0] }],
    });
    const output = new Promise<SpeakerAttributionResult>((resolve) => {
      const service = new SpeakerAttributionService(host, store, resolve);
      service.process(sample('overlap'));
    });
    const result = await output;
    expect(result.identity).toMatchObject({ status: 'unknown', mixed: true, overlap: true });
    expect(result.parts?.map((part) => ({
      startTs: part.startTs,
      endTs: part.endTs,
      overlap: part.identity.overlap ?? false,
    }))).toEqual([
      { startTs: 10_000, endTs: 10_700, overlap: false },
      { startTs: 10_700, endTs: 11_100, overlap: true },
      { startTs: 11_100, endTs: 12_000, overlap: false },
    ]);
  });

  it('never enrolls an overlap-only sample into a persistent voice profile', async () => {
    const store = new SpeakerProfileStore(join(dir, 'profiles.json'), cipher);
    const profile = store.saveName({ displayName: '不能污染' });
    const host = embeddingHost({
      embedding: [1, 0],
      modelId: 'm',
      modelVersion: '1',
      turns: [{ startMs: 0, endMs: 2_000, localSpeaker: '__overlap__', overlap: true }],
      voices: [],
    });
    let service!: SpeakerAttributionService;
    const output = new Promise<SpeakerAttributionResult>((resolve) => {
      service = new SpeakerAttributionService(host, store, resolve);
      service.process(sample('overlap-only'));
    });
    const result = await output;
    expect(result.identity).toMatchObject({ status: 'unknown', mixed: true, overlap: true });
    expect(service.enrollCluster(profile.id, result.identity.clusterId)).toBe(false);
    expect(store.list()[0]).toMatchObject({ sampleCount: 0, totalSpeechMs: 0 });
  });
});
