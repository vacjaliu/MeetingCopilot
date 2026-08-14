import type { AsrUiState, HudStats } from '../appViewModel';
import type { RecordingInfo } from '../../shared/protocol';
import { useT } from '../i18n';

export function StatusBar({
  asr,
  capturing,
  captureStarting,
  recording,
  recordingNotice,
  hud,
}: {
  asr: AsrUiState;
  capturing: boolean;
  captureStarting?: boolean;
  recording?: RecordingInfo | null;
  recordingNotice?: string | null;
  hud?: HudStats;
}) {
  const t = useT();
  return (
    <footer className="statusbar">
      <div className="status-left">
        {asr.phase === 'loading' && <span className="tag tag-wait">{t.status.state.loading}</span>}
        {asr.phase === 'error' && <span className="tag tag-err">{t.status.engineError}</span>}
        {asr.phase === 'ready' && (
          <>
            <span className={capturing ? 'tag tag-live' : 'tag'}>
              {captureStarting ? t.status.requestingAudio : capturing ? t.status.state[asr.workerState] : t.status.idle}
            </span>
            <span className={asr.gpuSuspect ? 'tag tag-err' : 'tag tag-ok'}>
              {asr.gpuSuspect ? t.status.gpuBad : t.status.gpuOk}
            </span>
          </>
        )}
        {asr.lastError && (
          <span className="tag tag-err status-error-message" title={asr.lastError}>
            ⚠ {asr.lastError}
          </span>
        )}
        {(recording?.status === 'recording' || recording?.status === 'paused') && (
          <span className="tag tag-live" title={recording.dir}>
            {recording.status === 'paused' ? '录音已暂停' : t.status.recording}
          </span>
        )}
        {recording && recording.status !== 'recording' && recording.status !== 'paused' && (
          <button className="tag status-folder" title={recording.dir} onClick={() => void window.mc.openRecordingDir(recording.dir)}>
            {recording.status === 'failed' ? t.status.recordingError : t.status.recordingSaved}
          </button>
        )}
        {recordingNotice && (
          <span className="tag tag-err status-error-message" title={recordingNotice}>⚠ {recordingNotice}</span>
        )}
      </div>
      {hud && (
        <div className="status-hud" title={t.status.hudTitle}>
          {hud.lastE2eMs !== undefined ? (
            <>
              <span>{(hud.lastE2eMs / 1000).toFixed(2)}s</span>
              <span className="dim">
                p50 {hud.p50 !== undefined ? (hud.p50 / 1000).toFixed(2) : '–'} · p95{' '}
                {hud.p95 !== undefined ? (hud.p95 / 1000).toFixed(2) : '–'}
              </span>
              <span className="dim">
                {t.status.infer} {hud.lastInferMs}ms
              </span>
            </>
          ) : (
            <span className="dim">{t.status.hudWaiting}</span>
          )}
        </div>
      )}
    </footer>
  );
}
