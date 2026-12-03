/**
 * 展示前密钥脱敏（卡 13fedeed / 蓝图 P2-11）。
 *
 * 服务端持久化前会做主脱敏，这里是客户端兜底：transcript 的 thinking / 工具输出
 * 与执行日志都是模型与 shell 原文，可能夹带真实凭据。只做文本替换，不解析结构。
 */
const PATTERNS: { re: RegExp; replacement: string }[] = [
  // AWS 访问密钥 ID
  { re: /\bAKIA[0-9A-Z]{16}\b/g, replacement: '[REDACTED AWS KEY]' },
  // AWS secret access key
  { re: /(?:aws_secret_access_key|secret_?access_?key)\s*[=:]\s*[A-Za-z0-9/+=]{40}/gi, replacement: '[REDACTED AWS SECRET]' },
  // PEM 私钥整块
  { re: /-----BEGIN[A-Z\s]*PRIVATE KEY-----[\s\S]*?-----END[A-Z\s]*PRIVATE KEY-----/g, replacement: '[REDACTED PRIVATE KEY]' },
  // GitHub 经典 / OAuth token
  { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{36,255}\b/g, replacement: '[REDACTED GITHUB TOKEN]' },
  // GitHub fine-grained PAT
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,255}\b/g, replacement: '[REDACTED GITHUB TOKEN]' },
  // Google API key
  { re: /\bAIza[0-9A-Za-z_-]{35}([^0-9A-Za-z_-]|$)/g, replacement: '[REDACTED GOOGLE API KEY]$1' },
  // GitLab personal access token
  { re: /\bglpat-[A-Za-z0-9_-]{20,}\b/g, replacement: '[REDACTED GITLAB TOKEN]' },
  // OpenAI / Anthropic 等 sk- 前缀密钥
  { re: /\bsk-[A-Za-z0-9_-]{20,}\b/g, replacement: '[REDACTED API KEY]' },
  // Slack token
  { re: /\bxox[bporas]-[A-Za-z0-9-]{10,}\b/g, replacement: '[REDACTED SLACK TOKEN]' },
  // JWT
  { re: /\bey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, replacement: '[REDACTED JWT]' },
  // Bearer token
  { re: /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, replacement: 'Bearer [REDACTED]' },
  // 带密码的连接串
  { re: /(?:postgres|mysql|mongodb|redis|amqp)(?:ql)?:\/\/[^:\s]+:[^@\s]+@/gi, replacement: '[REDACTED CONNECTION STRING]@' },
  // 通用凭据环境变量
  {
    re: /(?:API_KEY|API_SECRET|SECRET_KEY|SECRET|ACCESS_TOKEN|AUTH_TOKEN|PRIVATE_KEY|DATABASE_URL|DB_PASSWORD|DB_URL|REDIS_URL|PASSWORD|TOKEN)\s*[=:]\s*\S+/gi,
    replacement: '[REDACTED CREDENTIAL]',
  },
];

export function redactSecrets(text: string): string {
  let result = text;
  for (const { re, replacement } of PATTERNS) {
    result = result.replace(re, replacement);
  }
  return result;
}
