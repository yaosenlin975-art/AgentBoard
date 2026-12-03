/**
 * diff 整块高亮再拆行（卡 13fedeed / 蓝图 P2-11）。
 *
 * 逐行高亮会让跨行 token（围栏代码块、多行注释、模板字符串）在每行断成两截：
 * 语法状态在第 1 行结束就丢了。这里先把整块文本交给 highlight.js 高亮一次，
 * 再把结果按 `\n` 拆成逐行 HTML —— 拆行时把跨行 span 关闭并在下一行原样重开，
 * 所以每行单独渲染也不会丢 class。
 *
 * 引擎与评论区一致：同一个 highlight.js（markdownRenderer.tsx 的 rehype-highlight
 * 底层也是它），`.hljs-*` class 契约相同。
 */
import hljs from 'highlight.js/lib/core';
import markdown from 'highlight.js/lib/languages/markdown';

hljs.registerLanguage('markdown', markdown);

const TAG = /<\/?span[^>]*>/g;

/** 把高亮后的 HTML 按行拆开，跨行 span 在行边界关闭 + 下行为首重开。 */
function splitHighlightedLines(html: string): string[] {
  const lines: string[] = [];
  const open: string[] = [];
  let current = '';
  const closeOpen = (): string => '</span>'.repeat(open.length);

  const appendText = (chunk: string): void => {
    const parts = chunk.split('\n');
    for (let i = 0; i < parts.length; i += 1) {
      if (i > 0) {
        lines.push(current + closeOpen());
        current = open.join('');
      }
      current += parts[i];
    }
  };

  let last = 0;
  for (const match of html.matchAll(TAG)) {
    appendText(html.slice(last, match.index));
    const tag = match[0];
    if (tag.startsWith('</')) {
      open.pop();
    } else {
      open.push(tag);
    }
    current += tag;
    last = match.index + tag.length;
  }
  appendText(html.slice(last));
  lines.push(current + closeOpen());
  return lines;
}

/**
 * 整块高亮 `text`，返回与输入行一一对应的逐行 HTML；语法不支持或引擎抛错时返回 null，
 * 调用方回退成纯文本渲染（宁可不高亮，也不显示空白）。
 */
export function highlightToLines(text: string, language = 'markdown'): string[] | null {
  if (hljs.getLanguage(language) === undefined) return null;
  try {
    const html = hljs.highlight(text, { language, ignoreIllegals: true }).value;
    return splitHighlightedLines(html);
  } catch {
    return null;
  }
}
