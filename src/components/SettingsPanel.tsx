import { useState } from 'react';
import type { CaptureAppInfo, KbSlot, PublicSettings } from '../../shared/protocol';
import { useT } from '../i18n';
import { AudioSettings, RecordingSettings } from './settings/DeviceSettings';
import { AnswerSettings, AsrSettings, VisionSettings } from './settings/ProviderSettings';
import { AppearanceSettings, HotkeySettings } from './settings/UiSettings';
import { AssistantSettings } from './settings/AssistantSettings';
import { useSettingsDraft } from './settings/useSettingsDraft';

type SettingsTab = 'assistant' | 'answer' | 'vision' | 'asr' | 'audio' | 'recording' | 'appearance' | 'hotkeys';

export interface SettingsPanelProps {
  settings: PublicSettings;
  mics: { deviceId: string; label: string }[];
  audioApps: CaptureAppInfo[];
  onRefreshAudioApps: () => void;
  captureActive: boolean;
  resumeName?: string;
  resumeChars?: number;
  jdName?: string;
  jdChars?: number;
  notice?: string | null;
  onPickKb: (slot: KbSlot) => void;
  onClearKb: (slot: KbSlot) => void;
  onSaved: (settings: PublicSettings) => void;
  onClose: () => void;
}

/** Thin settings shell; each tab is independently replaceable and testable. */
export function SettingsPanel(props: SettingsPanelProps) {
  const t = useT();
  const [activeTab, setActiveTab] = useState<SettingsTab>('assistant');
  const draft = useSettingsDraft(props.settings, props.audioApps, props.onSaved);
  const tabs: { id: SettingsTab; label: string }[] = [
    { id: 'assistant', label: t.settings.tabAssistant },
    { id: 'answer', label: t.settings.tabAnswer },
    { id: 'vision', label: t.settings.tabVision },
    { id: 'asr', label: t.settings.tabAsr },
    { id: 'audio', label: t.uiLang === 'zh' ? '音频输入' : 'Audio inputs' },
    { id: 'recording', label: t.settings.tabRecording },
    { id: 'appearance', label: t.settings.tabAppearance },
    { id: 'hotkeys', label: t.settings.tabHotkeys },
  ];

  return <div className="settings">
    <nav className="settings-tabs" aria-label={t.settings.tabsLabel}>
      {tabs.map((tab) => <button
        key={tab.id}
        type="button"
        className={activeTab === tab.id ? 'settings-tab is-active' : 'settings-tab'}
        onClick={() => {
          setActiveTab(tab.id);
          if (tab.id === 'audio') props.onRefreshAudioApps();
        }}
      >{tab.label}</button>)}
    </nav>
    <div className="settings-main">
      <div className="settings-scroll">
        {activeTab === 'assistant' && <AssistantSettings draft={draft} captureActive={props.captureActive} />}
        {activeTab === 'answer' && <AnswerSettings settings={props.settings} draft={draft} resumeName={props.resumeName} resumeChars={props.resumeChars} jdName={props.jdName} jdChars={props.jdChars} notice={props.notice} onPickKb={props.onPickKb} onClearKb={props.onClearKb} />}
        {activeTab === 'vision' && <VisionSettings settings={props.settings} draft={draft} />}
        {activeTab === 'asr' && <AsrSettings settings={props.settings} draft={draft} />}
        {activeTab === 'audio' && <AudioSettings draft={draft} mics={props.mics} audioApps={props.audioApps} captureActive={props.captureActive} onRefreshAudioApps={props.onRefreshAudioApps} />}
        {activeTab === 'recording' && <RecordingSettings settings={props.settings} draft={draft} captureActive={props.captureActive} />}
        {activeTab === 'appearance' && <AppearanceSettings draft={draft} />}
        {activeTab === 'hotkeys' && <HotkeySettings draft={draft} />}
      </div>
      <div className="settings-actions">
        {draft.saveError && <div className="settings-error">{draft.saveError}</div>}
        <button className="btn btn-primary" onClick={() => void draft.save()} disabled={draft.saving}>{draft.saving ? t.settings.saving : t.settings.save}</button>
        <button className="btn" onClick={props.onClose}>{t.settings.cancel}</button>
      </div>
    </div>
  </div>;
}
