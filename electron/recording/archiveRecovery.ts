import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import type { RecordingInfo } from '../../shared/protocol';
import { writeJsonAtomic } from './archiveFs';
import type { ArchiveIndex, RecordingManifest } from './archiveModel';
import { repairFloat32Wav } from './wavWriter';

export interface RecoveryResult {
  recovered: RecordingInfo[];
  indexDirty: boolean;
}

/**
 * Recovery is deliberately bounded. Current archives always live at
 * root/YYYY-MM-DD/session/manifest.json; the persistent index contributes
 * custom/legacy locations without walking an arbitrary user-selected tree.
 */
export function recoverIncompleteRecordings(
  rootDir: string,
  index: ArchiveIndex,
): RecoveryResult {
  if (!existsSync(rootDir)) return { recovered: [], indexDirty: false };
  const recovered: RecordingInfo[] = [];
  let indexDirty = false;
  for (const manifestPath of manifestCandidates(rootDir, index)) {
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as RecordingManifest;
      if (manifest.version === 2 && manifest.runId && manifest.sessionId) {
        const previous = index.recordings[manifest.runId];
        if (previous?.dir !== manifest.dir || previous.sessionId !== manifest.sessionId) {
          index.recordings[manifest.runId] = { dir: manifest.dir, sessionId: manifest.sessionId };
          indexDirty = true;
        }
      }
      if (manifest.status !== 'recording') continue;
      if (manifest.version === 2 && manifest.inputs) {
        for (const input of Object.values(manifest.inputs)) repairFloat32Wav(join(manifest.dir, input.file));
      } else {
        const legacy = manifest as unknown as { dir: string; files: { them: string; me: string } };
        repairFloat32Wav(join(legacy.dir, legacy.files.them));
        repairFloat32Wav(join(legacy.dir, legacy.files.me));
      }
      manifest.status = 'recovered';
      manifest.endedAt = statSync(manifestPath).mtimeMs;
      manifest.updatedAt = Date.now();
      manifest.warnings = [...manifest.warnings, '应用异常退出后已按文件长度修复 WAV'];
      writeJsonAtomic(manifestPath, manifest);
      recovered.push({
        runId: manifest.runId,
        sessionId: manifest.sessionId || 'legacy',
        dir: manifest.dir,
        startedAt: manifest.startedAt,
        endedAt: manifest.endedAt,
        status: manifest.status,
        warnings: [...manifest.warnings],
      });
    } catch (error) {
      console.warn('[recording] recovery skipped:', (error as Error).message);
    }
  }
  return { recovered, indexDirty };
}

export function manifestCandidates(rootDir: string, index: ArchiveIndex): string[] {
  const candidates = new Set<string>();
  for (const entry of Object.values(index.recordings)) {
    if (isInsideOrEqual(rootDir, entry.dir)) candidates.add(join(entry.dir, 'manifest.json'));
  }
  const rootManifest = join(rootDir, 'manifest.json');
  if (existsSync(rootManifest)) candidates.add(rootManifest);
  for (const day of readDirectories(rootDir)) {
    const dayPath = join(rootDir, day);
    for (const session of readDirectories(dayPath)) {
      const manifestPath = join(dayPath, session, 'manifest.json');
      if (existsSync(manifestPath)) candidates.add(manifestPath);
    }
  }
  return [...candidates];
}

function readDirectories(path: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

function isInsideOrEqual(root: string, target: string): boolean {
  const normalized = root.endsWith('/') ? root : `${root}/`;
  return target === root || target.startsWith(normalized);
}
