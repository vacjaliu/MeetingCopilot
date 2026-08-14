import { describe, expect, it } from 'vitest';
import {
  formatDoubaoConnectivityError,
  redactConnectivityDetail,
} from '../electron/asr/connectivityDiagnostics';

describe('Doubao connectivity diagnostics', () => {
  it('redacts exact secrets and common header, JSON, and query credential forms', () => {
    const detail = redactConnectivityDetail(
      'X-Api-Key: speech-secret Authorization=Bearer bearer-secret '
      + '{"token":"ime-secret"} wss://example.test/asr?access_token=query-secret '
      + '/private/credentials.json logid=trace-safe',
      ['speech-secret', '/private/credentials.json'],
    );

    expect(detail).not.toContain('speech-secret');
    expect(detail).not.toContain('bearer-secret');
    expect(detail).not.toContain('ime-secret');
    expect(detail).not.toContain('query-secret');
    expect(detail).not.toContain('/private/credentials.json');
    expect(detail).toContain('logid=trace-safe');
  });

  it('maps official error codes and auth failures to actionable categories', () => {
    const audioFormat = formatDoubaoConnectivityError(
      'doubao-speech2',
      'Doubao ASR 45000151: bad audio [logid=abc]',
    );
    expect(audioFormat).toContain('DOUBAO_SPEECH2_AUDIO_FORMAT');
    expect(audioFormat).toContain('PCM16');
    expect(audioFormat).toContain('logid=abc');

    const auth = formatDoubaoConnectivityError(
      'doubao-speech2',
      'WebSocket handshake rejected (HTTP 403); X-Api-Key=live-key [logid=def]',
      ['live-key'],
    );
    expect(auth).toMatch(/DOUBAO_SPEECH2_AUTH_OR_ENTITLEMENT/);
    expect(auth).toContain('Resource ID');
    expect(auth).toContain('logid=def');
    expect(auth).not.toContain('live-key');
  });

  it('does not expose the Input Method credential path in bootstrap errors', () => {
    const path = '/Users/example/Library/Application Support/MeetingCopilot/doubao-ime/credentials.json';
    const message = formatDoubaoConnectivityError(
      'doubao-ime',
      `credential registration failed at ${path}: token invalid`,
      [path],
    );

    expect(message).toMatch(/DOUBAO_IME_CREDENTIAL/);
    expect(message).not.toContain(path);
    expect(message).toContain('[REDACTED]');
  });

  it('classifies local credential-cache permission failures separately', () => {
    const directory = '/private/app-data/doubao-ime';
    const message = formatDoubaoConnectivityError(
      'doubao-ime',
      `EPERM: operation not permitted, chmod '${directory}'`,
      [directory],
    );

    expect(message).toContain('DOUBAO_IME_CREDENTIAL_CACHE_PERMISSION');
    expect(message).toContain('0700');
    expect(message).not.toContain(directory);
  });
});
