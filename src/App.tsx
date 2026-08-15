import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AnswerLang,
  AssistantMode,
  AsrEvent,
  AudioSourceRef,
  CaptureAppInfo,
  KbSlot,
  PublicSettings,
  StoredSession,
} from '../shared/protocol';
import {
  appendSegment,
  applySpeakerAttribution,
  nextSegmentId,
  percentile,
  reindexSegments,
} from '../shared/transcript';
import { selectInterviewMaterials } from '../shared/sceneContext';
import { capturePrimaryLabel } from '../shared/recordingPresentation';
import { assistantRecordingEnabled } from '../shared/assistantInteraction';
import { answerFontSize } from '../shared/typography';
import {
  answerEventIsTerminal,
  applyAnswerEvent,
  sessionPersistDelay,
  sessionsSnapshot,
} from '../shared/answerStream';
import { listMics } from './audio/micCapture';
import { TranscriptPanel } from './components/TranscriptPanel';
import { SettingsPanel } from './components/SettingsPanel';
import { StatusBar } from './components/StatusBar';
import { AnswerSession } from './components/AnswerSession';
import { AssistantModeSwitch } from './components/AssistantModeSwitch';
import { I18nProvider, getDict, type Dict } from './i18n';
import { nextUiId } from './controllers/appIds';
import { useAnswerController } from './controllers/useAnswerController';
import { useCaptureController } from './controllers/useCaptureController';
import { useTranscriptController } from './controllers/useTranscriptController';
import { useAssistantAutomation } from './controllers/useAssistantAutomation';
import type { AsrUiState, HudStats } from './appViewModel';
function newSession(name: string): StoredSession {
  return { id: nextUiId('s'), name, createdAt: Date.now(), turns: [], segments: [] };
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
  const [showSettings, setShowSettings] = useState(false);
  const [hud, setHud] = useState<HudStats>({ count: 0 });
  const [mics, setMics] = useState<{ deviceId: string; label: string }[]>([]);
  const [audioApps, setAudioApps] = useState<CaptureAppInfo[]>([]);
  const [transcriptNotice, setTranscriptNotice] = useState<string | null>(null);
  const [partials, setPartials] = useState<Record<string, { text: string; speaker: 'them' | 'me'; source?: AudioSourceRef }>>({});
  const [sessions, setSessions] = useState<StoredSession[]>([]);
  const [currentId, setCurrentId] = useState<string>('');
  const [kbNotice, setKbNotice] = useState<string | null>(null);
  const [persistFlushToken, setPersistFlushToken] = useState(0);
  const settingsRef = useRef<PublicSettings | null>(null);
  const e2eSamples = useRef<number[]>([]);
  const sessionsRef = useRef<StoredSession[]>([]);
  const currentIdRef = useRef<string>('');
  const answerLangRef = useRef<AnswerLang>('chinese');
  const loaded = useRef(false);
  const forcePersistUntilRef = useRef(0);
  // UI language: settings-driven; ref mirror so stable callbacks stay fresh
  const t = getDict(settings?.ui.lang);
  const tRef = useRef<Dict>(t);
  tRef.current = t;
  settingsRef.current = settings;
  sessionsRef.current = sessions;
  currentIdRef.current = currentId;
  const current = useMemo(
    () => sessions.find((s) => s.id === currentId) ?? null,
    [sessions, currentId],
  );
  const segments = current?.segments ?? [], lastSeg = segments.length ? segments[segments.length - 1] : null;
  const archiveEnabled = settings ? assistantRecordingEnabled(settings.assistant) : false;
  const patchSession = useCallback((id: string, fn: (s: StoredSession) => StoredSession) => {
    setSessions((list) => list.map((s) => (s.id === id ? fn(s) : s)));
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
  const cancelAnswerState = useCallback((requestId: string) => {
    setSessions((list) => applyAnswerEvent(list, { requestId, kind: 'cancelled' }));
    forcePersistUntilRef.current = Date.now() + 50;
    setPersistFlushToken((token) => token + 1);
  }, []);

  const {
    requestSessionRef,
    appendTurn,
    enqueueMemoUpdate,
    askLlm,
    askShot,
    doRegionShot,
    cancelTurn,
  } = useAnswerController({
    sessionsRef,
    currentIdRef,
    answerLangRef,
    tRef,
    patchSession,
    currentMaterial,
    cancelAnswerState,
  });

  const {
    captureState,
    captureStarting,
    recordingInfo,
    recordingNotice,
    activeRecordingRef,
    start: startCapture,
    pause: pauseCapture,
    stop: stopCapture,
    handleRecordingEvent,
  } = useCaptureController({
    settingsRef,
    sessionsRef,
    currentIdRef,
    tRef,
    setMics,
    appendTurn,
    patchSession,
    currentMaterial,
    prewarm,
  });
  const assistant = useAssistantAutomation({
    settings,
    sessionsRef,
    currentId,
    lastSegment: lastSeg,
    enabled: captureState === 'recording',
    askLlm,
    answerLangRef,
    onNotice: setTranscriptNotice,
  });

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
      assistant.handleAsrEvent(ev);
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
        assistant.handleLlmDone(ev.requestId, ev.text);
        const s = sessionsRef.current.find((x) => x.turns.some((t) => t.id === ev.requestId));
        const t = s?.turns.find((x) => x.id === ev.requestId);
        if (s && t && (t.kind === 'segment' || t.kind === 'continuous' || t.kind === 'free')) {
          enqueueMemoUpdate(s.id, t.label, ev.text || t.text);
        }
        requestSessionRef.current.delete(ev.requestId);
      } else if (ev.kind === 'error' || ev.kind === 'cancelled') {
        assistant.discardRequest(ev.requestId);
        requestSessionRef.current.delete(ev.requestId);
      }
    });

    const offShot = window.mc.onShotHotkey(() => void doRegionShot());
    const offRecording = window.mc.onRecordingEvent(handleRecordingEvent);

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

  const {
    translate: translateSegment,
    edit: editTranscriptSegment,
    annotate: annotateTranscriptSegment,
    assignSpeaker: assignTranscriptSpeaker,
  } = useTranscriptController({
    sessionsRef,
    currentIdRef,
    tRef,
    setSessions,
    patchSession,
    setNotice: setTranscriptNotice,
  });
  const toggleAnswerLang = useCallback(async () => {
    if (!settings) return;
    const next: AnswerLang = settings.llm.answerLang === 'chinese' ? 'english' : 'chinese';
    answerLangRef.current = next;
    const updated = await window.mc.setSettings({ llm: { answerLang: next } });
    setSettings(updated);
    answerLangRef.current = updated.llm.answerLang;
    prewarm(false); // lang is part of the stable prefix → mark dirty / reheat
  }, [settings, prewarm]);

  const setAssistantMode = useCallback(async (mode: AssistantMode) => {
    setSettings(await window.mc.setSettings({ assistant: { mode } }));
    assistant.stopSpeaking();
  }, [assistant.stopSpeaking]);
  const toggleContinuousAnswer = useCallback(async () => {
    if (!settings) return;
    const continuousAnswerEnabled = !settings.assistant.continuousAnswerEnabled;
    const updated = await window.mc.setSettings({ assistant: { continuousAnswerEnabled } });
    if (!updated.assistant.continuousAnswerEnabled) assistant.stopSpeaking();
    setSettings(updated);
  }, [assistant.stopSpeaking, settings]);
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
        {settings && <AssistantModeSwitch mode={settings.assistant.mode} disabled={captureState !== 'idle'} onChange={(mode) => void setAssistantMode(mode)} />}
        <div className="titlebar-actions">
          <button
            className={`btn btn-record${archiveEnabled ? '' : ' btn-listen'}`}
            onClick={() => void startCapture()}
            disabled={asr.phase !== 'ready' || captureStarting || captureState === 'recording'}
            title={captureState === 'paused'
              ? archiveEnabled ? t.titlebar.resumeTitle : t.titlebar.resumeListeningTitle
              : archiveEnabled ? t.titlebar.startTitle : t.titlebar.startListeningTitle}
          >
            <span className="record-dot" aria-hidden="true">●</span>
            {capturePrimaryLabel(
              captureStarting ? 'starting' : captureState,
              settings?.ui.lang === 'en' ? 'en' : 'zh',
              archiveEnabled,
            )}
          </button>
          <button
            className="btn"
            onClick={() => void pauseCapture()}
            disabled={captureState !== 'recording'}
            title={archiveEnabled ? t.titlebar.pauseTitle : t.titlebar.pauseListeningTitle}
          >
            {t.titlebar.pause}
          </button>
          <button
            className="btn"
            onClick={() => void stopCapture()}
            disabled={captureState === 'idle' || captureState === 'starting'}
            title={archiveEnabled ? t.titlebar.stopTitle : t.titlebar.stopListeningTitle}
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
          continuous={settings?.assistant.continuousAnswerEnabled ?? false}
          answerLang={settings?.llm.answerLang ?? 'chinese'}
          onToggleContinuous={() => void toggleContinuousAnswer()}
          onToggleAnswerLang={() => void toggleAnswerLang()}
          onSwitch={setCurrentId}
          onNew={createSession}
          onDelete={deleteSession}
          onRename={renameSession}
          onCancel={cancelTurn}
          onFreeAsk={(q) => askLlm('free', q)}
          onShotAsk={askShot}
          speakingTurnId={assistant.speakingTurnId}
          onSpeak={assistant.speakTurn}
          onStopSpeaking={assistant.stopSpeaking}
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
