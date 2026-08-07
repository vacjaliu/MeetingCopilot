import type { SpeakerIdentityRef } from '../shared/protocol';
import type { SpeakerAudioSample } from './asrHost';
import { OnlineSpeakerClusterer } from './speakerClusterer';
import { SpeakerEmbeddingHost, type SpeakerEmbeddingResult } from './speakerEmbeddingHost';
import { SpeakerProfileStore } from './speakerProfiles';

export interface SpeakerAttributionResult {
  utteranceId: string;
  streamEpoch: string;
  identity: SpeakerIdentityRef;
  parts?: { startTs: number; endTs: number; identity: SpeakerIdentityRef }[];
}

function sourceKey(sample: SpeakerAudioSample): string {
  const source = sample.source;
  // reset() already scopes state to one capture. Excluding streamEpoch keeps a
  // person's cluster stable across an ASR reconnect during the same meeting.
  return `${sample.speaker}:${source?.inputId ?? source?.id ?? source?.kind ?? 'legacy'}`;
}

export class SpeakerAttributionService {
  private clusterers = new Map<string, OnlineSpeakerClusterer>();
  private ordinals = new Map<string, number>();
  private latestClusterSamples = new Map<string, Pick<SpeakerEmbeddingResult, 'embedding' | 'modelId' | 'modelVersion'> & { speechMs: number }>();
  private nextOrdinal = 0;
  private generation = 0;
  private warned = false;

  constructor(
    private readonly embeddings: SpeakerEmbeddingHost,
    private readonly profiles: SpeakerProfileStore,
    private readonly onResult: (result: SpeakerAttributionResult) => void,
  ) {}

  reset(): void {
    this.generation += 1;
    this.clusterers.clear();
    this.ordinals.clear();
    this.latestClusterSamples.clear();
    this.nextOrdinal = 0;
    this.warned = false;
  }

  process(sample: SpeakerAudioSample): void {
    if (sample.speechMs < 1_000) return;
    const generation = this.generation;
    void this.embeddings.embed(sample.pcm).then((embedded) => {
      if (generation !== this.generation) return;
      const key = sourceKey(sample);
      let clusterer = this.clusterers.get(key);
      if (!clusterer) {
        clusterer = new OnlineSpeakerClusterer();
        this.clusterers.set(key, clusterer);
      }
      const resolveIdentity = (embedding: number[], speechMs: number): SpeakerIdentityRef => {
        const assignment = clusterer!.assign({ embedding, speechMs });
        let ordinal = this.ordinals.get(assignment.clusterId);
        if (ordinal === undefined && assignment.status !== 'unknown') {
          ordinal = ++this.nextOrdinal;
          this.ordinals.set(assignment.clusterId, ordinal);
        }
        if (assignment.status !== 'unknown' && assignment.learnable) {
          this.latestClusterSamples.set(assignment.clusterId, {
            embedding,
            modelId: embedded.modelId,
            modelVersion: embedded.modelVersion,
            speechMs,
          });
        }
        const known = this.profiles.match(assignment.clusterId, {
          embedding,
          modelId: embedded.modelId,
          modelVersion: embedded.modelVersion,
          speechMs,
        });
        return known.identity?.status === 'identified'
          ? { ...known.identity, clusterOrdinal: ordinal }
          : {
              clusterId: assignment.clusterId,
              clusterOrdinal: ordinal,
              confidence: known.identity?.confidence ?? assignment.confidence,
              margin: known.identity?.margin ?? assignment.margin,
              status: known.identity?.status === 'possible' ? 'possible' : 'unknown',
            };
      };

      const voiceIdentities = new Map(
        embedded.voices.map((voice) => [
          voice.localSpeaker,
          resolveIdentity(voice.embedding, voice.speechMs),
        ]),
      );
      const parts = embedded.turns.map((turn, index) => ({
        startTs: sample.speechStartTs + turn.startMs,
        endTs: sample.speechStartTs + turn.endMs,
        identity: turn.overlap
          ? {
              clusterId: `overlap:${sample.streamEpoch}:${sample.utteranceId}`,
              status: 'unknown' as const,
              overlap: true,
            }
          : voiceIdentities.get(turn.localSpeaker) ?? {
              clusterId: `unknown:${sample.streamEpoch}:${sample.utteranceId}:${index}`,
              status: 'unknown' as const,
            },
      }));
      const distinct = [...new Map(
        parts
          .filter((part) => !part.identity.overlap && part.identity.clusterOrdinal)
          .map((part) => [part.identity.clusterId, part.identity]),
      ).values()];
      const hasOverlap = parts.some((part) => part.identity.overlap);
      const identity: SpeakerIdentityRef = !embedded.diarizationComplete
        ? {
            clusterId: `mixed:${sample.streamEpoch}:${sample.utteranceId}`,
            status: 'unknown',
            mixed: true,
          }
        : hasOverlap
        ? {
            clusterId: `mixed:${sample.streamEpoch}:${sample.utteranceId}`,
            status: 'unknown',
            overlap: true,
            mixed: true,
          }
        : distinct.length === 1
        ? distinct[0]
        : embedded.turns.length > 0
          ? {
              clusterId: `mixed:${sample.streamEpoch}:${sample.utteranceId}`,
              status: 'unknown',
              overlap: parts.some((part) => part.identity.overlap),
              mixed: true,
            }
          : resolveIdentity(embedded.embedding, sample.speechMs);
      this.onResult({
        utteranceId: sample.utteranceId,
        streamEpoch: sample.streamEpoch,
        identity,
        ...(parts.length > 0 && embedded.diarizationComplete ? { parts } : {}),
      });
    }).catch((error) => {
      if (!this.warned) {
        this.warned = true;
        console.warn('[speaker-attribution] disabled for this capture:', (error as Error).message);
      }
    });
  }

  /** Human approval is the only path that teaches a persistent voiceprint. */
  enrollCluster(profileId: string, clusterId: string): boolean {
    const sample = this.latestClusterSamples.get(clusterId);
    if (!sample) return false;
    this.profiles.addConfirmedEmbedding(profileId, {
      embedding: sample.embedding,
      modelId: sample.modelId,
      modelVersion: sample.modelVersion,
      speechMs: sample.speechMs,
    });
    return true;
  }
}
