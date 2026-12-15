/**
 * Composer 测试（卡 f57aac5a ①④⑤⑥）：
 * - ④ textarea 行数自适应：初始 1 行（min-h-9 与发送按钮同高）、随换行增长、上限 6 行内部滚动；
 * - ① 附件：多选 chip 去重、长名截断、可移除；发送时文件名追加进消息文本；无附件时 POST content 逐字不变；
 * - ⑤ `@` 浮层：任务卡 + 知识卡（知识搜索带 q 参数）、关键词过滤、点击/Enter 插入 `@标题 `、Esc 关闭；
 * - ⑥ `/` 浮层：技能列表、↑↓ 高亮、Enter 插入 `/技能名 `；
 * 浮层数据只在浮层打开时拉取（关闭不发请求），发送回落行为（无候选 Enter=发送）一并锚定。
 */
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { server } from './server';
import { HttpResponse, http } from 'msw';
import {
  Composer,
  composeMessageContent,
  detectTrigger,
  truncateFileName,
} from '../components/chat/Composer';

const WS = 'ws-1';
const SESSION = 'cs-1';

type SendBody = { workspace_id?: string; content?: string };

function renderComposer(): HTMLTextAreaElement {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <Composer workspaceId={WS} sessionId={SESSION} />
    </QueryClientProvider>,
  );
  return screen.getByTestId('chat-input') as HTMLTextAreaElement;
}

function mockSends(): SendBody[] {
  const posts: SendBody[] = [];
  server.use(
    http.post(`/api/chat/sessions/${SESSION}/messages`, async ({ request }) => {
      posts.push((await request.json()) as SendBody);
      return HttpResponse.json({ run_id: 'r-x' });
    }),
  );
  return posts;
}

/** 附件选择：jsdom 无法真实弹文件框，直接给 input 挂 files 后触发 change（configurable 便于二次覆写） */
function pickFiles(input: Element, files: File[]): void {
  Object.defineProperty(input, 'files', { value: files, configurable: true, writable: true });
  fireEvent.change(input);
}

describe('composer 纯函数契约（卡 f57aac5a）', () => {
  it('truncateFileName 头…尾截断保留扩展名；composeMessageContent 无附件逐字、有附件追加清单', () => {
    expect(truncateFileName('a.txt')).toBe('a.txt');
    expect(truncateFileName('very-long-attachment-name.txt')).toBe('very-long…name.txt');
    expect(composeMessageContent('  帮我跑一下  ', [])).toBe('帮我跑一下');
    expect(composeMessageContent('帮我处理', ['a.txt', 'very-long-attachment-name.txt'])).toBe(
      '帮我处理\n\n附件：\n- a.txt\n- very-long…name.txt',
    );
    expect(composeMessageContent('  ', ['a.txt'])).toBe('附件：\n- a.txt');
  });

  it('detectTrigger：行首/空白后的 @ 与 / 才触发，空白截断过滤词', () => {
    expect(detectTrigger('看 @', 3)).toEqual({ kind: 'mention', query: '', tokenStart: 2 });
    expect(detectTrigger('/deploy', 7)).toEqual({ kind: 'skill', query: 'deploy', tokenStart: 0 });
    expect(detectTrigger('查一下 @修复', 7)).toEqual({ kind: 'mention', query: '修复', tokenStart: 4 });
    expect(detectTrigger('a@b', 3)).toBeNull(); // 非词首不触发
    expect(detectTrigger('看 @修 ', 6)).toBeNull(); // token 后有空格 = 已结束
    expect(detectTrigger('看 @', 1)).toBeNull(); // 光标在触发符之前
  });
});

describe('composer textarea 自动高度（卡 f57aac5a ④）', () => {
  it('初始 1 行与发送按钮同高；随换行增长；上限 6 行内部滚动', () => {
    const input = renderComposer();
    expect(input).toHaveAttribute('rows', '1');
    expect(input.className).toContain('min-h-9'); // 与发送按钮 h-9 同高
    expect(input.className).toContain('overflow-y-auto');
    expect(screen.getByTestId('chat-send').className).toContain('h-9');

    fireEvent.change(input, { target: { value: '第一行\n第二行\n第三行' } });
    expect(input).toHaveAttribute('rows', '3');

    fireEvent.change(input, { target: { value: Array.from({ length: 9 }, (_, i) => `第${i}行`).join('\n') } });
    expect(input).toHaveAttribute('rows', '6'); // 封顶
  });
});

