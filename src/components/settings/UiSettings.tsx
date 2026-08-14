import type { FontScale, ThemeMode, UiLang } from '../../../shared/protocol';
import { useT } from '../../i18n';
import type { SettingsDraft } from './useSettingsDraft';

export function AppearanceSettings({ draft }: { draft: SettingsDraft }) {
  const t = useT();
  const { uiLang, setUiLang, theme, setTheme, fontScale, setFontScale, opacity, setOpacity, showHud, setShowHud, stealth, setStealth } = draft;
  return <>
    <div className="settings-section">{t.settings.appearanceSection}</div>
    <div className="settings-row"><label>{t.settings.uiLang}</label><select value={uiLang} onChange={(event) => setUiLang(event.target.value as UiLang)}><option value="zh">中文</option><option value="en">English</option></select></div>
    <div className="settings-row"><label>{t.settings.theme}</label><select value={theme} onChange={(event) => setTheme(event.target.value as ThemeMode)}><option value="dark">{t.settings.themeDark}</option><option value="light">{t.settings.themeLight}</option><option value="system">{t.settings.themeSystem}</option></select></div>
    <div className="settings-row"><label>{t.settings.fontScaleLabel}</label><select value={fontScale} onChange={(event) => setFontScale(event.target.value as FontScale)}><option value="small">{t.settings.fontSmall}</option><option value="medium">{t.settings.fontMedium}</option><option value="large">{t.settings.fontLarge}</option></select></div>
    <div className="settings-row"><label>{t.settings.opacityLabel} · {Math.round(opacity * 100)}%</label><input className="settings-range" type="range" min="35" max="100" step="1" value={Math.round(opacity * 100)} onChange={(event) => setOpacity(Number(event.target.value) / 100)} /><div className="settings-hint">{t.settings.opacityHint}</div></div>
    <label className="settings-check"><input type="checkbox" checked={showHud} onChange={(event) => setShowHud(event.target.checked)} /><span>{t.uiLang === 'zh' ? '显示延迟 HUD' : 'Show latency HUD'}</span></label>
    <label className="settings-check"><input type="checkbox" checked={stealth} onChange={(event) => setStealth(event.target.checked)} /><span>{t.uiLang === 'zh' ? '隐身（屏幕共享和录屏中隐藏窗口）' : 'Stealth (hide from screen capture)'}</span></label>
  </>;
}

export function HotkeySettings({ draft }: { draft: SettingsDraft }) {
  const t = useT();
  return <>
    <div className="settings-section">{t.settings.otherSection}</div>
    <div className="settings-hint">{t.settings.otherHint}</div>
    <div className="settings-row"><label>{t.settings.hotkeyToggle}</label><input value={draft.hotkey} onChange={(event) => draft.setHotkey(event.target.value)} spellCheck={false} /></div>
    <div className="settings-row"><label>{t.settings.hotkeyShot}</label><input value={draft.hotkeyShot} onChange={(event) => draft.setHotkeyShot(event.target.value)} spellCheck={false} /></div>
  </>;
}
