export type DoubaoConnectivityProvider = 'doubao-speech2' | 'doubao-ime';

const MAX_DETAIL_CHARS = 700;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Redact credentials before an SDK/vendor/network error crosses the ASR
 * worker boundary. Callers should also pass any exact secrets they hold,
 * because provider messages are not a stable contract.
 */
export function redactConnectivityDetail(value: unknown, exactSecrets: string[] = []): string {
  let text = value instanceof Error ? value.message : String(value ?? 'unknown error');
  for (const secret of exactSecrets.filter(Boolean)) {
    text = text.replace(new RegExp(escapeRegExp(secret), 'g'), '[REDACTED]');
  }

  text = text
    .replace(
      /((?:authorization|x-api-key|api[_-]?key|access[_-]?token|client[_-]?secret|refresh[_-]?token)\s*[:=]\s*)(?:bearer\s+)?[^\s,;"'}]+/gi,
      '$1[REDACTED]',
    )
    .replace(
      /("(?:authorization|api[_-]?key|access[_-]?token|client[_-]?secret|refresh[_-]?token|token)"\s*:\s*")[^"]*(")/gi,
      '$1[REDACTED]$2',
    )
    .replace(
      /([?&](?:api[_-]?key|access[_-]?token|client[_-]?secret|refresh[_-]?token|token|authorization)=)[^&\s]+/gi,
      '$1[REDACTED]',
    )
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return text.length > MAX_DETAIL_CHARS
    ? `${text.slice(0, MAX_DETAIL_CHARS)}…`
    : text;
}

interface Diagnosis {
  category: string;
  action: string;
}

function diagnose(provider: DoubaoConnectivityProvider, detail: string): Diagnosis {
  const lower = detail.toLowerCase();

  if (/err_module_not_found|cannot find (?:package|module)/i.test(detail)) {
    return { category: 'DEPENDENCY', action: '运行 npm install 后重试诊断' };
  }
  if (/45000001/.test(detail)) {
    return {
      category: 'REQUEST_CONFIG',
      action: '核对 Speech 2.0 endpoint、Resource ID 与请求参数；Resource ID 应为 volc.seedasr.sauc.duration 或 concurrent',
    };
  }
  if (/45000002/.test(detail)) {
    return { category: 'EMPTY_AUDIO', action: '确认输入为非空 16 kHz 单声道 PCM，并按实时速率发送' };
  }
  if (/45000081/.test(detail)) {
    return { category: 'PACKET_TIMEOUT', action: '检查网络与 200 ms 发包节奏，避免长时间停包' };
  }
  if (/45000151/.test(detail)) {
    return { category: 'AUDIO_FORMAT', action: '确认 raw PCM16、16 kHz、单声道格式与请求声明一致' };
  }
  if (/55000031/.test(detail)) {
    return { category: 'SERVICE_BUSY', action: '保留 logid，退避后重试；持续失败时提交火山引擎工单' };
  }
  if (/550\d{5}/.test(detail)) {
    return { category: 'SERVICE_INTERNAL', action: '保留 logid 后重试；持续失败时联系服务方' };
  }
  if (/\beperm\b|\beacces\b|operation not permitted|permission denied/.test(lower)) {
    return provider === 'doubao-ime'
      ? { category: 'CREDENTIAL_CACHE_PERMISSION', action: '确认凭据缓存目录属于当前用户且目录为 0700、文件为 0600，然后重试' }
      : { category: 'LOCAL_PERMISSION', action: '确认当前进程可读取配置与网络代理设置，然后重试' };
  }
  if (
    /unexpected server response:\s*(401|403)|http\s*(401|403)|unauthori[sz]ed|forbidden|invalid[_ -]?(?:api[_ -]?key|token)|authentication/.test(lower)
  ) {
    return provider === 'doubao-speech2'
      ? { category: 'AUTH_OR_ENTITLEMENT', action: '核对 API Key、Speech 2.0 服务开通状态，以及 Resource ID 的计费类型' }
      : { category: 'CREDENTIAL', action: '确认凭据缓存可读写；备份后重新注册缓存，仍失败则视为非官方协议已变化' };
  }
  if (provider === 'doubao-ime' && /credential|register|registration|device|token/.test(lower)) {
    return { category: 'CREDENTIAL_BOOTSTRAP', action: '确认凭据缓存目录可写；备份后重新注册缓存，仍失败则检查社区协议兼容性' };
  }
  if (/enotfound|eai_again|dns/.test(lower)) {
    return { category: 'DNS', action: '检查 DNS、代理和目标域名解析' };
  }
  if (/econnrefused|connection refused/.test(lower)) {
    return { category: 'CONNECTION_REFUSED', action: '核对 endpoint、代理和防火墙，并确认目标端口可达' };
  }
  if (/certificate|self signed|unable to verify|tls|ssl/.test(lower)) {
    return { category: 'TLS', action: '检查系统时间、代理证书与 TLS 信任链，不要关闭证书校验' };
  }
  if (/timeout|timed out|etimedout/.test(lower)) {
    return { category: 'TIMEOUT', action: '检查网络/代理后重试；若已有 logid，连同阶段和延迟提交给服务方' };
  }
  if (/unexpectedly \(1006|socket hang up|econnreset|connection reset/.test(lower)) {
    return { category: 'CONNECTION_RESET', action: '检查网络/代理稳定性与发包节奏，然后重试' };
  }

  return provider === 'doubao-speech2'
    ? { category: 'SERVICE', action: '保留错误码与 logid，核对官方协议配置后重试' }
    : { category: 'UNOFFICIAL_PROTOCOL', action: '重试一次；持续失败时检查 @ziuchen/doubaoime-asr 兼容性或切换官方 Speech 2.0' };
}

export function formatDoubaoConnectivityError(
  provider: DoubaoConnectivityProvider,
  error: unknown,
  exactSecrets: string[] = [],
): string {
  const detail = redactConnectivityDetail(error, exactSecrets);
  const diagnosis = diagnose(provider, detail);
  const label = provider === 'doubao-speech2' ? 'DOUBAO_SPEECH2' : 'DOUBAO_IME';
  return `${label}_${diagnosis.category}: ${detail} | action=${diagnosis.action}`;
}
