/**
 * SDD contract: IPC protocol between main <-> renderer, and the settings schema.
 * Version this file; breaking changes bump PROTOCOL_VERSION.
 */
export const PROTOCOL_VERSION = 1;

// ---------- Settings ----------

export type AsrLanguage = 'auto' | 'chinese' | 'english';
export type AnswerLang = 'chinese' | 'english';
/** who is speaking: the other party (system audio) vs the user (microphone) */
export type Speaker = 'them' | 'me';
/**
 * Session-local speaker attribution. `clusterId` answers "which voice?";
 * `profileId`/`displayName` are optional human-approved identity metadata.
 * Unknown or low-confidence voices must stay unassigned instead of being
 * forced to the nearest known profile.
 */
export interface SpeakerIdentityRef {
  clusterId: string;
  /** Session-local display order; not a claim about the person's identity. */
  clusterOrdinal?: number;
  profileId?: string;
  displayName?: string;
  confidence?: number;
  margin?: number;
  status: 'unknown' | 'possible' | 'identified' | 'manual';
  /** True means simultaneous voices; never treat as a learnable identity. */
  overlap?: boolean;
  /** Multiple sequential voices were detected but text could not be split. */
  mixed?: boolean;
}
/** Public metadata only. Voice embeddings never cross into the renderer. */
export interface SpeakerProfileSummary {
  id: string;
  displayName: string;
  modelId?: string;
  modelVersion?: string;
  sampleCount: number;
  totalSpeechMs: number;
  createdAt: number;
  updatedAt: number;
}
export interface SpeakerProfileSaveRequest {
  profileId?: string;
  displayName: string;
  /** Enroll the latest human-confirmed sample for this session cluster. */
  clusterId?: string;
}
/** Stable, truthful identity attached to every remote-audio ASR segment. */
export interface AudioSourceRef {
  kind: 'system' | 'application' | 'input' | 'microphone';
  /** stable configured input identity (distinct from a device/bundle id) */
  inputId?: string;
  id?: string;
  label?: string;
}
export interface AudioInputConfig {
  id: string;
  kind: 'system' | 'application' | 'input' | 'microphone';
  label: string;
  role: Speaker;
  enabled: boolean;
  deviceId?: string;
  appBundleId?: string;
  appName?: string;
}
export interface CaptureAppInfo {
  bundleId: string;
  name: string;
  pid: number;
}
/** answer-body font size (right pane only) */
export type FontScale = 'small' | 'medium' | 'large';
/** UI theme; 'system' follows prefers-color-scheme */
export type ThemeMode = 'dark' | 'light' | 'system';
/** UI display language (independent of answerLang, which steers the LLM) */
export type UiLang = 'zh' | 'en';
/** model provider: existing OpenAI-compatible API vs the user's local Codex login */
export type AnswerProvider = 'api' | 'codex';
export type SceneMode = 'interview' | 'meeting' | 'custom';
/** per-session material slots: resume vs job description */
export type KbSlot = 'resume' | 'jd';

export interface RecordingSettings {
  /** begin a local archive automatically whenever listening starts */
  enabled: boolean;
  /** legacy migration input; microphone capture now lives in audio.inputs[] */
  captureMicrophone?: boolean;
  /** empty = ~/Documents/MeetingCopilot Recordings */
  directory?: string;
  codexHook?: {
    enabled: boolean;
    prompt: string;
  };
}

export interface RecordingInfo {
  runId: string;
  sessionId: string;
  dir: string;
  startedAt: number;
  endedAt?: number;
  status: 'recording' | 'paused' | 'stopped' | 'recovered' | 'failed';
  warnings: string[];
}

export interface RecordingHookRequest {
  recording: RecordingInfo;
  sessionId: string;
  sessionName: string;
  resume?: string;
  jd?: string;
}

export interface RecordingHookResult {
  runId: string;
  status: 'succeeded' | 'failed' | 'skipped';
  threadId?: string;
  text?: string;
  error?: string;
}

export type RecordingEvent =
  | { kind: 'started' | 'paused' | 'resumed' | 'stopped' | 'recovered'; info: RecordingInfo }
  | { kind: 'warning' | 'error'; message: string; info?: RecordingInfo };

export interface TranscriptAuditRequest {
  archive: import('./transcript').TranscriptArchiveLink;
  segment: {
    id: number;
    wallStartTs: number;
    wallEndTs: number;
    speaker: Speaker;
    source?: AudioSourceRef;
    originalText: string;
  };
  action:
    | { kind: 'revision'; previousText: string; revisedText: string }
    | { kind: 'annotation'; annotationId: string; text: string }
    | { kind: 'speaker_assignment'; identity: SpeakerIdentityRef };
  occurredAt: number;
}

