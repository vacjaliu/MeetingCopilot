import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { manifestCandidates } from '../electron/recording/archiveRecovery';
import type { ArchiveIndex } from '../electron/recording/archiveModel';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mc-recovery-'));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('recording recovery discovery', () => {
  it('scans only the documented day/session layout', () => {
    const expected = join(root, '2026-08-14', '10-00-00_meeting', 'manifest.json');
    const unrelated = join(root, 'unrelated', 'nested', 'project', 'manifest.json');
    mkdirSync(join(expected, '..'), { recursive: true });
    mkdirSync(join(unrelated, '..'), { recursive: true });
    writeFileSync(expected, '{}');
    writeFileSync(unrelated, '{}');

    const index: ArchiveIndex = { version: 1, recordings: {} };
    expect(manifestCandidates(root, index)).toEqual([expected]);
  });

  it('uses the persistent index for nonstandard locations inside the selected root', () => {
    const indexed = join(root, 'custom', 'nested', 'location');
    const manifest = join(indexed, 'manifest.json');
    mkdirSync(indexed, { recursive: true });
    writeFileSync(manifest, '{}');
    const index: ArchiveIndex = {
      version: 1,
      recordings: { run: { dir: indexed, sessionId: 'session' } },
    };
    expect(manifestCandidates(root, index)).toContain(manifest);
  });
});
