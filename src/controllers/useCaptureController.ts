import { useCallback, useReducer, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type {
  AudioInputConfig,
  PublicSettings,
  RecordingEvent,
  RecordingInfo,
  StoredSession,
} from '../../shared/protocol';
import { captureErrorDetail } from '../../shared/captureError';
import { assistantCaptureInputs, assistantRecordingEnabled } from '../../shared/assistantInteraction';
import { recordingNoticeForPhase } from '../../shared/recordingPresentation';
import { LoopbackCapture } from '../audio/loopbackCapture';
import { MicCapture, listMics } from '../audio/micCapture';
import {
  INITIAL_CAPTURE_LIFECYCLE,
  captureLifecycleReducer,
  visibleCapturePhase,
} from '../captureLifecycle';
import type { AnswerTurn } from '../components/AnswerSession';
import type { Dict } from '../i18n';

interface Ref<T> { current: T }

export interface CaptureControllerOptions {
  settingsRef: Ref<PublicSettings | null>;
  sessionsRef: Ref<StoredSession[]>;
  currentIdRef: Ref<string>;
  tRef: Ref<Dict>;
  setMics: Dispatch<SetStateAction<{ deviceId: string; label: string }[]>>;
  appendTurn: (sessionId: string, turn: AnswerTurn) => void;
  patchSession: (id: string, patch: (session: StoredSession) => StoredSession) => void;
  currentMaterial: () => { resume?: string; jd?: string; memo?: string };
  prewarm: (immediate: boolean) => void;
}

export function useCaptureController(options: CaptureControllerOptions) {
  const [lifecycle, dispatch] = useReducer(captureLifecycleReducer, INITIAL_CAPTURE_LIFECYCLE);
  const lifecycleRef = useRef(lifecycle);
  const activeRecordingRef = useRef<RecordingInfo | null>(null);
  const inputCapturesRef = useRef(new Map<string, LoopbackCapture | MicCapture>());
  const [recordingInfo, setRecordingInfo] = useState<RecordingInfo | null>(null);
  const [recordingNotice, setRecordingNotice] = useState<string | null>(null);
  lifecycleRef.current = lifecycle;

  const transition = useCallback((action: Parameters<typeof captureLifecycleReducer>[1]) => {
    lifecycleRef.current = captureLifecycleReducer(lifecycleRef.current, action);
    dispatch(action);
  }, []);

  const stopInputs = useCallback(async () => {
    const captures = [...inputCapturesRef.current.values()];
    inputCapturesRef.current.clear();
    await Promise.all([...captures.map((capture) => capture.stop()), window.mc.stopAppAudio()]);
  }, []);

  const startInputs = useCallback(async (inputs: AudioInputConfig[], archiveEnabled: boolean): Promise<number> => {
    let started = 0;
    for (const input of inputs.filter((item) => item.enabled)) {
      try {
        if (input.kind === 'application') {
          if (!input.appBundleId) throw new Error(options.tRef.current.app.applicationSourceMissing);
          await window.mc.startAppAudio({ inputId: input.id, bundleId: input.appBundleId, name: input.appName || input.label, label: input.label, role: input.role });
        } else if (input.kind === 'system') {
          const capture = new LoopbackCapture();
          await capture.start(window.mc.platform, (buffer, timestamp, actual) => {
            window.mc.sendPcm(buffer, timestamp, input.role, { ...actual, inputId: input.id, label: input.label });
          });
          inputCapturesRef.current.set(input.id, capture);
        } else if (input.kind === 'microphone') {
          // Keep archival truth raw and independent from answer playback. ASR
          // gets a separate WebRTC-processed stream with AEC/NS/AGC enabled.
          let rawCapture: MicCapture | null = null;
          if (archiveEnabled) {
            try {
              rawCapture = new MicCapture();
              await rawCapture.start(input.deviceId, (buffer, timestamp, actual) => {
                window.mc.sendPcm(buffer, timestamp, input.role, { ...actual, kind: 'microphone', inputId: input.id, label: input.label }, { asr: false, recording: true });
              }, { audioProcessing: false, sourceKind: 'microphone' });
            } catch (error) {
              rawCapture = null;
              const message = `${input.label}原始录音：${captureErrorDetail(error)}；录音将使用回声消除后的麦克风音频`;
              window.mc.warnRecording(message, input.id);
              setRecordingNotice(message);
            }
          }
          const capture = new MicCapture();
          try {
            await capture.start(input.deviceId, (buffer, timestamp, actual) => {
              window.mc.sendPcm(
                buffer,
                timestamp,
                input.role,
                { ...actual, kind: 'microphone', inputId: input.id, label: input.label },
                { asr: true, recording: !rawCapture },
              );
            }, { audioProcessing: true, sourceKind: 'microphone' });
          } catch (error) {
            await rawCapture?.stop();
            throw error;
          }
          if (rawCapture) inputCapturesRef.current.set(`${input.id}:raw`, rawCapture);
          inputCapturesRef.current.set(input.id, capture);
        } else {
          const capture = new MicCapture();
          await capture.start(input.deviceId, (buffer, timestamp, actual) => {
            window.mc.sendPcm(buffer, timestamp, input.role, { ...actual, kind: input.kind, inputId: input.id, label: input.label });
          }, { audioProcessing: false, sourceKind: input.kind });
          inputCapturesRef.current.set(input.id, capture);
        }
        started += 1;
      } catch (error) {
        const message = `${input.label}：${captureErrorDetail(error)}`;
        window.mc.warnRecording(message, input.id);
        setRecordingNotice(message);
      }
    }
    void listMics().then(options.setMics).catch(() => undefined);
    return started;
  }, []);

  const start = useCallback(async () => {
    const settings = options.settingsRef.current;
    const phase = lifecycleRef.current.phase;
    if (!settings || (phase !== 'idle' && phase !== 'paused')) return;
    const previous: 'idle' | 'paused' = phase;
    const mode = settings.assistant.mode;
    const inputs = assistantCaptureInputs(settings.assistant, settings.audio.inputs, mode);
    if (!inputs.length) {
      setRecordingNotice(mode === 'voice'
        ? '请先在设置中启用并选择一个语音助手麦克风'
        : '请先在设置中启用至少一个音频输入');
      return;
    }
    const archiveEnabled = assistantRecordingEnabled(settings.assistant, mode);
    setRecordingNotice(null);
    transition({ type: 'start-begin', resuming: previous === 'paused', archiveEnabled });
    let archiveStarted = previous === 'paused';
    try {
      const session = options.sessionsRef.current.find((item) => item.id === options.currentIdRef.current);
      if (previous !== 'paused' && archiveEnabled && session) {
        const info = await window.mc.startRecording({ sessionId: session.id, sessionName: session.name, mode });
        archiveStarted = !!info;
        if (info) {
          setRecordingInfo(info);
          activeRecordingRef.current = info;
          transition({ type: 'archive-active' });
        }
      } else if (previous !== 'paused') {
        setRecordingInfo(null);
        activeRecordingRef.current = null;
      }
      const started = await startInputs(inputs, archiveEnabled);
      if (started === 0) throw new Error('所有音频输入均启动失败');
      transition({ type: 'inputs-started' });
      if (previous === 'paused' && archiveStarted) {
        const info = await window.mc.resumeRecording();
        if (info) {
          setRecordingInfo(info);
          activeRecordingRef.current = info;
          transition({ type: 'archive-active' });
        }
      }
      window.mc.captureStarted();
      transition({ type: 'capture-active' });
      setRecordingNotice(started < inputs.length ? `已启动 ${started}/${inputs.length} 个音频输入` : null);
      options.prewarm(true);
    } catch (error) {
      const failures = [captureErrorDetail(error)];
      try { await stopInputs(); } catch (cleanupError) { failures.push(`停止输入失败：${captureErrorDetail(cleanupError)}`); }
      if (archiveStarted && previous !== 'paused') {
        try { await window.mc.stopRecording({ error: failures[0] }); } catch (archiveError) { failures.push(`结束归档失败：${captureErrorDetail(archiveError)}`); }
      }
      if (previous !== 'paused') activeRecordingRef.current = null;
      const detail = failures.join('；');
      setRecordingNotice(options.tRef.current.app.captureStartFail(detail));
      transition({ type: 'start-failed', previous, error: detail, archiveFailed: archiveStarted && previous !== 'paused' });
    }
  }, [options.prewarm, startInputs, stopInputs, transition]);

  const settle = useCallback(async (mode: 'pause' | 'stop'): Promise<RecordingInfo | null> => {
    const phase = lifecycleRef.current.phase;
    if (mode === 'pause' ? phase !== 'recording' : phase === 'idle' || phase === 'stopping') return null;
    transition({ type: 'shutdown-begin', mode });
    setRecordingNotice(recordingNoticeForPhase('draining'));
    const errors: string[] = [];
    let info: RecordingInfo | null = null;
    try {
      try {
        await stopInputs();
        transition({ type: 'inputs-settled' });
      } catch (error) {
        const message = `停止音频输入失败：${captureErrorDetail(error)}`;
        errors.push(message);
        transition({ type: 'inputs-settled', error: message });
      }
      try {
        const drained = await window.mc.captureStopped();
        if (drained) transition({ type: 'drain-settled', result: 'drained' });
        else {
          const message = '等待最终转写超时；已使用当前逐字稿继续收尾';
          errors.push(message);
          transition({ type: 'drain-settled', result: 'timed-out', error: message });
        }
      } catch (error) {
        const message = `ASR 收尾失败：${captureErrorDetail(error)}`;
        errors.push(message);
        transition({ type: 'drain-settled', result: 'failed', error: message });
      }
      if (activeRecordingRef.current) {
        try {
          info = mode === 'pause' ? await window.mc.pauseRecording() : await window.mc.stopRecording();
          if (info) setRecordingInfo(info);
          transition({ type: 'archive-settled', result: mode === 'pause' ? 'paused' : 'stopped' });
        } catch (error) {
          const message = `${mode === 'pause' ? '暂停' : '停止'}归档失败：${captureErrorDetail(error)}`;
          errors.push(message);
          transition({ type: 'archive-settled', result: 'failed', error: message });
        }
      }
    } finally {
      if (mode === 'stop') activeRecordingRef.current = null;
      const error = errors.length ? errors.join('；') : undefined;
      transition({ type: 'shutdown-complete', mode, error });
      setRecordingNotice(error ?? recordingNoticeForPhase('settled'));
    }
    return info;
  }, [stopInputs, transition]);

  const pause = useCallback(async () => { await settle('pause'); }, [settle]);
  const stop = useCallback(async () => {
    const info = await settle('stop');
    const settings = options.settingsRef.current;
    if (!info || info.status !== 'stopped' || !settings?.recording.codexHook?.enabled) return;
    const session = options.sessionsRef.current.find((item) => item.id === info.sessionId);
    if (!session) return;
    const turnId = `hook-${info.runId}`;
    options.appendTurn(session.id, { id: turnId, kind: 'hook', label: '录音完成 Hook', text: '', status: 'streaming' });
    setRecordingNotice(recordingNoticeForPhase('hook'));
    const material = options.currentMaterial();
    try {
      const result = await window.mc.runRecordingHook({ recording: info, sessionId: session.id, sessionName: session.name, resume: material.resume, jd: material.jd });
      options.patchSession(session.id, (stored) => ({ ...stored, turns: stored.turns.map((turn) => turn.id === turnId ? result.status === 'succeeded' ? { ...turn, text: result.text ?? '', status: 'done' as const } : { ...turn, status: 'error' as const, error: result.error ?? 'Codex Hook 未执行' } : turn) }));
      setRecordingNotice(result.status === 'succeeded' ? 'Codex 已完成' : `Codex 执行失败：${result.error ?? '未执行'}`);
    } catch (error) {
      const message = (error as Error).message;
      options.patchSession(session.id, (stored) => ({ ...stored, turns: stored.turns.map((turn) => turn.id === turnId ? { ...turn, status: 'error' as const, error: message } : turn) }));
      setRecordingNotice(`Codex 执行失败：${message}`);
    }
  }, [options.appendTurn, options.currentMaterial, options.patchSession, settle]);

  const handleRecordingEvent = useCallback((event: RecordingEvent) => {
    if (event.kind === 'started') {
      setRecordingInfo(event.info);
      activeRecordingRef.current = event.info;
      transition({ type: 'archive-event', status: 'recording' });
      setRecordingNotice(null);
    } else if (event.kind === 'stopped' || event.kind === 'recovered') {
      setRecordingInfo(event.info);
      if (event.kind === 'stopped') {
        activeRecordingRef.current = null;
        transition({ type: 'archive-event', status: 'stopped' });
      }
    } else {
      if (event.info) {
        setRecordingInfo(event.info);
        if (event.info.status === 'failed') { activeRecordingRef.current = null; transition({ type: 'archive-event', status: 'failed' }); }
        else if (event.info.status === 'paused') transition({ type: 'archive-event', status: 'paused' });
        else if (event.info.status === 'recording') transition({ type: 'archive-event', status: 'recording' });
      }
      if ('message' in event) setRecordingNotice(event.message);
    }
  }, [transition]);

  return {
    captureState: visibleCapturePhase(lifecycle.phase),
    captureStarting: lifecycle.phase === 'starting',
    recordingInfo,
    recordingNotice,
    activeRecordingRef,
    start,
    pause,
    stop,
    handleRecordingEvent,
  };
}
