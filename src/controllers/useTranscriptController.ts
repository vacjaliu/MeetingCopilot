import { useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { StoredSession } from '../../shared/protocol';
import { assignSpeakerIdentity, type TranscriptSegment } from '../../shared/transcript';
import type { Dict } from '../i18n';
import { nextUiId } from './appIds';

interface Ref<T> { current: T }

export function useTranscriptController(options: {
  sessionsRef: Ref<StoredSession[]>;
  currentIdRef: Ref<string>;
  tRef: Ref<Dict>;
  setSessions: Dispatch<SetStateAction<StoredSession[]>>;
  patchSession: (id: string, patch: (session: StoredSession) => StoredSession) => void;
  setNotice: Dispatch<SetStateAction<string | null>>;
}) {
  const setSegment = useCallback((segmentId: number, patch: Partial<TranscriptSegment>) => {
    const sessionId = options.currentIdRef.current;
    options.setSessions((sessions) => sessions.map((session) => session.id === sessionId ? {
      ...session,
      segments: (session.segments ?? []).map((segment) => segment.id === segmentId ? { ...segment, ...patch } : segment),
    } : session));
  }, []);

  const appendAudit = useCallback(async (
    segment: TranscriptSegment,
    action:
      | { kind: 'revision'; previousText: string; revisedText: string }
      | { kind: 'annotation'; annotationId: string; text: string }
      | { kind: 'speaker_assignment'; identity: NonNullable<TranscriptSegment['speakerIdentity']> },
    occurredAt: number,
  ) => {
    if (!segment.archive) {
      options.setNotice(options.tRef.current.transcript.unlinkedWarning);
      return;
    }
    const result = await window.mc.appendTranscriptAudit({
      archive: segment.archive,
      segment: {
        id: segment.id,
        wallStartTs: segment.startTs,
        wallEndTs: segment.endTs,
        speaker: segment.speaker ?? 'them',
        source: segment.source,
        originalText: segment.originalText ?? segment.text,
      },
      action,
      occurredAt,
    });
    options.setNotice(result.appended ? options.tRef.current.transcript.scriptUpdated : result.warning ?? options.tRef.current.transcript.unlinkedWarning);
  }, []);

  const translate = useCallback((segment: TranscriptSegment) => {
    if (segment.translating) return;
    setSegment(segment.id, { translating: true });
    window.mc.translate(segment.text)
      .then((translation) => setSegment(segment.id, { translation, translating: false }))
      .catch(() => setSegment(segment.id, { translation: options.tRef.current.app.translateFail, translating: false }));
  }, [setSegment]);

  const edit = useCallback((segment: TranscriptSegment, value: string) => {
    const text = value.trim();
    if (!text || text === segment.text) return;
    const occurredAt = Date.now();
    setSegment(segment.id, { text, originalText: segment.originalText ?? segment.text, revisedAt: occurredAt, translation: undefined, translating: false });
    void appendAudit(segment, { kind: 'revision', previousText: segment.text, revisedText: text }, occurredAt);
  }, [appendAudit, setSegment]);

  const annotate = useCallback((segment: TranscriptSegment, value: string) => {
    const text = value.trim();
    if (!text) return;
    const createdAt = Date.now();
    const annotation = { id: nextUiId('note'), text, createdAt };
    setSegment(segment.id, { annotations: [...(segment.annotations ?? []), annotation] });
    void appendAudit(segment, { kind: 'annotation', annotationId: annotation.id, text }, createdAt);
  }, [appendAudit, setSegment]);

  const assignSpeaker = useCallback((segment: TranscriptSegment, value: string) => {
    const displayName = value.trim();
    if (!displayName) return;
    const sessionId = options.currentIdRef.current;
    const clusterId = segment.speakerIdentity?.clusterId ?? `manual:${sessionId}:${segment.id}`;
    const identity = { ...segment.speakerIdentity, clusterId, displayName, status: 'manual' as const };
    const session = options.sessionsRef.current.find((item) => item.id === sessionId);
    const affected = (session?.segments ?? []).filter((item) => item.id === segment.id || item.speakerIdentity?.clusterId === clusterId);
    options.patchSession(sessionId, (stored) => ({
      ...stored,
      segments: assignSpeakerIdentity(stored.segments ?? [], affected.map((item) => item.id), identity),
    }));
    for (const item of affected) void appendAudit(item, { kind: 'speaker_assignment', identity }, Date.now());
    void window.mc.saveSpeakerProfile({ profileId: segment.speakerIdentity?.profileId, displayName, clusterId })
      .then((profile) => options.patchSession(sessionId, (stored) => ({
        ...stored,
        segments: assignSpeakerIdentity(
          stored.segments ?? [],
          (stored.segments ?? []).filter((item) => item.speakerIdentity?.clusterId === clusterId || item.id === segment.id).map((item) => item.id),
          { ...identity, profileId: profile.id },
        ),
      })))
      .catch((error) => console.warn('[speaker-profile] save failed:', (error as Error).message));
  }, [appendAudit, options.patchSession]);

  return { translate, edit, annotate, assignSpeaker };
}
