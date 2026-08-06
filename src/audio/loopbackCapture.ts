/**
 * System-audio loopback capture via getDisplayMedia. The main process's
 * setDisplayMediaRequestHandler answers with { audio: 'loopback' }, so this
 * captures the system mix without any native module (PLAN §4.2).
 */
import type { AudioSourceRef } from '../../shared/protocol';
import { sourceFromDisplayTracks } from '../../shared/audioSource';

export class LoopbackCapture {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;

  get running(): boolean {
    return this.ctx !== null;
  }

  async start(
    platform: NodeJS.Platform,
    onPcm: (pcm: ArrayBuffer, captureTs: number, source: AudioSourceRef) => void,
  ): Promise<AudioSourceRef> {
    if (this.ctx) throw new Error('system audio is already being captured');
    const stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
    const audioTrack = stream.getAudioTracks()[0];
    const videoTrack = stream.getVideoTracks()[0];
    // Chromium needs a video request for display media. Apple's native picker
    // ties audio to that capture session, so keep the unused video track alive
    // on macOS; Windows can release it immediately as before.
    if (platform !== 'darwin') videoTrack?.stop();
    if (!audioTrack) {
      for (const t of stream.getTracks()) t.stop();
      throw new Error('loopback stream has no audio track');
    }
    if (audioTrack.readyState === 'ended') {
      for (const t of stream.getTracks()) t.stop();
      throw new Error('system audio permission returned an ended track');
    }
    const captureSource = sourceFromDisplayTracks(audioTrack.label, videoTrack?.label);

    const ctx = new AudioContext({ sampleRate: 16000 });
    await ctx.audioWorklet.addModule('pcm-worklet.js');
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'pcm-worklet');
    node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
      onPcm(e.data, Date.now(), captureSource);
    };
    // A worklet node is only pulled when connected towards the destination;
    // route through a zero gain so nothing is audible.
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