export interface TranscriptAuditResult {
  appended: boolean;
  warning?: string;
}

export interface SettingsFile {
  version: 1;
  llm: {
    /** explicit routing; missing fields default to local Codex */
    provider?: AnswerProvider;
    baseUrl: string;
    model: string;
    /** reply language for AI answers (R: 模式选择); default chinese */
    answerLang: AnswerLang;
    /** legacy migration input; ordinary answers now always use the multimodal route */
    answerWithVision?: boolean;
    /** user-owned scenario instruction shared by normal and screenshot Q&A */
    systemPrompt?: string;
    scene?: SceneMode;
    /** encrypted-at-rest (safeStorage, base64); never exposed raw to renderer */
    apiKeyEnc?: string;
    codex?: {
      /** absolute working directory passed to Codex app-server */
      cwd?: string;
      /** reuse one persistent Codex thread per MeetingCopilot session */
      reuseThread?: boolean;
    };
  };
  vision: {
    /** explicit routing; missing fields default to local Codex */
    provider?: AnswerProvider;
    baseUrl?: string;
    model?: string;
    apiKeyEnc?: string;
    /** proxy for blocked providers (e.g. Gemini): '127.0.0.1:7897'; empty = direct */
    proxyUrl?: string;
  };
  asr: {
    language: AsrLanguage;
    /** override models dir; default %APPDATA%/MeetingCopilot/models */
    modelsDir?: string;
    /** 'local-realtime' = FunASR streaming via the auto-spawned local sidecar;
     * 'local' = whisper turbo on-device; 'cloud' = OpenAI-compatible ASR API;
     * 'cloud-realtime' = supported remote WebSocket APIs (Doubao / Aliyun);
     * 'doubao-ime' = unofficial keyless Doubao Input Method cloud protocol */
    backend?: 'local' | 'cloud' | 'cloud-realtime' | 'local-realtime' | 'doubao-ime';
    /** cloud ASR provider (used when backend === 'cloud') */
    cloud?: {
      baseUrl?: string;
      model?: string;
      apiKeyEnc?: string;
    };
    /** streaming cloud ASR provider (used when backend === 'cloud-realtime');
     * separate slot so switching backends never clobbers the other's config */
    realtime?: {
      /** Provider WebSocket endpoint. */
      baseUrl?: string;
      /** Provider model name, or Doubao X-Api-Resource-Id. */
      model?: string;
      apiKeyEnc?: string;
    };
    /** local streaming sidecar (backend === 'local-realtime'); fixed localhost
     * endpoint, only the model is chosen ('fun-asr-nano' | 'paraformer-zh-streaming') */
    localRealtime?: {
      model?: string;
    };
  };
  ui: {
    stealth: boolean;
    hotkeyToggle: string;
    /** global hotkey for region-screenshot Q&A */
    hotkeyShot: string;
    opacity: number;
    /** answer-body font size (small=12px / medium=13px / large=15px) */
    fontScale: FontScale;
    theme: ThemeMode;
    /** UI display language; absent = follow OS locale (zh → zh, else en) */
    lang?: UiLang;
    showHud?: boolean;
  };
  audio: {
    inputs?: AudioInputConfig[];
    /** native system/application audio where supported, otherwise an input device */
    themSource?: 'system' | 'application' | 'input';
    themAppBundleId?: string;
    themAppName?: string;
    /** input used for the other-party channel on platforms without loopback */
    themDeviceId?: string;
    /** also capture the microphone (dual-channel transcription: 对方 + 我) */
    micEnabled?: boolean;
    /** chosen mic device id ('' / undefined = system default) */
    micDeviceId?: string;
  };
  recording: RecordingSettings;
}

