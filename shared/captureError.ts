/** DOMException.message is empty on some Chromium media failures. */
export function captureErrorDetail(error: unknown): string {
  if (error && typeof error === 'object') {
    const value = error as { name?: unknown; message?: unknown };
    const message = typeof value.message === 'string' ? value.message.trim() : '';
    if (message) return message;
    const name = typeof value.name === 'string' ? value.name.trim() : '';
    if (name) return name;
  }
  const text = typeof error === 'string' ? error.trim() : '';
  return text || '未知音频错误';
}

export function shouldFallbackToDefaultInput(error: unknown, deviceId: string | undefined): boolean {
  if (!deviceId || !error || typeof error !== 'object') return false;
  const name = (error as { name?: unknown }).name;
  return name === 'NotFoundError' || name === 'OverconstrainedError';
}
