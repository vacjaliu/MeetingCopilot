import { useEffect, useRef, useState } from 'react';
import type { AnswerLang, AudioSourceRef, Speaker, StoredSession, VoiceDelivery } from '../../shared/protocol';
import { conversationListLabel } from '../../shared/sessionPresentation';
import { useT } from '../i18n';

export type TurnKind = 'segment' | 'continuous' | 'free' | 'translate' | 'vision' | 'hook';

export interface AnswerTurn {
  id: string;
  kind: TurnKind;
  label: string;
  thinking?: string;
  text: string;
  status: 'streaming' | 'done' | 'error';
  error?: string;
  speaker?: Speaker;
  source?: AudioSourceRef;
  voiceDelivery?: VoiceDelivery;
}

/** Answers accumulate per conversation; screenshot Q&A stays permanently visible. */
export function AnswerSession({
  sessions,
  currentId,
  turns,
  continuous,
  answerLang,
  onToggleContinuous,
  onToggleAnswerLang,
  onSwitch,
  onNew,
  onDelete,
  onRename,
  onCancel,
  onFreeAsk,
  onShotAsk,
  speakingTurnId,
  onSpeak,
  onStopSpeaking,
}: {
  sessions: StoredSession[];
  currentId: string;
  turns: AnswerTurn[];
  continuous: boolean;
  answerLang: AnswerLang;
  onToggleContinuous: () => void;
  onToggleAnswerLang: () => void;
  onSwitch: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onCancel: (id: string) => void;
  onFreeAsk: (question: string) => void;
  onShotAsk: (question: string, imageDataUrl?: string) => void;
  speakingTurnId: string | null;
  onSpeak: (turn: AnswerTurn) => void;
  onStopSpeaking: () => void;
}) {
  const t = useT();
  const boxRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const inputRef = useRef<HTMLInputElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  const currentName = sessions.find((s) => s.id === currentId)?.name ?? t.app.newSession;

  useEffect(() => {
    if (stick.current && boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight;
  });

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        setMenuOpen(false);
        setEditingId(null);
        setNameDraft('');
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (editingId) {
        setEditingId(null);
        setNameDraft('');
      } else {
        setMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [editingId, menuOpen]);

  const onScroll = () => {
    const el = boxRef.current;
    if (!el) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };

  const submit = () => {
    const q = inputRef.current?.value.trim();
    if (!q) return;
    onFreeAsk(q);
    if (inputRef.current) inputRef.current.value = '';
  };

  const saveName = (id: string) => {
    const name = nameDraft.trim();
    if (name) onRename(id, name);
    setEditingId(null);
    setNameDraft('');
  };

  return (
    <section className="pane pane-answer">
      <header className="pane-head session-bar">
        <div className="session-menu-anchor" ref={menuRef}>
          <button
            className="btn btn-sm session-name-button"
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
            title={t.answer.switchTitle}
            onClick={() => setMenuOpen((open) => !open)}
          >
            {currentName}
            <span aria-hidden="true">⌄</span>
          </button>
          {menuOpen && (
            <div className="conversation-popover" role="dialog" aria-label={t.answer.conversationList}>
              <div className="conversation-popover-title">{t.answer.conversationList}</div>
              <div className="conversation-list">
                {sessions.map((session) => (
                  <div
                    key={session.id}
                    className={`conversation-row ${session.id === currentId ? 'is-current' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      if (editingId) return;
                      onSwitch(session.id);
                      setMenuOpen(false);
                    }}
                    onKeyDown={(event) => {
                      if ((event.key === 'Enter' || event.key === ' ') && !editingId) {
                        event.preventDefault();
                        onSwitch(session.id);
                        setMenuOpen(false);
                      }
                    }}
                  >
                    {editingId === session.id ? (
                      <input
                        className="conversation-name-input"
                        autoFocus
                        value={nameDraft}
                        aria-label={t.answer.renameTitle}
                        onClick={(event) => event.stopPropagation()}
                        onChange={(event) => setNameDraft(event.target.value)}
                        onKeyDown={(event) => {
                          event.stopPropagation();
                          if (event.key === 'Enter') saveName(session.id);
                          if (event.key === 'Escape') {
                            setEditingId(null);
                            setNameDraft('');
                          }
                        }}
                      />
                    ) : (
                      <span className="conversation-row-label" title={conversationListLabel(session, t.locale)}>
                        {conversationListLabel(session, t.locale)}
                      </span>
                    )}
                    <span className="conversation-row-actions">
                      {editingId === session.id ? (
                        <>
                          <button className="btn btn-sm" onClick={(event) => { event.stopPropagation(); saveName(session.id); }}>
                            {t.answer.saveTitle}
                          </button>
                          <button className="btn btn-sm" onClick={(event) => { event.stopPropagation(); setEditingId(null); setNameDraft(''); }}>
                            {t.answer.cancelTitle}
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            className="btn btn-sm"
                            onClick={(event) => {
                              event.stopPropagation();
                              setEditingId(session.id);
                              setNameDraft(session.name);
                            }}
                          >
                            {t.answer.modifyTitle}
                          </button>
                          <button
                            className="btn btn-sm btn-danger-quiet"
                            onClick={(event) => {
                              event.stopPropagation();
                              if (window.confirm(t.answer.deleteConfirm(session.name))) onDelete(session.id);
                            }}
                          >
                            {t.answer.deleteAction}
                          </button>
                        </>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        <button
          className={continuous ? 'btn btn-sm btn-on' : 'btn btn-sm'}
          onClick={onToggleContinuous}
          title={t.titlebar.continuousTitle}
        >
          {t.titlebar.continuous}
        </button>
        <button className="btn btn-sm" onClick={onToggleAnswerLang} title={t.titlebar.answerLangTitle}>
          {t.titlebar.answerLang(answerLang === 'english')}
        </button>
        <button className="btn btn-sm" onClick={onNew} title={t.answer.newTitle}>
          {t.answer.newConversation}
        </button>
      </header>
      <div className="session" ref={boxRef} onScroll={onScroll}>
        {turns.length === 0 ? (
          <div className="pane-empty">{t.answer.empty}</div>
        ) : (
          turns.map((turn) => (
            <div key={turn.id} className={`turn turn-${turn.kind}${turn.voiceDelivery === 'suggestion' ? ' turn-suggestion' : ''}`}>
              <div className="turn-head">
                <span className="turn-tag">{t.answer.kindTag[turn.kind]}</span>
                {turn.voiceDelivery === 'suggestion' && <span className="turn-tag turn-tag-suggestion">{t.answer.suggestion}</span>}
                <span className="turn-label" title={turn.label}>{turn.label}</span>
                {turn.status === 'streaming' ? (
                  <button className="btn btn-sm" onClick={() => onCancel(turn.id)}>{t.answer.stop}</button>
                ) : (
                  <>
                    {!!turn.text && <button
                      className={turn.voiceDelivery === 'suggestion' ? 'btn btn-sm btn-primary' : 'btn btn-sm'}
                      onClick={() => speakingTurnId === turn.id ? onStopSpeaking() : onSpeak(turn)}
                    >
                      {speakingTurnId === turn.id
                        ? t.answer.stopSpeaking
                        : turn.voiceDelivery === 'suggestion' ? t.answer.approveSpeak : t.answer.speak}
                    </button>}
                    <button
                      className="btn btn-sm"
                      onClick={() => void navigator.clipboard.writeText(turn.text)}
                      title={t.answer.copyTitle}
                    >
                      {t.answer.copy}
                    </button>
                  </>
                )}
              </div>
              {turn.thinking && (
                <details className="turn-thinking" open={turn.status === 'streaming' ? true : undefined}>
                  <summary>
                    {turn.status === 'streaming' ? t.answer.thinkingActive : t.answer.thinkingSummary}
                  </summary>
                  <div className="turn-thinking-body">{turn.thinking}</div>
                </details>
              )}
              <div className="turn-body">
                {turn.status === 'error' ? (
                  <span className="answer-error">{turn.error}</span>
                ) : (
                  <>
                    {turn.text || (!turn.thinking && (turn.kind === 'vision' ? t.answer.visionWaiting : t.answer.genWaiting))}
                    {turn.status === 'streaming' && <span className="cursor">▍</span>}
                  </>
                )}
              </div>
            </div>
          ))
        )}
      </div>
      <div className="answer-input">
        <input
          ref={inputRef}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) submit();
          }}
          placeholder={t.answer.freePlaceholder}
        />
        <button className="btn btn-primary" onClick={submit}>{t.answer.ask}</button>
        <button
          className="btn"
          title={t.answer.shotTitle}
          onClick={async () => {
            const q = inputRef.current?.value.trim() ?? '';
            const img = await window.mc.pickRegion();
            if (!img) return;
            if (inputRef.current) inputRef.current.value = '';
            onShotAsk(q, img);
          }}
        >
          📷
        </button>
      </div>
    </section>
  );
}