/** What the renderer is allowed to see (no secrets). */
export interface PublicSettings {
  version: 1;
  llm: {
    provider: AnswerProvider;
    baseUrl: string;
    model: string;
    answerLang: AnswerLang;
    systemPrompt: string;
    scene: SceneMode;
    apiKeySet: boolean;
    codex: { cwd: string; reuseThread: boolean };
  };
  vision: { provider: AnswerProvider; baseUrl?: string; model?: string; proxyUrl?: string; apiKeySet: boolean };
  /** personal knowledge base (resume/notes) loaded from an .md file */
  knowledge: { chars: number };
  asr: {
    language: AsrLanguage;
    modelsDir?: string;
    backend: 'local' | 'cloud' | 'cloud-realtime' | 'local-realtime' | 'doubao-ime';
    cloud: { baseUrl?: string; model?: string; apiKeySet: boolean };
    realtime: { baseUrl?: string; model?: string; apiKeySet: boolean };
    localRealtime: { model?: string };
  };
  ui: {
    stealth: boolean;
    hotkeyToggle: string;
    hotkeyShot: string;
    opacity: number;
    fontScale: FontScale;
    theme: ThemeMode;
    lang: UiLang;
    showHud: boolean;
  };
  audio: {
    inputs: AudioInputConfig[];
  };
  recording: RecordingSettings & { defaultDirectory: string };
}

/** Renderer -> main settings update. Plaintext apiKey in transit only. */
export interface SettingsPatch {
  llm?: {
    provider?: AnswerProvider;
    baseUrl?: string;
    model?: string;
    answerLang?: AnswerLang;
    systemPrompt?: string;
    scene?: SceneMode;
    apiKey?: string;
    codex?: { cwd?: string; reuseThread?: boolean };
  };
  vision?: { provider?: AnswerProvider; baseUrl?: string; model?: string; proxyUrl?: string; apiKey?: string };
  asr?: {
    language?: AsrLanguage;
    backend?: 'local' | 'cloud' | 'cloud-realtime' | 'local-realtime' | 'doubao-ime';
    cloud?: { baseUrl?: string; model?: string; apiKey?: string };
    realtime?: { baseUrl?: string; model?: string; apiKey?: string };
    localRealtime?: { model?: string };
  };
  ui?: {
    stealth?: boolean;
    hotkeyToggle?: string;
    hotkeyShot?: string;
    opacity?: number;
    fontScale?: FontScale;
    theme?: ThemeMode;
    lang?: UiLang;
    showHud?: boolean;
  };
  audio?: {
    inputs?: AudioInputConfig[];
    themSource?: 'system' | 'application' | 'input';
    themAppBundleId?: string;
    themAppName?: string;
    themDeviceId?: string;
    micEnabled?: boolean;
    micDeviceId?: string;
  };
  recording?: Partial<RecordingSettings>;
}

// ---------- ASR events (main -> renderer) ----------

export interface SegmentTimings {
  /** Date.now() of the first speech sample of the segment */
  speechStartTs: number;
  /** Date.now() of the last audio sample of the segment (speech end) */
  speechEndTs: number;
  /** when VAD closed the segment (speechEndTs + hangover) */
  vadCloseTs: number;
  inferStartTs: number;
  inferEndTs: number;
}

export interface AsrWordTiming {
  text: string;
  /** Absolute wall-clock timestamps, matching SegmentTimings. */
  startTs: number;
  endTs: number;
  confidence?: number;
}

export interface AsrSegmentEvent {
  kind: 'segment';
  id: number;
  text: string;
  lang?: string;
  speaker: Speaker;
  source?: AudioSourceRef;
  /** Optional diarization/voiceprint attribution; absent until resolved. */
  speakerIdentity?: SpeakerIdentityRef;
  /** One semantic speaking turn. Never merge transcript across this id. */
  utteranceId?: string;
  /** Distinguishes ASR restarts/reconnections. Never merge across epochs. */
  streamEpoch?: string;
  words?: AsrWordTiming[];
  audioMs: number;
  timings: SegmentTimings;
}

export interface AsrReadyEvent {
  kind: 'ready';
  loadMs: number;
  warmMs: number;
  ep: string;
  gpuSuspect: boolean; // true when warm timing suggests CPU fallback
}

export interface AsrStatusEvent {
  kind: 'status';
  state: 'loading' | 'listening' | 'speech' | 'transcribing' | 'stopped';
  queuedSegments: number;
}

export interface AsrErrorEvent {
  kind: 'error';
  message: string;
  fatal: boolean;
}

/** live streaming partial (transient; replaced by the final segment) */
export interface AsrPartialEvent {
  kind: 'partial';
  speaker: Speaker;
  text: string;
  source?: AudioSourceRef;
  speakerIdentity?: SpeakerIdentityRef;
  utteranceId?: string;
  streamEpoch?: string;
}

/** Asynchronous biometric result for a final segment already rendered. */
export interface AsrSpeakerPart {
  startTs: number;
  endTs: number;
  identity: SpeakerIdentityRef;
}

