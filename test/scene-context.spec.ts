import { describe, expect, it } from 'vitest';
import {
  INTERVIEW_UPLOAD_LABELS,
  sceneAllowsInterviewMaterials,
  selectInterviewMaterials,
} from '../shared/sceneContext';
import { readFileSync } from 'fs';
import { resolve } from 'path';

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

  it('keeps the two interview upload controls in one wrapping horizontal row', () => {
    const component = readFileSync(resolve('src/components/settings/ProviderSettings.tsx'), 'utf8');
    const css = readFileSync(resolve('src/styles.css'), 'utf8');
    expect(component).toContain('className="settings-material-row"');
    expect(component.match(/<MaterialSlot slot="(resume|jd)"/g)).toEqual([
      '<MaterialSlot slot="resume"',
      '<MaterialSlot slot="jd"',
    ]);
    expect(css).toMatch(/\.settings-material-row\s*\{[^}]*display:\s*flex;[^}]*flex-wrap:\s*wrap;/s);
  });
});
