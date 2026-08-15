import { describe, expect, it } from 'vitest';
import { macSayArgs, parseMacVoices, selectMacVoice, synthesizeSystemSpeech } from '../electron/systemSpeech';

describe('controlled system speech', () => {
  const voices = parseMacVoices([
    'Samantha            en_US    # Hello! My name is Samantha.',
    'Tingting            zh_CN    # 你好！我叫婷婷。',
    'Meijia              zh_TW    # 你好，我叫美佳。',
  ].join('\n'));

  it('selects a locale-compatible system voice', () => {
    expect(selectMacVoice(voices, 'chinese')).toBe('Tingting');
    expect(selectMacVoice(voices, 'english')).toBe('Samantha');
  });

  it('builds a bounded argv-only say request with 16 kHz PCM output', () => {
    const args = macSayArgs('/tmp/speech.wav', {
      text: '你好；$(touch /tmp/not-executed)',
      lang: 'chinese',
      rate: 9,
    }, 'Tingting');
    expect(args).toEqual([
      '-o', '/tmp/speech.wav',
      '--file-format=WAVE',
      '--data-format=LEI16@16000',
      '-r', '350',
      '-v', 'Tingting',
      '你好；$(touch /tmp/not-executed)',
    ]);
  });

  it.runIf(process.platform === 'darwin')('synthesizes a decodable RIFF/WAVE render reference', async () => {
    const wav = new Uint8Array(await synthesizeSystemSpeech({ text: '回声消除测试', lang: 'chinese', rate: 1 }));
    expect(new TextDecoder().decode(wav.slice(0, 4))).toBe('RIFF');
    expect(new TextDecoder().decode(wav.slice(8, 12))).toBe('WAVE');
    expect(wav.byteLength).toBeGreaterThan(1_000);
  });
});
