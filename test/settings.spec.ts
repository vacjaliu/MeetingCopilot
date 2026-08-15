import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SettingsStore, defaultSettings, type SecretCipher } from '../electron/settings';
import {
  DEFAULT_CODEX_WORKING_DIRECTORY,
  INTERVIEW_SYSTEM_PROMPT,
  MEETING_SYSTEM_PROMPT,
} from '../shared/promptPresets';
import { DEFAULT_RECORDING_HOOK_PROMPT, LEGACY_RECORDING_HOOK_PROMPT } from '../shared/recordingHook';

const fakeCipher: SecretCipher = {
  available: () => true,
  encrypt: (plain) => `enc:${Buffer.from(plain, 'utf8').toString('base64')}`,
  decrypt: (s) => (s.startsWith('enc:') ? Buffer.from(s.slice(4), 'base64').toString('utf8') : ''),
};

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mc-settings-'));
  file = join(dir, 'settings.json');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('SettingsStore', () => {
  it('boots with defaults when no file exists', () => {
    const s = new SettingsStore(file, fakeCipher);
    expect(s.data).toEqual(defaultSettings());
    expect(s.data.llm.model).toBe('deepseek-chat');
    expect(s.data.llm.answerLang).toBe('chinese');
    expect(s.getPublic().llm.codex).toMatchObject({
      model: 'gpt-5.6-luna',
      reasoningEffort: 'medium',
    });
    expect(s.data.ui.stealth).toBe(true);
    expect(s.data.recording).toEqual({
      enabled: true,
      directory: '',
      codexHook: { enabled: false, prompt: DEFAULT_RECORDING_HOOK_PROMPT },
    });
    expect(s.data.assistant).toMatchObject({
      mode: 'meeting',
      continuousAnswerEnabled: false,
      voiceMicrophoneInputId: 'microphone-default',
      voiceRecordingEnabled: false,
      meetingRecordingEnabled: true,
      voiceReplyEnabled: true,
      names: ['小会', '助手', 'MeetingCopilot'],
      voiceSilenceMs: 900,
      mentionSilenceMs: 700,
    });
    expect(s.getPublic().audio.inputs).toMatchObject([
      { label: '对方', role: 'them', enabled: true },
      { label: '我', role: 'me', enabled: true },
    ]);
  });

  it('boots with defaults on corrupt file (never crash boot)', () => {
    writeFileSync(file, '{"llm": {broken json', 'utf8');
    const s = new SettingsStore(file, fakeCipher);
    expect(s.data).toEqual(defaultSettings());
  });

  it('round-trips a patch to disk', () => {
    const s1 = new SettingsStore(file, fakeCipher);
    s1.applyPatch({ asr: { language: 'chinese' }, ui: { hotkeyToggle: 'Alt+X' } });

    const s2 = new SettingsStore(file, fakeCipher);
    expect(s2.data.asr.language).toBe('chinese');
    expect(s2.data.ui.hotkeyToggle).toBe('Alt+X');
    // untouched sections keep defaults
    expect(s2.data.llm.baseUrl).toBe('https://api.deepseek.com/v1');
  });

  it('persists the selected Codex model and reasoning effort', () => {
    const s = new SettingsStore(file, fakeCipher);
    s.applyPatch({
      llm: { codex: { model: 'gpt-5.6-sol', reasoningEffort: 'high' } },
    });

    expect(new SettingsStore(file, fakeCipher).getPublic().llm.codex).toMatchObject({
      model: 'gpt-5.6-sol',
      reasoningEffort: 'high',
    });
  });

  it('fills missing legacy Codex selection with luna and medium', () => {
    writeFileSync(file, JSON.stringify({
      version: 1,
      llm: { codex: { cwd: '/tmp/project', reuseThread: false } },
    }), 'utf8');

    expect(new SettingsStore(file, fakeCipher).getPublic().llm.codex).toEqual({
      cwd: '/tmp/project',
      reuseThread: false,
      model: 'gpt-5.6-luna',
      reasoningEffort: 'medium',
    });
  });

  it('persists and bounds assistant turn-taking settings', () => {
    const s = new SettingsStore(file, fakeCipher);
    s.applyPatch({
      assistant: {
        mode: 'voice',
        continuousAnswerEnabled: true,
        voiceMicrophoneInputId: ' headset-mic ',
        voiceRecordingEnabled: true,
        meetingRecordingEnabled: false,
        names: [' 小会 ', '小会', 'AI'],
        voiceSilenceMs: 99,
        mentionSilenceMs: 9_999,
        voiceRate: 4,
      },
    });
    const saved = new SettingsStore(file, fakeCipher).getPublic().assistant;
    expect(saved).toMatchObject({
      mode: 'voice',
      continuousAnswerEnabled: true,
      voiceMicrophoneInputId: 'headset-mic',
      voiceRecordingEnabled: true,
      meetingRecordingEnabled: false,
      names: ['小会', 'AI'],
      voiceSilenceMs: 500,
      mentionSilenceMs: 3_000,
      voiceRate: 2,
    });
  });

  it('encrypts the api key at rest and never leaks it via getPublic', () => {
    const s = new SettingsStore(file, fakeCipher);
    s.applyPatch({ llm: { apiKey: 'sk-secret-123' } });

    expect(s.data.llm.apiKeyEnc).toBe(fakeCipher.encrypt('sk-secret-123'));
    expect(s.getLlmApiKey()).toBe('sk-secret-123');

    const pub = JSON.stringify(s.getPublic());
    expect(pub).not.toContain('sk-secret-123');
    expect(s.getPublic().llm.apiKeySet).toBe(true);

    const onDisk = readFileSync(file, 'utf8');
    expect(onDisk).not.toContain('sk-secret-123');
  });

  it('stores the vision key independently of the llm key', () => {
    const s = new SettingsStore(file, fakeCipher);
    s.applyPatch({ vision: { baseUrl: 'https://x/v1', model: 'qwen-vl-max', apiKey: 'sk-vision' } });
    expect(s.getVisionApiKey()).toBe('sk-vision');
    expect(s.getLlmApiKey()).toBeUndefined();
    expect(s.getPublic().vision.apiKeySet).toBe(true);
    expect(JSON.stringify(s.getPublic())).not.toContain('sk-vision');
  });

  it('defaults to the editable DemoVault meeting system prompt', () => {
    const s = new SettingsStore(file, fakeCipher);
    expect(s.getPublic().llm.scene).toBe('meeting');
    expect(s.getPublic().llm.systemPrompt).toBe(MEETING_SYSTEM_PROMPT);
    expect(s.getPublic().llm.systemPrompt).toContain(DEFAULT_CODEX_WORKING_DIRECTORY);
    expect(s.getPublic().llm.systemPrompt).toContain('DemoVault 知识库');
    s.applyPatch({ llm: { systemPrompt: '会议场景提示' } });
    expect(s.getPublic().llm.systemPrompt).toBe('会议场景提示');
  });

  it('migrates exact presets to explicit scenes and edited prompts to custom', () => {
    writeFileSync(file, JSON.stringify({ version: 1, llm: { systemPrompt: MEETING_SYSTEM_PROMPT } }), 'utf8');
    expect(new SettingsStore(file, fakeCipher).getPublic().llm.scene).toBe('meeting');
    writeFileSync(file, JSON.stringify({ version: 1, llm: { systemPrompt: `${INTERVIEW_SYSTEM_PROMPT}\n自定义` } }), 'utf8');
    expect(new SettingsStore(file, fakeCipher).getPublic().llm.scene).toBe('custom');
  });

  it('persists scene and recording Codex hook overrides', () => {
    const s = new SettingsStore(file, fakeCipher);
    s.applyPatch({
      llm: { scene: 'meeting', systemPrompt: MEETING_SYSTEM_PROMPT },
      recording: { codexHook: { enabled: true, prompt: '处理 {{transcriptPath}}' } },
    });
    const saved = new SettingsStore(file, fakeCipher).getPublic();
    expect(saved.llm.scene).toBe('meeting');
    expect(saved.recording.codexHook).toEqual({ enabled: true, prompt: '处理 {{transcriptPath}}' });
  });

  it('system prompt patch does not clobber the api key', () => {
    const s = new SettingsStore(file, fakeCipher);
    s.applyPatch({ llm: { apiKey: 'sk-keep' } });
    s.applyPatch({ llm: { systemPrompt: '自定义' } });
    expect(s.getLlmApiKey()).toBe('sk-keep');
    expect(s.data.llm.systemPrompt).toBe('自定义');
  });

  it('defaults new profiles to the keyless Doubao Input Method backend', () => {
    const s = new SettingsStore(file, fakeCipher);
    expect(s.data.asr.backend).toBe('doubao-ime');
    expect(s.getPublic().asr.backend).toBe('doubao-ime');
    expect(s.getPublic().asr.localRealtime.model).toBe('fun-asr-nano');
    expect(s.getPublic().asr.realtime.apiKeySet).toBe(false);
    expect(s.getPublic().asr.cloud.apiKeySet).toBe(false);
  });

  it('keeps the localRealtime defaults when the stored file predates the field', () => {
    writeFileSync(file, JSON.stringify({ version: 1, asr: { language: 'auto', backend: 'local' } }), 'utf8');
    const s = new SettingsStore(file, fakeCipher);
    expect(s.data.asr.backend).toBe('local'); // stored choice wins
    expect(s.data.asr.localRealtime?.model).toBe('fun-asr-nano'); // defaults fill the gap
  });

  it('localRealtime model patch round-trips without touching other slots', () => {
    const s = new SettingsStore(file, fakeCipher);
    s.applyPatch({
      asr: { backend: 'local-realtime', localRealtime: { model: 'paraformer-zh-streaming' } },
    });
    const s2 = new SettingsStore(file, fakeCipher);
    expect(s2.data.asr.backend).toBe('local-realtime');
    expect(s2.data.asr.localRealtime?.model).toBe('paraformer-zh-streaming');
    expect(s2.getPublic().asr.localRealtime.model).toBe('paraformer-zh-streaming');
  });

  it('round-trips the keyless unofficial Doubao Input Method backend', () => {
    const s = new SettingsStore(file, fakeCipher);
    s.applyPatch({ asr: { backend: 'doubao-ime' } });
    const reloaded = new SettingsStore(file, fakeCipher);
    expect(reloaded.data.asr.backend).toBe('doubao-ime');
    expect(reloaded.getPublic().asr.backend).toBe('doubao-ime');
    expect(reloaded.getPublic().asr.realtime.apiKeySet).toBe(false);
  });

  it('stores a nested cloud ASR provider + key, round-trips, and never leaks it', () => {
    const s1 = new SettingsStore(file, fakeCipher);
    s1.applyPatch({
      asr: { backend: 'cloud', cloud: { baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-asr', apiKey: 'sk-mimo' } },
    });
    expect(s1.getCloudAsrApiKey()).toBe('sk-mimo');
    expect(JSON.stringify(s1.getPublic())).not.toContain('sk-mimo');

    const s2 = new SettingsStore(file, fakeCipher);
    expect(s2.data.asr.backend).toBe('cloud');
    expect(s2.data.asr.cloud?.model).toBe('mimo-v2.5-asr');
    expect(s2.getCloudAsrApiKey()).toBe('sk-mimo');
  });

  it('encrypts the Doubao realtime key without exposing it to the renderer', () => {
    const s = new SettingsStore(file, fakeCipher);
    s.applyPatch({
      asr: {
        backend: 'cloud-realtime',
        realtime: {
          baseUrl: 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async',
          model: 'volc.seedasr.sauc.duration',
          apiKey: 'doubao-secret',
        },
      },
    });
    expect(s.getRealtimeAsrApiKey()).toBe('doubao-secret');
    expect(s.getPublic().asr.realtime).toMatchObject({
      model: 'volc.seedasr.sauc.duration',
      apiKeySet: true,
    });
    expect(JSON.stringify(s.getPublic())).not.toContain('doubao-secret');
    expect(readFileSync(file, 'utf8')).not.toContain('doubao-secret');
  });

  it('cloud patch does not clobber sibling asr fields', () => {
    const s = new SettingsStore(file, fakeCipher);
    s.applyPatch({ asr: { language: 'chinese' } });
    s.applyPatch({ asr: { cloud: { model: 'mimo-v2.5-asr' } } });
    expect(s.data.asr.language).toBe('chinese');
    expect(s.data.asr.cloud?.model).toBe('mimo-v2.5-asr');
  });

  it('clears the api key when set to empty string', () => {
    const s = new SettingsStore(file, fakeCipher);
    s.applyPatch({ llm: { apiKey: 'sk-x' } });
    s.applyPatch({ llm: { apiKey: '' } });
    expect(s.data.llm.apiKeyEnc).toBeUndefined();
    expect(s.getPublic().llm.apiKeySet).toBe(false);
  });

  it('defaults ui theme=dark and fontScale=medium (13px answer body)', () => {
    const s = new SettingsStore(file, fakeCipher);
    expect(s.data.ui.theme).toBe('dark');
    expect(s.data.ui.fontScale).toBe('medium');
    expect(s.getPublic().ui.theme).toBe('dark');
    expect(s.getPublic().ui.fontScale).toBe('medium');
  });

  it('defaults text and vision answers to local Codex in DemoVault', () => {
    const s = new SettingsStore(file, fakeCipher);
    expect(s.getPublic().llm.provider).toBe('codex');
    expect(s.getPublic().vision.provider).toBe('codex');
    expect(s.getPublic().llm.codex).toEqual({
      cwd: DEFAULT_CODEX_WORKING_DIRECTORY,
      reuseThread: true,
      model: 'gpt-5.6-luna',
      reasoningEffort: 'medium',
    });
  });

  it('fills missing fields with the new meeting and local Codex defaults', () => {
    writeFileSync(file, JSON.stringify({ version: 1, llm: { model: 'legacy-model' }, recording: {} }), 'utf8');
    const saved = new SettingsStore(file, fakeCipher).getPublic();
    expect(saved.llm.scene).toBe('meeting');
    expect(saved.llm.systemPrompt).toBe(MEETING_SYSTEM_PROMPT);
    expect(saved.llm.provider).toBe('codex');
    expect(saved.vision.provider).toBe('codex');
    expect(saved.llm.codex.cwd).toBe(DEFAULT_CODEX_WORKING_DIRECTORY);
    expect(saved.recording.codexHook).toEqual({ enabled: false, prompt: DEFAULT_RECORDING_HOOK_PROMPT });
  });

  it('preserves explicitly stored scene providers directory and hook settings', () => {
    writeFileSync(file, JSON.stringify({
      version: 1,
      llm: {
        provider: 'api',
        scene: 'interview',
        systemPrompt: INTERVIEW_SYSTEM_PROMPT,
        codex: { cwd: '/tmp/explicit-project', reuseThread: false },
      },
      vision: { provider: 'api' },
      recording: { codexHook: { enabled: false, prompt: '我的自定义 Hook' } },
    }), 'utf8');
    const saved = new SettingsStore(file, fakeCipher).getPublic();
    expect(saved.llm.scene).toBe('interview');
    expect(saved.llm.systemPrompt).toBe(INTERVIEW_SYSTEM_PROMPT);
    expect(saved.llm.provider).toBe('api');
    expect(saved.vision.provider).toBe('api');
    expect(saved.llm.codex).toEqual({
      cwd: '/tmp/explicit-project',
      reuseThread: false,
      model: 'gpt-5.6-luna',
      reasoningEffort: 'medium',
    });
    expect(saved.recording.codexHook).toEqual({ enabled: false, prompt: '我的自定义 Hook' });
  });

  it('migrates only the legacy default recording hook prompt', () => {
    writeFileSync(file, JSON.stringify({
      version: 1,
      recording: { codexHook: { enabled: true, prompt: LEGACY_RECORDING_HOOK_PROMPT } },
    }), 'utf8');
    const saved = new SettingsStore(file, fakeCipher).getPublic();
    expect(saved.recording.codexHook).toEqual({ enabled: true, prompt: DEFAULT_RECORDING_HOOK_PROMPT });
  });

  it('round-trips the Codex provider settings without clobbering API config', () => {
    const s = new SettingsStore(file, fakeCipher);
    s.applyPatch({
      llm: { provider: 'codex', codex: { cwd: '/tmp/project', reuseThread: false } },
    });
    const s2 = new SettingsStore(file, fakeCipher);
    expect(s2.getPublic().llm.provider).toBe('codex');
    expect(s2.getPublic().llm.codex).toEqual({
      cwd: '/tmp/project',
      reuseThread: false,
      model: 'gpt-5.6-luna',
      reasoningEffort: 'medium',
    });
    expect(s2.data.llm.baseUrl).toBe('https://api.deepseek.com/v1');
  });

  it('round-trips a Codex vision provider without clobbering its API config', () => {
    const s = new SettingsStore(file, fakeCipher);
    s.applyPatch({
      vision: { provider: 'api', baseUrl: 'https://vision.example/v1', model: 'vision-1', apiKey: 'sk-v' },
    });
    s.applyPatch({ vision: { provider: 'codex' } });
    const s2 = new SettingsStore(file, fakeCipher);
    expect(s2.getPublic().vision.provider).toBe('codex');
    expect(s2.data.vision.baseUrl).toBe('https://vision.example/v1');
    expect(s2.getVisionApiKey()).toBe('sk-v');
  });

  it('clamps background opacity to the supported readable range', () => {
    const s = new SettingsStore(file, fakeCipher);
    s.applyPatch({ ui: { opacity: 0.1 } });
    expect(s.getPublic().ui.opacity).toBe(0.35);
    s.applyPatch({ ui: { opacity: 2 } });
    expect(s.getPublic().ui.opacity).toBe(1);
  });

  it('theme/fontScale patch round-trips and fills defaults for older files', () => {
    writeFileSync(file, JSON.stringify({ version: 1, ui: { stealth: false } }), 'utf8');
    const s = new SettingsStore(file, fakeCipher);
    expect(s.data.ui.stealth).toBe(false); // stored choice wins
    expect(s.data.ui.theme).toBe('dark'); // defaults fill the gap
    s.applyPatch({ ui: { theme: 'light', fontScale: 'large' } });
    const s2 = new SettingsStore(file, fakeCipher);
    expect(s2.data.ui.theme).toBe('light');
    expect(s2.data.ui.fontScale).toBe('large');
    expect(s2.data.ui.stealth).toBe(false); // sibling untouched
  });

  it('merges unknown/missing sections gracefully (migration-friendly)', () => {
    writeFileSync(file, JSON.stringify({ version: 1, llm: { model: 'custom-model' } }), 'utf8');
    const s = new SettingsStore(file, fakeCipher);
    expect(s.data.llm.model).toBe('custom-model');
    expect(s.data.ui.hotkeyToggle).toBe(process.platform === 'darwin' ? 'Command+B' : 'Control+B');
    expect(s.data.asr.language).toBe('auto');
  });

  it('partial patch does not clobber sibling fields', () => {
    const s = new SettingsStore(file, fakeCipher);
    s.applyPatch({ llm: { apiKey: 'sk-1' } });
    s.applyPatch({ llm: { model: 'deepseek-v4-pro' } });
    expect(s.getLlmApiKey()).toBe('sk-1');
    expect(s.data.llm.model).toBe('deepseek-v4-pro');
  });

  it('round-trips the macOS input device used for the other-party channel', () => {
    const s = new SettingsStore(file, fakeCipher);
    s.applyPatch({ audio: { inputs: [{ id: 'bh', kind: 'input', deviceId: 'blackhole-2ch', label: '对方', role: 'them', enabled: true }] } });

    const s2 = new SettingsStore(file, fakeCipher);
    expect(s2.getPublic().audio.inputs).toEqual([
      expect.objectContaining({ id: 'bh', kind: 'input', deviceId: 'blackhole-2ch', label: '对方' }),
    ]);
  });

  it('migrates a legacy selected virtual input without switching it to native system audio', () => {
    writeFileSync(
      file,
      JSON.stringify({ version: 1, audio: { themDeviceId: 'legacy-blackhole', micEnabled: false } }),
      'utf8',
    );
    const s = new SettingsStore(file, fakeCipher);
    expect(s.getPublic().audio.inputs[0]).toMatchObject({
      kind: 'input', deviceId: 'legacy-blackhole', label: '对方', role: 'them', enabled: true,
    });
    expect(s.getPublic().audio.inputs[1]).toMatchObject({ kind: 'microphone', label: '我', role: 'me', enabled: true });
  });

  it('defaults new macOS settings to native system audio', () => {
    expect(defaultSettings('darwin').audio.inputs?.[0].kind).toBe('system');
    expect(defaultSettings('linux').audio.inputs?.[0].kind).toBe('input');
  });

  it('migrates older settings to automatic local recording and round-trips its controls', () => {
    writeFileSync(file, JSON.stringify({ version: 1, ui: { stealth: false } }), 'utf8');
    const s = new SettingsStore(file, fakeCipher);
    expect(s.getPublic().recording.enabled).toBe(true);
    expect(s.getPublic().assistant).toMatchObject({ voiceRecordingEnabled: false, meetingRecordingEnabled: true });
    s.applyPatch({
      recording: { enabled: false, directory: '/tmp/meeting-recordings' },
    });
    const s2 = new SettingsStore(file, fakeCipher);
    expect(s2.getPublic().recording).toMatchObject({
      enabled: false,
      directory: '/tmp/meeting-recordings',
    });
    expect(s2.getPublic().assistant.meetingRecordingEnabled).toBe(false);
  });
});
