import { describe, expect, it } from 'vitest';
import {
  inputAudioSource,
  normalizeApplicationName,
  sourceDisplayName,
  sourceFromDisplayTracks,
} from '../shared/audioSource';

describe('audio source identity', () => {
  it('normalizes confirmed browser and meeting-app metadata', () => {
    expect(normalizeApplicationName('Meet – Interview – Google Chrome')).toBe('Chrome');
    expect(normalizeApplicationName('QQ')).toBe('QQ');
    expect(normalizeApplicationName('zoom.us')).toBe('Zoom');
    expect(normalizeApplicationName('腾讯会议')).toBe('腾讯会议');
  });

  it('does not invent an application for an unknown display mix', () => {
    expect(sourceFromDisplayTracks('System Audio', 'Screen 1')).toEqual({ kind: 'system' });
  });

  it('prefers the confirmed application label over generic audio metadata', () => {
    expect(sourceFromDisplayTracks('System Audio', 'Interview – Google Chrome')).toEqual({
      kind: 'application',
      label: 'Chrome',
    });
  });

  it('keeps a virtual or ordinary input device identity', () => {
    expect(inputAudioSource('blackhole', 'BlackHole 2ch')).toEqual({
      kind: 'input',
      id: 'blackhole',
      label: 'BlackHole 2ch',
    });
  });

  it('renders legacy, system and named sources truthfully', () => {
    const labels = { remote: '对方', system: '系统音频', input: '音频输入' };
    expect(sourceDisplayName(undefined, labels)).toBe('对方');
    expect(sourceDisplayName({ kind: 'system' }, labels)).toBe('系统音频');
    expect(sourceDisplayName({ kind: 'application', label: 'Chrome' }, labels)).toBe('Chrome');
  });
});
