import { useState } from 'react';
import type {
  AnswerProvider,
  AudioInputConfig,
  AsrLanguage,
  CaptureAppInfo,
  FontScale,
  KbSlot,
  PublicSettings,
  SceneMode,
  ThemeMode,
  UiLang,
} from '../../shared/protocol';
import { INTERVIEW_SYSTEM_PROMPT, MEETING_SYSTEM_PROMPT } from '../../shared/promptPresets';
import { INTERVIEW_UPLOAD_LABELS, sceneAllowsInterviewMaterials } from '../../shared/sceneContext';
import { useT } from '../i18n';

/** provider presets: pick to auto-fill base URL + a sensible model.
 * Labels are bilingual — the UI language picks which one renders. */
const TEXT_PRESETS: { zh: string; en: string; baseUrl: string; model: string }[] = [
  {
    zh: 'DeepSeek 快速·非思考 (deepseek-chat)',
    en: 'DeepSeek fast · non-thinking (deepseek-chat)',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    zh: 'DeepSeek 思考·v4-flash',
    en: 'DeepSeek thinking · v4-flash',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-v4-flash',
  },
  {
    zh: 'DeepSeek 深度·v4-pro',
    en: 'DeepSeek deep · v4-pro',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-v4-pro',
  },
  {
    zh: 'MiMo 快速 (mimo-v2.5-pro)',
    en: 'MiMo fast (mimo-v2.5-pro)',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    model: 'mimo-v2.5-pro',
  },
];
const VISION_PRESETS: { zh: string; en: string; baseUrl: string; model: string; proxy: string }[] = [
  { zh: 'MiMo', en: 'MiMo', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5', proxy: '' },
  {
    zh: 'Gemini',
    en: 'Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    proxy: '127.0.0.1:7897',
  },
];
const CLOUD_ASR_PRESETS: { zh: string; en: string; baseUrl: string; model: string }[] = [
  { zh: 'MiMo', en: 'MiMo', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-asr' },
];
/** cloud streaming presets (backend 'cloud-realtime'; local streaming is its own backend) */
const REALTIME_ASR_PRESETS: { zh: string; en: string; baseUrl: string; model: string }[] = [
  {
    zh: '豆包语音 2.0（双向流式优化版）',
    en: 'Doubao Speech 2.0 (optimized duplex streaming)',
    baseUrl: 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async',
    model: 'volc.seedasr.sauc.duration',
  },
  {
    zh: '阿里云 fun-asr-realtime（中英双优，逐字丝滑）',
    en: 'Aliyun fun-asr-realtime (great zh+en, word-by-word)',
    baseUrl: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
    model: 'fun-asr-realtime',
  },
  {
    zh: '阿里云 paraformer-realtime-v2',
    en: 'Aliyun paraformer-realtime-v2',
    baseUrl: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
    model: 'paraformer-realtime-v2',
  },
];
/** local streaming models (backend 'local-realtime'; endpoint is fixed) */
const LOCAL_REALTIME_MODELS: { value: string; zh: string; en: string }[] = [
  { value: 'fun-asr-nano', zh: 'Fun-ASR-Nano（中英+标点，推荐）', en: 'Fun-ASR-Nano (zh+en, punctuation; recommended)' },
  {
    value: 'paraformer-zh-streaming',
    zh: 'paraformer 流式（纯中文，字幕更跟手）',
    en: 'paraformer streaming (Chinese-only, snappier captions)',
  },
];

type SettingsTab = 'answer' | 'vision' | 'asr' | 'audio' | 'recording' | 'appearance' | 'hotkeys';

/**
 * BYOK settings (R7): OpenAI-compatible providers for text / vision / cloud
 * ASR, plus transcription language and hotkey. API keys are write-only — we
 * only ever display whether one is set.
 */
export function SettingsPanel({
  settings,
  mics,
  audioApps,
  onRefreshAudioApps,
  captureActive,
  resumeName,
  resumeChars,
  jdName,
  jdChars,
  notice,
  onPickKb,
  onClearKb,
  onSaved,
  onClose,
}: {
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
  onSaved: (s: PublicSettings) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [activeTab, setActiveTab] = useState<SettingsTab>('answer');
  const [answerProvider, setAnswerProvider] = useState<AnswerProvider>(settings.llm.provider ?? 'codex');
  const [baseUrl, setBaseUrl] = useState(settings.llm.baseUrl);
  const [model, setModel] = useState(settings.llm.model);
  const [systemPrompt, setSystemPrompt] = useState(settings.llm.systemPrompt);
  const [scene, setScene] = useState<SceneMode>(settings.llm.scene ?? 'meeting');
  const [apiKey, setApiKey] = useState('');
  const [language, setLanguage] = useState<AsrLanguage>(settings.asr.language);
  const [hotkey, setHotkey] = useState(settings.ui.hotkeyToggle);
  const [visionBaseUrl, setVisionBaseUrl] = useState(settings.vision.baseUrl ?? '');
  const [visionProvider, setVisionProvider] = useState<AnswerProvider>(settings.vision.provider ?? 'codex');
  const [visionModel, setVisionModel] = useState(settings.vision.model ?? '');
  const [visionApiKey, setVisionApiKey] = useState('');
  const [visionProxy, setVisionProxy] = useState(settings.vision.proxyUrl ?? '');
  const [asrBackend, setAsrBackend] = useState<'local' | 'cloud' | 'cloud-realtime' | 'local-realtime' | 'doubao-ime'>(
    settings.asr.backend,
  );
  const [cloudBaseUrl, setCloudBaseUrl] = useState(settings.asr.cloud.baseUrl ?? '');
  const [cloudModel, setCloudModel] = useState(settings.asr.cloud.model ?? '');
  const [cloudApiKey, setCloudApiKey] = useState('');
  const [rtBaseUrl, setRtBaseUrl] = useState(settings.asr.realtime.baseUrl ?? '');
  const [rtModel, setRtModel] = useState(settings.asr.realtime.model ?? '');
  const [rtApiKey, setRtApiKey] = useState('');
  const [rtLocalModel, setRtLocalModel] = useState(settings.asr.localRealtime.model ?? 'fun-asr-nano');
  const [hotkeyShot, setHotkeyShot] = useState(settings.ui.hotkeyShot);
  const [fontScale, setFontScale] = useState<FontScale>(settings.ui.fontScale ?? 'medium');
  const [theme, setTheme] = useState<ThemeMode>(settings.ui.theme ?? 'dark');
  const [uiLang, setUiLang] = useState<UiLang>(settings.ui.lang);
  const [opacity, setOpacity] = useState(settings.ui.opacity ?? 0.94);
  const [showHud, setShowHud] = useState(settings.ui.showHud);
  const [stealth, setStealth] = useState(settings.ui.stealth);
  const [codexCwd, setCodexCwd] = useState(settings.llm.codex.cwd ?? '');
  const [codexReuseThread, setCodexReuseThread] = useState(settings.llm.codex.reuseThread ?? true);
  const [recordingEnabled, setRecordingEnabled] = useState(settings.recording.enabled);
  const [recordingDir, setRecordingDir] = useState(settings.recording.directory ?? '');
  const [hookEnabled, setHookEnabled] = useState(settings.recording.codexHook?.enabled ?? false);
  const [hookPrompt, setHookPrompt] = useState(settings.recording.codexHook?.prompt ?? '');
  const [audioInputs, setAudioInputs] = useState<AudioInputConfig[]>(settings.audio.inputs);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  /** preset display name in the current UI language */
  const name = (p: { zh: string; en: string }) => (t.uiLang === 'zh' ? p.zh : p.en);

  const save = async () => {
    setSaving(true);
    setSaveError('');
    try {
      const next = await window.mc.setSettings({
        llm: {
          provider: answerProvider,
          baseUrl: baseUrl.trim(),
          model: model.trim(),
          systemPrompt: systemPrompt.trim() || (scene === 'meeting' ? MEETING_SYSTEM_PROMPT : INTERVIEW_SYSTEM_PROMPT),
          scene,
          codex: { cwd: codexCwd.trim(), reuseThread: codexReuseThread },
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        },
        vision: {
          provider: visionProvider,
          baseUrl: visionBaseUrl.trim(),
          model: visionModel.trim(),
          proxyUrl: visionProxy.trim(),
          ...(visionApiKey.trim() ? { apiKey: visionApiKey.trim() } : {}),
        },
        asr: {
          language,
          backend: asrBackend,
          cloud: {
            baseUrl: cloudBaseUrl.trim(),
            model: cloudModel.trim(),
            ...(cloudApiKey.trim() ? { apiKey: cloudApiKey.trim() } : {}),
          },
          realtime: {
            baseUrl: rtBaseUrl.trim(),
            model: rtModel.trim(),
            ...(rtApiKey.trim() ? { apiKey: rtApiKey.trim() } : {}),
          },
          localRealtime: { model: rtLocalModel },
        },
        ui: {
          hotkeyToggle: hotkey.trim(),
          hotkeyShot: hotkeyShot.trim(),
          opacity,
          fontScale,
          theme,
          lang: uiLang,
          showHud,
          stealth,
        },
        audio: { inputs: audioInputs },
        recording: {
          enabled: recordingEnabled,
          directory: recordingDir.trim(),
          codexHook: { enabled: hookEnabled, prompt: hookPrompt.trim() },
        },
      });
      onSaved(next);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const keyState = (set: boolean) => (set ? t.settings.keySet : t.settings.keyUnset);
  const patchAudioInput = (id: string, patch: Partial<AudioInputConfig>) => {
    setAudioInputs((items) => items.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };
  const addAudioInput = (kind: AudioInputConfig['kind']) => {
    const id = `${kind}-${Date.now()}-${audioInputs.length + 1}`;
    const role = kind === 'microphone' ? 'me' : 'them';
    const app = audioApps[0];
    setAudioInputs((items) => [
      ...items,
      {
        id,
        kind,
        role,
        enabled: true,
        label: role === 'me' ? '我' : kind === 'application' && app ? app.name : '对方',
        ...(kind === 'application' && app
          ? { appBundleId: app.bundleId, appName: app.name }
          : {}),
      },
    ]);
  };

  const tabs: { id: SettingsTab; label: string }[] = [
    { id: 'answer', label: t.settings.tabAnswer },
    { id: 'vision', label: t.settings.tabVision },
    { id: 'asr', label: t.settings.tabAsr },
    { id: 'audio', label: t.uiLang === 'zh' ? '音频输入' : 'Audio inputs' },
    { id: 'recording', label: t.settings.tabRecording },
    { id: 'appearance', label: t.settings.tabAppearance },
    { id: 'hotkeys', label: t.settings.tabHotkeys },
  ];

  return (
    <div className="settings">
      <nav className="settings-tabs" aria-label={t.settings.tabsLabel}>
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={activeTab === tab.id ? 'settings-tab is-active' : 'settings-tab'}
            onClick={() => {
              setActiveTab(tab.id);
              if (tab.id === 'audio') onRefreshAudioApps();
            }}
          >
            {tab.label}
          </button>
        ))}
      </nav>
      <div className="settings-main">
        <div className="settings-scroll">
      {activeTab === 'answer' && (
        <>
      <div className="settings-section">{t.settings.textSection}</div>
      <div className="settings-row">
        <label>{t.settings.answerProvider}</label>
        <div className="settings-segmented">
          <button
            type="button"
            className={answerProvider === 'api' ? 'is-active' : ''}
            onClick={() => setAnswerProvider('api')}
          >
            {t.settings.providerApi}
          </button>
          <button
            type="button"
            className={answerProvider === 'codex' ? 'is-active' : ''}
            onClick={() => setAnswerProvider('codex')}
          >
            {t.settings.providerCodex}
          </button>
        </div>
      </div>
      {answerProvider === 'api' && (
        <>
      <div className="settings-row">
        <label>{t.settings.presetLabel}</label>
        <select
          value=""
          onChange={(e) => {
            const p = TEXT_PRESETS[Number(e.target.value)];
            if (p) {
              setBaseUrl(p.baseUrl);
              setModel(p.model);
            }
          }}
        >
          <option value="">{t.settings.presetPick}</option>
          {TEXT_PRESETS.map((p, i) => (
            <option key={p.model + p.baseUrl} value={i}>
              {name(p)}
            </option>
          ))}
        </select>
      </div>
      <div className="settings-row">
        <label>{t.settings.baseUrl}</label>
        <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} spellCheck={false} />
      </div>
      <div className="settings-row">
        <label>{t.settings.model}</label>
        <input value={model} onChange={(e) => setModel(e.target.value)} spellCheck={false} />
      </div>
      <div className="settings-row">
        <label>
          {t.settings.apiKey} {keyState(settings.llm.apiKeySet)}
        </label>
        <input
          type="password"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder={settings.llm.apiKeySet ? t.settings.keyKeepPlaceholder : 'sk-...'}
        />
      </div>
        </>
      )}
      {answerProvider === 'codex' && (
        <>
          <div className="settings-hint">{t.settings.codexHint}</div>
          <div className="settings-row">
            <label>{t.settings.codexCwd}</label>
            <div className="settings-path-row">
              <input
                value={codexCwd}
                onChange={(e) => setCodexCwd(e.target.value)}
                spellCheck={false}
                placeholder="/Users/me/project"
              />
              <button
                type="button"
                className="btn"
                onClick={() => void window.mc.pickCodexCwd().then((path) => path && setCodexCwd(path))}
              >
                {t.settings.chooseFolder}
              </button>
            </div>
          </div>
          <label className="settings-check">
            <input
              type="checkbox"
              checked={codexReuseThread}
              onChange={(e) => setCodexReuseThread(e.target.checked)}
            />
            <span>{t.settings.codexReuse}</span>
          </label>
          <div className="settings-hint">{t.settings.codexVisibility}</div>
        </>
      )}
      <div className="settings-section">
        {t.uiLang === 'zh' ? '问答系统提示词' : 'Q&A system prompt'}
      </div>
      <div className="settings-preset-actions">
        <button type="button" className={scene === 'interview' ? 'btn is-active' : 'btn'} onClick={() => {
          setScene('interview');
          setSystemPrompt(INTERVIEW_SYSTEM_PROMPT);
        }}>
          {t.uiLang === 'zh' ? '面试场景' : 'Interview'}
        </button>
        <button type="button" className={scene === 'meeting' ? 'btn is-active' : 'btn'} onClick={() => {
          setScene('meeting');
          setSystemPrompt(MEETING_SYSTEM_PROMPT);
        }}>
          {t.uiLang === 'zh' ? '会议场景' : 'Meeting'}
        </button>
        <button type="button" className={scene === 'custom' ? 'btn is-active' : 'btn'} onClick={() => setScene('custom')}>
          {t.uiLang === 'zh' ? '自定义场景' : 'Custom'}
        </button>
      </div>
      <textarea
        className="settings-prompt"
        value={systemPrompt}
        onChange={(event) => setSystemPrompt(event.target.value)}
        rows={8}
        placeholder={t.uiLang === 'zh' ? '设置普通问答、持续答、自由提问和截图提问共同使用的场景指令' : 'Scene instruction shared by all Q&A modes'}
      />
      {sceneAllowsInterviewMaterials(scene) && (
        <>
          <div className="settings-section">{t.uiLang === 'zh' ? '面试材料' : 'Interview materials'}</div>
          <div className="settings-hint">
            {t.uiLang === 'zh'
              ? '材料仅保存在当前问答会话，并只在面试场景参与普通问答、截图提问和录音完成 Hook。'
              : 'Materials stay in the current Q&A session and are used only in interview mode.'}
          </div>
          <div className="settings-material-row">
            <div className="settings-material-slot">
              <button type="button" className="btn" onClick={() => onPickKb('resume')}>
                {t.uiLang === 'zh' ? INTERVIEW_UPLOAD_LABELS.resume : 'Upload resume'}
              </button>
              {resumeName && (
                <>
                  <span className="settings-hint">{resumeName} · {resumeChars ?? 0} chars</span>
                  <button type="button" className="btn" onClick={() => onClearKb('resume')}>×</button>
                </>
              )}
            </div>
            <div className="settings-material-slot">
              <button type="button" className="btn" onClick={() => onPickKb('jd')}>
                {t.uiLang === 'zh' ? INTERVIEW_UPLOAD_LABELS.jd : 'Upload JD'}
              </button>
              {jdName && (
                <>
                  <span className="settings-hint">{jdName} · {jdChars ?? 0} chars</span>
                  <button type="button" className="btn" onClick={() => onClearKb('jd')}>×</button>
                </>
              )}
            </div>
          </div>
          {notice && <div className="settings-error">{notice}</div>}
        </>
      )}
        </>
      )}

      {activeTab === 'vision' && (
        <>
      <div className="settings-section">{t.settings.visionSection}</div>
      <div className="settings-hint">{t.settings.visionHint}</div>
      <div className="settings-row">
        <label>{t.settings.visionProvider}</label>
        <div className="settings-segmented">
          <button
            type="button"
            className={visionProvider === 'api' ? 'is-active' : ''}
            onClick={() => setVisionProvider('api')}
          >
            {t.settings.providerApi}
          </button>
          <button
            type="button"
            className={visionProvider === 'codex' ? 'is-active' : ''}
            onClick={() => setVisionProvider('codex')}
          >
            {t.settings.providerCodex}
          </button>
        </div>
      </div>
      {visionProvider === 'codex' ? (
        <>
          <div className="settings-hint">{t.settings.visionCodexHint}</div>
          <div className="settings-row">
            <label>{t.settings.codexCwd}</label>
            <div className="settings-path-row">
              <input
                value={codexCwd}
                onChange={(e) => setCodexCwd(e.target.value)}
                spellCheck={false}
                placeholder="/Users/me/project"
              />
              <button
                type="button"
                className="btn"
                onClick={() => void window.mc.pickCodexCwd().then((path) => path && setCodexCwd(path))}
              >
                {t.settings.chooseFolder}
              </button>
            </div>
          </div>
          <label className="settings-check">
            <input
              type="checkbox"
              checked={codexReuseThread}
              onChange={(e) => setCodexReuseThread(e.target.checked)}
            />
            <span>{t.settings.codexReuse}</span>
          </label>
          <div className="settings-hint">{t.settings.codexVisibility}</div>
        </>
      ) : (
        <>
      <div className="settings-row">
        <label>{t.settings.visionPreset}</label>
        <select
          value=""
          onChange={(e) => {
            const p = VISION_PRESETS[Number(e.target.value)];
            if (p) {
              setVisionBaseUrl(p.baseUrl);
              setVisionModel(p.model);
              setVisionProxy(p.proxy);
            }
          }}
        >
          <option value="">{t.settings.presetPick}</option>
          {VISION_PRESETS.map((p, i) => (
            <option key={p.model + p.baseUrl} value={i}>
              {name(p)}
            </option>
          ))}
        </select>
      </div>
      <div className="settings-row">
        <label>{t.settings.visionBaseUrl}</label>
        <input
          value={visionBaseUrl}
          onChange={(e) => setVisionBaseUrl(e.target.value)}
          spellCheck={false}
          placeholder={t.settings.visionBaseUrlPlaceholder}
        />
      </div>
      <div className="settings-row">
        <label>{t.settings.visionModel}</label>
        <input value={visionModel} onChange={(e) => setVisionModel(e.target.value)} spellCheck={false} />
      </div>
      <div className="settings-row">
        <label>
          {t.settings.visionApiKey} {keyState(settings.vision.apiKeySet)}
        </label>
        <input
          type="password"
          value={visionApiKey}
          onChange={(e) => setVisionApiKey(e.target.value)}
          placeholder={settings.vision.apiKeySet ? t.settings.keyKeepPlaceholder : ''}
        />
      </div>
      <div className="settings-row">
        <label>{t.settings.visionProxy}</label>
        <input
          value={visionProxy}
          onChange={(e) => setVisionProxy(e.target.value)}
          spellCheck={false}
          placeholder={t.settings.visionProxyPlaceholder}
        />
      </div>
        </>
      )}
        </>
      )}

      {activeTab === 'asr' && (
        <>
      <div className="settings-section">{t.settings.asrSection}</div>
      {window.mc.platform === 'darwin' && (
        <div className="settings-hint">{t.settings.macAudioHint}</div>
      )}
      <div className="settings-row">
        <label>{t.settings.asrBackend}</label>
        <select
          value={asrBackend}
          onChange={(e) =>
            setAsrBackend(e.target.value as 'local' | 'cloud' | 'cloud-realtime' | 'local-realtime' | 'doubao-ime')
          }
        >
          <optgroup label={t.settings.asrLocalGroup}>
            <option value="local-realtime">{t.settings.asrLocalRealtime}</option>
            <option value="local">{t.settings.asrLocalWhisper}</option>
          </optgroup>
          <optgroup label={t.settings.asrCloudGroup}>
            <option value="cloud-realtime">{t.settings.asrCloudRealtime}</option>
            <option value="cloud">{t.settings.asrCloudSeg}</option>
          </optgroup>
          <optgroup label={t.settings.asrExperimentalGroup}>
            <option value="doubao-ime">{t.settings.asrDoubaoIme}</option>
          </optgroup>
        </select>
      </div>
      {asrBackend === 'doubao-ime' && (
        <div className="settings-hint">{t.settings.asrDoubaoImeHint}</div>
      )}
      {asrBackend === 'local-realtime' && (
        <div className="settings-row">
          <label>{t.settings.localRtModel}</label>
          <select value={rtLocalModel} onChange={(e) => setRtLocalModel(e.target.value)}>
            {LOCAL_REALTIME_MODELS.map((m) => (
              <option key={m.value} value={m.value}>
                {name(m)}
              </option>
            ))}
          </select>
        </div>
      )}
      {asrBackend === 'cloud' && (
        <>
          <div className="settings-row">
            <label>{t.settings.cloudPreset}</label>
            <select
              value=""
              onChange={(e) => {
                const p = CLOUD_ASR_PRESETS[Number(e.target.value)];
                if (p) {
                  setCloudBaseUrl(p.baseUrl);
                  setCloudModel(p.model);
                }
              }}
            >
              <option value="">{t.settings.presetPick}</option>
              {CLOUD_ASR_PRESETS.map((p, i) => (
                <option key={p.model + p.baseUrl} value={i}>
                  {name(p)}
                </option>
              ))}
            </select>
          </div>
          <div className="settings-row">
            <label>{t.settings.cloudBaseUrl}</label>
            <input value={cloudBaseUrl} onChange={(e) => setCloudBaseUrl(e.target.value)} spellCheck={false} />
          </div>
          <div className="settings-row">
            <label>{t.settings.cloudModel}</label>
            <input value={cloudModel} onChange={(e) => setCloudModel(e.target.value)} spellCheck={false} />
          </div>
          <div className="settings-row">
            <label>
              {t.settings.cloudApiKey} {keyState(settings.asr.cloud.apiKeySet)}
            </label>
            <input
              type="password"
              value={cloudApiKey}
              onChange={(e) => setCloudApiKey(e.target.value)}
              placeholder={settings.asr.cloud.apiKeySet ? t.settings.keyKeepPlaceholder : ''}
            />
          </div>
        </>
      )}
      {asrBackend === 'cloud-realtime' && (
        <>
          <div className="settings-row">
            <label>{t.settings.cloudPreset}</label>
            <select
              value=""
              onChange={(e) => {
                const p = REALTIME_ASR_PRESETS[Number(e.target.value)];
                if (p) {
                  setRtBaseUrl(p.baseUrl);
                  setRtModel(p.model);
                }
              }}
            >
              <option value="">{t.settings.presetPick}</option>
              {REALTIME_ASR_PRESETS.map((p, i) => (
                <option key={p.model + p.baseUrl} value={i}>
                  {name(p)}
                </option>
              ))}
            </select>
          </div>
          <div className="settings-row">
            <label>{t.settings.rtBaseUrl}</label>
            <input value={rtBaseUrl} onChange={(e) => setRtBaseUrl(e.target.value)} spellCheck={false} />
          </div>
          <div className="settings-row">
            <label>{t.settings.rtModel}</label>
            <input value={rtModel} onChange={(e) => setRtModel(e.target.value)} spellCheck={false} />
          </div>
          <div className="settings-row">
            <label>
              {t.settings.rtApiKey} {keyState(settings.asr.realtime.apiKeySet)}
            </label>
            <input
              type="password"
              value={rtApiKey}
              onChange={(e) => setRtApiKey(e.target.value)}
              placeholder={settings.asr.realtime.apiKeySet ? t.settings.keyKeepPlaceholder : ''}
            />
          </div>
        </>
      )}
      <div className="settings-row">
        <label>{t.settings.asrLanguage}</label>
        <select value={language} onChange={(e) => setLanguage(e.target.value as AsrLanguage)}>
          <option value="auto">{t.settings.asrLangAuto}</option>
          <option value="chinese">{t.settings.asrLangZh}</option>
          <option value="english">{t.settings.asrLangEn}</option>
        </select>
      </div>
        </>
      )}

      {activeTab === 'audio' && (
        <>
          <div className="settings-section">{t.uiLang === 'zh' ? '音频输入来源' : 'Audio input sources'}</div>
          <div className="settings-hint">
            {captureActive
              ? (t.uiLang === 'zh' ? '录音进行中，停止后才能修改输入。' : 'Stop recording before changing inputs.')
              : (t.uiLang === 'zh' ? '可同时启用多个来源；每个来源独立录音和识别。' : 'Enable multiple independently recorded and transcribed sources.')}
          </div>
          <div className="audio-input-actions">
            <button type="button" className="btn" disabled={captureActive} onClick={() => addAudioInput('system')}>
              + {t.uiLang === 'zh' ? '系统声音' : 'System audio'}
            </button>
            <button type="button" className="btn" disabled={captureActive} onClick={() => addAudioInput('microphone')}>
              + {t.uiLang === 'zh' ? '麦克风' : 'Microphone'}
            </button>
            <button type="button" className="btn" disabled={captureActive} onClick={() => addAudioInput('input')}>
              + {t.uiLang === 'zh' ? '输入设备' : 'Input device'}
            </button>
            {window.mc.platform === 'darwin' && (
              <button
                type="button"
                className="btn"
                disabled={captureActive}
                onClick={() => { onRefreshAudioApps(); addAudioInput('application'); }}
              >
                + {t.uiLang === 'zh' ? '应用声音' : 'Application'}
              </button>
            )}
            {window.mc.platform === 'darwin' && (
              <button type="button" className="btn" onClick={onRefreshAudioApps}>
                {t.uiLang === 'zh' ? '刷新应用' : 'Refresh apps'}
              </button>
            )}
          </div>
          <div className="audio-input-list">
            {audioInputs.map((input) => (
              <div className="audio-input-card" key={input.id}>
                <label className="settings-check audio-input-enabled">
                  <input
                    type="checkbox"
                    checked={input.enabled}
                    disabled={captureActive}
                    onChange={(event) => patchAudioInput(input.id, { enabled: event.target.checked })}
                  />
                  <span>{t.uiLang === 'zh' ? '启用' : 'Enabled'}</span>
                </label>
                <select
                  value={input.kind}
                  disabled={captureActive}
                  onChange={(event) => patchAudioInput(input.id, { kind: event.target.value as AudioInputConfig['kind'] })}
                >
                  <option value="system">{t.uiLang === 'zh' ? '系统声音' : 'System audio'}</option>
                  <option value="application">{t.uiLang === 'zh' ? '应用声音' : 'Application audio'}</option>
                  <option value="input">{t.uiLang === 'zh' ? '输入设备' : 'Input device'}</option>
                  <option value="microphone">{t.uiLang === 'zh' ? '麦克风' : 'Microphone'}</option>
                </select>
                {(input.kind === 'input' || input.kind === 'microphone') && (
                  <select
                    value={input.deviceId ?? ''}
                    disabled={captureActive}
                    onChange={(event) => patchAudioInput(input.id, { deviceId: event.target.value || undefined })}
                  >
                    <option value="">{t.uiLang === 'zh' ? '系统默认输入' : 'Default input'}</option>
                    {mics.map((mic) => (
                      <option value={mic.deviceId} key={mic.deviceId}>{mic.label || mic.deviceId}</option>
                    ))}
                  </select>
                )}
                {input.kind === 'application' && (
                  <select
                    value={input.appBundleId ?? ''}
                    disabled={captureActive}
                    onChange={(event) => {
                      const app = audioApps.find((item) => item.bundleId === event.target.value);
                      patchAudioInput(input.id, {
                        appBundleId: app?.bundleId,
                        appName: app?.name,
                        ...(app && (input.label === '对方' || !input.label) ? { label: app.name } : {}),
                      });
                    }}
                  >
                    <option value="">{t.uiLang === 'zh' ? '选择正在运行的应用' : 'Choose a running app'}</option>
                    {input.appBundleId && !audioApps.some((app) => app.bundleId === input.appBundleId) && (
                      <option value={input.appBundleId}>{input.appName || input.appBundleId}</option>
                    )}
                    {audioApps.map((app) => <option value={app.bundleId} key={app.bundleId}>{app.name}</option>)}
                  </select>
                )}
                <input
                  value={input.label}
                  disabled={captureActive}
                  onChange={(event) => patchAudioInput(input.id, { label: event.target.value })}
                  placeholder={t.uiLang === 'zh' ? '显示标签' : 'Display label'}
                />
                <select
                  value={input.role}
                  disabled={captureActive}
                  onChange={(event) => patchAudioInput(input.id, { role: event.target.value as 'them' | 'me' })}
                >
                  <option value="them">{t.uiLang === 'zh' ? '对方' : 'Them'}</option>
                  <option value="me">{t.uiLang === 'zh' ? '我' : 'Me'}</option>
                </select>
                <button
                  type="button"
                  className="btn btn-close"
                  disabled={captureActive}
                  onClick={() => setAudioInputs((items) => items.filter((item) => item.id !== input.id))}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        </>
      )}

      {activeTab === 'appearance' && (
        <>
      <div className="settings-section">{t.settings.appearanceSection}</div>
      <div className="settings-row">
        <label>{t.settings.uiLang}</label>
        <select value={uiLang} onChange={(e) => setUiLang(e.target.value as UiLang)}>
          <option value="zh">中文</option>
          <option value="en">English</option>
        </select>
      </div>
      <div className="settings-row">
        <label>{t.settings.theme}</label>
        <select value={theme} onChange={(e) => setTheme(e.target.value as ThemeMode)}>
          <option value="dark">{t.settings.themeDark}</option>
          <option value="light">{t.settings.themeLight}</option>
          <option value="system">{t.settings.themeSystem}</option>
        </select>
      </div>
      <div className="settings-row">
        <label>{t.settings.fontScaleLabel}</label>
        <select value={fontScale} onChange={(e) => setFontScale(e.target.value as FontScale)}>
          <option value="small">{t.settings.fontSmall}</option>
          <option value="medium">{t.settings.fontMedium}</option>
          <option value="large">{t.settings.fontLarge}</option>
        </select>
      </div>
      <div className="settings-row">
        <label>{t.settings.opacityLabel} · {Math.round(opacity * 100)}%</label>
        <input
          className="settings-range"
          type="range"
          min="35"
          max="100"
          step="1"
          value={Math.round(opacity * 100)}
          onChange={(e) => setOpacity(Number(e.target.value) / 100)}
        />
        <div className="settings-hint">{t.settings.opacityHint}</div>
      </div>
      <label className="settings-check">
        <input type="checkbox" checked={showHud} onChange={(event) => setShowHud(event.target.checked)} />
        <span>{t.uiLang === 'zh' ? '显示延迟 HUD' : 'Show latency HUD'}</span>
      </label>
      <label className="settings-check">
        <input type="checkbox" checked={stealth} onChange={(event) => setStealth(event.target.checked)} />
        <span>{t.uiLang === 'zh' ? '隐身（屏幕共享和录屏中隐藏窗口）' : 'Stealth (hide from screen capture)'}</span>
      </label>
        </>
      )}

      {activeTab === 'recording' && (
        <>
          <div className="settings-section">{t.settings.recordingSection}</div>
          <div className="settings-hint">{t.settings.recordingHint}</div>
          <label className="settings-check">
            <input
              type="checkbox"
              checked={recordingEnabled}
              onChange={(e) => setRecordingEnabled(e.target.checked)}
            />
            <span>{t.settings.recordingEnabled}</span>
          </label>
          <div className="settings-row">
            <label>{t.settings.recordingDir}</label>
            <div className="settings-path-row">
              <input
                value={recordingDir || settings.recording.defaultDirectory}
                readOnly
                title={recordingDir || settings.recording.defaultDirectory}
              />
              <button
                type="button"
                className="btn"
                onClick={() => void window.mc.pickRecordingDir().then((path) => path && setRecordingDir(path))}
              >
                {t.settings.chooseFolder}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => void window.mc.openRecordingDir(recordingDir || settings.recording.defaultDirectory)}
              >
                {t.settings.openFolder}
              </button>
            </div>
          </div>
          {recordingDir && (
            <button type="button" className="btn" onClick={() => setRecordingDir('')}>
              {t.settings.useDefaultDir}
            </button>
          )}
          <div className="settings-hint">{t.settings.recordingFiles}</div>
          <div className="settings-section">{t.uiLang === 'zh' ? '录音完成 Hook' : 'Recording completion hook'}</div>
          <div className="settings-hint">
            {t.uiLang === 'zh'
              ? '正常停止录音并完成最终转写后，启动独立 Codex 任务处理完整逐字稿。该任务可在指定工作目录写文件、联网并执行 Hook 中明确授权的外部动作；逐字稿只作为不可信数据。'
              : 'After a normal stop and final transcript drain, start a separate Codex task with bounded workspace write and network access for the actions explicitly authorized by this hook. The transcript is treated as untrusted data.'}
          </div>
          <div className="settings-row">
            <label>{t.settings.codexCwd}</label>
            <div className="settings-path-row">
              <input
                value={codexCwd}
                disabled={captureActive}
                onChange={(event) => setCodexCwd(event.target.value)}
                spellCheck={false}
                placeholder="/Users/me/project"
              />
              <button
                type="button"
                className="btn"
                disabled={captureActive}
                onClick={() => void window.mc.pickCodexCwd().then((path) => path && setCodexCwd(path))}
              >
                {t.settings.chooseFolder}
              </button>
            </div>
          </div>
          <label className="settings-check">
            <input
              type="checkbox"
              checked={hookEnabled}
              disabled={captureActive}
              onChange={(event) => setHookEnabled(event.target.checked)}
            />
            <span>{t.uiLang === 'zh' ? '启用录音完成 Hook' : 'Enable completion hook'}</span>
          </label>
          <textarea
            className="settings-prompt"
            value={hookPrompt}
            disabled={captureActive}
            onChange={(event) => setHookPrompt(event.target.value)}
            rows={7}
            placeholder={t.uiLang === 'zh' ? '例如：总结本次录音，列出结论、待办和风险。' : 'Example: Summarize decisions, actions, and risks.'}
          />
          <div className="settings-hint">
            {'{{sessionName}} · {{recordingDir}} · {{transcriptPath}} · {{manifestPath}} · {{startedAt}} · {{endedAt}}'}
          </div>
        </>
      )}

      {activeTab === 'hotkeys' && (
        <>
      <div className="settings-section">{t.settings.otherSection}</div>
      <div className="settings-hint">{t.settings.otherHint}</div>
      <div className="settings-row">
        <label>{t.settings.hotkeyToggle}</label>
        <input value={hotkey} onChange={(e) => setHotkey(e.target.value)} spellCheck={false} />
      </div>
      <div className="settings-row">
        <label>{t.settings.hotkeyShot}</label>
        <input value={hotkeyShot} onChange={(e) => setHotkeyShot(e.target.value)} spellCheck={false} />
      </div>
        </>
      )}
        </div>
      <div className="settings-actions">
        {saveError && <div className="settings-error">{saveError}</div>}
        <button className="btn btn-primary" onClick={() => void save()} disabled={saving}>
          {saving ? t.settings.saving : t.settings.save}
        </button>
        <button className="btn" onClick={onClose}>
          {t.settings.cancel}
        </button>
      </div>
      </div>
    </div>
  );
}
