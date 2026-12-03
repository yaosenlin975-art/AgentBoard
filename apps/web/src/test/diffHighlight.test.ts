/**
 * diffHighlight 用例（卡 13fedeed）：整块高亮后按行拆，跨行 token 的 class 不能丢，
 * 行可见文本必须与原文行一致（拆行只允许插入标签，不许改字）。
 */
import { describe, expect, it } from 'vitest';
import { highlightToLines } from '../lib/diffHighlight';

/** 用 DOM 取一段 HTML 的可见文本，比去标签更贴近渲染结果（顺带验证实体转义）。 */
function visibleText(html: string): string {
  const el = document.createElement('div');
  el.innerHTML = html;
  return el.textContent ?? '';
}

describe('highlightToLines', () => {
  it('围栏代码块整块高亮后拆行，每行都保留跨行 token 的 class', () => {
    const source = '```js\nconst a = 1;\nconst b = 2;\n```';
    const lines = highlightToLines(source);
    expect(lines).not.toBeNull();
    const text = lines!;
    expect(text).toHaveLength(4);
    for (const [index, line] of text.entries()) {
      expect(line).toContain('hljs-code');
      expect(visibleText(line)).toBe(source.split('\n')[index]);
    }
  });

  it('同一行的独立 token 各自保留 class，行文本不变', () => {
    const lines = highlightToLines('# 标题\n\n- 一项\n- 二项');
    expect(lines).not.toBeNull();
    const text = lines!;
    expect(text).toHaveLength(4);
    expect(text[0]).toContain('hljs-section');
    expect(text[2]).toContain('hljs-bullet');
    expect(text[3]).toContain('hljs-bullet');
    expect(text.map(visibleText)).toEqual(['# 标题', '', '- 一项', '- 二项']);
  });

  it('HTML 特殊字符按实体输出，可见文本仍是原文', () => {
    const lines = highlightToLines('a < b & "c"');
    expect(lines).not.toBeNull();
    const text = lines!;
    expect(text).toHaveLength(1);
    expect(text[0]).toContain('&lt;');
    expect(visibleText(text[0]!)).toBe('a < b & "c"');
  });

  it('空文本返回一行空串', () => {
    expect(highlightToLines('')).toEqual(['']);
  });

  it('未知语法返回 null，调用方回退纯文本', () => {
    expect(highlightToLines('const a = 1;', 'not-a-language')).toBeNull();
  });
});
