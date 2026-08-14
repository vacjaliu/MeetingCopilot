import type {
  AudioInputConfig,
  AudioSourceRef,
  RecordingInfo,
  Speaker,
} from '../../shared/protocol';
import type { Float32WavWriter } from './wavWriter';

export interface RecordingStart {
  sessionId: string;
  sessionName: string;
  startedAt?: number;
  rootDir?: string;
  inputs?: AudioInputConfig[];
  hookEnabled?: boolean;
}

export interface RecordingHookAuditPatch {
  status?: 'disabled' | 'pending' | 'running' | 'succeeded' | 'failed';
  startedAt?: number;
  endedAt?: number;
  threadId?: string;
  transcriptPath?: string;
  manifestPath?: string;
  error?: string;
}

export interface RecordingManifest extends RecordingInfo {
  version: 2;
  sessionId: string;
  sessionName: string;
  files: {
    audioDir: 'audio';
    jsonl: 'transcript.jsonl';
    markdown: 'transcript.md';
    live: 'live.json';
  };
  inputs: Record<string, {
    file: string;
    label: string;
    role: Speaker;
    kind: AudioInputConfig['kind'];
    deviceId?: string;
    appBundleId?: string;
    source?: AudioSourceRef;
    status: 'pending' | 'active' | 'failed' | 'stopped';
    error?: string;
  }>;
  pauses: { startedAt: number; endedAt?: number }[];
  hook: {
    enabled: boolean;
    status: 'disabled' | 'pending' | 'running' | 'succeeded' | 'failed';
    startedAt?: number;
    endedAt?: number;
    threadId?: string;
    transcriptPath?: string;
    manifestPath?: string;
    error?: string;
  };
  updatedAt: number;
}

export interface RecordingRun {
  manifest: RecordingManifest;
  writers: Map<string, Float32WavWriter>;
  partials: Record<string, { text: string; speaker: Speaker; source?: AudioSourceRef; updatedAt: number }>;
  pausedAt?: number;
}

export interface ArchiveIndex {
  version: 1;
  recordings: Record<string, { dir: string; sessionId: string }>;
}
