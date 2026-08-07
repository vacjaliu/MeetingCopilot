export type SpeakerEmbeddingInMessage =
  | { type: 'init'; cacheDir: string }
  | { type: 'embed'; requestId: string; pcm: Float32Array }
  | { type: 'shutdown' };

export interface SpeakerDiarizationTurn {
  startMs: number;
  endMs: number;
  localSpeaker: string;
  overlap: boolean;
}

export interface SpeakerDiarizationVoice {
  localSpeaker: string;
  speechMs: number;
  embedding: number[];
}

export type SpeakerEmbeddingOutMessage =
  | { type: 'ready'; modelId: string; modelVersion: string }
  | {
      type: 'result';
      requestId: string;
      embedding: number[];
      modelId: string;
      modelVersion: string;
      turns: SpeakerDiarizationTurn[];
      voices: SpeakerDiarizationVoice[];
      diarizationComplete: boolean;
    }
  | { type: 'error'; requestId?: string; message: string; fatal: boolean };
