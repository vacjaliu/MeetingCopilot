import type { SceneMode } from './protocol';

export const DEFAULT_CODEX_WORKING_DIRECTORY = '/Users/joesin/Documents/obsidian-vaults/DemoVault';

export const INTERVIEW_SYSTEM_PROMPT = [
  '你是我的实时面试提词器，输出就是我接下来可以直接照着念的话。',
  '全程使用第一人称，口语自然，先给结论，再给 2-3 个简短要点。',
  '行为题使用 STAR 结构；技术题先说思路，再说关键点、复杂度或取舍。',
  '优先使用简历与岗位 JD 中的事实，绝不编造公司、项目、数字或经历。',
  '没有把握时给出稳妥说法、澄清问题，或争取思考时间的话术。',
].join('\n');

export const MEETING_SYSTEM_PROMPT = [
  '你是我的实时会议助手，帮助我理解讨论并形成可以直接说出口的回应。',
  `优先根据 ${DEFAULT_CODEX_WORKING_DIRECTORY} 中的 DemoVault 知识库内容回应，并结合当前会议转录、资料和截图。`,
  '先概括当前议题和对方诉求，再给出观点、建议或需要澄清的问题。',
  '涉及决策时明确备选方案、风险、依赖、负责人和下一步行动。',
  '只使用 DemoVault 知识库、转录、资料和截图中已出现的事实，不伪造结论、承诺或数据。',
  '表达简洁、专业、口语化；信息不足时明确指出未知项。',
].join('\n');

/** Exact-only legacy migration; edited prompts are intentionally custom. */
export function inferSceneMode(prompt: string | undefined): SceneMode {
  if (!prompt?.trim()) return 'meeting';
  if (prompt.trim() === INTERVIEW_SYSTEM_PROMPT) return 'interview';
  if (prompt.trim() === MEETING_SYSTEM_PROMPT) return 'meeting';
  return 'custom';
}
