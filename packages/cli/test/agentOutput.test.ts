import { afterEach, describe, expect, it, vi } from 'vitest';
import { SERVER_VERSION_HEADER } from '../src/api.js';
import {
  escapeAgentField,
  formatAgentBlock,
  formatAgentError,
  formatAgentList,
  formatAgentRecord,
  resolveOutputMode,
  writeAgentBlock,
  writeAgentList,
  writeAgentRecord,
} from '../src/agentOutput.js';
import { toExit } from '../src/errors.js';
import { main } from '../src/index.js';
import { rawJsonText, writeRawJson } from '../src/json.js';
import type { Ctx, Io } from '../src/io.js';
import { CLI_VERSION } from '../src/version.js';

function capture(): { io: Io; out: () => string; err: () => string } {
  let stdout = '';
  let stderr = '';
  return {
    io: {
      write: text => { stdout += text; },
      writeErr: text => { stderr += text; },
      readStdin: async () => '',
    },
    out: () => stdout,
    err: () => stderr,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('agent-v1 编码', () => {
  it('转义分隔符、反斜杠、TAB、CR、LF，并用 - 表示空值', () => {
    expect(escapeAgentField('a\\b|c\td\re\nf')).toBe('a\\\\b\\|c\\td\\re\\nf');
    expect(escapeAgentField('')).toBe('-');
    expect(escapeAgentField(null)).toBe('-');
    expect(formatAgentRecord(['id', '', 0, false])).toBe('id | - | 0 | false\n');
  });

  it('输出列表数量、空列表和可选分页尾行', () => {
    expect(formatAgentList('TASKS', [['full-uuid', '标题'], ['id-2', '次项']], 20))
      .toBe('TASKS 2\nfull-uuid | 标题\nid-2 | 次项\nNEXT 20\n');
    expect(formatAgentList('TASKS', [])).toBe('TASKS 0\n');
    expect(formatAgentList('TASKS', [['id']], null)).toBe('TASKS 1\nid\n');
  });

  it('长度块按 Unicode 码点计数并保留多行正文', () => {
    expect(formatAgentBlock('DESC', 'A🙂中\nB')).toBe('DESC 5\nA🙂中\nB\n');
  });

  it('ERROR 保持单行并转义换行、保留普通文本', () => {
    expect(formatAgentError('BAD_INPUT', '第一行|\n第二行')).toBe('ERROR BAD_INPUT 第一行|\\n第二行');
  });

  it('公开写入函数只通过 Io 写 stdout', () => {
    const output = capture();
    const ctx = { io: output.io } as Pick<Ctx, 'io'>;
    writeAgentList(ctx, 'PAGES', [['id', '页']], 10);
    writeAgentRecord(ctx, ['OK', 'revise', 'id']);
    writeAgentBlock(ctx, 'BODY', '正文');
    expect(output.out()).toBe('PAGES 1\nid | 页\nNEXT 10\nOK | revise | id\nBODY 2\n正文\n');
    expect(output.err()).toBe('');
  });
});

describe('输出模式与错误', () => {
  it('默认 agent-v1，legacy 环境回滚，显式 raw-json 优先', () => {
    expect(resolveOutputMode(false, undefined)).toBe('agent-v1');
    expect(resolveOutputMode(false, 'legacy')).toBe('legacy');
    expect(resolveOutputMode(true, 'legacy')).toBe('raw-json');
  });

  it('默认错误写 ERROR 到 stderr，退出码保持 1', () => {
    const output = capture();
    expect(toExit(new Error('坏输入|\n继续'), output.io, 'agent-v1')).toBe(1);
    expect(output.out()).toBe('');
    expect(output.err()).toBe('ERROR INVALID_ARGUMENT 坏输入|\\n继续\n');
  });

  it('legacy 错误带 KBERR: 前缀，raw-json 保持 JSON 错误体且 stderr 为空', () => {
    const legacy = capture();
    expect(toExit(new Error('坏输入'), legacy.io, 'legacy')).toBe(1);
    expect(legacy.err()).toBe('KBERR: 坏输入\n');

    const raw = capture();
    expect(toExit(new Error('坏输入'), raw.io, 'raw-json')).toBe(1);
    expect(raw.out()).toBe('{"error":{"code":"INVALID_ARGUMENT","message":"坏输入"}}\n');
    expect(raw.err()).toBe('');
  });

  it('raw JSON writer 保持旧 pretty JSON 字节形状', () => {
    const value = { items: [{ id: '00000000-0000-4000-8000-000000000001' }], next_offset: null };
    const output = capture();
    const ctx: Ctx = { base: '', outputMode: 'raw-json', json: true, agentId: 'test', allowCrossWorkspace: false, io: output.io };
    writeRawJson(ctx, value);
    expect(output.out()).toBe(rawJsonText(value));
    expect(rawJsonText(value)).toBe(`${JSON.stringify(value, null, 2)}\n`);
  });

  it('--raw-json 与隐藏 --json alias 输出逐字节一致，help 只列 --raw-json', async () => {
    const workspace = { id: '00000000-0000-4000-8000-000000000001', name: '工作区', path: 'D:/ws' };
    vi.stubGlobal('fetch', vi.fn(async () => Response.json([workspace], {
      headers: { [SERVER_VERSION_HEADER]: CLI_VERSION },
    })));
    const raw = capture();
    const alias = capture();
    const baseArgs = ['node', 'kb', '--server', 'http://127.0.0.1:8787'];

    expect(await main([...baseArgs, '--raw-json', 'list-spaces'], raw.io)).toBe(0);
    expect(await main([...baseArgs, '--json', 'list-spaces'], alias.io)).toBe(0);
    expect(raw.out()).toBe(alias.out());
    expect(raw.out()).toBe(`${JSON.stringify({ items: [workspace], next_offset: null }, null, 2)}\n`);
    expect(raw.err()).toBe('');
    expect(alias.err()).toBe('');

    const help = capture();
    expect(await main(['node', 'kb', '--help'], help.io)).toBe(0);
    expect(help.out()).toContain('--raw-json');
    expect(help.out()).not.toContain('--json');
  });

  it('main 默认错误使用 agent-v1，KB_OUTPUT=legacy 恢复文本错误', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      error: { code: 'MOCK_FAILURE', message: '坏|输入\n第二行' },
    }, {
      status: 400,
      headers: { [SERVER_VERSION_HEADER]: CLI_VERSION },
    })));
    const args = ['node', 'kb', '--server', 'http://127.0.0.1:8787', 'list-spaces'];
    const agent = capture();
    expect(await main(args, agent.io)).toBe(1);
    expect(agent.out()).toBe('');
    expect(agent.err()).toBe('ERROR MOCK_FAILURE 坏|输入\\n第二行\n');

    vi.stubEnv('KB_OUTPUT', 'legacy');
    const legacy = capture();
    expect(await main(args, legacy.io)).toBe(1);
    expect(legacy.out()).toBe('');
    expect(legacy.err()).toBe('KBERR: 坏|输入\n第二行\n');
  });
});
