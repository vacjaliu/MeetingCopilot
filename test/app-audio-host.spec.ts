import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppAudioCaptureHost } from '../electron/appAudioCaptureHost';
import type { AudioSourceRef } from '../shared/protocol';

let dir: string;
let helper: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mc-app-audio-'));
  helper = join(dir, 'helper');
  writeFileSync(
    helper,
    `#!/usr/bin/env node
const mode = process.argv[2];
if (mode === 'list') {
  process.stdout.write(JSON.stringify([
    {bundleId:'com.google.Chrome',name:'Google Chrome',pid:1},
    {bundleId:'com.google.Chrome',name:'Google Chrome helper',pid:2},
    {bundleId:'com.tencent.qq',name:'QQ',pid:3},
    {bundleId:'com.github.Electron',name:'Electron',pid:4}
  ]));
  process.exit(0);
}
if (mode === 'capture') {
  // Exercise the real stream behavior: readiness text may be split across
  // stderr chunks even though it is one logical line.
  process.stderr.write('CAPTURE_');
  setTimeout(() => process.stderr.write('READY bundle=' + process.argv[3] + ' name=Google Chrome\\n'), 10);
  const samples = Buffer.from(new Float32Array([0.25, -0.5]).buffer);
  const header = Buffer.alloc(4); header.writeUInt32LE(samples.length);
  process.stdout.write(Buffer.concat([header, samples]));
  setInterval(() => {}, 1000);
}
`,
    'utf8',
  );
  chmodSync(helper, 0o755);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('AppAudioCaptureHost', () => {
  it('lists stable, deduplicated application identities', async () => {
    const host = new AppAudioCaptureHost(helper, () => undefined);
    await expect(host.listApps()).resolves.toEqual([
      { bundleId: 'com.google.Chrome', name: 'Chrome', pid: 1 },
      { bundleId: 'com.tencent.qq', name: 'QQ', pid: 3 },
    ]);
  });

  it('parses framed Float32 PCM and binds it to the selected app', async () => {
    let received: { samples: number[]; source: AudioSourceRef } | undefined;
    let resolveFrame!: () => void;
    const frame = new Promise<void>((resolve) => (resolveFrame = resolve));
    const host = new AppAudioCaptureHost(helper, (buf, _ts, source) => {
      received = { samples: [...new Float32Array(buf)], source };
      resolveFrame();
    });
    await expect(host.start({ bundleId: 'com.google.Chrome', name: 'Google Chrome' })).resolves.toEqual({
      kind: 'application',
      id: 'com.google.Chrome',
      label: 'Chrome',
    });
    await frame;
    expect(received).toEqual({
      samples: [0.25, -0.5],
      source: { kind: 'application', id: 'com.google.Chrome', label: 'Chrome' },
    });
    await host.stop();
  });
});
