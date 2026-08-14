import {
  CODEX_MODELS,
  CODEX_REASONING_EFFORTS,
} from '../../../shared/protocol';
import type {
  AsrLanguage,
  CodexModel,
  CodexReasoningEffort,
  KbSlot,
  PublicSettings,
} from '../../../shared/protocol';
import { INTERVIEW_SYSTEM_PROMPT, MEETING_SYSTEM_PROMPT } from '../../../shared/promptPresets';
import { INTERVIEW_UPLOAD_LABELS, sceneAllowsInterviewMaterials } from '../../../shared/sceneContext';
import { useT } from '../../i18n';
import type { SettingsDraft } from './useSettingsDraft';
import {
  CLOUD_ASR_PRESETS,
  LOCAL_REALTIME_MODELS,
  REALTIME_ASR_PRESETS,
  TEXT_PRESETS,
  VISION_PRESETS,
} from './presets';

interface BaseProps {
  settings: PublicSettings;
  draft: SettingsDraft;
}

interface AnswerProps extends BaseProps {
  resumeName?: string;
  resumeChars?: number;
  jdName?: string;
  jdChars?: number;
  notice?: string | null;
  onPickKb: (slot: KbSlot) => void;
  onClearKb: (slot: KbSlot) => void;
}

export function AnswerSettings({ settings, draft, ...materials }: AnswerProps) {
  const t = useT();
  const name = (preset: { zh: string; en: string }) => t.uiLang === 'zh' ? preset.zh : preset.en;
  const keyState = (set: boolean) => set ? t.settings.keySet : t.settings.keyUnset;
  const {
    answerProvider, setAnswerProvider, baseUrl, setBaseUrl, model, setModel, apiKey, setApiKey,
    codexCwd, setCodexCwd, codexReuseThread, setCodexReuseThread,
    scene, setScene, systemPrompt, setSystemPrompt,
  } = draft;
  return <>
    <div className="settings-section">{t.settings.textSection}</div>
    <div className="settings-row">
      <label>{t.settings.answerProvider}</label>
      <div className="settings-segmented">
        <button type="button" className={answerProvider === 'api' ? 'is-active' : ''} onClick={() => setAnswerProvider('api')}>{t.settings.providerApi}</button>
        <button type="button" className={answerProvider === 'codex' ? 'is-active' : ''} onClick={() => setAnswerProvider('codex')}>{t.settings.providerCodex}</button>
      </div>
    </div>
    {answerProvider === 'api' && <>
      <div className="settings-row">
        <label>{t.settings.presetLabel}</label>
        <select value="" onChange={(event) => {
          const preset = TEXT_PRESETS[Number(event.target.value)];
          if (preset) { setBaseUrl(preset.baseUrl); setModel(preset.model); }
        }}>
          <option value="">{t.settings.presetPick}</option>
          {TEXT_PRESETS.map((preset, index) => <option key={preset.model + preset.baseUrl} value={index}>{name(preset)}</option>)}
        </select>
      </div>
      <div className="settings-row"><label>{t.settings.baseUrl}</label><input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} spellCheck={false} /></div>
      <div className="settings-row"><label>{t.settings.model}</label><input value={model} onChange={(event) => setModel(event.target.value)} spellCheck={false} /></div>
      <div className="settings-row">
        <label>{t.settings.apiKey} {keyState(settings.llm.apiKeySet)}</label>
        <input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={settings.llm.apiKeySet ? t.settings.keyKeepPlaceholder : 'sk-...'} />
      </div>
    </>}
    {answerProvider === 'codex' && <CodexSettings draft={draft} hint={t.settings.codexHint} />}
    <div className="settings-section">{t.uiLang === 'zh' ? '问答系统提示词' : 'Q&A system prompt'}</div>
    <div className="settings-preset-actions">
      <button type="button" className={scene === 'interview' ? 'btn is-active' : 'btn'} onClick={() => { setScene('interview'); setSystemPrompt(INTERVIEW_SYSTEM_PROMPT); }}>{t.uiLang === 'zh' ? '面试场景' : 'Interview'}</button>
      <button type="button" className={scene === 'meeting' ? 'btn is-active' : 'btn'} onClick={() => { setScene('meeting'); setSystemPrompt(MEETING_SYSTEM_PROMPT); }}>{t.uiLang === 'zh' ? '会议场景' : 'Meeting'}</button>
      <button type="button" className={scene === 'custom' ? 'btn is-active' : 'btn'} onClick={() => setScene('custom')}>{t.uiLang === 'zh' ? '自定义场景' : 'Custom'}</button>
    </div>
    <textarea className="settings-prompt" value={systemPrompt} onChange={(event) => setSystemPrompt(event.target.value)} rows={8} placeholder={t.uiLang === 'zh' ? '设置普通问答、持续答、自由提问和截图提问共同使用的场景指令' : 'Scene instruction shared by all Q&A modes'} />
    {sceneAllowsInterviewMaterials(scene) && <>
      <div className="settings-section">{t.uiLang === 'zh' ? '面试材料' : 'Interview materials'}</div>
      <div className="settings-hint">{t.uiLang === 'zh' ? '材料仅保存在当前问答会话，并只在面试场景参与普通问答、截图提问和录音完成 Hook。' : 'Materials stay in the current Q&A session and are used only in interview mode.'}</div>
      <div className="settings-material-row">
        <MaterialSlot slot="resume" name={materials.resumeName} chars={materials.resumeChars} onPick={materials.onPickKb} onClear={materials.onClearKb} />
        <MaterialSlot slot="jd" name={materials.jdName} chars={materials.jdChars} onPick={materials.onPickKb} onClear={materials.onClearKb} />
      </div>
      {materials.notice && <div className="settings-error">{materials.notice}</div>}
    </>}
  </>;
}

