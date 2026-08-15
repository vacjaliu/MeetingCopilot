/**
 * Standard audio-input capture. Used for the user's microphone and, on
 * platforms without Electron loopback, for the other-party channel (including
 * virtual inputs such as BlackHole). Feeds the same 16 kHz PCM worklet.
 */
import type { AudioSourceRef } from '../../shared/protocol';
import { inputAudioSource } from '../../shared/audioSource';
import { shouldFallbackToDefaultInput } from '../../shared/captureError';

export class MicCapture {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;

  get running(): boolean {
    return this.ctx !== null;
  }

  async start(
    deviceId: string | undefined,
    onPcm: (pcm: ArrayBuffer, captureTs: number, source: AudioSourceRef) => void,
    options: { audioProcessing?: boolean; sourceKind?: 'input' | 'microphone' } = {},
  ): Promise<AudioSourceRef> {
    if (this.ctx) throw new Error('audio input is already being captured');
    const processing = options.audioProcessing ?? true;
    const audioConstraints = (selectedDeviceId?: string): MediaStreamConstraints => ({
      audio: {
        ...(selectedDeviceId ? { deviceId: { exact: selectedDeviceId } } : {}),
        echoCancellation: processing,
        noiseSuppression: processing,
        autoGainControl: processing,
        channelCount: 1,
        sampleRate: { ideal: 48_000 },
      },
    });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(audioConstraints(deviceId));
    } catch (error) {
      // Device ids can change after reconnecting a headset or changing the OS
      // audio setup. Missing saved devices fall back to the current default;
      // permission denials and other failures remain visible to the user.
      if (!shouldFallbackToDefaultInput(error, deviceId)) throw error;
      stream = await navigator.mediaDevices.getUserMedia(audioConstraints());
    }
    const track = stream.getAudioTracks()[0];
    if (!track) {
      for (const t of stream.getTracks()) t.stop();
      throw new Error('input stream has no audio track');
    }
    const actualDeviceId = track.getSettings().deviceId ?? deviceId;
    const inputSource = inputAudioSource(actualDeviceId, track.label);
    const captureSource: AudioSourceRef =
      options.sourceKind === 'microphone' ? { ...inputSource, kind: 'microphone' } : inputSource;

    const ctx = new AudioContext({ sampleRate: 16000 });
    await ctx.audioWorklet.addModule('pcm-worklet.js');
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'pcm-worklet');
    node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => onPcm(e.data, Date.now(), captureSource);
    // route through a muted gain so the node is pulled without echoing the mic
    const mute = ctx.createGain();
    mute.gain.value = 0;
    source.connect(node);
    node.connect(mute);
    mute.connect(ctx.destination);

    this.ctx = ctx;
    this.stream = stream;
    this.node = node;
    return captureSource;
  }

  async stop(): Promise<void> {
    this.node?.port.close();
    this.node?.disconnect();
    this.node = null;
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
    if (this.ctx) {
      await this.ctx.close().catch(() => undefined);
      this.ctx = null;
    }
  }
}

/** List available microphones (label populated only after a getUserMedia grant). */
export async function listMics(): Promise<{ deviceId: string; label: string }[]> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'audioinput')
    .map((d) => ({ deviceId: d.deviceId, label: d.label })); // '' → caller renders its default-mic label
}
