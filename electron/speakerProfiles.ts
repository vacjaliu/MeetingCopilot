/**
 * Encrypted, main-process-only speaker profile store.
 *
 * Voice embeddings are biometric data. They are never returned over IPC and
 * this store refuses to persist anything when OS-backed encryption is absent.
 * Matching is open-set: a nearest neighbour alone is never enough to name a
 * speaker; both an absolute score and a top-1/top-2 margin are required.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'fs';
import { randomUUID } from 'crypto';
import { dirname } from 'path';
import type {
  SpeakerIdentityRef,
  SpeakerProfileSaveRequest,
  SpeakerProfileSummary,
} from '../shared/protocol';
import type { SecretCipher } from './settings';

interface SpeakerProfileRecord extends SpeakerProfileSummary {
  /** Unit-normalized embedding; absent until a human-confirmed sample exists. */
  centroid?: number[];
}

interface SpeakerProfilesPayload {
  version: 1;
  profiles: SpeakerProfileRecord[];
}

interface EncryptedSpeakerProfilesFile {
  version: 1;
  payloadEnc: string;
}

export interface SpeakerEmbeddingInput {
  embedding: number[];
  modelId: string;
  modelVersion: string;
  speechMs?: number;
}

export interface SpeakerMatchThresholds {
  /** Calibrate these values for the selected embedding model and corpus. */
  identifiedScore: number;
  possibleScore: number;
  minMargin: number;
}

export interface SpeakerEmbeddingMatch {
  identity?: SpeakerIdentityRef;
  profile?: SpeakerProfileSummary;
  bestScore?: number;
  secondScore?: number;
  reason: 'identified' | 'possible' | 'unknown' | 'no_profiles' | 'model_mismatch' | 'invalid_embedding';
}

const DEFAULT_THRESHOLDS: SpeakerMatchThresholds = {
  identifiedScore: 0.78,
  possibleScore: 0.68,
  minMargin: 0.08,
};

function summary(record: SpeakerProfileRecord): SpeakerProfileSummary {
  const { centroid: _centroid, ...publicFields } = record;
  return publicFields;
}

function normalize(vector: number[]): number[] | null {
  if (vector.length === 0 || vector.length > 8192 || vector.some((value) => !Number.isFinite(value))) return null;
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (!Number.isFinite(norm) || norm <= 1e-12) return null;
  return vector.map((value) => value / norm);
}

function cosineUnit(a: number[], b: number[]): number | null {
  if (a.length !== b.length || a.length === 0) return null;
  let score = 0;
  for (let index = 0; index < a.length; index += 1) score += a[index] * b[index];
  return Number.isFinite(score) ? Math.max(-1, Math.min(1, score)) : null;
}

function cleanDisplayName(value: string): string {
  const name = value.trim().replace(/\s+/g, ' ');
  if (!name) throw new Error('说话人姓名不能为空');
  return name.slice(0, 80);
}

function sanitizeRecord(value: unknown): SpeakerProfileRecord | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<SpeakerProfileRecord>;
  if (typeof raw.id !== 'string' || !raw.id || typeof raw.displayName !== 'string' || !raw.displayName.trim()) {
    return null;
  }
  const createdAt = Number.isFinite(raw.createdAt) ? Number(raw.createdAt) : Date.now();
  const updatedAt = Number.isFinite(raw.updatedAt) ? Number(raw.updatedAt) : createdAt;
  const sampleCount = Number.isFinite(raw.sampleCount) ? Math.max(0, Math.floor(Number(raw.sampleCount))) : 0;
  const totalSpeechMs = Number.isFinite(raw.totalSpeechMs) ? Math.max(0, Math.floor(Number(raw.totalSpeechMs))) : 0;
  const centroid = Array.isArray(raw.centroid) ? normalize(raw.centroid) : null;
  const hasUsableModel = centroid && typeof raw.modelId === 'string' && typeof raw.modelVersion === 'string';
  return {
    id: raw.id.slice(0, 128),
    displayName: cleanDisplayName(raw.displayName),
    sampleCount: hasUsableModel ? sampleCount : 0,
    totalSpeechMs: hasUsableModel ? totalSpeechMs : 0,
    createdAt,
    updatedAt,
    ...(hasUsableModel ? {
      centroid,
      modelId: raw.modelId,
      modelVersion: raw.modelVersion,
    } : {}),
  };
}

export class SpeakerProfileStore {
  private profiles: SpeakerProfileRecord[] = [];

  constructor(
    private readonly filePath: string,
    private readonly cipher: SecretCipher,
  ) {
    this.load();
  }

  get secureStorageAvailable(): boolean {
    return this.cipher.available();
  }