function MaterialSlot({ slot, name, chars, onPick, onClear }: {
  slot: KbSlot;
  name?: string;
  chars?: number;
  onPick: (slot: KbSlot) => void;
  onClear: (slot: KbSlot) => void;
}) {
  const t = useT();
  return <div className="settings-material-slot">
    <button type="button" className="btn" onClick={() => onPick(slot)}>{t.uiLang === 'zh' ? INTERVIEW_UPLOAD_LABELS[slot] : slot === 'resume' ? 'Upload resume' : 'Upload JD'}</button>
    {name && <><span className="settings-hint">{name} · {chars ?? 0} chars</span><button type="button" className="btn" onClick={() => onClear(slot)}>×</button></>}
  </div>;
}

function CodexSettings({ draft, hint }: { draft: SettingsDraft; hint: string }) {
  const t = useT();
  const zh = t.uiLang === 'zh';
  const modelLabel = (model: CodexModel) => ({
    'gpt-5.6-luna': zh ? 'Luna（速度优先）' : 'Luna (speed)',
    'gpt-5.6-terra': zh ? 'Terra（均衡）' : 'Terra (balanced)',
    'gpt-5.6-sol': zh ? 'Sol（能力优先）' : 'Sol (capability)',
  })[model];
  const reasoningLabel = (effort: CodexReasoningEffort) => ({
    low: zh ? '低' : 'Low',
    medium: zh ? '中' : 'Medium',
    high: zh ? '高' : 'High',
    xhigh: zh ? '超高' : 'Extra high',
    max: zh ? '最大' : 'Maximum',
  })[effort];
  return <>
    <div className="settings-hint">{hint}</div>
    <div className="settings-row">
      <label>{zh ? 'Codex 模型' : 'Codex model'}</label>
      <select value={draft.codexModel} onChange={(event) => draft.setCodexModel(event.target.value as CodexModel)}>
        {CODEX_MODELS.map((model) => <option key={model} value={model}>{modelLabel(model)} · {model}</option>)}
      </select>
    </div>
    <div className="settings-row">
      <label>{zh ? '推理强度' : 'Reasoning effort'}</label>
      <select value={draft.codexReasoningEffort} onChange={(event) => draft.setCodexReasoningEffort(event.target.value as CodexReasoningEffort)}>
        {CODEX_REASONING_EFFORTS.map((effort) => <option key={effort} value={effort}>{reasoningLabel(effort)}</option>)}
      </select>
    </div>
    <div className="settings-row">
      <label>{t.settings.codexCwd}</label>
      <div className="settings-path-row">
        <input value={draft.codexCwd} onChange={(event) => draft.setCodexCwd(event.target.value)} spellCheck={false} placeholder="/Users/me/project" />
        <button type="button" className="btn" onClick={() => void window.mc.pickCodexCwd().then((path) => path && draft.setCodexCwd(path))}>{t.settings.chooseFolder}</button>
      </div>
    </div>
    <label className="settings-check"><input type="checkbox" checked={draft.codexReuseThread} onChange={(event) => draft.setCodexReuseThread(event.target.checked)} /><span>{t.settings.codexReuse}</span></label>
    <div className="settings-hint">{t.settings.codexVisibility}</div>
  </>;
}

