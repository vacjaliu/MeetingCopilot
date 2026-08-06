import type { SceneMode } from './protocol';

export const INTERVIEW_UPLOAD_LABELS = {
  resume: '上传简历',
  jd: '上传 JD',
} as const;

export function sceneAllowsInterviewMaterials(scene: SceneMode | undefined): boolean {
  return scene === 'interview';
}

/** Hide, but never erase, stored material when the active scene is not interview. */
export interface SceneMaterials {
  resume?: string;
  jd?: string;
  memo?: string;
}

export function selectInterviewMaterials(
  scene: SceneMode,
  material: SceneMaterials,
): SceneMaterials {
  return sceneAllowsInterviewMaterials(scene)
    ? material
    : { ...material, resume: undefined, jd: undefined };
}
