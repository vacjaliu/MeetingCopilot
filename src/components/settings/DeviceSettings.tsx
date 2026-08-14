import type { AudioInputConfig, CaptureAppInfo, PublicSettings } from '../../../shared/protocol';
import { useT } from '../../i18n';
import type { SettingsDraft } from './useSettingsDraft';

export function AudioSettings({
  draft,
  mics,
  audioApps,
  captureActive,
  onRefreshAudioApps,
}: {
  draft: SettingsDraft;
  mics: { deviceId: string; label: string }[];
  audioApps: CaptureAppInfo[];
  captureActive: boolean;
  onRefreshAudioApps: () => void;
}) {
  const t = useT();
  const { audioInputs, setAudioInputs, patchAudioInput, addAudioInput } = draft;
  return <>
    <div className="settings-section">{t.uiLang === 'zh' ? '音频输入来源' : 'Audio input sources'}</div>
    <div className="settings-hint">
      {captureActive
        ? t.uiLang === 'zh' ? '监听进行中，停止后才能修改输入。' : 'Stop listening before changing inputs.'
        : t.uiLang === 'zh' ? '会议助手监听全部已启用来源；语音助手只监听所选麦克风。' : 'Meeting mode listens to every enabled source; voice mode uses only its selected microphone.'}
    </div>
    <div className="audio-input-actions">
      <AddInputButton kind="system" disabled={captureActive} onAdd={addAudioInput} label={t.uiLang === 'zh' ? '系统声音' : 'System audio'} />
      <AddInputButton kind="microphone" disabled={captureActive} onAdd={addAudioInput} label={t.uiLang === 'zh' ? '麦克风' : 'Microphone'} />
      <AddInputButton kind="input" disabled={captureActive} onAdd={addAudioInput} label={t.uiLang === 'zh' ? '输入设备' : 'Input device'} />
      {window.mc.platform === 'darwin' && <button type="button" className="btn" disabled={captureActive} onClick={() => { onRefreshAudioApps(); addAudioInput('application'); }}>+ {t.uiLang === 'zh' ? '应用声音' : 'Application'}</button>}
      {window.mc.platform === 'darwin' && <button type="button" className="btn" onClick={onRefreshAudioApps}>{t.uiLang === 'zh' ? '刷新应用' : 'Refresh apps'}</button>}
    </div>
    <div className="audio-input-list">
      {audioInputs.map((input) => <AudioInputCard
        key={input.id}
        input={input}
        mics={mics}
        audioApps={audioApps}
        disabled={captureActive}
        onPatch={(patch) => patchAudioInput(input.id, patch)}
        onRemove={() => setAudioInputs((items) => items.filter((item) => item.id !== input.id))}
      />)}
    </div>
  </>;
}

function AddInputButton({ kind, disabled, label, onAdd }: {
  kind: AudioInputConfig['kind'];
  disabled: boolean;
  label: string;
  onAdd: (kind: AudioInputConfig['kind']) => void;
}) {
  return <button type="button" className="btn" disabled={disabled} onClick={() => onAdd(kind)}>+ {label}</button>;
}

function AudioInputCard({ input, mics, audioApps, disabled, onPatch, onRemove }: {
  input: AudioInputConfig;
  mics: { deviceId: string; label: string }[];
  audioApps: CaptureAppInfo[];
  disabled: boolean;
  onPatch: (patch: Partial<AudioInputConfig>) => void;
  onRemove: () => void;
}) {
  const t = useT();
  return <div className="audio-input-card">
    <label className="settings-check audio-input-enabled"><input type="checkbox" checked={input.enabled} disabled={disabled} onChange={(event) => onPatch({ enabled: event.target.checked })} /><span>{t.uiLang === 'zh' ? '启用' : 'Enabled'}</span></label>
    <select value={input.kind} disabled={disabled} onChange={(event) => onPatch({ kind: event.target.value as AudioInputConfig['kind'] })}>
      <option value="system">{t.uiLang === 'zh' ? '系统声音' : 'System audio'}</option>
      <option value="application">{t.uiLang === 'zh' ? '应用声音' : 'Application audio'}</option>
      <option value="input">{t.uiLang === 'zh' ? '输入设备' : 'Input device'}</option>
      <option value="microphone">{t.uiLang === 'zh' ? '麦克风' : 'Microphone'}</option>
    </select>
    {(input.kind === 'input' || input.kind === 'microphone') && <select value={input.deviceId ?? ''} disabled={disabled} onChange={(event) => onPatch({ deviceId: event.target.value || undefined })}>
      <option value="">{t.uiLang === 'zh' ? '系统默认输入' : 'Default input'}</option>
      {mics.map((mic) => <option value={mic.deviceId} key={mic.deviceId}>{mic.label || mic.deviceId}</option>)}
    </select>}
    {input.kind === 'application' && <select value={input.appBundleId ?? ''} disabled={disabled} onChange={(event) => {
      const app = audioApps.find((item) => item.bundleId === event.target.value);
      onPatch({ appBundleId: app?.bundleId, appName: app?.name, ...(app && (input.label === '对方' || !input.label) ? { label: app.name } : {}) });
    }}>
      <option value="">{t.uiLang === 'zh' ? '选择正在运行的应用' : 'Choose a running app'}</option>
      {input.appBundleId && !audioApps.some((app) => app.bundleId === input.appBundleId) && <option value={input.appBundleId}>{input.appName || input.appBundleId}</option>}
      {audioApps.map((app) => <option value={app.bundleId} key={app.bundleId}>{app.name}</option>)}
    </select>}
    <input value={input.label} disabled={disabled} onChange={(event) => onPatch({ label: event.target.value })} placeholder={t.uiLang === 'zh' ? '显示标签' : 'Display label'} />
    <select value={input.role} disabled={disabled} onChange={(event) => onPatch({ role: event.target.value as 'them' | 'me' })}><option value="them">{t.uiLang === 'zh' ? '对方' : 'Them'}</option><option value="me">{t.uiLang === 'zh' ? '我' : 'Me'}</option></select>
    <button type="button" className="btn btn-close" disabled={disabled} onClick={onRemove}>×</button>
  </div>;
}

