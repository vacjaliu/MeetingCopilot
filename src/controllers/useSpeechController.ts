import { useCallback, useEffect, useRef, useState } from 'react';
import type { AnswerLang, AssistantSettings } from '../../shared/protocol';
import { isLikelySpeechEcho, spokenText } from '../../shared/assistantInteraction';

export function useSpeechController(
  config: AssistantSettings | undefined,
  onError: (message: string) => void,
) {
  const configRef = useRef(config);
  const generationRef = useRef(0);
  const echoRef = useRef<{ text: string; until: number } | null>(null);
  const playbackRef = useRef<{ startedAt: number; endedAt?: number; until: number } | null>(null);
  const [speakingTurnId, setSpeakingTurnId] = useState<string | null>(null);
  configRef.current = config;

  const stop = useCallback(() => {
    generationRef.current += 1;
    window.speechSynthesis?.cancel();
    setSpeakingTurnId(null);
    if (echoRef.current) echoRef.current.until = Date.now() + 2_000;
    if (playbackRef.current && playbackRef.current.endedAt === undefined) {
      playbackRef.current.endedAt = Date.now();
      playbackRef.current.until = Date.now() + 4_000;
    }
  }, []);

  const speak = useCallback((turnId: string, text: string, lang: AnswerLang) => {
    const body = spokenText(text);
    if (!body) return;
    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
      onError('当前系统不支持语音合成，回答已保留为文字');
      return;
    }
    stop();
    const generation = ++generationRef.current;
    echoRef.current = { text: body, until: Date.now() + 120_000 };
    playbackRef.current = { startedAt: Date.now(), until: Date.now() + 120_000 };
    const utterance = new SpeechSynthesisUtterance(body);
    const current = configRef.current;
    utterance.lang = lang === 'english' ? 'en-US' : 'zh-CN';
    utterance.rate = current?.voiceRate ?? 1;
    utterance.pitch = current?.voicePitch ?? 1;
    utterance.volume = current?.voiceVolume ?? 1;
    const voices = window.speechSynthesis.getVoices();
    const language = utterance.lang.toLowerCase().split('-')[0];
    const voice = voices.find((item) => item.lang.toLowerCase().startsWith(language));
    if (voice) utterance.voice = voice;
    const settle = () => {
      if (generationRef.current === generation) {
        setSpeakingTurnId(null);
        if (echoRef.current) echoRef.current.until = Date.now() + 4_000;
        if (playbackRef.current) {
          playbackRef.current.endedAt = Date.now();
          playbackRef.current.until = Date.now() + 4_000;
        }
      }
    };
    utterance.onend = settle;
    utterance.onerror = (event) => {
      settle();
      if (event.error !== 'canceled' && event.error !== 'interrupted') {
        onError(`语音播放失败：${event.error}`);
      }
    };
    setSpeakingTurnId(turnId);
    window.speechSynthesis.speak(utterance);
  }, [onError, stop]);

  useEffect(() => () => stop(), [stop]);

  const isRecentEcho = useCallback((text: string) => {
    const echo = echoRef.current;
    return !!echo && echo.until >= Date.now() && isLikelySpeechEcho(text, echo.text);
  }, []);

  const overlapsRecentPlayback = useCallback((startTs: number, endTs: number) => {
    const playback = playbackRef.current;
    if (!playback || playback.until < Date.now()) return false;
    const playbackEnd = playback.endedAt ?? Date.now();
    return startTs <= playbackEnd + 1_500 && endTs >= playback.startedAt - 250;
  }, []);

  return { speakingTurnId, speak, stop, isRecentEcho, overlapsRecentPlayback };
}
