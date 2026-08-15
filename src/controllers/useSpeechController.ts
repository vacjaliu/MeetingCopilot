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
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const [speakingTurnId, setSpeakingTurnId] = useState<string | null>(null);
  configRef.current = config;

  const finishPlayback = useCallback((generation: number) => {
    if (generationRef.current !== generation) return;
    audioSourceRef.current = null;
    setSpeakingTurnId(null);
    if (echoRef.current) echoRef.current.until = Date.now() + 4_000;
    if (playbackRef.current) {
      playbackRef.current.endedAt = Date.now();
      playbackRef.current.until = Date.now() + 4_000;
    }
  }, []);

  const stop = useCallback(() => {
    generationRef.current += 1;
    window.speechSynthesis?.cancel();
    try { audioSourceRef.current?.stop(); } catch { /* already stopped */ }
    audioSourceRef.current?.disconnect();
    audioSourceRef.current = null;
    setSpeakingTurnId(null);
    if (echoRef.current) echoRef.current.until = Date.now() + 2_000;
    if (playbackRef.current && playbackRef.current.endedAt === undefined) {
      playbackRef.current.endedAt = Date.now();
      playbackRef.current.until = Date.now() + 4_000;
    }
  }, []);

  const markPlaybackStarted = useCallback((turnId: string, body: string) => {
    echoRef.current = { text: body, until: Date.now() + 120_000 };
    playbackRef.current = { startedAt: Date.now(), until: Date.now() + 120_000 };
    setSpeakingTurnId(turnId);
  }, []);

  const speak = useCallback((turnId: string, text: string, lang: AnswerLang) => {
    const body = spokenText(text);
    if (!body) return;
    stop();
    const generation = ++generationRef.current;
    const current = configRef.current;

    // On macOS, synthesize PCM first and render it inside Chromium. getUserMedia
    // then receives the exact render stream as WebRTC AEC's far-end reference.
    if (window.mc.platform === 'darwin') {
      void window.mc.synthesizeSpeech({
        text: body,
        lang,
        rate: current?.voiceRate ?? 1,
      }).then(async (wav) => {
        if (generationRef.current !== generation) return;
        const ctx = audioContextRef.current ?? new AudioContext();
        audioContextRef.current = ctx;
        if (ctx.state === 'suspended') await ctx.resume();
        const buffer = await ctx.decodeAudioData(wav.slice(0));
        if (generationRef.current !== generation) return;
        const source = ctx.createBufferSource();
        const gain = ctx.createGain();
        gain.gain.value = current?.voiceVolume ?? 1;
        source.buffer = buffer;
        source.connect(gain);
        gain.connect(ctx.destination);
        source.onended = () => finishPlayback(generation);
        audioSourceRef.current = source;
        markPlaybackStarted(turnId, body);
        source.start();
      }).catch((error) => {
        if (generationRef.current !== generation) return;
        finishPlayback(generation);
        onError(`语音合成失败：${error instanceof Error ? error.message : String(error)}`);
      });
      return;
    }

    // Cross-platform fallback. Chromium still requests WebRTC AEC on the mic,
    // while text echo matching remains a residual-echo safety net.
    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
      onError('当前系统不支持语音合成，回答已保留为文字');
      return;
    }
    const utterance = new SpeechSynthesisUtterance(body);
    utterance.lang = lang === 'english' ? 'en-US' : 'zh-CN';
    utterance.rate = current?.voiceRate ?? 1;
    utterance.pitch = current?.voicePitch ?? 1;
    utterance.volume = current?.voiceVolume ?? 1;
    const voices = window.speechSynthesis.getVoices();
    const language = utterance.lang.toLowerCase().split('-')[0];
    const voice = voices.find((item) => item.lang.toLowerCase().startsWith(language));
    if (voice) utterance.voice = voice;
    utterance.onend = () => finishPlayback(generation);
    utterance.onerror = (event) => {
      finishPlayback(generation);
      if (event.error !== 'canceled' && event.error !== 'interrupted') {
        onError(`语音播放失败：${event.error}`);
      }
    };
    markPlaybackStarted(turnId, body);
    window.speechSynthesis.speak(utterance);
  }, [finishPlayback, markPlaybackStarted, onError, stop]);

  useEffect(() => () => {
    stop();
    const ctx = audioContextRef.current;
    audioContextRef.current = null;
    if (ctx) void ctx.close().catch(() => undefined);
  }, [stop]);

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
