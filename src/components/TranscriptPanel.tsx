import { useEffect, useRef, useState } from 'react';
import type { TranscriptSegment } from '../../shared/transcript';
import type { AudioSourceRef } from '../../shared/protocol';
import { sourceDisplayName } from '../../shared/audioSource';
import { useT } from '../i18n';

interface SelPopup {
  text: string;
  x: number;
  y: number;
  source?: AudioSourceRef;
  speaker?: 'them' | 'me';
}

/**
 * Scrollable, persistent transcript (R3). Dual-channel: 对方 (system audio,
 * left) vs 我 (mic, right). Each bubble is one VAD sentence; a long question
 * may span several bubbles, so besides per-bubble ⚡答, the user can drag-SELECT
 * exact text across bubbles → a popup answers precisely that selection.
 * Translation is INLINE (原文/译文 对照) and off-session, so it never pollutes
 * the answer context / wastes tokens.
 */
export function TranscriptPanel({
  segments,
  partials,
  onAsk,
  onTranslate,
  onEdit,
  onAnnotate,
  onAssignSpeaker,
  onClear,
  notice,
}: {
  segments: TranscriptSegment[];
  partials?: Record<string, { text: string; speaker: 'them' | 'me'; source?: AudioSourceRef }>;
  onAsk: (text: string, source?: AudioSourceRef, speaker?: 'them' | 'me') => void;
  onTranslate: (seg: TranscriptSegment) => void;
  onEdit: (seg: TranscriptSegment, text: string) => void;
  onAnnotate: (seg: TranscriptSegment, text: string) => void;
  onAssignSpeaker: (seg: TranscriptSegment, displayName: string) => void;
  onClear: () => void;
  notice?: string | null;
}) {
  const t = useT();
  const boxRef = useRef<HTMLDivElement>(null);
  const [stick, setStick] = useState(true);
  const [sel, setSel] = useState<SelPopup | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingWidth, setEditingWidth] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [annotatingId, setAnnotatingId] = useState<number | null>(null);
  const [annotationDraft, setAnnotationDraft] = useState('');
  const [speakerEditingId, setSpeakerEditingId] = useState<number | null>(null);
  const [speakerDraft, setSpeakerDraft] = useState('');

  useEffect(() => {
    if (stick && boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight;
  }, [segments, stick]);

  const onScroll = () => {
    const el = boxRef.current;
    if (!el) return;
    setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 48);
    setSel(null);
  };

  const captureSelection = () => {
    const s = window.getSelection();
    const text = s?.toString().trim() ?? '';
    if (!text || !s || s.rangeCount === 0) {
      setSel(null);
      return;
    }
    const box = boxRef.current;
    const anchor = s.anchorNode;
    if (!box || !anchor || !box.contains(anchor.nodeType === 3 ? anchor.parentNode : anchor)) return;
    const rect = s.getRangeAt(0).getBoundingClientRect();
    const elementFor = (node: Node | null) => {
      const element = node instanceof Element ? node : node?.parentElement;
      return element?.closest<HTMLElement>('[data-segment-id]') ?? null;
    };
    const startBubble = elementFor(s.anchorNode);
    const endBubble = elementFor(s.focusNode);
    const segment = startBubble && startBubble === endBubble
      ? segments.find((item) => String(item.id) === startBubble.dataset.segmentId)
      : undefined;
    setSel({
      text,
      x: rect.left + rect.width / 2,
      y: rect.top,
      source: segment?.source,
      speaker: segment?.speaker,
    });
  };

  const answerSel = () => {
    if (sel) onAsk(sel.text, sel.source, sel.speaker);
    window.getSelection()?.removeAllRanges();
    setSel(null);
  };

  return (
    <section className="pane pane-transcript">
      <header className="pane-head">
        <span className="pane-title">{t.transcript.title}</span>
        <span className="pane-hint">{t.transcript.hint}</span>
        {notice && <span className="transcript-notice" title={notice}>{notice}</span>}
        <button className="btn btn-sm" onClick={onClear} title={t.transcript.clearTitle}>
          {t.transcript.clear}
        </button>
      </header>
      <div className="transcript" ref={boxRef} onScroll={onScroll} onMouseUp={captureSelection}>
        {segments.length === 0 ? (
          <div className="pane-empty">{t.transcript.empty}</div>
        ) : (
          segments.map((s) => {
            const me = s.speaker === 'me';
            const sourceRole = me
              ? t.transcript.me
              : sourceDisplayName(s.source, {
                  remote: t.transcript.them,
                  system: t.transcript.systemAudio,
                  input: t.transcript.audioInput,
                });
            const role = s.speakerIdentity?.displayName
              ?? (s.speakerIdentity?.overlap
                ? t.transcript.overlappingSpeakers
                : s.speakerIdentity?.mixed
                  ? t.transcript.mixedSpeakers
                : s.speakerIdentity?.clusterOrdinal
                  ? t.transcript.speakerN(s.speakerIdentity.clusterOrdinal)
                  : sourceRole);
            return (
              <div
                key={s.id}
                data-segment-id={s.id}
                className={`bubble ${me ? 'bubble-me' : 'bubble-them'}${editingId === s.id ? ' bubble-editing' : ''}`}
                style={editingId === s.id && editingWidth !== null ? { width: editingWidth } : undefined}
                title={t.transcript.bubbleTitle}
                onClick={() => {
                  if (editingId !== s.id && annotatingId !== s.id && !window.getSelection()?.toString().trim()) {
                    void navigator.clipboard.writeText(s.text);
                  }
                }}
              >
                <div className="bubble-role">{role}</div>
                {speakerEditingId === s.id && (
                  <div className="bubble-speaker-editor" onClick={(event) => event.stopPropagation()}>
                    <input
                      autoFocus
                      value={speakerDraft}
                      placeholder={t.transcript.speakerPlaceholder}
                      aria-label={t.transcript.speakerLabel}
                      onChange={(event) => setSpeakerDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && speakerDraft.trim()) {
                          onAssignSpeaker(s, speakerDraft);
                          setSpeakerEditingId(null);
                        } else if (event.key === 'Escape') {
                          setSpeakerEditingId(null);
                        }
                      }}
                    />
                    <div className="bubble-editor-actions">
                      <button className="btn btn-sm btn-primary" onClick={() => {
                        if (!speakerDraft.trim()) return;
                        onAssignSpeaker(s, speakerDraft);
                        setSpeakerEditingId(null);
                      }}>{t.transcript.assignSpeaker}</button>
                      <button className="btn btn-sm" onClick={() => setSpeakerEditingId(null)}>
                        {t.transcript.cancel}
                      </button>
                    </div>
                  </div>
                )}
                {editingId === s.id ? (
                  <div className="bubble-editor" onClick={(event) => event.stopPropagation()}>
                    <textarea
                      autoFocus
                      value={editDraft}
                      aria-label={t.transcript.editLabel}
                      onChange={(event) => setEditDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && editDraft.trim()) {
                          onEdit(s, editDraft);
                          setEditingId(null);
                          setEditingWidth(null);
                        } else if (event.key === 'Escape') {
                          setEditingId(null);
                          setEditingWidth(null);
                        }
                      }}
                    />
                    <div className="bubble-editor-actions">
                      <button className="btn btn-sm btn-primary" onClick={() => {
                        if (!editDraft.trim()) return;
                        onEdit(s, editDraft);
                        setEditingId(null);
                        setEditingWidth(null);
                      }}>{t.transcript.save}</button>
                      <button className="btn btn-sm" onClick={() => {
                        setEditingId(null);
                        setEditingWidth(null);
                      }}>{t.transcript.cancel}</button>
                    </div>
                  </div>
                ) : (
                  <div className="bubble-text">{s.text}</div>
                )}
                {(s.translation || s.translating) && (
                  <div className="bubble-trans">{s.translating ? t.transcript.translating : s.translation}</div>
                )}
                {!!s.annotations?.length && (
                  <div className="bubble-annotations">
                    {s.annotations.map((annotation) => (
                      <div key={annotation.id} className="bubble-annotation">
                        <span>{t.transcript.annotationPrefix}</span>{annotation.text}
                      </div>
                    ))}
                  </div>
                )}
                {annotatingId === s.id && (
                  <div className="bubble-editor bubble-annotation-editor" onClick={(event) => event.stopPropagation()}>
                    <textarea
                      autoFocus
                      value={annotationDraft}
                      placeholder={t.transcript.annotationPlaceholder}
                      aria-label={t.transcript.annotationLabel}
                      onChange={(event) => setAnnotationDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && annotationDraft.trim()) {
                          onAnnotate(s, annotationDraft);
                          setAnnotatingId(null);
                          setAnnotationDraft('');
                        } else if (event.key === 'Escape') {
                          setAnnotatingId(null);
                          setAnnotationDraft('');
                        }
                      }}
                    />
                    <div className="bubble-editor-actions">
                      <button className="btn btn-sm btn-primary" onClick={() => {
                        if (!annotationDraft.trim()) return;
                        onAnnotate(s, annotationDraft);
                        setAnnotatingId(null);
                        setAnnotationDraft('');
                      }}>{t.transcript.addAnnotation}</button>
                      <button className="btn btn-sm" onClick={() => { setAnnotatingId(null); setAnnotationDraft(''); }}>
                        {t.transcript.cancel}
                      </button>
                    </div>
                  </div>
                )}
                <div className="bubble-meta">
                  {new Date(s.endTs).toLocaleTimeString(t.locale, { hour12: false })}
                  {s.lang
                    ? ` · ${s.lang === 'chinese' ? t.transcript.langZh : s.lang === 'english' ? t.transcript.langEn : s.lang}`
                    : ''}
                  {s.e2eMs !== undefined ? ` · ${(s.e2eMs / 1000).toFixed(2)}s` : ''}
                </div>
                <div className="bubble-btns">
                  <button
                    className="bubble-ask bubble-action-neutral"
                    title={t.transcript.speakerTitle}
                    onClick={(event) => {
                      event.stopPropagation();
                      setEditingId(null);
                      setEditingWidth(null);
                      setAnnotatingId(null);
                      setSpeakerEditingId(s.id);
                      setSpeakerDraft(s.speakerIdentity?.displayName ?? '');
                    }}
                  >
                    {t.transcript.speakerBtn}
                  </button>
                  <button
                    className="bubble-ask bubble-action-neutral"
                    title={t.transcript.editTitle}
                    onClick={(event) => {
                      event.stopPropagation();
                      const bubble = event.currentTarget.closest<HTMLElement>('.bubble');
                      setAnnotatingId(null);
                      setSpeakerEditingId(null);
                      setEditingWidth(bubble?.getBoundingClientRect().width ?? null);
                      setEditingId(s.id);
                      setEditDraft(s.text);
                    }}
                  >
                    {t.transcript.editBtn}
                  </button>
                  <button
                    className="bubble-ask bubble-action-neutral"
                    title={t.transcript.annotationTitle}
                    onClick={(event) => {
                      event.stopPropagation();
                      setEditingId(null);
                      setEditingWidth(null);
                      setSpeakerEditingId(null);
                      setAnnotatingId(s.id);
                      setAnnotationDraft('');
                    }}
                  >
                    {t.transcript.annotationBtn}
                  </button>
                  <button
                    className="bubble-ask"
                    title={t.transcript.translateTitle}
                    onClick={(e) => {
                      e.stopPropagation();
                      onTranslate(s);
                    }}
                  >
                    {t.transcript.translateBtn}
                  </button>
                  <button
                    className="bubble-ask"
                    title={t.transcript.answerTitle}
                    onClick={(e) => {
                      e.stopPropagation();
                      onAsk(s.text, s.source, s.speaker);
                    }}
                  >
                    {t.transcript.answerBtn}
                  </button>
                </div>
              </div>
            );
          })
        )}
        {Object.entries(partials ?? {}).map(([key, partial]) => (
          <div key={key} className={`bubble ${partial.speaker === 'me' ? 'bubble-me' : 'bubble-them'} bubble-live`}>
            <div className="bubble-role">{`${sourceDisplayName(partial.source, {
              remote: partial.speaker === 'me' ? t.transcript.me : t.transcript.them,
              system: t.transcript.systemAudio,
              input: t.transcript.audioInput,
            })} · ${t.transcript.live}`}</div>
            <div className="bubble-text">{partial.text}</div>
          </div>
        ))}
        {!stick && (
          <button
            className="jump-bottom"
            onClick={() => {
              setStick(true);
              if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight;
            }}
          >
            {t.transcript.jumpLatest}
          </button>
        )}
      </div>
      {sel && (
        <div
          className="sel-popup"
          style={{ left: sel.x, top: sel.y }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button className="btn btn-sm btn-primary" onClick={answerSel}>
            {t.transcript.answerSelection}
          </button>
        </div>
      )}
    </section>
  );
}