export interface AsrSpeakerAttributionEvent {
  kind: 'speaker-attribution';
  utteranceId: string;
  streamEpoch: string;
  identity: SpeakerIdentityRef;
  /** Frame-level result, used only when word timestamps can be aligned safely. */
  parts?: AsrSpeakerPart[];
}

export type AsrEvent =
  | AsrSegmentEvent
  | AsrPartialEvent
  | AsrSpeakerAttributionEvent
  | AsrReadyEvent
  | AsrStatusEvent
  | AsrErrorEvent;

// ---------- Sessions (multi-conversation, persisted) ----------

export interface StoredTurn {
  id: string;
  kind: 'segment' | 'continuous' | 'free' | 'translate' | 'vision' | 'hook';
  label: string;
  /** User-visible Codex reasoning summaries/commentary; never raw chain-of-thought. */
  thinking?: string;
  text: string;
  status: 'streaming' | 'done' | 'error';
  error?: string;
  speaker?: Speaker;
  source?: AudioSourceRef;
}

export interface StoredSession {
  id: string;
  name: string;
  createdAt: number;
  turns: StoredTurn[];
  /** per-session transcript (isolated per meeting, same as the conversation) */
  segments?: import('./transcript').TranscriptSegment[];
  /** true once named (auto from first question, or manually renamed) */
  titled?: boolean;
  /** legacy single-slot KB (pre dual-slot); migrated to the resume slot on load */
  kbName?: string;
  kbText?: string;
  /** dual-slot session material: resume + job description (P0-2) */
  resumeName?: string;
  resumeText?: string;
  jdName?: string;
  jdText?: string;
  /** rolling interview memo (P1): ≤800-char structured summary, async-updated */
  memo?: string;
  /** persistent app-server thread used when Codex answer reuse is enabled */
  codexThreadId?: string;
}

export interface SessionsFile {
  sessions: StoredSession[];
  currentId: string | null;
}

// ---------- LLM (R4): renderer <-> main ----------

export interface LlmAskPayload {
  requestId: string;
  /** MeetingCopilot session identity, used for Codex thread affinity */
  sessionId?: string;
  sessionName?: string;
  codexThreadId?: string;
  mode: 'segment' | 'continuous' | 'free' | 'translate';
  /** the sentence to answer (segment) or text to translate (translate) */
  question?: string;
  /** free-form question (mode === 'free') */
  freeQuestion?: string;
  /** recent transcript lines, oldest first */
  recentTranscript: string[];
  /** reply language for segment/continuous/free (translate is always zh) */
  answerLang?: AnswerLang;
  /** prior Q&A turns for session coherence (oldest first) */
  history?: { role: 'user' | 'assistant'; content: string }[];
  /** legacy single-slot KB (kept for compat; treated as resume material) */
  background?: string;
  /** dual-slot session material (P0-2) */
  resume?: string;
  jd?: string;
  /** rolling interview memo (P1) */
  memo?: string;
}

export interface VisionAskPayload {
  requestId: string;
  sessionId?: string;
  sessionName?: string;
  codexThreadId?: string;
  question: string;
  background?: string;
  imageDataUrl?: string;
}

export type LlmEvent =
  | { requestId: string; kind: 'progress'; text: string }
  | { requestId: string; kind: 'delta'; text: string }
  | { requestId: string; kind: 'thread'; threadId: string }
  | { requestId: string; kind: 'done'; text: string }
  | { requestId: string; kind: 'cancelled' }
  | { requestId: string; kind: 'error'; message: string };

// ---------- IPC channel names ----------

