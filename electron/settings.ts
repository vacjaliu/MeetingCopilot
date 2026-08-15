/**
 * Settings store: plain JSON file + OS-encrypted secrets (safeStorage).
 * HARD RULE (PLAN §3.2, Natively lesson): no Chromium DOM storage / LevelDB
 * for anything that matters. Load failures fall back to defaults — the app
 * must always boot.
 *
 * Dependencies are injected (file path + cipher) so this is unit-testable
 * without Electron.
 */
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'fs';
import { dirname } from 'path';
import {
  CODEX_MODELS,
  CODEX_REASONING_EFFORTS,
  DEFAULT_CODEX_MODEL,
  DEFAULT_CODEX_REASONING_EFFORT,
} from '../shared/protocol';
import type {
  AudioInputConfig,
  CodexModel,
  CodexReasoningEffort,
  PublicSettings,
  SettingsFile,
  SettingsPatch,
  UiLang,
} from '../shared/protocol';
import { captureKindForPlatform, defaultHotkeysForPlatform } from '../shared/platform';
import {
  DEFAULT_CODEX_WORKING_DIRECTORY,
  inferSceneMode,
  MEETING_SYSTEM_PROMPT,
} from '../shared/promptPresets';
import {
  DEFAULT_RECORDING_HOOK_PROMPT,
  LEGACY_RECORDING_HOOK_PROMPT,
} from '../shared/recordingHook';
import {
  assistantDefaults,
  sanitizeAssistantNames,
} from '../shared/assistantInteraction';

export interface SecretCipher {
  available(): boolean;
  /** plaintext -> base64 ciphertext */
  encrypt(plain: string): string;
  /** base64 ciphertext -> plaintext */
  decrypt(b64: string): string;
}

/** Fallback when OS encryption is unavailable: marked base64 (obfuscation only). */
export const plainCipher: SecretCipher = {
  available: () => true,
  encrypt: (plain) => `plain:${Buffer.from(plain, 'utf8').toString('base64')}`,
  decrypt: (b64) =>
    b64.startsWith('plain:') ? Buffer.from(b64.slice(6), 'base64').toString('utf8') : '',
};

function normalizeCodexModel(value: unknown): CodexModel {
  return CODEX_MODELS.includes(value as CodexModel) ? value as CodexModel : DEFAULT_CODEX_MODEL;
}

function normalizeCodexReasoningEffort(value: unknown): CodexReasoningEffort {
  return CODEX_REASONING_EFFORTS.includes(value as CodexReasoningEffort)
    ? value as CodexReasoningEffort
    : DEFAULT_CODEX_REASONING_EFFORT;
}

export function defaultAudioInputs(platform: string = process.platform): AudioInputConfig[] {
  const nativeSystem = captureKindForPlatform(platform) === 'loopback';
  return [
    {
      id: nativeSystem ? 'system-default' : 'remote-input-default',
      kind: nativeSystem ? 'system' : 'input',
      label: '对方',
      role: 'them',
      enabled: true,
    },
    {
      id: 'microphone-default',
      kind: 'microphone',
      label: '我',
      role: 'me',
      enabled: true,
    },
  ];
}

