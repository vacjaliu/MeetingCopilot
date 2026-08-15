import type { AssistantMode } from '../../../shared/protocol';
import { VOICE_DEFAULT_MICROPHONE_INPUT_ID } from '../../../shared/assistantInteraction';
import { useT } from '../../i18n';
import type { SettingsDraft } from './useSettingsDraft';

export function AssistantSettings({ draft, captureActive }: { draft: SettingsDraft; captureActive: boolean }) {
  const t = useT();
  const microphones = [
    { id: VOICE_DEFAULT_MICROPHONE_INPUT_ID, label: t.settings.systemDefaultMicrophone },
    ...draft.audioInputs.filter((input) => input.enabled && input.kind === 'microphone'),
  ];
  return <>
    <div className="settings-section">{t.settings.assistantSection}</div>
    <div className="settings-hint">{t.settings.assistantHint}</div>
    <div className="settings-row">
      <label>{t.settings.assistantMode}</label>
      <div className="settings-segmented">
        {(['voice', 'meeting'] as AssistantMode[]).map((mode) => <button
          key={mode}
          type="button"
          disabled={captureActive}
          className={draft.assistantMode === mode ? 'is-active' : ''}
          onClick={() => draft.setAssistantMode(mode)}
        >{mode === 'voice' ? t.settings.modeVoice : t.settings.modeMeeting}</button>)}
      </div>
    </div>
    <label className="settings-check">
      <input type="checkbox" checked={draft.continuousAnswerEnabled} onChange={(event) => draft.setContinuousAnswerEnabled(event.target.checked)} />
      <span>{t.settings.continuousAnswerEnabled}</span>
    </label>
    <div className="settings-row">
      <label>{t.settings.voiceMicrophone}</label>
      <select
        value={microphones.some((input) => input.id === draft.voiceMicrophoneInputId)
          ? draft.voiceMicrophoneInputId
          : microphones[0]?.id ?? ''}
        disabled={captureActive}
        onChange={(event) => draft.setVoiceMicrophoneInputId(event.target.value)}
      >
        {microphones.map((input) => <option key={input.id} value={input.id}>{input.label}</option>)}
      </select>
      <div className="settings-hint">{t.settings.voiceMicrophoneHint}</div>
    </div>
    <label className="settings-check">
      <input type="checkbox" checked={draft.voiceReplyEnabled} onChange={(event) => draft.setVoiceReplyEnabled(event.target.checked)} />
      <span>{t.settings.voiceReplyEnabled}</span>
    </label>
    <div className="settings-row">
      <label>{t.settings.assistantNames}</label>
      <input value={draft.assistantNames} onChange={(event) => draft.setAssistantNames(event.target.value)} />
      <div className="settings-hint">{t.settings.assistantNamesHint}</div>
    </div>
    <div className="settings-row">
      <label>{t.settings.voiceSilence} · {(draft.voiceSilenceMs / 1000).toFixed(1)}s</label>
      <input className="settings-range" type="range" min="500" max="3000" step="100" value={draft.voiceSilenceMs} onChange={(event) => draft.setVoiceSilenceMs(Number(event.target.value))} />
    </div>
    <div className="settings-row">
      <label>{t.settings.mentionSilence} · {(draft.mentionSilenceMs / 1000).toFixed(1)}s</label>
      <input className="settings-range" type="range" min="400" max="3000" step="100" value={draft.mentionSilenceMs} onChange={(event) => draft.setMentionSilenceMs(Number(event.target.value))} />
    </div>
    <div className="settings-row">
      <label>{t.settings.voiceRate} · {draft.voiceRate.toFixed(1)}×</label>
      <input className="settings-range" type="range" min="0.5" max="2" step="0.1" value={draft.voiceRate} onChange={(event) => draft.setVoiceRate(Number(event.target.value))} />
    </div>
    <div className="settings-hint">{t.settings.bargeInHint}</div>
  </>;
}