export function VisionSettings({ settings, draft }: BaseProps) {
  const t = useT();
  const name = (preset: { zh: string; en: string }) => t.uiLang === 'zh' ? preset.zh : preset.en;
  const { visionProvider, setVisionProvider, visionBaseUrl, setVisionBaseUrl, visionModel, setVisionModel, visionApiKey, setVisionApiKey, visionProxy, setVisionProxy } = draft;
  return <>
    <div className="settings-section">{t.settings.visionSection}</div>
    <div className="settings-hint">{t.settings.visionHint}</div>
    <div className="settings-row">
      <label>{t.settings.visionProvider}</label>
      <div className="settings-segmented">
        <button type="button" className={visionProvider === 'api' ? 'is-active' : ''} onClick={() => setVisionProvider('api')}>{t.settings.providerApi}</button>
        <button type="button" className={visionProvider === 'codex' ? 'is-active' : ''} onClick={() => setVisionProvider('codex')}>{t.settings.providerCodex}</button>
      </div>
    </div>
    {visionProvider === 'codex' ? <CodexSettings draft={draft} hint={t.settings.visionCodexHint} /> : <>
      <div className="settings-row">
        <label>{t.settings.visionPreset}</label>
        <select value="" onChange={(event) => {
          const preset = VISION_PRESETS[Number(event.target.value)];
          if (preset) { setVisionBaseUrl(preset.baseUrl); setVisionModel(preset.model); setVisionProxy(preset.proxy); }
        }}>
          <option value="">{t.settings.presetPick}</option>
          {VISION_PRESETS.map((preset, index) => <option key={preset.model + preset.baseUrl} value={index}>{name(preset)}</option>)}
        </select>
      </div>
      <div className="settings-row"><label>{t.settings.visionBaseUrl}</label><input value={visionBaseUrl} onChange={(event) => setVisionBaseUrl(event.target.value)} spellCheck={false} placeholder={t.settings.visionBaseUrlPlaceholder} /></div>
      <div className="settings-row"><label>{t.settings.visionModel}</label><input value={visionModel} onChange={(event) => setVisionModel(event.target.value)} spellCheck={false} /></div>
      <div className="settings-row"><label>{t.settings.visionApiKey} {settings.vision.apiKeySet ? t.settings.keySet : t.settings.keyUnset}</label><input type="password" value={visionApiKey} onChange={(event) => setVisionApiKey(event.target.value)} placeholder={settings.vision.apiKeySet ? t.settings.keyKeepPlaceholder : ''} /></div>
      <div className="settings-row"><label>{t.settings.visionProxy}</label><input value={visionProxy} onChange={(event) => setVisionProxy(event.target.value)} spellCheck={false} placeholder={t.settings.visionProxyPlaceholder} /></div>
    </>}
  </>;
}