describe('composer 附件（卡 f57aac5a ①）', () => {
  it('chip 去重、长名截断、可移除；发送时文件名追加进消息文本且发送后清空', async () => {
    renderComposer();
    const posts = mockSends();
    const attachInput = screen.getByTestId('chat-attach-input');

    pickFiles(attachInput, [new File(['x'], 'a.txt'), new File(['y'], 'very-long-attachment-name.txt')]);
    const chips = screen.getAllByTestId('chat-attachment-chip');
    expect(chips).toHaveLength(2);
    expect(chips[0]).toHaveTextContent('a.txt');
    expect(chips[1]).toHaveTextContent('very-long…name.txt');

    // 同名同体积的重复文件不入列
    pickFiles(attachInput, [new File(['x'], 'a.txt')]);
    expect(screen.getAllByTestId('chat-attachment-chip')).toHaveLength(2);

    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '帮我处理' } });
    fireEvent.click(screen.getByTestId('chat-send'));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ workspace_id: WS, content: '帮我处理\n\n附件：\n- a.txt\n- very-long…name.txt' });

    // 发送后输入与附件都清空
    await waitFor(() => expect(screen.queryByTestId('chat-attachment-chip')).toBeNull());
    expect(input.value).toBe('');

    // chip 可单独移除
    pickFiles(attachInput, [new File(['z'], 'b.txt')]);
    expect(screen.getByTestId('chat-attachment-chip')).toHaveTextContent('b.txt');
    fireEvent.click(screen.getByTestId('chat-attachment-remove'));
    expect(screen.queryByTestId('chat-attachment-chip')).toBeNull();
  });

  it('无附件时 Enter 发送 POST content 与 workspace_id 逐字不变（既有契约回归锚点）', async () => {
    const input = renderComposer();
    const posts = mockSends();
    await userEvent.type(input, '帮我跑一下');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ workspace_id: WS, content: '帮我跑一下' });
    await waitFor(() => expect(input.value).toBe(''));
  });

  it('仅附件无文本也可发送：content 为附件清单', async () => {
    renderComposer();
    const posts = mockSends();
    pickFiles(screen.getByTestId('chat-attach-input'), [new File(['x'], 'a.txt')]);
    fireEvent.click(screen.getByTestId('chat-send'));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.content).toBe('附件：\n- a.txt');
  });
});

describe('composer @ 浮层（卡 f57aac5a ⑤）', () => {
  it('任务卡关键词过滤 + 知识卡搜索带 q 参数；点击插入 @标题 ', async () => {
    renderComposer();
    const kbQueries: Array<string | null> = [];
    server.use(
      http.get('/api/issues', () =>
        HttpResponse.json([
          { id: 't-1', title: '修复登录 bug' },
          { id: 't-2', title: '优化打包流程' },
        ]),
      ),
      http.get('/api/knowledge/search', ({ request }) => {
        kbQueries.push(new URL(request.url).searchParams.get('q'));
        return HttpResponse.json([{ page_id: 'p-1', title: '部署知识' }]);
      }),
    );
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;

    await userEvent.type(input, '看 @');
    await screen.findByTestId('chat-mention-menu');
    expect(screen.getAllByTestId('chat-mention-item')).toHaveLength(2); // 无关键词 → 全量

    await userEvent.type(input, '修');
    await waitFor(() => expect(screen.getAllByTestId('chat-mention-item')).toHaveLength(1));
    expect(screen.getAllByTestId('chat-mention-item')[0]).toHaveTextContent('修复登录 bug');

    // 退格回 '@' 后改搜知识：任务无匹配、知识卡命中，且搜索请求带 q=部署
    await userEvent.type(input, '{backspace}');
    await userEvent.type(input, '部署');
    await waitFor(() => expect(kbQueries).toContain('部署'));
    await screen.findByText('部署知识');

    fireEvent.click(screen.getByText('部署知识'));
    expect(input.value).toBe('看 @部署知识 ');
    expect(screen.queryByTestId('chat-mention-menu')).toBeNull(); // 尾随空格不再触发
  });

  it('Enter 选中高亮项插入；Esc 关闭后 Enter 回落发送原文', async () => {
    renderComposer();
    const posts = mockSends();
    server.use(
      http.get('/api/issues', () => HttpResponse.json([{ id: 't-1', title: '修复登录 bug' }])),
      http.get('/api/knowledge/search', () => HttpResponse.json([])),
    );
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;

    await userEvent.type(input, '查 @修复');
    await screen.findByTestId('chat-mention-menu');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input.value).toBe('查 @修复登录 bug ');
    expect(screen.queryByTestId('chat-mention-menu')).toBeNull();

    // 浮层开着时 Esc 只关浮层；随后 Enter 不再被浮层接管，回落为发送
    await userEvent.type(input, '@修');
    await screen.findByTestId('chat-mention-menu');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByTestId('chat-mention-menu')).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.content).toBe('查 @修复登录 bug @修');
  });

  it('浮层无候选时不渲染，Enter 直接发送原文', async () => {
    const input = renderComposer();
    const posts = mockSends();
    server.use(
      http.get('/api/issues', () => HttpResponse.json([{ id: 't-1', title: '修复登录 bug' }])),
      http.get('/api/knowledge/search', () => HttpResponse.json([])),
    );
    await userEvent.type(input, '看 @xyz');
    expect(screen.queryByTestId('chat-mention-menu')).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.content).toBe('看 @xyz');
  });
});

