import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type {
  AnswerLang,
  AsrEvent,
  AudioInputConfig,
  AudioSourceRef,
  CaptureAppInfo,
  KbSlot,
  LlmAskPayload,
  PublicSettings,
  RecordingInfo,
  Speaker,
  StoredSession,
} from '../shared/protocol';
import {
  appendSegment,
  applySpeakerAttribution,
  assignSpeakerIdentity,
  nextSegmentId,
  percentile,
  reindexSegments,
  type TranscriptSegment,
} from '../shared/transcript';
import { answerTurnLabel, shouldAutoAnswer } from '../shared/answerOrigin';
import { selectInterviewMaterials } from '../shared/sceneContext';
import { recordingNoticeForPhase, recordingPrimaryLabel } from '../shared/recordingPresentation';
import { deriveConversationTitle } from '../shared/sessionPresentation';
import { answerFontSize } from '../shared/typography';
import {
  answerEventIsTerminal,
  applyAnswerEvent,
  sessionPersistDelay,
  sessionsSnapshot,
} from '../shared/answerStream';
import { LoopbackCapture } from './audio/loopbackCapture';
import { MicCapture, listMics } from './audio/micCapture';
import { TranscriptPanel } from './components/TranscriptPanel';
import { SettingsPanel } from './components/SettingsPanel';
import { StatusBar } from './components/StatusBar';
import { AnswerSession, type AnswerTurn } from './components/AnswerSession';
import { I18nProvider, getDict, type Dict } from './i18n';
import { captureErrorDetail } from '../shared/captureError';
import {
  INITIAL_CAPTURE_LIFECYCLE,
  captureLifecycleReducer,
  visibleCapturePhase,
} from './captureLifecycle';

export interface AsrUiState {
  phase: 'loading' | 'ready' | 'error';
  ep?: string;
  gpuSuspect?: boolean;
  workerState: 'loading' | 'listening' | 'speech' | 'transcribing' | 'stopped';
  lastError?: string;
}

export interface HudStats {
  lastE2eMs?: number;
  lastInferMs?: number;
  p50?: number;
  p95?: number;
  count: number;
}

const MAX_TURNS = 200;
// v2: only the last 8 turns ride along verbatim — the rolling memo carries
// older context, keeping per-request tokens flat as the interview runs long
const HISTORY_TURNS = 8;

let seq = 0;
const uid = (p: string) => `${p}-${++seq}-${Date.now()}`;

function newSession(name: string): StoredSession {
  return { id: uid('s'), name, createdAt: Date.now(), turns: [], segments: [] };
}

/** legacy single-slot KB → resume slot (dual-slot material, P0-2) */
function migrateKbSlots(s: StoredSession, fallbackName: string): StoredSession {
  if (!s.kbText || s.resumeText) return s;
  const { kbName, kbText, ...rest } = s;
  return { ...rest, resumeName: kbName ?? fallbackName, resumeText: kbText };
}