export const IPC = {
  /** renderer -> main, fire and forget: (ArrayBuffer pcmF32, captureTs, Speaker, AudioSourceRef?) */
  capturePcm: 'capture:pcm',
  /** invoke: (text) => string — cheap one-shot translation to Chinese (inline, off-session) */
  translateText: 'llm:translate',
  /** renderer -> main: capture lifecycle */
  captureStarted: 'capture:started',
  /** invoke: flush ASR and wait for final results up to a bounded timeout */
  captureStopped: 'capture:stopped',
  /** invoke: ({sessionId,sessionName}) => RecordingInfo|null */
  recordingStart: 'recording:start',
  /** invoke: () => RecordingInfo|null */
  recordingPause: 'recording:pause',
  /** invoke: () => RecordingInfo|null */
  recordingResume: 'recording:resume',
  /** invoke: ({error?}) => RecordingInfo|null */
  recordingStop: 'recording:stop',
  /** invoke: TranscriptAuditRequest => TranscriptAuditResult */
  recordingTranscriptAudit: 'recording:transcript-audit',
  /** invoke: RecordingHookRequest => RecordingHookResult */
  recordingHookRun: 'recording:hook-run',
  /** send: (message) — persist a non-fatal capture warning in the manifest */
  recordingWarn: 'recording:warn',
  /** invoke: () => string|null — choose the archive root directory */
  recordingPickDir: 'recording:pick-dir',
  /** invoke: (directory?) => string — open archive root/current run in Finder */
  recordingOpenDir: 'recording:open-dir',
  /** main -> renderer: RecordingEvent */
  recordingEvent: 'recording:event',
  /** invoke: () => CaptureAppInfo[] — currently running macOS apps available for audio capture */
  audioAppsList: 'audio:apps-list',
  /** invoke: ({bundleId,name}) => AudioSourceRef — start app-isolated native audio */
  appAudioStart: 'audio:app-start',
  /** invoke: () => void — stop app-isolated native audio */
  appAudioStop: 'audio:app-stop',
  /** main -> renderer: AsrEvent */
  asrEvent: 'asr:event',
  /** invoke: () => {ready, status} — pull the last ready/status AsrEvents.
   * Cloud engines are ready in ms, BEFORE React subscribes; push-replay on
   * did-finish-load still races the subscription, so the renderer pulls. */
  asrReplay: 'asr:replay',
  /** invoke: () => PublicSettings */
  settingsGet: 'settings:get',
  /** invoke: (SettingsPatch) => PublicSettings */
  settingsSet: 'settings:set',
  /** invoke: () => SpeakerProfileSummary[]; embeddings stay main-process-only */
  speakerProfilesList: 'speaker-profiles:list',
  /** invoke: SpeakerProfileSaveRequest => SpeakerProfileSummary */
  speakerProfilesSave: 'speaker-profiles:save',
  /** invoke: (profileId) => boolean */
  speakerProfilesDelete: 'speaker-profiles:delete',
  /** invoke: () => string|null — choose a Codex working directory */
  codexPickCwd: 'codex:pick-cwd',
  /** invoke: () => {chars:number} — import a .md into the GLOBAL default KB (opens dialog) */
  knowledgeImport: 'knowledge:import',
  /** invoke: () => {chars:number} — clear the global default KB */
  knowledgeClear: 'knowledge:clear',
  /** invoke: (KbSlot) => {name,text,chars} | null — pick a resume/JD document
   * (.md/.txt/.docx/.pdf, parsed deterministically) for the CURRENT session */
  knowledgePick: 'knowledge:pick',
  /** invoke: () => SessionsFile — load persisted sessions */
  sessionsLoad: 'sessions:load',
  /** send: (SessionsFile) — persist sessions (debounced by renderer) */
  sessionsSave: 'sessions:save',
  /** invoke: () => string|null — full-screen capture, drag a region (stealth overlay), returns cropped dataURL */
  regionPick: 'region:pick',
  /** invoke (overlay→main): () => string|null — the captured full-screen image to draw */
  regionImage: 'region:image',
  /** send (overlay→main): (rect) — chosen region */
  regionRect: 'region:rect',
  /** send (overlay→main): () — cancel selection */
  regionCancel: 'region:cancel',
  /** invoke: (boolean) => boolean — toggles content protection live */
  stealthSet: 'stealth:set',
  /** send: hide window */
  winHide: 'win:hide',
  /** send: quit app (clean) */
  appQuit: 'app:quit',
  /** main -> renderer: request auto start capture (dev/E2E) */
  autoStart: 'capture:auto-start',
  /** main -> renderer: the screenshot hotkey was pressed */
  shotHotkey: 'shot:hotkey',
  /** renderer -> main: start a streaming answer (LlmAskPayload) */
  llmAsk: 'llm:ask',
  /** renderer -> main: screenshot + vision question ({requestId, question}); answer streams on llmEvent */
  shotAsk: 'shot:ask',
  /** renderer -> main: cancel a running request (requestId) */
  llmCancel: 'llm:cancel',
  /** main -> renderer: LlmEvent stream */
  llmEvent: 'llm:event',
  /** send: ({resume?, jd?}) — warm the DeepSeek KV prefix cache (P1-6):
   * one max_tokens=1 request whose system prompt is byte-identical to real
   * answer requests, so the first real question prefills from cache */
  llmPrewarm: 'llm:prewarm',
  /** invoke: ({memo, question, answer}) => string — async rolling interview
   * memo update (P1-5); cheap off-critical-path deepseek-chat call, '' = keep old */
  memoUpdate: 'llm:memo',
} as const;
