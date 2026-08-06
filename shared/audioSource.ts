import type { AudioSourceRef } from './protocol';

/** Value persisted in settings; application identity is discovered per capture. */
export type ThemAudioMode = 'system' | 'application' | 'input';

const APP_NAMES: { pattern: RegExp; label: string }[] = [
  { pattern: /google chrome|\bchrome\b/i, label: 'Chrome' },
  { pattern: /microsoft edge|\bedge\b/i, label: 'Edge' },
  { pattern: /firefox/i, label: 'Firefox' },
  { pattern: /safari/i, label: 'Safari' },
  { pattern: /zoom\.us|\bzoom\b/i, label: 'Zoom' },
  { pattern: /腾讯会议|tencent meeting|wemeet/i, label: '腾讯会议' },
  { pattern: /(^|[^a-z])qq([^a-z]|$)|腾讯qq/i, label: 'QQ' },
  { pattern: /微信|wechat/i, label: '微信' },
  { pattern: /钉钉|dingtalk/i, label: '钉钉' },
  { pattern: /飞书|lark/i, label: '飞书' },
  { pattern: /microsoft teams|\bteams\b/i, label: 'Teams' },
];

/** Only return a name when the track/source metadata actually identifies it. */
export function normalizeApplicationName(raw: string | undefined): string | undefined {
  const text = raw?.trim();
  if (!text) return undefined;
  return APP_NAMES.find(({ pattern }) => pattern.test(text))?.label;
}

/** Derive a truthful source from getDisplayMedia tracks. Unknown display mixes stay generic. */
export function sourceFromDisplayTracks(audioLabel?: string, videoLabel?: string): AudioSourceRef {
  const app = normalizeApplicationName(videoLabel) ?? normalizeApplicationName(audioLabel);
  if (app) return { kind: 'application', label: app };
  return { kind: 'system' };
}

export function inputAudioSource(deviceId: string | undefined, deviceLabel: string | undefined): AudioSourceRef {
  const label = deviceLabel?.trim();
  return {
    kind: 'input',
    ...(deviceId ? { id: deviceId } : {}),
    ...(label ? { label } : {}),
  };
}

/** Localized rendering is deliberately deferred; persisted source identity stays language-neutral. */
export function sourceDisplayName(
  source: AudioSourceRef | undefined,
  labels: { remote: string; system: string; input: string },
): string {
  if (!source) return labels.remote;
  if (source.label?.trim()) return source.label.trim();
  if (source.kind === 'system') return labels.system;
  return labels.input;
}

export function audioSourceKey(source: AudioSourceRef | undefined): string {
  if (!source) return '';
  return `${source.inputId ?? ''}:${source.kind}:${source.id ?? ''}:${source.label ?? ''}`;
}
