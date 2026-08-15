import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { SystemSpeechRequest } from '../shared/protocol';

const execFileAsync = promisify(execFile);

export interface MacVoice {
  name: string;
  locale: string;
}

export function parseMacVoices(output: string): MacVoice[] {
  return output.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^(.+?)\s{2,}([a-z]{2}_[A-Z]{2})\s+#/);
    return match ? [{ name: match[1].trim(), locale: match[2] }] : [];
  });
}

export function selectMacVoice(voices: readonly MacVoice[], lang: SystemSpeechRequest['lang']): string | undefined {
  const preferred = lang === 'chinese' ? ['zh_CN', 'zh_TW', 'zh_HK'] : ['en_US', 'en_GB'];
  for (const locale of preferred) {
    const exact = voices.find((voice) => voice.locale === locale);
    if (exact) return exact.name;
  }
  const prefix = lang === 'chinese' ? 'zh_' : 'en_';
  return voices.find((voice) => voice.locale.startsWith(prefix))?.name;
}

export function macSayArgs(outputPath: string, input: SystemSpeechRequest, voice?: string): string[] {
  const rate = Math.round(Math.max(0.5, Math.min(2, input.rate)) * 175);
  return [
    '-o', outputPath,
    '--file-format=WAVE',
    '--data-format=LEI16@16000',
    '-r', String(rate),
    ...(voice ? ['-v', voice] : []),
    input.text.trim().slice(0, 12_000),
  ];
}

let macVoicesPromise: Promise<MacVoice[]> | null = null;

async function macVoices(): Promise<MacVoice[]> {
  macVoicesPromise ??= execFileAsync('/usr/bin/say', ['-v', '?'], {
    timeout: 10_000,
    maxBuffer: 2 * 1024 * 1024,
  }).then(({ stdout }) => parseMacVoices(stdout));
  return macVoicesPromise;
}

/**
 * Produces PCM-backed speech that the renderer plays itself. Keeping TTS in
 * Chromium's render graph gives WebRTC AEC an exact far-end reference instead
 * of emitting opaque OS speech beside the capture graph.
 */
export async function synthesizeSystemSpeech(
  input: SystemSpeechRequest,
  platform: NodeJS.Platform = process.platform,
): Promise<ArrayBuffer> {
  const text = input.text.trim();
  if (!text) throw new Error('speech text is empty');
  if (platform !== 'darwin') throw new Error(`controlled system speech is unavailable on ${platform}`);

  const dir = await mkdtemp(join(tmpdir(), 'meetingcopilot-tts-'));
  const outputPath = join(dir, 'speech.wav');
  try {
    const voice = selectMacVoice(await macVoices(), input.lang);
    await execFileAsync('/usr/bin/say', macSayArgs(outputPath, input, voice), {
      timeout: 60_000,
      maxBuffer: 1024 * 1024,
    });
    const bytes = await readFile(outputPath);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
