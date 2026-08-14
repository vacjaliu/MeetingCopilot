import type { AssistantMode } from '../../shared/protocol';
import { useT } from '../i18n';

export function AssistantModeSwitch({
  mode,
  onChange,
}: {
  mode: AssistantMode;
  onChange: (mode: AssistantMode) => void;
}) {
  const t = useT();
  return <div className="assistant-mode-switch" title={t.titlebar.modeTitle}>
    <button type="button" className={mode === 'voice' ? 'is-active' : ''} onClick={() => onChange('voice')}>
      {t.titlebar.modeVoice}
    </button>
    <button type="button" className={mode === 'meeting' ? 'is-active' : ''} onClick={() => onChange('meeting')}>
      {t.titlebar.modeMeeting}
    </button>
  </div>;
}
