import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SpeakerProfileStore } from '../electron/speakerProfiles';
import type { SecretCipher } from '../electron/settings';

const fakeCipher: SecretCipher = {
  available: () => true,
  encrypt: (plain) => `enc:${Buffer.from(plain, 'utf8').toString('base64')}`,
  decrypt: (value) => value.startsWith('enc:')
    ? Buffer.from(value.slice(4), 'base64').toString('utf8')
    : '',
};

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mc-speaker-profiles-'));
  file = join(dir, 'speaker-profiles.json');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('SpeakerProfileStore', () => {
  it('encrypts names and embeddings at rest and exposes summaries only', () => {
    const store = new SpeakerProfileStore(file, fakeCipher);
    const profile = store.saveName({ displayName: '张三' });
    store.addConfirmedEmbedding(profile.id, {
      embedding: [0.123456789, 0.5, 0.8],
      modelId: 'ecapa',
      modelVersion: '1',
      speechMs: 4_200,
    });

    const disk = readFileSync(file, 'utf8');
    expect(disk).not.toContain('张三');
    expect(disk).not.toContain('0.123456789');
    expect(store.list()).toEqual([
      expect.objectContaining({
        id: profile.id,
        displayName: '张三',
        modelId: 'ecapa',
        modelVersion: '1',
        sampleCount: 1,
        totalSpeechMs: 4_200,
      }),
    ]);
    expect(JSON.stringify(store.list())).not.toContain('0.123456789');
  });

  it('round-trips encrypted profiles and updates an existing display name', () => {
    const first = new SpeakerProfileStore(file, fakeCipher);
    const profile = first.saveName({ displayName: '说话人 1' });
    first.addConfirmedEmbedding(profile.id, {
      embedding: [1, 0, 0],
      modelId: 'model',
      modelVersion: 'v1',
    });

    const second = new SpeakerProfileStore(file, fakeCipher);
    expect(second.list()[0]).toMatchObject({ id: profile.id, displayName: '说话人 1', sampleCount: 1 });
    second.saveName({ profileId: profile.id, displayName: '李老师' });
    expect(new SpeakerProfileStore(file, fakeCipher).list()).toEqual([
      expect.objectContaining({ id: profile.id, displayName: '李老师', sampleCount: 1 }),
    ]);
  });

  it('identifies only when both score and separation margin pass', () => {
    const store = new SpeakerProfileStore(file, fakeCipher);
    const alice = store.saveName({ displayName: 'Alice' });
    const bob = store.saveName({ displayName: 'Bob' });
    store.addConfirmedEmbedding(alice.id, {
      embedding: [1, 0], modelId: 'm', modelVersion: '1',
    });
    store.addConfirmedEmbedding(bob.id, {
      embedding: [0, 1], modelId: 'm', modelVersion: '1',
    });

    const match = store.match('cluster-7', {
      embedding: [0.99, 0.05], modelId: 'm', modelVersion: '1',
    });
    expect(match.reason).toBe('identified');
    expect(match.identity).toMatchObject({
      clusterId: 'cluster-7',
      profileId: alice.id,
      displayName: 'Alice',
      status: 'identified',
    });
  });

  it('keeps an ambiguous nearest neighbour as possible and does not name it', () => {
    const store = new SpeakerProfileStore(file, fakeCipher);
    const alice = store.saveName({ displayName: 'Alice' });
    const bob = store.saveName({ displayName: 'Bob' });
    store.addConfirmedEmbedding(alice.id, {
      embedding: [1, 0], modelId: 'm', modelVersion: '1',
    });
    store.addConfirmedEmbedding(bob.id, {
      embedding: [0.99, 0.1], modelId: 'm', modelVersion: '1',
    });

    const match = store.match('cluster-ambiguous', {
      embedding: [1, 0.04], modelId: 'm', modelVersion: '1',
    });
    expect(match.reason).toBe('possible');
    expect(match.identity).toMatchObject({ clusterId: 'cluster-ambiguous', status: 'possible' });
    expect(match.identity?.profileId).toBeUndefined();
    expect(match.identity?.displayName).toBeUndefined();
  });

  it('does not compare incompatible model versions or invalid vectors', () => {
    const store = new SpeakerProfileStore(file, fakeCipher);
    const profile = store.saveName({ displayName: 'Known' });
    store.addConfirmedEmbedding(profile.id, {
      embedding: [1, 0], modelId: 'm', modelVersion: '1',
    });
    expect(store.match('c1', {
      embedding: [1, 0], modelId: 'm', modelVersion: '2',
    }).reason).toBe('model_mismatch');
    expect(store.match('c2', {
      embedding: [0, 0], modelId: 'm', modelVersion: '1',
    }).reason).toBe('invalid_embedding');
  });

  it('refuses biometric persistence without secure storage', () => {
    const unavailable: SecretCipher = {
      available: () => false,
      encrypt: () => { throw new Error('must not encrypt'); },
      decrypt: () => { throw new Error('must not decrypt'); },
    };
    const store = new SpeakerProfileStore(file, unavailable);
    expect(() => store.saveName({ displayName: 'Secret person' })).toThrow('系统安全存储不可用');
    expect(store.list()).toEqual([]);
  });

  it('boots empty on a corrupt encrypted payload', () => {
    writeFileSync(file, '{"version":1,"payloadEnc":"broken"}', 'utf8');
    expect(new SpeakerProfileStore(file, fakeCipher).list()).toEqual([]);
  });
});
