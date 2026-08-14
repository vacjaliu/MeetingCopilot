let sequence = 0;

export function nextUiId(prefix: string): string {
  return `${prefix}-${++sequence}-${Date.now()}`;
}