export function RecordingSettings({ settings, draft, captureActive }: {
  settings: PublicSettings;
  draft: SettingsDraft;
  captureActive: boolean;
}) {
  const t = useT();
  const {
    voiceRecordingEnabled,
    setVoiceRecordingEnabled,
    meetingRecordingEnabled,
    setMeetingRecordingEnabled,
    recordingDir,
    setRecordingDir,
    codexCwd,
    setCodexCwd,
    hookEnabled,
    setHookEnabled,
    hookPrompt,
    setHookPrompt,
  } = draft;
  const directory = recordingDir || settings.recording.defaultDirectory;
  return <>
    <div className="settings-section">{t.settings.recordingSection}</div>
    <div className="settings-hint">{t.settings.recordingHint}</div>
    <label className="settings-check"><input type="checkbox" checked={voiceRecordingEnabled} disabled={captureActive} onChange={(event) => setVoiceRecordingEnabled(event.target.checked)} /><span>{t.settings.voiceRecordingEnabled}</span></label>
    <label className="settings-check"><input type="checkbox" checked={meetingRecordingEnabled} disabled={captureActive} onChange={(event) => setMeetingRecordingEnabled(event.target.checked)} /><span>{t.settings.meetingRecordingEnabled}</span></label>
    <div className="settings-row">
      <label>{t.settings.recordingDir}</label>
      <div className="settings-path-row">
        <input value={directory} readOnly title={directory} />
        <button type="button" className="btn" onClick={() => void window.mc.pickRecordingDir().then((path) => path && setRecordingDir(path))}>{t.settings.chooseFolder}</button>
        <button type="button" className="btn" onClick={() => void window.mc.openRecordingDir(directory)}>{t.settings.openFolder}</button>
      </div>
    </div>
    {recordingDir && <button type="button" className="btn" onClick={() => setRecordingDir('')}>{t.settings.useDefaultDir}</button>}
    <div className="settings-hint">{t.settings.recordingFiles}</div>
    <div className="settings-section">{t.uiLang === 'zh' ? '录音完成 Hook' : 'Recording completion hook'}</div>
    <div className="settings-hint">{t.uiLang === 'zh' ? '当前模式启用音频归档时，正常停止并完成最终转写后，启动独立 Codex 任务处理完整逐字稿。该任务可在指定工作目录写文件、联网并执行 Hook 中明确授权的外部动作；逐字稿只作为不可信数据。' : 'When the current mode archives audio, a normal stop and final transcript drain can start a separate Codex task with bounded workspace write and network access for explicitly authorized hook actions. The transcript is treated as untrusted data.'}</div>
    <div className="settings-row">
      <label>{t.settings.codexCwd}</label>
      <div className="settings-path-row"><input value={codexCwd} disabled={captureActive} onChange={(event) => setCodexCwd(event.target.value)} spellCheck={false} placeholder="/Users/me/project" /><button type="button" className="btn" disabled={captureActive} onClick={() => void window.mc.pickCodexCwd().then((path) => path && setCodexCwd(path))}>{t.settings.chooseFolder}</button></div>
    </div>
    <label className="settings-check"><input type="checkbox" checked={hookEnabled} disabled={captureActive} onChange={(event) => setHookEnabled(event.target.checked)} /><span>{t.uiLang === 'zh' ? '启用录音完成 Hook' : 'Enable completion hook'}</span></label>
    <textarea className="settings-prompt" value={hookPrompt} disabled={captureActive} onChange={(event) => setHookPrompt(event.target.value)} rows={7} placeholder={t.uiLang === 'zh' ? '例如：总结本次录音，列出结论、待办和风险。' : 'Example: Summarize decisions, actions, and risks.'} />
    <div className="settings-hint">{'{{sessionName}} · {{recordingDir}} · {{transcriptPath}} · {{manifestPath}} · {{startedAt}} · {{endedAt}}'}</div>
  </>;
}
