export type RecordingCaptureState = 'idle' | 'starting' | 'recording' | 'paused';
export type RecordingNoticePhase = 'draining' | 'settled' | 'hook';

export const RECORDING_CONTROL_TEXT = {
  zh: {
    idle: '开始录制',
    starting: '启动中',
    recording: '录制中',
    paused: '继续录制',
    pause: '暂停',
    stop: '停止',
    pauseTitle: '暂停录制不会触发结束后的自定义动作。',
    stopTitle: '停止录制，触发结束后的自定义动作。',
  },
  en: {
    idle: 'Start recording',
    starting: 'Starting',
    recording: 'Recording',
    paused: 'Resume recording',
    pause: 'Pause',
    stop: 'Stop',
    pauseTitle: 'Pausing does not trigger the custom post-recording action.',
    stopTitle: 'Stop recording and trigger the custom post-recording action.',
  },
} as const;

export const LISTENING_CONTROL_TEXT = {
  zh: { idle: '开始监听', starting: '启动中', recording: '监听中', paused: '继续监听' },
  en: { idle: 'Start listening', starting: 'Starting', recording: 'Listening', paused: 'Resume listening' },
} as const;

export function recordingPrimaryLabel(state: RecordingCaptureState, lang: 'zh' | 'en'): string {
  return RECORDING_CONTROL_TEXT[lang][state];
}

export function capturePrimaryLabel(
  state: RecordingCaptureState,
  lang: 'zh' | 'en',
  archiveEnabled: boolean,
): string {
  return archiveEnabled ? recordingPrimaryLabel(state, lang) : LISTENING_CONTROL_TEXT[lang][state];
}

/** Transient recording notices must clear once archive finalization settles. */
export function recordingNoticeForPhase(phase: RecordingNoticePhase): string | null {
  if (phase === 'draining') return '等待最终转写…';
  if (phase === 'hook') return 'Codex 处理中…';
  return null;
}
