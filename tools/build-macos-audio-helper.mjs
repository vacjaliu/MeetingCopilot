import { mkdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') process.exit(0);

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'native/macos/AppAudioCapture.swift');
const plist = join(root, 'native/macos/AudioCaptureInfo.plist');
const output = join(root, 'out/native/meetingcopilot-audio-capture');
mkdirSync(dirname(output), { recursive: true });

try {
  if (statSync(output).mtimeMs >= Math.max(statSync(source).mtimeMs, statSync(plist).mtimeMs)) process.exit(0);
} catch {
  // Missing output means compile it.
}

const result = spawnSync('xcrun', [
  'swiftc', '-parse-as-library', '-O',
  '-framework', 'AppKit', '-framework', 'AudioToolbox', '-framework', 'AVFoundation', '-framework', 'CoreAudio',
  '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', plist,
  source, '-o', output,
], { cwd: root, stdio: 'inherit' });
if (result.status !== 0) process.exit(result.status ?? 1);
