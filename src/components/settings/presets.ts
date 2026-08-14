export interface ProviderPreset {
  zh: string;
  en: string;
  baseUrl: string;
  model: string;
}

export const TEXT_PRESETS: ProviderPreset[] = [
  { zh: 'DeepSeek 快速·非思考 (deepseek-chat)', en: 'DeepSeek fast · non-thinking (deepseek-chat)', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { zh: 'DeepSeek 思考·v4-flash', en: 'DeepSeek thinking · v4-flash', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-v4-flash' },
  { zh: 'DeepSeek 深度·v4-pro', en: 'DeepSeek deep · v4-pro', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-v4-pro' },
  { zh: 'MiMo 快速 (mimo-v2.5-pro)', en: 'MiMo fast (mimo-v2.5-pro)', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-pro' },
];

export const VISION_PRESETS: (ProviderPreset & { proxy: string })[] = [
  { zh: 'MiMo', en: 'MiMo', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5', proxy: '' },
  { zh: 'Gemini', en: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', proxy: '127.0.0.1:7897' },
];

export const CLOUD_ASR_PRESETS: ProviderPreset[] = [
  { zh: 'MiMo', en: 'MiMo', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-asr' },
];

export const REALTIME_ASR_PRESETS: ProviderPreset[] = [
  { zh: '豆包语音 2.0（双向流式优化版）', en: 'Doubao Speech 2.0 (optimized duplex streaming)', baseUrl: 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async', model: 'volc.seedasr.sauc.duration' },
  { zh: '阿里云 fun-asr-realtime（中英双优，逐字丝滑）', en: 'Aliyun fun-asr-realtime (great zh+en, word-by-word)', baseUrl: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference', model: 'fun-asr-realtime' },
  { zh: '阿里云 paraformer-realtime-v2', en: 'Aliyun paraformer-realtime-v2', baseUrl: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference', model: 'paraformer-realtime-v2' },
];

export const LOCAL_REALTIME_MODELS = [
  { value: 'fun-asr-nano', zh: 'Fun-ASR-Nano（中英+标点，推荐）', en: 'Fun-ASR-Nano (zh+en, punctuation; recommended)' },
  { value: 'paraformer-zh-streaming', zh: 'paraformer 流式（纯中文，字幕更跟手）', en: 'paraformer streaming (Chinese-only, snappier captions)' },
];
