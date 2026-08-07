import { describe, expect, it } from 'vitest';
import {
  captureErrorDetail,
  shouldFallbackToDefaultInput,
} from '../shared/captureError';

describe('audio capture errors', () => {
  it('uses the DOMException name when Chromium returns an empty message', () => {
    expect(captureErrorDetail({ name: 'NotAllowedError', message: '' })).toBe('NotAllowedError');
    expect(captureErrorDetail({ name: 'OverconstrainedError', message: '  ' })).toBe('OverconstrainedError');
  });

  it('falls back only when a saved device id is no longer available', () => {
    expect(shouldFallbackToDefaultInput({ name: 'OverconstrainedError' }, 'old-device')).toBe(true);
    expect(shouldFallbackToDefaultInput({ name: 'NotFoundError' }, 'old-device')).toBe(true);
    expect(shouldFallbackToDefaultInput({ name: 'NotAllowedError' }, 'old-device')).toBe(false);
    expect(shouldFallbackToDefaultInput({ name: 'NotFoundError' }, undefined)).toBe(false);
  });
});
