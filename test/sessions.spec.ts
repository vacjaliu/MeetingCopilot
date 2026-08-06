import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SessionStore } from '../electron/sessions';
import type { SessionsFile } from '../shared/protocol';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mc-sessions-'));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('SessionStore human transcript fields', () => {
  it('round-trips manual titles, revisions, annotations, and opaque archive links', () => {
    const data: SessionsFile = {
      currentId: 's1',
      sessions: [{
        id: 's1',
        name: '人工标题',
        titled: true,
        createdAt: 1000,
        turns: [],
        segments: [{
          id: 1,
          text: '人工修订文本',
          originalText: '识别原文',
          revisedAt: 2000,
          annotations: [
            { id: 'n1', text: '第一条批注', createdAt: 3000 },
            { id: 'n2', text: '第二条批注', createdAt: 4000 },
          ],
          archive: { runId: 'run-1', sessionId: 's1' },
          startTs: 1100,
          endTs: 1500,
        }],
      }],
    };
    const store = new SessionStore(join(dir, 'sessions.json'));
    store.save(data);
    expect(store.load()).toEqual(data);
  });
});
