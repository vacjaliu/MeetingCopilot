import { useState } from 'react';
import type {
  AnswerProvider,
  AssistantMode,
  AudioInputConfig,
  AsrLanguage,
  CaptureAppInfo,
  FontScale,
  PublicSettings,
  SceneMode,
  ThemeMode,
  UiLang,
} from '../../../shared/protocol';
import { INTERVIEW_SYSTEM_PROMPT, MEETING_SYSTEM_PROMPT } from '../../../shared/promptPresets';
import { VOICE_DEFAULT_MICROPHONE_INPUT_ID } from '../../../shared/assistantInteraction';

export function useSettingsDraft(
  settings: PublicSettings,
  audioApps: CaptureAppInfo[],
  onSaved: (settings: PublicSettings) => void,
) {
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
  const [asrBackend, setAsrBackend] = useState(settings.asr.backend);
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
  const [codexModel, setCodexModel] = useState(settings.llm.codex.model);
  const [codexReasoningEffort, setCodexReasoningEffort] = useState(settings.llm.codex.reasoningEffort);
  const [recordingDir, setRecordingDir] = useState(settings.recording.directory ?? '');
  const [hookEnabled, setHookEnabled] = useState(settings.recording.codexHook?.enabled ?? false);
  const [hookPrompt, setHookPrompt] = useState(settings.recording.codexHook?.prompt ?? '');
  const [audioInputs, setAudioInputs] = useState<AudioInputConfig[]>(settings.audio.inputs);
  const [assistantMode, setAssistantMode] = useState<AssistantMode>(settings.assistant.mode);
  const [continuousAnswerEnabled, setContinuousAnswerEnabled] = useState(settings.assistant.continuousAnswerEnabled);
  const [voiceMicrophoneInputId, setVoiceMicrophoneInputId] = useState(
    settings.assistant.voiceMicrophoneInputId
      ?? settings.audio.inputs.find((input) => input.enabled && input.kind === 'microphone')?.id
      ?? '',
  );
  const [voiceRecordingEnabled, setVoiceRecordingEnabled] = useState(settings.assistant.voiceRecordingEnabled);
  const [meetingRecordingEnabled, setMeetingRecordingEnabled] = useState(settings.assistant.meetingRecordingEnabled);
  const [voiceReplyEnabled, setVoiceReplyEnabled] = useState(settings.assistant.voiceReplyEnabled);
  const [assistantNames, setAssistantNames] = useState(settings.assistant.names.join('、'));
  const [voiceSilenceMs, setVoiceSilenceMs] = useState(settings.assistant.voiceSilenceMs);
  const [mentionSilenceMs, setMentionSilenceMs] = useState(settings.assistant.mentionSilenceMs);
  const [voiceRate, setVoiceRate] = useState(settings.assistant.voiceRate);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  const patchAudioInput = (id: string, patch: Partial<AudioInputConfig>) => {
    setAudioInputs((items) => items.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const addAudioInput = (kind: AudioInputConfig['kind']) => {
    const id = `${kind}-${Date.now()}-${audioInputs.length + 1}`;
    const role = kind === 'microphone' ? 'me' : 'them';
    const app = audioApps[0];
    setAudioInputs((items) => [...items, {
      id,
      kind,
      role,
      enabled: true,
      label: role === 'me' ? '我' : kind === 'application' && app ? app.name : '对方',
      ...(kind === 'application' && app ? { appBundleId: app.bundleId, appName: app.name } : {}),
    }]);
  };

  const save = async () => {
    setSaving(true);
    setSaveError('');
    try {
      const selectedVoiceMicrophoneId = audioInputs.find((input) =>
        input.enabled && input.kind === 'microphone' && input.id === voiceMicrophoneInputId,
      )?.id ?? (voiceMicrophoneInputId === VOICE_DEFAULT_MICROPHONE_INPUT_ID
        ? VOICE_DEFAULT_MICROPHONE_INPUT_ID
        : audioInputs.find((input) => input.enabled && input.kind === 'microphone')?.id
          ?? VOICE_DEFAULT_MICROPHONE_INPUT_ID);
      const next = await window.mc.setSettings({
        llm: {
          provider: answerProvider,
          baseUrl: baseUrl.trim(),
          model: model.trim(),
          systemPrompt: systemPrompt.trim() || (scene === 'meeting' ? MEETING_SYSTEM_PROMPT : INTERVIEW_SYSTEM_PROMPT),
          scene,
          codex: {
            cwd: codexCwd.trim(),
            reuseThread: codexReuseThread,
            model: codexModel,
            reasoningEffort: codexReasoningEffort,
          },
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
          cloud: { baseUrl: cloudBaseUrl.trim(), model: cloudModel.trim(), ...(cloudApiKey.trim() ? { apiKey: cloudApiKey.trim() } : {}) },
          realtime: { baseUrl: rtBaseUrl.trim(), model: rtModel.trim(), ...(rtApiKey.trim() ? { apiKey: rtApiKey.trim() } : {}) },
          localRealtime: { model: rtLocalModel },
        },
        ui: { hotkeyToggle: hotkey.trim(), hotkeyShot: hotkeyShot.trim(), opacity, fontScale, theme, lang: uiLang, showHud, stealth },
        audio: { inputs: audioInputs },
        assistant: {
          mode: assistantMode,
          continuousAnswerEnabled,
          voiceMicrophoneInputId: selectedVoiceMicrophoneId,
          voiceRecordingEnabled,
          meetingRecordingEnabled,
          voiceReplyEnabled,
          names: assistantNames.split(/[、,，\n]/).map((name) => name.trim()).filter(Boolean),
          voiceSilenceMs,
          mentionSilenceMs,
          voiceRate,
        },
        recording: { enabled: meetingRecordingEnabled, directory: recordingDir.trim(), codexHook: { enabled: hookEnabled, prompt: hookPrompt.trim() } },
      });
      onSaved(next);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  return {
    answerProvider, setAnswerProvider, baseUrl, setBaseUrl, model, setModel, systemPrompt, setSystemPrompt,
    scene, setScene, apiKey, setApiKey, language, setLanguage, hotkey, setHotkey,
    visionBaseUrl, setVisionBaseUrl, visionProvider, setVisionProvider, visionModel, setVisionModel,
    visionApiKey, setVisionApiKey, visionProxy, setVisionProxy, asrBackend, setAsrBackend,
    cloudBaseUrl, setCloudBaseUrl, cloudModel, setCloudModel, cloudApiKey, setCloudApiKey,
    rtBaseUrl, setRtBaseUrl, rtModel, setRtModel, rtApiKey, setRtApiKey, rtLocalModel, setRtLocalModel,
    hotkeyShot, setHotkeyShot, fontScale, setFontScale, theme, setTheme, uiLang, setUiLang,
    opacity, setOpacity, showHud, setShowHud, stealth, setStealth, codexCwd, setCodexCwd,
    codexReuseThread, setCodexReuseThread, codexModel, setCodexModel,
    codexReasoningEffort, setCodexReasoningEffort, recordingDir, setRecordingDir,
    hookEnabled, setHookEnabled, hookPrompt, setHookPrompt, audioInputs, setAudioInputs,
    assistantMode, setAssistantMode, continuousAnswerEnabled, setContinuousAnswerEnabled,
    voiceReplyEnabled, setVoiceReplyEnabled,
    voiceMicrophoneInputId, setVoiceMicrophoneInputId,
    voiceRecordingEnabled, setVoiceRecordingEnabled,
    meetingRecordingEnabled, setMeetingRecordingEnabled,
    assistantNames, setAssistantNames, voiceSilenceMs, setVoiceSilenceMs,
    mentionSilenceMs, setMentionSilenceMs, voiceRate, setVoiceRate,
    saving, saveError, save, patchAudioInput, addAudioInput,
  };
}

export type SettingsDraft = ReturnType<typeof useSettingsDraft>;