  list(): SpeakerProfileSummary[] {
    return this.profiles.map(summary).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  saveName(request: SpeakerProfileSaveRequest): SpeakerProfileSummary {
    this.assertSecureStorage();
    const displayName = cleanDisplayName(request.displayName);
    const now = Date.now();
    const existing = request.profileId
      ? this.profiles.find((profile) => profile.id === request.profileId)
      : undefined;
    if (existing) {
      existing.displayName = displayName;
      existing.updatedAt = now;
      this.persist();
      return summary(existing);
    }
    const created: SpeakerProfileRecord = {
      id: randomUUID(),
      displayName,
      sampleCount: 0,
      totalSpeechMs: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.profiles.push(created);
    this.persist();
    return summary(created);
  }

  delete(profileId: string): boolean {
    this.assertSecureStorage();
    const before = this.profiles.length;
    this.profiles = this.profiles.filter((profile) => profile.id !== profileId);
    if (this.profiles.length === before) return false;
    this.persist();
    return true;
  }

  /** Add a human-confirmed voice sample and update its normalized centroid. */
  addConfirmedEmbedding(profileId: string, input: SpeakerEmbeddingInput): SpeakerProfileSummary {
    this.assertSecureStorage();
    const profile = this.profiles.find((candidate) => candidate.id === profileId);
    if (!profile) throw new Error('说话人档案不存在');
    const embedding = normalize(input.embedding);
    if (!embedding) throw new Error('无效的声纹向量');
    if (profile.centroid && profile.centroid.length !== embedding.length) {
      throw new Error('声纹向量维度不一致');
    }
    if (profile.centroid && (profile.modelId !== input.modelId || profile.modelVersion !== input.modelVersion)) {
      throw new Error('声纹模型版本不一致，不能混合更新');
    }
    const priorCount = profile.sampleCount;
    const combined = profile.centroid
      ? profile.centroid.map((value, index) => value * priorCount + embedding[index])
      : embedding;
    const centroid = normalize(combined);
    if (!centroid) throw new Error('无法计算声纹中心');
    profile.centroid = centroid;
    profile.modelId = input.modelId;
    profile.modelVersion = input.modelVersion;
    profile.sampleCount = priorCount + 1;
    profile.totalSpeechMs += Math.max(0, Math.round(input.speechMs ?? 0));
    profile.updatedAt = Date.now();
    this.persist();
    return summary(profile);
  }

  match(
    clusterId: string,
    input: SpeakerEmbeddingInput,
    thresholds: SpeakerMatchThresholds = DEFAULT_THRESHOLDS,
  ): SpeakerEmbeddingMatch {
    const embedding = normalize(input.embedding);
    if (!embedding) return { reason: 'invalid_embedding' };
    const withEmbeddings = this.profiles.filter((profile) => profile.centroid);
    if (withEmbeddings.length === 0) return { reason: 'no_profiles' };
    const compatible = withEmbeddings.filter(
      (profile) => profile.modelId === input.modelId && profile.modelVersion === input.modelVersion,
    );
    if (compatible.length === 0) return { reason: 'model_mismatch' };
    const ranked = compatible
      .map((profile) => ({ profile, score: cosineUnit(profile.centroid!, embedding) }))
      .filter((item): item is { profile: SpeakerProfileRecord; score: number } => item.score !== null)
      .sort((a, b) => b.score - a.score);
    if (ranked.length === 0) return { reason: 'invalid_embedding' };
    const best = ranked[0];
    const secondScore = ranked[1]?.score;
    const margin = secondScore === undefined ? 1 : best.score - secondScore;
    const base = {
      profile: summary(best.profile),
      bestScore: best.score,
      ...(secondScore === undefined ? {} : { secondScore }),
    };
    if (best.score >= thresholds.identifiedScore && margin >= thresholds.minMargin) {
      return {
        ...base,
        reason: 'identified',
        identity: {
          clusterId,
          profileId: best.profile.id,
          displayName: best.profile.displayName,
          confidence: best.score,
          margin,
          status: 'identified',
        },
      };
    }
    if (best.score >= thresholds.possibleScore) {
      return {
        ...base,
        reason: 'possible',
        identity: {
          clusterId,
          confidence: best.score,
          margin,
          status: 'possible',
        },
      };
    }
    return { ...base, reason: 'unknown' };
  }

  private assertSecureStorage(): void {
    if (!this.cipher.available()) {
      throw new Error('系统安全存储不可用，已拒绝保存声纹档案');
    }
  }

  private load(): void {
    if (!this.cipher.available() || !existsSync(this.filePath)) return;
    try {
      const file = JSON.parse(readFileSync(this.filePath, 'utf8')) as EncryptedSpeakerProfilesFile;
      const payload = JSON.parse(this.cipher.decrypt(file.payloadEnc)) as SpeakerProfilesPayload;
      if (file.version !== 1 || payload.version !== 1 || !Array.isArray(payload.profiles)) return;
      this.profiles = payload.profiles
        .map(sanitizeRecord)
        .filter((profile): profile is SpeakerProfileRecord => profile !== null);
    } catch (error) {
      console.warn('[speaker-profiles] failed to load; starting empty:', (error as Error).message);
      this.profiles = [];
    }
  }

  private persist(): void {
    this.assertSecureStorage();
    mkdirSync(dirname(this.filePath), { recursive: true });
    const payload: SpeakerProfilesPayload = { version: 1, profiles: this.profiles };
    const file: EncryptedSpeakerProfilesFile = {
      version: 1,
      payloadEnc: this.cipher.encrypt(JSON.stringify(payload)),
    };
    const temporary = `${this.filePath}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(file, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    renameSync(temporary, this.filePath);
  }
}
