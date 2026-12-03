/**
 * redactSecrets 用例（卡 13fedeed）：展示前把凭据替换掉，普通文本保持原样。
 * 凭据按各 pattern 的精确长度构造，长度不对就说明 pattern 的边界写错了。
 */
import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../lib/redact';

describe('redactSecrets', () => {
  it('各类凭据都被替换，原文不再出现', () => {
    const secrets = [
      `AKIA${'A'.repeat(16)}`,
      `aws_secret_access_key = ${'B'.repeat(40)}`,
      `ghp_${'c'.repeat(36)}`,
      `github_pat_${'d'.repeat(20)}`,
      `AIza${'e'.repeat(35)}`,
      `glpat-${'f'.repeat(20)}`,
      `sk-${'g'.repeat(20)}`,
      `xoxb-${'h'.repeat(10)}`,
      `ey${'i'.repeat(10)}.${'j'.repeat(10)}.${'k'.repeat(10)}`,
      'postgres://user:s3cr3t@db.internal:5432/app',
      'PASSWORD=hunter2',
    ];
    const text = `before\n${secrets.join('\n')}\nafter`;
    const result = redactSecrets(text);
    for (const secret of secrets) expect(result).not.toContain(secret);
    expect(result.startsWith('before')).toBe(true);
    expect(result.endsWith('after')).toBe(true);
    expect(result).toContain('[REDACTED');
  });

  it('PEM 私钥整块被替换', () => {
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----';
    const result = redactSecrets(`key:\n${pem}\ndone`);
    expect(result).not.toContain('MIIEowIBAAKCAQEA');
    expect(result).toContain('[REDACTED PRIVATE KEY]');
  });

  it('Bearer 只替换 token 部分', () => {
    expect(redactSecrets('Authorization: Bearer abc.def-ghi_123')).toBe('Authorization: Bearer [REDACTED]');
  });

  it('不含凭据的文本原样返回', () => {
    const text = '正常的一行文本，没有凭据。\nconst a = 1;';
    expect(redactSecrets(text)).toBe(text);
  });
});