export function AsrSettings({ settings, draft }: BaseProps) {
  const t = useT();
  const name = (preset: { zh: string; en: string }) => t.uiLang === 'zh' ? preset.zh : preset.en;
  const {
    asrBackend, setAsrBackend, rtLocalModel, setRtLocalModel,
    cloudBaseUrl, setCloudBaseUrl, cloudModel, setCloudModel, cloudApiKey, setCloudApiKey,
    rtBaseUrl, setRtBaseUrl, rtModel, setRtModel, rtApiKey, setRtApiKey, language, setLanguage,
  } = draft;
  return <>
    <div className="settings-section">{t.settings.asrSection}</div>
    {window.mc.platform === 'darwin' && <div className="settings-hint">{t.settings.macAudioHint}</div>}
    <div className="settings-row">
      <label>{t.settings.asrBackend}</label>
      <select value={asrBackend} onChange={(event) => setAsrBackend(event.target.value as typeof asrBackend)}>
        <optgroup label={t.settings.asrLocalGroup}><option value="local-realtime">{t.settings.asrLocalRealtime}</option><option value="local">{t.settings.asrLocalWhisper}</option></optgroup>
        <optgroup label={t.settings.asrCloudGroup}><option value="cloud-realtime">{t.settings.asrCloudRealtime}</option><option value="cloud">{t.settings.asrCloudSeg}</option></optgroup>
        <optgroup label={t.settings.asrExperimentalGroup}><option value="doubao-ime">{t.settings.asrDoubaoIme}</option></optgroup>
      </select>
    </div>
    {asrBackend === 'doubao-ime' && <div className="settings-hint">{t.settings.asrDoubaoImeHint}</div>}
    {asrBackend === 'local-realtime' && <div className="settings-row"><label>{t.settings.localRtModel}</label><select value={rtLocalModel} onChange={(event) => setRtLocalModel(event.target.value)}>{LOCAL_REALTIME_MODELS.map((item) => <option key={item.value} value={item.value}>{name(item)}</option>)}</select></div>}
    {asrBackend === 'cloud' && <ProviderEndpoint
      presets={CLOUD_ASR_PRESETS} name={name} presetLabel={t.settings.cloudPreset}
      baseLabel={t.settings.cloudBaseUrl} modelLabel={t.settings.cloudModel} keyLabel={t.settings.cloudApiKey}
      baseUrl={cloudBaseUrl} model={cloudModel} apiKey={cloudApiKey} keySet={settings.asr.cloud.apiKeySet}
      setBaseUrl={setCloudBaseUrl} setModel={setCloudModel} setApiKey={setCloudApiKey}
    />}
    {asrBackend === 'cloud-realtime' && <ProviderEndpoint
      presets={REALTIME_ASR_PRESETS} name={name} presetLabel={t.settings.cloudPreset}
      baseLabel={t.settings.rtBaseUrl} modelLabel={t.settings.rtModel} keyLabel={t.settings.rtApiKey}
      baseUrl={rtBaseUrl} model={rtModel} apiKey={rtApiKey} keySet={settings.asr.realtime.apiKeySet}
      setBaseUrl={setRtBaseUrl} setModel={setRtModel} setApiKey={setRtApiKey}
    />}
    <div className="settings-row"><label>{t.settings.asrLanguage}</label><select value={language} onChange={(event) => setLanguage(event.target.value as AsrLanguage)}><option value="auto">{t.settings.asrLangAuto}</option><option value="chinese">{t.settings.asrLangZh}</option><option value="english">{t.settings.asrLangEn}</option></select></div>
  </>;
}

function ProviderEndpoint(props: {
  presets: { zh: string; en: string; baseUrl: string; model: string }[];
  name: (preset: { zh: string; en: string }) => string;
  presetLabel: string;
  baseLabel: string;
  modelLabel: string;
  keyLabel: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  keySet: boolean;
  setBaseUrl: (value: string) => void;
  setModel: (value: string) => void;
  setApiKey: (value: string) => void;
}) {
  const t = useT();
  return <>
    <div className="settings-row"><label>{props.presetLabel}</label><select value="" onChange={(event) => { const preset = props.presets[Number(event.target.value)]; if (preset) { props.setBaseUrl(preset.baseUrl); props.setModel(preset.model); } }}><option value="">{t.settings.presetPick}</option>{props.presets.map((preset, index) => <option key={preset.model + preset.baseUrl} value={index}>{props.name(preset)}</option>)}</select></div>
    <div className="settings-row"><label>{props.baseLabel}</label><input value={props.baseUrl} onChange={(event) => props.setBaseUrl(event.target.value)} spellCheck={false} /></div>
    <div className="settings-row"><label>{props.modelLabel}</label><input value={props.model} onChange={(event) => props.setModel(event.target.value)} spellCheck={false} /></div>
    <div className="settings-row"><label>{props.keyLabel} {props.keySet ? t.settings.keySet : t.settings.keyUnset}</label><input type="password" value={props.apiKey} onChange={(event) => props.setApiKey(event.target.value)} placeholder={props.keySet ? t.settings.keyKeepPlaceholder : ''} /></div>
  </>;
}
