import type { AssistantMode } from '../../../shared/protocol';
import { useT } from '../../i18n';
import type { SettingsDraft } from './useSettingsDraft';

export function AssistantSettings({ draft }: { draft: SettingsDraft }) {
  const t = useT();
  return <>
    <div className="settings-section">{t.settings.assistantSection}</div>
    <div className="settings-hint">{t.settings.assistantHint}</div>
    <div className="settings-row">
      <label>{t.settings.assistantMode}</label>
      <div className="settings-segmented">
        {(['voice', 'meeting'] as AssistantMode[]).map((mode) => <button
          key={mode}
          type="button"
          className={draft.assistantMode === mode ? 'is-active' : ''}
          onClick={() => draft.setAssistantMode(mode)}
        >{mode === 'voice' ? t.settings.modeVoice : t.settings.modeMeeting}</button>)}
      </div>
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
