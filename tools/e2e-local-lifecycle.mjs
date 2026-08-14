/** Verify Electron discovers, starts, connects to, and reaps the local sidecar. */
import { spawn } from 'child_process';
import { createRequire } from 'module';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { connect, createServer } from 'net';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const electron = require('electron');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const userData = mkdtempSync(join(tmpdir(), 'meeting-copilot-e2e-'));
// Fresh user profiles intentionally default to doubao-ime. This smoke targets
// the local sidecar lifecycle, so pin its isolated profile to local-realtime.
writeFileSync(
  join(userData, 'settings.json'),
  JSON.stringify({ asr: { backend: 'local-realtime', localRealtime: { model: 'fun-asr-nano' } } }),
  'utf8',
);

const testPort = await new Promise((resolvePort, rejectPort) => {
  const server = createServer();
  server.once('error', rejectPort);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    if (!address || typeof address === 'string') {
      server.close();
      rejectPort(new Error('could not allocate an E2E port'));
      return;
    }
    server.close(() => resolvePort(address.port));
  });
});

function portOpen(port) {
  return new Promise((resolveOpen) => {
    const socket = connect({ host: '127.0.0.1', port });
    const done = (open) => {
      socket.destroy();
      resolveOpen(open);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.setTimeout(500, () => done(false));
  });
}

const child = spawn(electron, [root], {
  cwd: root,
  env: {
    ...process.env,
    MC_E2E_QUIT_ON_ASR_READY: '1',
    MC_LOCAL_ASR_URL: `ws://127.0.0.1:${testPort}`,
    MC_USERDATA: userData,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let output = '';
const collect = (chunk) => {
  const text = chunk.toString();
  output += text;
  process.stdout.write(text);
};
child.stdout.on('data', collect);
child.stderr.on('data', collect);

const timeout = setTimeout(() => {
  console.error('E2E_LOCAL_FAIL: ASR was not ready within 180s');
  child.kill('SIGTERM');
  process.exitCode = 1;
}, 180_000);

child.on('exit', async (code) => {
  clearTimeout(timeout);
  const spawned = output.includes('[sidecar] spawning local funasr');
  rmSync(userData, { recursive: true, force: true });
  const sidecarReady = output.includes('[sidecar] local funasr ready');
  const workerReady = output.includes('[asr] ready ep=cloud-rt');
  const fatal = output.includes('[asr] error (fatal=true)');
  let sidecarReaped = !(await portOpen(testPort));
  for (let attempt = 0; !sidecarReaped && attempt < 10; attempt++) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
    sidecarReaped = !(await portOpen(testPort));
  }
  if (code === 0 && spawned && sidecarReady && workerReady && sidecarReaped && !fatal) {
    console.log('E2E_LOCAL_OK');
  } else {
    console.error(
      `E2E_LOCAL_FAIL: exit=${code} spawned=${spawned} sidecarReady=${sidecarReady} ` +
        `workerReady=${workerReady} sidecarReaped=${sidecarReaped} fatal=${fatal}`,
    );
    process.exitCode = 1;
  }
});
