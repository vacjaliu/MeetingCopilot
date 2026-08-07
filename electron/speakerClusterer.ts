/**
 * Conservative online clustering for session-local speaker labels.
 *
 * The embedding extractor is intentionally a separate concern. This class is
 * pure and cheap: it turns validated, single-speaker embeddings into stable
 * cluster ids while refusing to learn from short, overlapped, or ambiguous
 * samples that would contaminate every later decision.
 */
import { randomUUID } from 'crypto';

export interface SpeakerClusterInput {
  embedding: number[];
  speechMs: number;
  /** True when the diarization front-end detected simultaneous speakers. */
  overlap?: boolean;
}

export interface SpeakerClusterAssignment {
  clusterId: string;
  status: 'clustered' | 'new' | 'unknown';
  confidence?: number;
  margin?: number;
  learnable: boolean;
  reason: 'matched' | 'new_voice' | 'too_short' | 'overlap' | 'invalid_embedding' | 'ambiguous';
}

export interface OnlineSpeakerClustererOptions {
  minSpeechMs: number;
  matchThreshold: number;
  updateThreshold: number;
  minMargin: number;
  maxClusters: number;
}

interface Cluster {
  id: string;
  centroid: number[];
  sampleCount: number;
}

export const DEFAULT_CLUSTERER_OPTIONS: OnlineSpeakerClustererOptions = {
  minSpeechMs: 1_000,
  matchThreshold: 0.78,
  updateThreshold: 0.86,
  minMargin: 0.06,
  maxClusters: 16,
};

function normalize(vector: number[]): number[] | null {
  if (vector.length === 0 || vector.length > 8192 || vector.some((value) => !Number.isFinite(value))) return null;
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (!Number.isFinite(norm) || norm <= 1e-12) return null;
  return vector.map((value) => value / norm);
}

function cosine(a: number[], b: number[]): number | null {
  if (a.length !== b.length) return null;
  let value = 0;
  for (let index = 0; index < a.length; index += 1) value += a[index] * b[index];
  return Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : null;
}

export class OnlineSpeakerClusterer {
  private readonly clusters: Cluster[] = [];

  constructor(
    private readonly options: OnlineSpeakerClustererOptions = DEFAULT_CLUSTERER_OPTIONS,
    private readonly idFactory: () => string = randomUUID,
  ) {}

  get size(): number {
    return this.clusters.length;
  }

  assign(input: SpeakerClusterInput): SpeakerClusterAssignment {
    const embedding = normalize(input.embedding);
    if (!embedding) return this.isolated('invalid_embedding');
    if (input.overlap) return this.isolated('overlap');
    if (input.speechMs < this.options.minSpeechMs) return this.isolated('too_short');

    const ranked = this.clusters
      .map((cluster) => ({ cluster, score: cosine(cluster.centroid, embedding) }))
      .filter((item): item is { cluster: Cluster; score: number } => item.score !== null)
      .sort((a, b) => b.score - a.score);
    if (ranked.length === 0) return this.createCluster(embedding);

    const best = ranked[0];
    const secondScore = ranked[1]?.score;
    const margin = secondScore === undefined ? 1 : best.score - secondScore;
    if (best.score < this.options.matchThreshold) return this.createCluster(embedding, best.score, margin);
    if (margin < this.options.minMargin) {
      return {
        ...this.isolated('ambiguous'),
        confidence: best.score,
        margin,
      };
    }

    const learnable = best.score >= this.options.updateThreshold;
    if (learnable) {
      const combined = best.cluster.centroid.map(
        (value, index) => value * best.cluster.sampleCount + embedding[index],
      );
      const centroid = normalize(combined);
      if (centroid) {
        best.cluster.centroid = centroid;
        best.cluster.sampleCount += 1;
      }
    }
    return {
      clusterId: best.cluster.id,
      status: 'clustered',
      confidence: best.score,
      margin,
      learnable,
      reason: 'matched',
    };
  }

  private createCluster(
    embedding: number[],
    confidence?: number,
    margin?: number,
  ): SpeakerClusterAssignment {
    // A hard cap prevents adversarial/noisy audio from growing unbounded
    // state. Once full, unknown audio remains isolated instead of being
    // forced into an existing speaker.
    if (this.clusters.length >= this.options.maxClusters) {
      return { ...this.isolated('new_voice'), confidence, margin };
    }
    const cluster: Cluster = { id: `speaker:${this.idFactory()}`, centroid: embedding, sampleCount: 1 };
    this.clusters.push(cluster);
    return {
      clusterId: cluster.id,
      status: 'new',
      confidence,
      margin,
      learnable: true,
      reason: 'new_voice',
    };
  }

  private isolated(reason: SpeakerClusterAssignment['reason']): SpeakerClusterAssignment {
    return {
      clusterId: `unknown:${this.idFactory()}`,
      status: 'unknown',
      learnable: false,
      reason,
    };
  }
}