describe('composer / 浮层（卡 f57aac5a ⑥）', () => {
  it('技能列表、↑↓ 移动高亮、Enter 插入 /技能名 ', async () => {
    renderComposer();
    server.use(
      http.get('/api/skills', () =>
        HttpResponse.json([
          { name: 'deploy-web', description: '部署前端' },
          { name: 'run-tests', description: '跑测试' },
        ]),
      ),
    );
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;

    await userEvent.type(input, '执行 /');
    const menu = await screen.findByTestId('chat-skill-menu');
    const items = within(menu).getAllByTestId('chat-skill-item');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(within(menu).getAllByTestId('chat-skill-item')[1]).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input.value).toBe('执行 /run-tests ');
    expect(screen.queryByTestId('chat-skill-menu')).toBeNull();
  });

  it('按技能名过滤后 Enter 插入', async () => {
    renderComposer();
    server.use(
      http.get('/api/skills', () =>
        HttpResponse.json([
          { name: 'deploy-web', description: '部署前端' },
          { name: 'run-tests', description: '跑测试' },
        ]),
      ),
    );
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    await userEvent.type(input, '/dep');
    const menu = await screen.findByTestId('chat-skill-menu');
    const items = within(menu).getAllByTestId('chat-skill-item');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent('deploy-web');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input.value).toBe('/deploy-web ');
  });
});

describe('卡 78654cab：粘贴图片完整投递', () => {
  it('粘贴图片 → 上传 → 光标处插入 markdown tag；发送带 attachment_ids 与原文 content', async () => {
    const posts = mockSends();
    server.use(
      http.post('/api/workspaces/ws-1/attachments', async () => HttpResponse.json({
        id: 'att-img-1', workspace_id: WS, file_name: '截图.png', mime_type: 'image/png', kind: 'image',
        size_bytes: 10, status: 'staged', expires_at: Date.now() + 86_400_000,
        download_url: '/api/workspaces/ws-1/attachments/att-img-1',
      })),
    );
    const input = renderComposer();
    await userEvent.type(input, '先看这张图');
    const imageFile = new File([new Uint8Array([0x89, 0x50])], '截图.png', { type: 'image/png' });
    fireEvent.paste(input, { clipboardData: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => imageFile }] } });
    await waitFor(() => expect(input.value).toBe('先看这张图![截图.png](/api/workspaces/ws-1/attachments/att-img-1)'));

    fireEvent.click(screen.getByTestId('chat-send'));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ workspace_id: WS, attachment_ids: ['att-img-1'] });
    expect((posts[0]!.content ?? '').startsWith('先看这张图![截图.png](/api/workspaces/ws-1/attachments/att-img-1')).toBe(true);
  });

  it('上传失败显示错误提示且文本不变；纯文本粘贴不触发上传', async () => {
    server.use(
      http.post('/api/workspaces/ws-1/attachments', () => HttpResponse.json(
        { error: { code: 'ATTACHMENT_INVALID_IMAGE', message: '图片格式与文件签名不匹配' } }, { status: 400 },
      )),
    );
    const input = renderComposer();
    const imageFile = new File([new Uint8Array([1])], 'x.png', { type: 'image/png' });
    fireEvent.paste(input, { clipboardData: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => imageFile }] } });
    expect(await screen.findByTestId('chat-upload-error')).toHaveTextContent('图片格式与文件签名不匹配');
    expect(input.value).toBe('');
    fireEvent.paste(input, { clipboardData: { items: [{ kind: 'string', type: 'text/plain' }] } });
    expect(screen.getByTestId('chat-upload-error')).toHaveTextContent('图片格式与文件签名不匹配');
  });
});