export function App() {
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [asr, setAsr] = useState<AsrUiState>({ phase: 'loading', workerState: 'loading' });
  const [captureLifecycle, dispatchCapture] = useReducer(
    captureLifecycleReducer,
    INITIAL_CAPTURE_LIFECYCLE,
  );
  const captureState = visibleCapturePhase(captureLifecycle.phase);
  const captureStarting = captureLifecycle.phase === 'starting';
  const [showSettings, setShowSettings] = useState(false);
  const [hud, setHud] = useState<HudStats>({ count: 0 });
  const [continuous, setContinuous] = useState(false);
  const [mics, setMics] = useState<{ deviceId: string; label: string }[]>([]);
  const [audioApps, setAudioApps] = useState<CaptureAppInfo[]>([]);
  const [recordingInfo, setRecordingInfo] = useState<RecordingInfo | null>(null);
  const [recordingNotice, setRecordingNotice] = useState<string | null>(null);
  const [transcriptNotice, setTranscriptNotice] = useState<string | null>(null);
  const [partials, setPartials] = useState<Record<string, { text: string; speaker: 'them' | 'me'; source?: AudioSourceRef }>>({});
  const [sessions, setSessions] = useState<StoredSession[]>([]);
  const [currentId, setCurrentId] = useState<string>('');
  const [kbNotice, setKbNotice] = useState<string | null>(null);
  const [persistFlushToken, setPersistFlushToken] = useState(0);

  const inputCapturesRef = useRef(new Map<string, LoopbackCapture | MicCapture>());
  const settingsRef = useRef<PublicSettings | null>(null);
  const e2eSamples = useRef<number[]>([]);
  const sessionsRef = useRef<StoredSession[]>([]);
  const currentIdRef = useRef<string>('');
  const answerLangRef = useRef<AnswerLang>('chinese');
  const requestSessionRef = useRef(new Map<string, string>());
  const loaded = useRef(false);
  const captureLifecycleRef = useRef(captureLifecycle);
  const activeRecordingRef = useRef<RecordingInfo | null>(null);
  const forcePersistUntilRef = useRef(0);

  // UI language: settings-driven; ref mirror so stable callbacks stay fresh
  const t = getDict(settings?.ui.lang);
  const tRef = useRef<Dict>(t);
  tRef.current = t;

  settingsRef.current = settings;
  captureLifecycleRef.current = captureLifecycle;
  sessionsRef.current = sessions;
  currentIdRef.current = currentId;

  const transitionCapture = useCallback(
    (action: Parameters<typeof captureLifecycleReducer>[1]) => {
      captureLifecycleRef.current = captureLifecycleReducer(captureLifecycleRef.current, action);
      dispatchCapture(action);
    },
    [],
  );

  const current = useMemo(
    () => sessions.find((s) => s.id === currentId) ?? null,
    [sessions, currentId],
  );
  const segments = current?.segments ?? [];

  const patchSession = useCallback((id: string, fn: (s: StoredSession) => StoredSession) => {
    setSessions((list) => list.map((s) => (s.id === id ? fn(s) : s)));
  }, []);

  const appendTurn = useCallback(
    (sessionId: string, turn: AnswerTurn) => {
      patchSession(sessionId, (s) => {
        const turns = [...s.turns, turn];
        return { ...s, turns: turns.length > MAX_TURNS ? turns.slice(turns.length - MAX_TURNS) : turns };
      });
    },
    [patchSession],
  );

  const buildHistory = useCallback((): { role: 'user' | 'assistant'; content: string }[] => {
    const s = sessionsRef.current.find((x) => x.id === currentIdRef.current);
    if (!s) return [];
    const done = s.turns.filter((t) => t.status === 'done' && t.kind !== 'translate').slice(-HISTORY_TURNS);
    return done.flatMap((t) => [
      { role: 'user' as const, content: t.label },
      { role: 'assistant' as const, content: t.text },
    ]);
  }, []);

  /** current session's dual-slot material (resume / JD / rolling memo) */
  const currentMaterial = useCallback((): { resume?: string; jd?: string; memo?: string } => {
    const s = sessionsRef.current.find((x) => x.id === currentIdRef.current);
    return selectInterviewMaterials(settingsRef.current?.llm.scene ?? 'interview', {
      resume: s?.resumeText || undefined,
      jd: s?.jdText || undefined,
      memo: s?.memo || undefined,
    });
  }, []);

  /** P1-6: ask main to warm the DeepSeek prefix cache for the current material */
  const prewarm = useCallback(
    (immediate: boolean) => {
      const m = currentMaterial();
      window.mc.prewarm({ resume: m.resume, jd: m.jd, immediate });
    },
    [currentMaterial],
  );

  // P1-5: rolling memo — fold each finished Q&A in asynchronously, one update
  // at a time per session (promise chain), never on the answer critical path
  const memoChain = useRef(new Map<string, Promise<void>>());
  const enqueueMemoUpdate = useCallback(
    (sid: string, question: string, answer: string) => {
      if (!question.trim() || !answer.trim()) return;
      const prev = memoChain.current.get(sid) ?? Promise.resolve();
      const next = prev
        .then(async () => {
          const old = sessionsRef.current.find((x) => x.id === sid)?.memo ?? '';
          const memo = await window.mc.memoUpdate({ memo: old, question, answer });
          if (memo) patchSession(sid, (s) => ({ ...s, memo }));
        })
        .catch(() => {});
      memoChain.current.set(sid, next);
    },
    [patchSession],
  );

  /** auto-name a session from its first real question (once) */
  const maybeTitle = useCallback(
    (sid: string, text?: string) => {
      if (!text?.trim()) return;
      patchSession(sid, (s) =>
        s.titled ? s : { ...s, name: deriveConversationTitle(text, tRef.current.app.newSession), titled: true },
      );
    },
    [patchSession],
  );

  const askLlm = useCallback(
    (
      mode: 'segment' | 'continuous' | 'free' | 'translate',
      text?: string,
      origin?: { speaker?: Speaker; source?: AudioSourceRef },
    ) => {
      const sid = currentIdRef.current;
      if (!sid) return;
      const requestId = uid('req');
      const activeSession = sessionsRef.current.find((x) => x.id === sid);
      const segs = activeSession?.segments ?? [];
      let question = text;
      let resolvedOrigin = origin;
      if (mode === 'continuous') {
        const latest = segs[segs.length - 1];
        if (!question && latest) {
          question = latest.text;
          resolvedOrigin = { speaker: latest.speaker, source: latest.source };
        }
      }
      const rawLabel = question ?? (mode === 'continuous' ? tRef.current.app.latestRemark : '');
      const label = mode === 'segment' || mode === 'continuous'
        ? answerTurnLabel(rawLabel, resolvedOrigin)
        : rawLabel;
      appendTurn(sid, {
        id: requestId,
        kind: mode,
        label,
        text: '',
        status: 'streaming',
        speaker: resolvedOrigin?.speaker,
        source: resolvedOrigin?.source,
      });
      requestSessionRef.current.set(requestId, sid);
      if (mode !== 'translate') maybeTitle(sid, text);
      const material = mode === 'translate' ? {} : currentMaterial();
      const payload: LlmAskPayload = {
        requestId,
        sessionId: sid,
        sessionName:
          activeSession?.titled || mode === 'translate'
            ? activeSession?.name
            : deriveConversationTitle(text ?? '', activeSession?.name ?? tRef.current.app.newSession),
        codexThreadId: activeSession?.codexThreadId,
        mode,
        question: mode === 'free' ? undefined : question,
        freeQuestion: mode === 'free' ? text : undefined,
        recentTranscript: segs.slice(-30).map((s) => s.text),
        answerLang: answerLangRef.current,
        history: mode === 'translate' ? undefined : buildHistory(),
        ...material,
      };
      window.mc.llmAsk(payload);
    },
    [appendTurn, buildHistory, currentMaterial, maybeTitle],
  );

  const askShot = useCallback(
    (question: string, imageDataUrl?: string) => {
      const sid = currentIdRef.current;
      if (!sid) return;
      const requestId = uid('shot');
      appendTurn(sid, {
        id: requestId,
        kind: 'vision',
        label: question || tRef.current.app.readShot,
        text: '',
        status: 'streaming',
      });
      requestSessionRef.current.set(requestId, sid);
      maybeTitle(sid, question || tRef.current.app.shotQuestion);
      const m = currentMaterial();
      const background = [m.resume, m.jd].filter(Boolean).join('\n\n') || undefined;
      const activeSession = sessionsRef.current.find((x) => x.id === sid);
      window.mc.shotAsk({
        requestId,
        sessionId: sid,
        sessionName: activeSession?.name,
        codexThreadId: activeSession?.codexThreadId,
        question,
        background,
        imageDataUrl,
      });
    },
    [appendTurn, currentMaterial, maybeTitle],
  );

  /** region screenshot flow (📷 button or hotkey): drag a region, then ask */
  const doRegionShot = useCallback(async () => {
    const img = await window.mc.pickRegion();
    if (img) askShot('', img);
  }, [askShot]);

  // ---- boot: load settings + sessions ----
  useEffect(() => {
    void window.mc.getSettings().then((s) => {
      setSettings(s);
      answerLangRef.current = s.llm.answerLang;
      void listMics().then(setMics).catch(() => undefined);
    });
    void window.mc.loadSessions().then((f) => {
      if (f.sessions.length) {
        // heal legacy duplicate segment ids (worker counter used to reset per
        // engine rebuild — translations then landed on multiple bubbles)
        setSessions(
          f.sessions.map((s) =>
            migrateKbSlots(
              { ...s, segments: reindexSegments(s.segments ?? []) },
              tRef.current.app.legacyKbName,
            ),
          ),
        );
        setCurrentId(f.currentId && f.sessions.some((s) => s.id === f.currentId) ? f.currentId : f.sessions[0].id);
      } else {
        const s = newSession(tRef.current.app.sessionN(1));
        setSessions([s]);
        setCurrentId(s.id);
      }
      loaded.current = true;
    });

    const handleAsrEvent = (ev: AsrEvent) => {
      if (ev.kind === 'ready') {
        setAsr((s) => ({ ...s, phase: 'ready', ep: ev.ep, gpuSuspect: ev.gpuSuspect, workerState: 'listening' }));
      } else if (ev.kind === 'status') {
        setAsr((s) => ({ ...s, workerState: ev.state }));
      } else if (ev.kind === 'error') {
        setAsr((s) => ({ ...s, phase: ev.fatal ? 'error' : s.phase, lastError: ev.message }));
      } else if (ev.kind === 'partial') {
        const key = ev.source?.inputId || ev.speaker;
        setPartials((p) => ({ ...p, [key]: { text: ev.text, speaker: ev.speaker, source: ev.source } }));
      } else if (ev.kind === 'speaker-attribution') {
        // Attribution is asynchronous and may arrive after the user switched
        // sessions. Find the owning segment globally instead of assuming the
        // currently visible session.
        setSessions((sessions) => sessions.map((session) => {
          const before = session.segments ?? [];
          const segments = applySpeakerAttribution(
            before,
            ev.utteranceId,
            ev.streamEpoch,
            ev.identity,
            ev.parts,
          );
          return segments === before ? session : { ...session, segments };
        }));
      } else if (ev.kind === 'segment') {
        const key = ev.source?.inputId || ev.speaker;
        setPartials((p) => {
          const next = { ...p };
          delete next[key];
          return next;
        }); // final replaces only this input's live partial
        const e2eMs = Date.now() - ev.timings.speechEndTs;
        const inferMs = ev.timings.inferEndTs - ev.timings.inferStartTs;
        e2eSamples.current.push(e2eMs);
        if (e2eSamples.current.length > 200) e2eSamples.current.shift();
        setHud({
          lastE2eMs: e2eMs,
          lastInferMs: inferMs,
          p50: percentile(e2eSamples.current, 50),
          p95: percentile(e2eSamples.current, 95),
          count: e2eSamples.current.length,
        });
        const linkedRecording = activeRecordingRef.current;
        const archive = linkedRecording
          ? { runId: linkedRecording.runId, sessionId: linkedRecording.sessionId }
          : undefined;
        const sid = archive?.sessionId ?? currentIdRef.current;
        setSessions((list) =>
          list.map((s) =>
            s.id === sid
              ? {
                  ...s,
                  segments: appendSegment(s.segments ?? [], {
                    // NOT ev.id: the worker counter resets per engine rebuild,
                    // duplicating ids inside a persisted session
                    id: nextSegmentId(s.segments ?? []),
                    text: ev.text,
                    originalText: ev.text,
                    archive,
                    lang: ev.lang,
                    speaker: ev.speaker,
                    source: ev.source,
                    speakerIdentity: ev.speakerIdentity,
                    utteranceId: ev.utteranceId,
                    streamEpoch: ev.streamEpoch,
                    words: ev.words,
                    startTs: ev.timings.speechStartTs,
                    endTs: ev.timings.speechEndTs,
                    e2eMs,
                    inferMs,
                  }),
                }
              : s,
          ),
        );
      }
    };
    const off = window.mc.onAsrEvent(handleAsrEvent);
    // instant-ready cloud engines emit ready/status BEFORE this subscription
    // exists — pull the last ones so the UI never sticks at "模型加载中"
    void window.mc.asrReplay().then(({ ready, status }) => {
      if (ready) handleAsrEvent(ready);
      if (status) handleAsrEvent(status);
    });

    const offLlm = window.mc.onLlmEvent((ev) => {
      if (ev.kind === 'thread') {
        const sid = requestSessionRef.current.get(ev.requestId);
        if (sid) patchSession(sid, (s) => ({ ...s, codexThreadId: ev.threadId }));
        return;
      }
      setSessions((list) => applyAnswerEvent(list, ev));
      if (answerEventIsTerminal(ev)) {
        forcePersistUntilRef.current = Date.now() + 50;
        setPersistFlushToken((token) => token + 1);
      }
      // fold finished ANSWER turns into the session memo (async, off-path);
      // translate/vision turns are not interview Q&A
      if (ev.kind === 'done') {
        const s = sessionsRef.current.find((x) => x.turns.some((t) => t.id === ev.requestId));
        const t = s?.turns.find((x) => x.id === ev.requestId);
        if (s && t && (t.kind === 'segment' || t.kind === 'continuous' || t.kind === 'free')) {
          enqueueMemoUpdate(s.id, t.label, ev.text || t.text);
        }
        requestSessionRef.current.delete(ev.requestId);
      } else if (ev.kind === 'error' || ev.kind === 'cancelled') {
        requestSessionRef.current.delete(ev.requestId);
      }
    });

    const offShot = window.mc.onShotHotkey(() => void doRegionShot());
    const offRecording = window.mc.onRecordingEvent((event) => {
      if (event.kind === 'started') {
        setRecordingInfo(event.info);
        activeRecordingRef.current = event.info;
        dispatchCapture({ type: 'archive-event', status: 'recording' });
        setRecordingNotice(null);
      } else if (event.kind === 'stopped' || event.kind === 'recovered') {
        setRecordingInfo(event.info);
        if (event.kind === 'stopped') {
          activeRecordingRef.current = null;
          dispatchCapture({ type: 'archive-event', status: 'stopped' });
        }
      } else {
        if (event.info) {
          setRecordingInfo(event.info);
          if (event.info.status === 'failed') {
            activeRecordingRef.current = null;
            dispatchCapture({ type: 'archive-event', status: 'failed' });
          } else if (event.info.status === 'paused') {
            dispatchCapture({ type: 'archive-event', status: 'paused' });
          } else if (event.info.status === 'recording') {
            dispatchCapture({ type: 'archive-event', status: 'recording' });
          }
        }
        if ('message' in event) setRecordingNotice(event.message);
      }
    });

    window.__mcAutoStart = () => void startCapture();
    return () => {
      off();
      offLlm();
      offShot();
      offRecording();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- persist sessions (debounced) ----
  useEffect(() => {
    if (!loaded.current) return;
    const delay = sessionPersistDelay(forcePersistUntilRef.current);
    const snapshot = sessionsSnapshot(sessions, currentId);
    const t = setTimeout(() => window.mc.saveSessions(snapshot), delay);
    return () => clearTimeout(t);
  }, [sessions, currentId, persistFlushToken]);

  // ---- apply UI theme + answer font scale to the document root ----
  useEffect(() => {
    const ui = settings?.ui;
    if (!ui) return;
    document.documentElement.dataset.fontScale = ui.fontScale ?? 'medium';
    document.documentElement.style.setProperty('--answer-font-size', answerFontSize(ui.fontScale));
    document.documentElement.style.setProperty('--window-bg-opacity', String(ui.opacity ?? 0.94));
    const apply = () => {
      const mode = ui.theme ?? 'dark';
      const dark =
        mode === 'system' ? window.matchMedia('(prefers-color-scheme: dark)').matches : mode === 'dark';
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    };
    apply();
    if ((ui.theme ?? 'dark') !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [settings]);

  // auto-dismiss the KB parse notice
  useEffect(() => {
    if (!kbNotice) return;
    const t = setTimeout(() => setKbNotice(null), 8000);
    return () => clearTimeout(t);
  }, [kbNotice]);

  useEffect(() => {
    if (!transcriptNotice) return;
    const timer = setTimeout(() => setTranscriptNotice(null), 9000);
    return () => clearTimeout(timer);
  }, [transcriptNotice]);

  // switching sessions swaps the material → prefix dirty (reheats if capturing)
  useEffect(() => {
    if (!loaded.current || !currentId) return;
    prewarm(false);
  }, [currentId, settings?.llm.scene, prewarm]);

  // Continuous mode is source-neutral: any configured role can ask a question.
  const lastSeg = segments.length ? segments[segments.length - 1] : null;
  useEffect(() => {
    if (!continuous || !lastSeg) return;
    if (!shouldAutoAnswer(lastSeg.text, lastSeg.speaker)) return;
    const timer = setTimeout(() => askLlm('continuous', lastSeg.text, {
      speaker: lastSeg.speaker,
      source: lastSeg.source,
    }), 1100);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [continuous, lastSeg?.id, lastSeg?.endTs]);

  const stopInputCaptures = useCallback(async () => {
    const captures = [...inputCapturesRef.current.values()];
    inputCapturesRef.current.clear();
    await Promise.all([
      ...captures.map((capture) => capture.stop()),
      window.mc.stopAppAudio(),
    ]);
  }, []);

  const startConfiguredInputs = useCallback(async (inputs: AudioInputConfig[]): Promise<number> => {
    let started = 0;
    for (const input of inputs.filter((item) => item.enabled)) {
      try {
        if (input.kind === 'application') {
          if (!input.appBundleId) throw new Error(tRef.current.app.applicationSourceMissing);
          await window.mc.startAppAudio({
            inputId: input.id,
            bundleId: input.appBundleId,
            name: input.appName || input.label,
            label: input.label,
            role: input.role,
          });
        } else if (input.kind === 'system') {
          const capture = new LoopbackCapture();
          await capture.start(window.mc.platform, (buf, ts, actual) => {
            window.mc.sendPcm(buf, ts, input.role, { ...actual, inputId: input.id, label: input.label });
          });
          inputCapturesRef.current.set(input.id, capture);
        } else {
          const capture = new MicCapture();
          await capture.start(
            input.deviceId,
            (buf, ts, actual) => {
              window.mc.sendPcm(buf, ts, input.role, {
                ...actual,
                kind: input.kind,
                inputId: input.id,
                label: input.label,
              });
            },
            { audioProcessing: input.kind === 'microphone', sourceKind: input.kind },
          );
          inputCapturesRef.current.set(input.id, capture);
        }
        started += 1;
      } catch (error) {
        const message = `${input.label}：${captureErrorDetail(error)}`;
        window.mc.warnRecording(message, input.id);
        setRecordingNotice(message);
      }
    }
    void listMics().then(setMics).catch(() => undefined);
    return started;
  }, []);

  const startCapture = useCallback(async () => {
    const cfg = settingsRef.current;
    const phase = captureLifecycleRef.current.phase;
    if (!cfg || (phase !== 'idle' && phase !== 'paused')) return;
    const previous: 'idle' | 'paused' = phase;
    const inputs = cfg.audio.inputs.filter((input) => input.enabled);
    if (!inputs.length) {
      setRecordingNotice('请先在设置中启用至少一个音频输入');
      return;
    }
    // A new attempt owns the capture notice. ASR engine errors remain in
    // asr.lastError and are never confused with stale input-start failures.
    setRecordingNotice(null);
    transitionCapture({
      type: 'start-begin',
      resuming: previous === 'paused',
      archiveEnabled: cfg.recording.enabled,
    });
    let archiveStarted = previous === 'paused';
    try {
      const session = sessionsRef.current.find((item) => item.id === currentIdRef.current);
      if (previous !== 'paused' && cfg.recording.enabled && session) {
        const info = await window.mc.startRecording({ sessionId: session.id, sessionName: session.name });
        archiveStarted = !!info;
        if (info) {
          setRecordingInfo(info);
          activeRecordingRef.current = info;
          transitionCapture({ type: 'archive-active' });
        }
      } else if (previous !== 'paused') {
        activeRecordingRef.current = null;
      }
      const started = await startConfiguredInputs(inputs);
      if (started === 0) throw new Error('所有音频输入均启动失败');
      transitionCapture({ type: 'inputs-started' });
      if (previous === 'paused' && archiveStarted) {
        const info = await window.mc.resumeRecording();
        if (info) {
          setRecordingInfo(info);
          activeRecordingRef.current = info;
          transitionCapture({ type: 'archive-active' });
        }
      }
      window.mc.captureStarted();
      transitionCapture({ type: 'capture-active' });
      setRecordingNotice(started < inputs.length ? `已启动 ${started}/${inputs.length} 个音频输入` : null);
      prewarm(true);
    } catch (error) {
      const failures = [captureErrorDetail(error)];
      try {
        await stopInputCaptures();
      } catch (cleanupError) {
        failures.push(`停止输入失败：${captureErrorDetail(cleanupError)}`);
      }
      if (archiveStarted && previous !== 'paused') {
        try {
          await window.mc.stopRecording({ error: failures[0] });
        } catch (archiveError) {
          failures.push(`结束归档失败：${captureErrorDetail(archiveError)}`);
        }
      }
      if (previous !== 'paused') activeRecordingRef.current = null;
      const detail = failures.join('；');
      const message = tRef.current.app.captureStartFail(detail);
      setRecordingNotice(message);
      transitionCapture({
        type: 'start-failed',
        previous,
        error: detail,
        archiveFailed: archiveStarted && previous !== 'paused',
      });
    }
  }, [prewarm, startConfiguredInputs, stopInputCaptures, transitionCapture]);

  const settleCapture = useCallback(async (
    mode: 'pause' | 'stop',
  ): Promise<{ info: RecordingInfo | null; errors: string[] }> => {
    const phase = captureLifecycleRef.current.phase;
    if (mode === 'pause' ? phase !== 'recording' : phase === 'idle' || phase === 'stopping') {
      return { info: null, errors: [] };
    }
    transitionCapture({ type: 'shutdown-begin', mode });
    setRecordingNotice(recordingNoticeForPhase('draining'));
    const errors: string[] = [];
    let info: RecordingInfo | null = null;
    try {
      try {
        await stopInputCaptures();
        transitionCapture({ type: 'inputs-settled' });
      } catch (error) {
        const message = `停止音频输入失败：${captureErrorDetail(error)}`;
        errors.push(message);
        transitionCapture({ type: 'inputs-settled', error: message });
      }

      try {
        const drained = await window.mc.captureStopped();
        if (drained) {
          transitionCapture({ type: 'drain-settled', result: 'drained' });
        } else {
          const message = '等待最终转写超时；已使用当前逐字稿继续收尾';
          errors.push(message);
          transitionCapture({ type: 'drain-settled', result: 'timed-out', error: message });
        }
      } catch (error) {
        const message = `ASR 收尾失败：${captureErrorDetail(error)}`;
        errors.push(message);
        transitionCapture({ type: 'drain-settled', result: 'failed', error: message });
      }

      if (activeRecordingRef.current) {
        try {
          info = mode === 'pause'
            ? await window.mc.pauseRecording()
            : await window.mc.stopRecording();
          if (info) setRecordingInfo(info);
          transitionCapture({
            type: 'archive-settled',
            result: mode === 'pause' ? 'paused' : 'stopped',
          });
        } catch (error) {
          const message = `${mode === 'pause' ? '暂停' : '停止'}归档失败：${captureErrorDetail(error)}`;
          errors.push(message);
          transitionCapture({ type: 'archive-settled', result: 'failed', error: message });
        }
      }
    } finally {
      if (mode === 'stop') activeRecordingRef.current = null;
      const error = errors.length ? errors.join('；') : undefined;
      transitionCapture({ type: 'shutdown-complete', mode, error });
      setRecordingNotice(error ?? recordingNoticeForPhase('settled'));
    }
    return { info, errors };
  }, [stopInputCaptures, transitionCapture]);

  const pauseCapture = useCallback(async () => {
    await settleCapture('pause');
  }, [settleCapture]);

  const stopCapture = useCallback(async () => {
    const { info } = await settleCapture('stop');
    const cfg = settingsRef.current;
    if (!info || info.status !== 'stopped' || !cfg?.recording.codexHook?.enabled) return;
    const session = sessionsRef.current.find((item) => item.id === info.sessionId);
    if (!session) return;
    const turnId = `hook-${info.runId}`;
    appendTurn(session.id, {
      id: turnId,
      kind: 'hook',
      label: '录音完成 Hook',
      text: '',
      status: 'streaming',
    });
    setRecordingNotice(recordingNoticeForPhase('hook'));
    const material = currentMaterial();
    try {
      const result = await window.mc.runRecordingHook({
        recording: info,
        sessionId: session.id,
        sessionName: session.name,
        resume: material.resume,
        jd: material.jd,
      });
      patchSession(session.id, (stored) => ({
        ...stored,
        turns: stored.turns.map((turn) => turn.id === turnId
          ? result.status === 'succeeded'
            ? { ...turn, text: result.text ?? '', status: 'done' as const }
            : { ...turn, status: 'error' as const, error: result.error ?? 'Codex Hook 未执行' }
          : turn),
      }));
      setRecordingNotice(result.status === 'succeeded' ? 'Codex 已完成' : `Codex 执行失败：${result.error ?? '未执行'}`);
    } catch (error) {
      const message = (error as Error).message;
      patchSession(session.id, (stored) => ({
        ...stored,
        turns: stored.turns.map((turn) => turn.id === turnId
          ? { ...turn, status: 'error' as const, error: message }
          : turn),
      }));
      setRecordingNotice(`Codex 执行失败：${message}`);
    }
  }, [appendTurn, currentMaterial, patchSession, settleCapture]);

  const setSeg = useCallback(
    (segId: number, patch: Partial<TranscriptSegment>) => {
      const sid = currentIdRef.current;
      setSessions((list) =>
        list.map((s) =>
          s.id === sid
            ? { ...s, segments: (s.segments ?? []).map((g) => (g.id === segId ? { ...g, ...patch } : g)) }
            : s,
        ),
      );
    },
    [],
  );

  const translateSegment = useCallback(
    (seg: TranscriptSegment) => {
      if (seg.translating) return; // re-translating an already-translated bubble is allowed
      setSeg(seg.id, { translating: true });
      window.mc
        .translate(seg.text)
        .then((zh) => setSeg(seg.id, { translation: zh, translating: false }))
        .catch(() => setSeg(seg.id, { translation: tRef.current.app.translateFail, translating: false }));
    },
    [setSeg],
  );

  const appendTranscriptAudit = useCallback(async (
    seg: TranscriptSegment,
    action:
      | { kind: 'revision'; previousText: string; revisedText: string }
      | { kind: 'annotation'; annotationId: string; text: string }
      | { kind: 'speaker_assignment'; identity: NonNullable<TranscriptSegment['speakerIdentity']> },
    occurredAt: number,
  ) => {
    if (!seg.archive) {
      setTranscriptNotice(tRef.current.transcript.unlinkedWarning);
      return;
    }
    const result = await window.mc.appendTranscriptAudit({
      archive: seg.archive,
      segment: {
        id: seg.id,
        wallStartTs: seg.startTs,
        wallEndTs: seg.endTs,
        speaker: seg.speaker ?? 'them',
        source: seg.source,
        originalText: seg.originalText ?? seg.text,
      },
      action,
      occurredAt,
    });
    setTranscriptNotice(result.appended ? tRef.current.transcript.scriptUpdated : result.warning ?? tRef.current.transcript.unlinkedWarning);
  }, []);

  const editTranscriptSegment = useCallback((seg: TranscriptSegment, value: string) => {
    const text = value.trim();
    if (!text || text === seg.text) return;
    const occurredAt = Date.now();
    setSeg(seg.id, {
      text,
      originalText: seg.originalText ?? seg.text,
      revisedAt: occurredAt,
      translation: undefined,
      translating: false,
    });
    void appendTranscriptAudit(seg, {
      kind: 'revision',
      previousText: seg.text,
      revisedText: text,
    }, occurredAt);
  }, [appendTranscriptAudit, setSeg]);

  const annotateTranscriptSegment = useCallback((seg: TranscriptSegment, value: string) => {
    const text = value.trim();
    if (!text) return;
    const createdAt = Date.now();
    const annotation = { id: uid('note'), text, createdAt };
    setSeg(seg.id, { annotations: [...(seg.annotations ?? []), annotation] });
    void appendTranscriptAudit(seg, {
      kind: 'annotation',
      annotationId: annotation.id,
      text,
    }, createdAt);
  }, [appendTranscriptAudit, setSeg]);

  const assignTranscriptSpeaker = useCallback((seg: TranscriptSegment, value: string) => {
    const displayName = value.trim();
    if (!displayName) return;
    const sid = currentIdRef.current;
    const clusterId = seg.speakerIdentity?.clusterId ?? `manual:${sid}:${seg.id}`;
    const identity = {
      ...seg.speakerIdentity,
      clusterId,
      displayName,
      status: 'manual' as const,
    };
    const session = sessionsRef.current.find((item) => item.id === sid);
    const affected = (session?.segments ?? []).filter((item) =>
      item.id === seg.id || item.speakerIdentity?.clusterId === clusterId,
    );
    patchSession(sid, (stored) => ({
      ...stored,
      segments: assignSpeakerIdentity(
        stored.segments ?? [],
        affected.map((item) => item.id),
        identity,
      ),
    }));
    for (const item of affected) {
      void appendTranscriptAudit(item, { kind: 'speaker_assignment', identity }, Date.now());
    }
    // Persist the human-approved name separately from session text. Failure is
    // non-destructive: the current transcript label remains intact.
    void window.mc.saveSpeakerProfile({
      profileId: seg.speakerIdentity?.profileId,
      displayName,
      clusterId,
    }).then((profile) => {
      patchSession(sid, (stored) => ({
        ...stored,
        segments: assignSpeakerIdentity(
          stored.segments ?? [],
          (stored.segments ?? [])
            .filter((item) => item.speakerIdentity?.clusterId === clusterId || item.id === seg.id)
            .map((item) => item.id),
          { ...identity, profileId: profile.id },
        ),
      }));
    }).catch((error) => {
      console.warn('[speaker-profile] save failed:', (error as Error).message);
    });
  }, [appendTranscriptAudit, patchSession]);

  const toggleAnswerLang = useCallback(async () => {
    if (!settings) return;
    const next: AnswerLang = settings.llm.answerLang === 'chinese' ? 'english' : 'chinese';
    answerLangRef.current = next;
    const updated = await window.mc.setSettings({ llm: { answerLang: next } });
    setSettings(updated);
    answerLangRef.current = updated.llm.answerLang;
    prewarm(false); // lang is part of the stable prefix → mark dirty / reheat
  }, [settings, prewarm]);

  const refreshAudioApps = useCallback(() => {
    if (window.mc.platform !== 'darwin') return;
    void window.mc
      .listAudioApps()
      .then(setAudioApps)
      .catch((e) => setAsr((s) => ({ ...s, lastError: tRef.current.app.audioAppsListFail((e as Error).message) })));
  }, []);

  const clearTranscript = useCallback(() => {
    patchSession(currentIdRef.current, (s) => ({ ...s, segments: [] }));
  }, [patchSession]);

  const cancelTurn = useCallback(
    (id: string) => {
      window.mc.llmCancel(id);
      setSessions((list) => applyAnswerEvent(list, { requestId: id, kind: 'cancelled' }));
      requestSessionRef.current.delete(id);
      forcePersistUntilRef.current = Date.now() + 50;
      setPersistFlushToken((token) => token + 1);
    },
    [],
  );

  const createSession = useCallback(() => {
    const s = newSession(tRef.current.app.sessionN(sessionsRef.current.length + 1));
    setSessions((list) => [...list, s]);
    setCurrentId(s.id);
  }, []);

  const deleteSession = useCallback((id: string) => {
    if (activeRecordingRef.current?.sessionId === id) {
      setTranscriptNotice(tRef.current.answer.deleteRecordingSession);
      return;
    }
    setSessions((list) => {
      const next = list.filter((s) => s.id !== id);
      if (next.length === 0) {
        const s = newSession(tRef.current.app.sessionN(1));
        setCurrentId(s.id);
        return [s];
      }
      setCurrentId((cur) => (cur === id ? next[0].id : cur));
      return next;
    });
  }, []);

  const renameSession = useCallback(
    (id: string, name: string) => {
      patchSession(id, (s) => ({ ...s, name: name.trim() || s.name, titled: true }));
    },
    [patchSession],
  );

  const pickKb = useCallback(
    async (slot: KbSlot) => {
      const r = await window.mc.pickKnowledge(slot);
      if (!r) return;
      if (!r.text.trim()) {
        // deterministic parsers return '' for scanned/image-only PDFs
        setKbNotice(tRef.current.app.kbNoText(r.name));
        return;
      }
      setKbNotice(null);
      patchSession(currentIdRef.current, (s) =>
        slot === 'resume'
          ? { ...s, resumeName: r.name, resumeText: r.text }
          : { ...s, jdName: r.name, jdText: r.text },
      );
      // material changed → reheat the prefix cache with the fresh bytes;
      // patchSession is async (React state), so pass the new slots directly
      window.mc.prewarm({
        resume: slot === 'resume' ? r.text : currentMaterial().resume,
        jd: slot === 'jd' ? r.text : currentMaterial().jd,
        immediate: true,
      });
    },
    [patchSession, currentMaterial],
  );

  const clearKb = useCallback(
    (slot: KbSlot) => {
      patchSession(currentIdRef.current, (s) =>
        slot === 'resume'
          ? { ...s, resumeName: undefined, resumeText: undefined }
          : { ...s, jdName: undefined, jdText: undefined },
      );
      // prefix went stale; reheats now if capturing, else at the next ▶
      window.mc.prewarm({
        resume: slot === 'resume' ? undefined : currentMaterial().resume,
        jd: slot === 'jd' ? undefined : currentMaterial().jd,
      });
    },
    [patchSession, currentMaterial],
  );

  return (
    <I18nProvider lang={settings?.ui.lang}>
    <div className="app">
      <header className="titlebar">
        <span className="brand">MeetingCopilot</span>
        <div className="titlebar-actions">
          <button
            className="btn btn-record"
            onClick={() => void startCapture()}
            disabled={asr.phase !== 'ready' || captureStarting || captureState === 'recording'}
            title={captureState === 'paused' ? t.titlebar.resumeTitle : t.titlebar.startTitle}
          >
            <span className="record-dot" aria-hidden="true">●</span>
            {recordingPrimaryLabel(
              captureStarting ? 'starting' : captureState,
              settings?.ui.lang === 'en' ? 'en' : 'zh',
            )}
          </button>
          <button
            className="btn"
            onClick={() => void pauseCapture()}
            disabled={captureState !== 'recording'}
            title={t.titlebar.pauseTitle}
          >
            {t.titlebar.pause}
          </button>
          <button
            className="btn"
            onClick={() => void stopCapture()}
            disabled={captureState === 'idle' || captureState === 'starting'}
            title={t.titlebar.stopTitle}
          >
            {t.titlebar.stop}
          </button>
          <button className="btn" onClick={() => setShowSettings((v) => !v)} title={t.titlebar.settingsTitle}>
            ⚙
          </button>
          <button className="btn" onClick={() => window.mc.hide()} title={t.titlebar.hideTitle}>
            —
          </button>
          <button className="btn btn-close" onClick={() => window.mc.quit()} title={t.titlebar.quitTitle}>
            ✕
          </button>
        </div>
      </header>

      {showSettings && settings && (
        <SettingsPanel
          settings={settings}
          mics={mics}
          audioApps={audioApps}
          onRefreshAudioApps={refreshAudioApps}
          captureActive={captureState !== 'idle'}
          resumeName={current?.resumeName}
          resumeChars={current?.resumeText?.length}
          jdName={current?.jdName}
          jdChars={current?.jdText?.length}
          notice={kbNotice}
          onPickKb={(slot) => void pickKb(slot)}
          onClearKb={clearKb}
          onSaved={(s) => {
            setSettings(s);
            answerLangRef.current = s.llm.answerLang;
            setShowSettings(false);
          }}
          onClose={() => setShowSettings(false)}
        />
      )}

      <div className="panes">
        <TranscriptPanel
          segments={segments}
          partials={partials}
          onAsk={(text, source, speaker) => askLlm('segment', text, { source, speaker })}
          onTranslate={translateSegment}
          onEdit={editTranscriptSegment}
          onAnnotate={annotateTranscriptSegment}
          onAssignSpeaker={assignTranscriptSpeaker}
          onClear={clearTranscript}
          notice={transcriptNotice}
        />
        <AnswerSession
          sessions={sessions}
          currentId={currentId}
          turns={current?.turns ?? []}
          continuous={continuous}
          answerLang={settings?.llm.answerLang ?? 'chinese'}
          onToggleContinuous={() => setContinuous((value) => !value)}
          onToggleAnswerLang={() => void toggleAnswerLang()}
          onSwitch={setCurrentId}
          onNew={createSession}
          onDelete={deleteSession}
          onRename={renameSession}
          onCancel={cancelTurn}
          onFreeAsk={(q) => askLlm('free', q)}
          onShotAsk={askShot}
        />
      </div>

      <StatusBar
        asr={asr}
        capturing={captureState === 'recording'}
        captureStarting={captureStarting}
        recording={recordingInfo}
        recordingNotice={recordingNotice}
        hud={settings?.ui.showHud ? hud : undefined}
      />
    </div>
    </I18nProvider>
  );
}
