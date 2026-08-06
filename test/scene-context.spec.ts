import { describe, expect, it } from 'vitest';
import {
  INTERVIEW_UPLOAD_LABELS,
  sceneAllowsInterviewMaterials,
  selectInterviewMaterials,
} from '../shared/sceneContext';

describe('scene context', () => {
  it('exposes the exact interview upload labels only for interview', () => {
    expect(INTERVIEW_UPLOAD_LABELS).toEqual({ resume: '上传简历', jd: '上传 JD' });
    expect(sceneAllowsInterviewMaterials('interview')).toBe(true);
    expect(sceneAllowsInterviewMaterials('meeting')).toBe(false);
    expect(sceneAllowsInterviewMaterials('custom')).toBe(false);
  });

  it('preserves stored material while excluding it outside interview', () => {
    const stored = { resume: 'resume bytes', jd: 'jd bytes', memo: 'keep memo' };
    expect(selectInterviewMaterials('meeting', stored)).toEqual({
      resume: undefined,
      jd: undefined,
      memo: 'keep memo',
    });
    expect(stored).toEqual({ resume: 'resume bytes', jd: 'jd bytes', memo: 'keep memo' });
    expect(selectInterviewMaterials('interview', stored)).toEqual(stored);
  });
});