function cleanInputId(value: string, fallback: string): string {
  const cleaned = value.trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

export function sanitizeAudioInputs(inputs: AudioInputConfig[]): AudioInputConfig[] {
  const seen = new Set<string>();
  const out: AudioInputConfig[] = [];
  for (const [index, item] of inputs.entries()) {
    if (!item || !['system', 'application', 'input', 'microphone'].includes(item.kind)) continue;
    let id = cleanInputId(String(item.id ?? ''), `audio-${index + 1}`);
    while (seen.has(id)) id = `${id}-${index + 1}`;
    seen.add(id);
    out.push({
      id,
      kind: item.kind,
      label: String(item.label ?? '').trim() || (item.role === 'me' ? '我' : '对方'),
      role: item.role === 'me' ? 'me' : 'them',
      enabled: item.enabled !== false,
      ...(item.deviceId ? { deviceId: item.deviceId } : {}),
      ...(item.appBundleId ? { appBundleId: item.appBundleId } : {}),
      ...(item.appName ? { appName: item.appName } : {}),
    });
  }
  return out;
}

function migrateAudioInputs(
  raw: Partial<SettingsFile>,
  defaults: AudioInputConfig[],
): AudioInputConfig[] {
  if (raw.audio?.inputs?.length) return sanitizeAudioInputs(raw.audio.inputs);
  if (!raw.audio) return sanitizeAudioInputs(defaults);
  const kind = raw.audio.themSource ?? (raw.audio.themDeviceId ? 'input' : defaults[0]?.kind ?? 'system');
  const remote: AudioInputConfig = {
    id:
      kind === 'application'
        ? `application-${cleanInputId(raw.audio.themAppBundleId ?? '', 'selected')}`
        : kind === 'input'
          ? `remote-input-${cleanInputId(raw.audio.themDeviceId ?? '', 'default')}`
          : 'system-default',
    kind,
    label: raw.audio.themAppName?.trim() || '对方',
    role: 'them',
    enabled: true,
    ...(raw.audio.themDeviceId ? { deviceId: raw.audio.themDeviceId } : {}),
    ...(raw.audio.themAppBundleId ? { appBundleId: raw.audio.themAppBundleId } : {}),
    ...(raw.audio.themAppName ? { appName: raw.audio.themAppName } : {}),
  };
  const microphone: AudioInputConfig = {
    id: raw.audio.micDeviceId
      ? `microphone-${cleanInputId(raw.audio.micDeviceId, 'default')}`
      : 'microphone-default',
    kind: 'microphone',
    label: '我',
    role: 'me',
    enabled: true,
    ...(raw.audio.micDeviceId ? { deviceId: raw.audio.micDeviceId } : {}),
  };
  return sanitizeAudioInputs([remote, microphone]);
}

export function defaultSettings(platform: string = process.platform): SettingsFile {
  const hotkeys = defaultHotkeysForPlatform(platform);
  return {
    version: 1,
    llm: {
      provider: 'codex',
      baseUrl: 'https://api.deepseek.com/v1',
      // 'deepseek-chat' = v4-flash in NON-thinking mode (first token ~0.4 s).
      // Plain 'deepseek-v4-flash' streams a long reasoning_content chain first
      // — too slow for a live copilot (measured 2026-07-09).
      model: 'deepseek-chat',
      answerLang: 'chinese',
      systemPrompt: MEETING_SYSTEM_PROMPT,
      scene: 'meeting',
      codex: {
        cwd: DEFAULT_CODEX_WORKING_DIRECTORY,
        reuseThread: true,
        model: DEFAULT_CODEX_MODEL,
        reasoningEffort: DEFAULT_CODEX_REASONING_EFFORT,
      },
    },
    vision: { provider: 'codex' },
    asr: {
      language: 'auto',
      // Default to the keyless Doubao Input Method protocol. This only affects
      // fresh profiles; loadFromDisk keeps every existing user's stored choice.
      backend: 'doubao-ime',
      cloud: {},
      realtime: {},
      localRealtime: { model: 'fun-asr-nano' },
    },
    ui: {
      stealth: true,
      hotkeyToggle: hotkeys.toggle,
      hotkeyShot: hotkeys.shot,
      opacity: 0.94,
      // medium = 16px answer body (was 13px) — readable at a glance mid-interview
      fontScale: 'medium',
      theme: 'dark',
      showHud: true,
    },
    audio: {
      inputs: defaultAudioInputs(platform),
    },
    assistant: assistantDefaults(),
    recording: {
      enabled: true,
      directory: '',
      // External writes require an explicit opt-in. Existing stored choices win.
      codexHook: { enabled: false, prompt: DEFAULT_RECORDING_HOOK_PROMPT },
    },
  };
}

export class SettingsStore {
  data: SettingsFile;

  constructor(
    private readonly filePath: string,
    private readonly cipher: SecretCipher,
    /** UI language when the user never chose one (derived from OS locale) */
    private readonly fallbackUiLang: UiLang = 'zh',
  ) {
    this.data = this.loadFromDisk();
  }

  private loadFromDisk(): SettingsFile {
    const defaults = defaultSettings();
    try {
      if (!existsSync(this.filePath)) return defaults;
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<SettingsFile>;
      const storedHook = raw.recording?.codexHook;
      const migratedHook = storedHook?.prompt === LEGACY_RECORDING_HOOK_PROMPT
        ? { ...storedHook, prompt: DEFAULT_RECORDING_HOOK_PROMPT }
        : storedHook;
      // per-section merge keeps forward/backward compatibility
      return {
        version: 1,
        llm: {
          ...defaults.llm,
          ...raw.llm,
          scene: raw.llm?.scene ?? inferSceneMode(raw.llm?.systemPrompt),
          codex: {
            ...defaults.llm.codex,
            ...raw.llm?.codex,
            model: normalizeCodexModel(raw.llm?.codex?.model),
            reasoningEffort: normalizeCodexReasoningEffort(raw.llm?.codex?.reasoningEffort),
          },
        },
        vision: { ...defaults.vision, ...raw.vision },
        asr: {
          ...defaults.asr,
          ...raw.asr,
          cloud: { ...defaults.asr.cloud, ...raw.asr?.cloud },
          realtime: { ...defaults.asr.realtime, ...raw.asr?.realtime },
          localRealtime: { ...defaults.asr.localRealtime, ...raw.asr?.localRealtime },
        },
        ui: { ...defaults.ui, ...raw.ui },
        audio: { ...defaults.audio, ...raw.audio, inputs: migrateAudioInputs(raw, defaults.audio.inputs ?? []) },
        assistant: sanitizeAssistantSettings({
          ...defaults.assistant,
          ...raw.assistant,
          // Preserve an older user's explicit archive choice for meeting mode.
          meetingRecordingEnabled:
            raw.assistant?.meetingRecordingEnabled ?? raw.recording?.enabled ?? defaults.assistant.meetingRecordingEnabled,
        }),
        recording: {
          ...defaults.recording,
          ...raw.recording,
          codexHook: { ...defaults.recording.codexHook!, ...migratedHook },
        },
      };
    } catch (e) {
      console.warn('[settings] failed to load, using defaults:', (e as Error).message);
      return defaults;
    }
  }

  save(): void {
    const dir = dirname(this.filePath);
    mkdirSync(dir, { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    renameSync(tmp, this.filePath);
  }

  applyPatch(patch: SettingsPatch): void {
    if (patch.llm) {
      const { apiKey, codex, ...rest } = patch.llm;
      Object.assign(this.data.llm, stripUndefined(rest));
      if (codex) {
        const nextCodex = stripUndefined(codex);
        this.data.llm.codex = {
          ...this.data.llm.codex,
          ...nextCodex,
          ...(nextCodex.model !== undefined ? { model: normalizeCodexModel(nextCodex.model) } : {}),
          ...(nextCodex.reasoningEffort !== undefined
            ? { reasoningEffort: normalizeCodexReasoningEffort(nextCodex.reasoningEffort) }
            : {}),
        };
      }
      if (apiKey !== undefined) {
        this.data.llm.apiKeyEnc = apiKey === '' ? undefined : this.cipher.encrypt(apiKey);
      }
    }
    if (patch.vision) {
      const { apiKey, ...rest } = patch.vision;
      Object.assign(this.data.vision, stripUndefined(rest));
      if (apiKey !== undefined) {
        this.data.vision.apiKeyEnc = apiKey === '' ? undefined : this.cipher.encrypt(apiKey);
      }
    }
    if (patch.asr) {
      const { cloud, realtime, localRealtime, ...rest } = patch.asr;
      Object.assign(this.data.asr, stripUndefined(rest));
      if (localRealtime) {
        this.data.asr.localRealtime = {
          ...this.data.asr.localRealtime,
          ...stripUndefined(localRealtime),
        };
      }
      if (cloud) {
        const { apiKey, ...crest } = cloud;
        this.data.asr.cloud = { ...this.data.asr.cloud, ...stripUndefined(crest) };
        if (apiKey !== undefined) {
          this.data.asr.cloud.apiKeyEnc = apiKey === '' ? undefined : this.cipher.encrypt(apiKey);
        }
      }
      if (realtime) {
        const { apiKey, ...rrest } = realtime;
        this.data.asr.realtime = { ...this.data.asr.realtime, ...stripUndefined(rrest) };
        if (apiKey !== undefined) {
          this.data.asr.realtime.apiKeyEnc = apiKey === '' ? undefined : this.cipher.encrypt(apiKey);
        }
      }
    }
    if (patch.ui) {
      const ui = stripUndefined(patch.ui);
      if (ui.opacity !== undefined) ui.opacity = clampOpacity(ui.opacity);
      Object.assign(this.data.ui, ui);
    }
    if (patch.audio) {
      const { inputs, ...legacy } = patch.audio;
      Object.assign(this.data.audio, stripUndefined(legacy));
      if (inputs) this.data.audio.inputs = sanitizeAudioInputs(inputs);
    }
    if (patch.assistant) {
      this.data.assistant = sanitizeAssistantSettings({ ...this.data.assistant, ...patch.assistant });
    }
    if (patch.recording) {
      const { codexHook, ...rest } = patch.recording;
      Object.assign(this.data.recording, stripUndefined(rest));
      if (rest.enabled !== undefined && patch.assistant?.meetingRecordingEnabled === undefined) {
        this.data.assistant.meetingRecordingEnabled = rest.enabled;
      }
      if (codexHook) {
        this.data.recording.codexHook = {
          ...(this.data.recording.codexHook ?? { enabled: false, prompt: '' }),
          ...stripUndefined(codexHook),
        };
      }
    }
    this.save();
  }

  getPublic(): PublicSettings {
    const d = this.data;
    return {
      version: 1,
      llm: {
        provider: d.llm.provider ?? 'codex',
        baseUrl: d.llm.baseUrl,
        model: d.llm.model,
        answerLang: d.llm.answerLang,
        systemPrompt: d.llm.systemPrompt?.trim() || MEETING_SYSTEM_PROMPT,
        scene: d.llm.scene ?? inferSceneMode(d.llm.systemPrompt),
        apiKeySet: !!d.llm.apiKeyEnc,
        codex: {
          cwd: d.llm.codex?.cwd ?? DEFAULT_CODEX_WORKING_DIRECTORY,
          reuseThread: d.llm.codex?.reuseThread ?? true,
          model: normalizeCodexModel(d.llm.codex?.model),
          reasoningEffort: normalizeCodexReasoningEffort(d.llm.codex?.reasoningEffort),
        },
      },
      vision: {
        provider: d.vision.provider ?? 'codex',
        baseUrl: d.vision.baseUrl,
        model: d.vision.model,
        proxyUrl: d.vision.proxyUrl,
        apiKeySet: !!d.vision.apiKeyEnc,
      },
      asr: {
        language: d.asr.language,
        modelsDir: d.asr.modelsDir,
        backend: d.asr.backend ?? 'local',
        cloud: {
          baseUrl: d.asr.cloud?.baseUrl,
          model: d.asr.cloud?.model,
          apiKeySet: !!d.asr.cloud?.apiKeyEnc,
        },
        realtime: {
          baseUrl: d.asr.realtime?.baseUrl,
          model: d.asr.realtime?.model,
          apiKeySet: !!d.asr.realtime?.apiKeyEnc,
        },
        localRealtime: { model: d.asr.localRealtime?.model },
      },
      // knowledge lives in a separate file; main fills the real char count
      knowledge: { chars: 0 },
      ui: { ...d.ui, lang: d.ui.lang ?? this.fallbackUiLang, showHud: d.ui.showHud ?? true },
      audio: { inputs: sanitizeAudioInputs(d.audio.inputs ?? defaultAudioInputs()) },
      assistant: sanitizeAssistantSettings(d.assistant),
      recording: {
        ...d.recording,
        codexHook: { enabled: false, prompt: DEFAULT_RECORDING_HOOK_PROMPT, ...d.recording.codexHook },
        defaultDirectory: '',
      },
    };
  }

  getLlmApiKey(): string | undefined {
    if (!this.data.llm.apiKeyEnc) return undefined;
    try {
      return this.cipher.decrypt(this.data.llm.apiKeyEnc);
    } catch {
      return undefined;
    }
  }

  getVisionApiKey(): string | undefined {
    if (!this.data.vision.apiKeyEnc) return undefined;
    try {
      return this.cipher.decrypt(this.data.vision.apiKeyEnc);
    } catch {
      return undefined;
    }
  }

  getCloudAsrApiKey(): string | undefined {
    const enc = this.data.asr.cloud?.apiKeyEnc;
    if (!enc) return undefined;
    try {
      return this.cipher.decrypt(enc);
    } catch {
      return undefined;
    }
  }

  getRealtimeAsrApiKey(): string | undefined {
    const enc = this.data.asr.realtime?.apiKeyEnc;
    if (!enc) return undefined;
    try {
      return this.cipher.decrypt(enc);
    } catch {
      return undefined;
    }
  }
}

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

export function sanitizeAssistantSettings(
  input: Partial<SettingsFile['assistant']> | undefined,
): SettingsFile['assistant'] {
  const defaults = assistantDefaults();
  const voiceMicrophoneInputId = (input?.voiceMicrophoneInputId ?? defaults.voiceMicrophoneInputId)?.trim().slice(0, 120);
  return {
    mode: input?.mode === 'voice' ? 'voice' : 'meeting',
    continuousAnswerEnabled: input?.continuousAnswerEnabled ?? defaults.continuousAnswerEnabled,
    ...(voiceMicrophoneInputId ? { voiceMicrophoneInputId } : {}),
    voiceRecordingEnabled: input?.voiceRecordingEnabled ?? defaults.voiceRecordingEnabled,
    meetingRecordingEnabled: input?.meetingRecordingEnabled ?? defaults.meetingRecordingEnabled,
    voiceReplyEnabled: input?.voiceReplyEnabled ?? defaults.voiceReplyEnabled,
    names: sanitizeAssistantNames(input?.names),
    voiceSilenceMs: Math.round(clampNumber(input?.voiceSilenceMs ?? defaults.voiceSilenceMs, 500, 3_000, defaults.voiceSilenceMs)),
    mentionSilenceMs: Math.round(clampNumber(input?.mentionSilenceMs ?? defaults.mentionSilenceMs, 400, 3_000, defaults.mentionSilenceMs)),
    voiceRate: clampNumber(input?.voiceRate ?? defaults.voiceRate, 0.5, 2, defaults.voiceRate),
    voicePitch: clampNumber(input?.voicePitch ?? defaults.voicePitch, 0.5, 2, defaults.voicePitch),
    voiceVolume: clampNumber(input?.voiceVolume ?? defaults.voiceVolume, 0, 1, defaults.voiceVolume),
  };
}

function stripUndefined<T extends object>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

/** Keep the background readable and reject malformed values from old/manual files. */
export function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return 0.94;
  return Math.min(1, Math.max(0.35, value));
}
