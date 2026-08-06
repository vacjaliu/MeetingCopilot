/**
 * SDD contract: ASR worker protocol (main thread <-> worker_threads).
 * Frozen interface so the engine is swappable (turbo now, faster-whisper /
 * WebGPU later). Do not add engine-specific fields here.
 */

import type { AudioSourceRef } from '../../shared/protocol';

export interface WorkerInit {
  type: 'init';
  /** 'local' = Whisper turbo on-device; 'cloud' = OpenAI-compatible ASR API; 'cloud-realtime' = WebSocket streaming ASR */
  backend: 'local' | 'cloud' | 'cloud-realtime';
  modelsDir: string;
  modelId: string;
  /** ONNX Runtime execution providers, in preference order */
  ep: ('dml' | 'cpu')[];
  language: 'auto' | string;
  /** cloud ASR provider (required when backend === 'cloud' | 'cloud-realtime') */
  cloud?: { baseUrl: string; model: string; apiKey: string };
}

export interface WorkerPcm {
  type: 'pcm';
  /** 16 kHz mono float32 PCM frame (transferred) */
  pcm: Float32Array;
  /** Date.now() at capture of the frame's last sample */
  captureTs: number;
  /** which channel this audio belongs to */
  channel: 'them' | 'me';
  /** capture identity snapshotted into partial/final segments */
  source?: AudioSourceRef;
}

export interface WorkerConfig {
  type: 'config';
  language?: 'auto' | string;
}

/** Force-close any open speech segment (capture stop / user request). */
export interface WorkerFlush {
  type: 'flush';
  requestId?: string;
}

export interface WorkerShutdown {
  type: 'shutdown';
}

export type WorkerInMessage = WorkerInit | WorkerPcm | WorkerConfig | WorkerFlush | WorkerShutdown;

// ---- worker -> main ----

export interface WorkerReady {
  type: 'ready';
  loadMs: number;
  warmMs: number;
  ep: string;
  gpuSuspect: boolean;
}

export interface WorkerSegment {
  type: 'segment';
  id: number;
  text: string;
  lang?: string;
  speaker: 'them' | 'me';
  source?: AudioSourceRef;
  audioMs: number;
  speechStartTs: number;
  speechEndTs: number;
  vadCloseTs: number;
  inferStartTs: number;
  inferEndTs: number;
}

export interface WorkerPartial {
  type: 'partial';
  speaker: 'them' | 'me';
  text: string;
  source?: AudioSourceRef;
}

export interface WorkerStatus {
  type: 'status';
  state: 'listening' | 'speech' | 'transcribing';
  queuedSegments: number;
}

export interface WorkerError {
  type: 'error';
  message: string;
  fatal: boolean;
}

export interface WorkerDrained {
  type: 'drained';
  requestId: string;
}

export type WorkerOutMessage =
  | WorkerReady
  | WorkerSegment
  | WorkerPartial
  | WorkerStatus
  | WorkerDrained
  | WorkerError;
