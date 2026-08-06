import type { FontScale } from './protocol';

/** Keep normal answers aligned with the 13px transcript body. */
export const ANSWER_FONT_SIZE_PX: Record<FontScale, number> = {
  small: 12,
  medium: 13,
  large: 15,
};

export function answerFontSize(scale: FontScale | undefined): string {
  return `${ANSWER_FONT_SIZE_PX[scale ?? 'medium']}px`;
}
