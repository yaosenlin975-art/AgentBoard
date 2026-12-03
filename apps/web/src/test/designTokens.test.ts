/**
 * 94dcf400 设计 token 收敛验收：
 * ① 对比度契约（WCAG AA）——复用 scripts/design-token-contrast.mjs 的解析与比值，源真值直断；
 * ② 角色字号阶梯快照——字号含 var(--font-scale,1)（可缩放），line-height 固定 px（间距不随缩放变）；
 * ③ 动效 token 存在且被 .ab-transition / 弹层动画消费。
 * jsdom 不加载真实 CSS（vitest css:false），故断言取源文件而非 computed style；真实渲染由 CDP 真机抽查兜底。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { contrast, readThemeColors } from '../../scripts/design-token-contrast.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(HERE, '../index.css'), 'utf8');

describe('设计 token（94dcf400）', () => {
  it('对比度契约：:root 与 .dark 全部配对 ≥ 4.5:1（WCAG AA）', () => {
    const colors = readThemeColors();
    const pairs: Array<[string, string]> = [
      ['ink', 'card'],
      ['ink-2', 'card'],
      ['ink-3', 'card'],
      ['ink-3', 'page'],
      ['ink-3', 'raised'],
      ['accent-ink', 'accent'],
      ['add', 'card'],
      ['del', 'card'],
      ['link', 'card'],
    ];
    for (const block of [':root', '.dark']) {
      for (const [fg, bg] of pairs) {
        const fgColor = colors[`${block}|--ab-${fg}`];
        const bgColor = colors[`${block}|--ab-${bg}`];
        expect(fgColor, `${block} 缺 --ab-${fg}`).toBeDefined();
        expect(bgColor, `${block} 缺 --ab-${bg}`).toBeDefined();
        const ratio = contrast(fgColor!, bgColor!);
        expect(ratio, `${block} --ab-${fg} on --ab-${bg} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('字号阶梯快照：10 个角色，字号含 --font-scale，line-height 固定 px', () => {
    const LADDER: Record<string, [number, number]> = {
      micro11: [11, 15],
      caption12: [12, 16],
      label13: [13, 18],
      body14: [14, 20],
      'body-lg15': [15, 22],
      'title-sm16': [16, 24],
      title18: [18, 28],
      'title-lg20': [20, 28],
      display24: [24, 32],
      display36: [36, 44],
    };
    for (const [role, [px, lh]] of Object.entries(LADDER)) {
      const sizeVar = css.match(new RegExp(`--text-${role}: ([^;]+);`));
      expect(sizeVar, `缺 --text-${role}`).not.toBeNull();
      expect(sizeVar![1], `--text-${role} 必须可被 --font-scale 缩放`).toBe(`calc(${px}px * var(--font-scale, 1))`);
      const lhVar = css.match(new RegExp(`--text-${role}--line-height: ([^;]+);`));
      expect(lhVar, `缺 --text-${role}--line-height`).not.toBeNull();
      expect(lhVar![1], `${role} 行高必须固定（间距不随缩放变）`).toBe(`${lh}px`);
      expect(lhVar![1]).not.toContain('var(--font-scale');
    }
    expect(css).toMatch(/--font-scale: 1;/);
  });

  it('关键面已迁到阶梯角色，不再用原子字号', () => {
    const migrated = [
      'components/shell/SideBar.tsx',
      'components/board/Board.tsx',
      'components/board/Column.tsx',
      'components/knowledge/KnowledgePageDetail.tsx',
      'components/detail/DetailPanel.tsx',
    ];
    for (const rel of migrated) {
      const src = readFileSync(resolve(HERE, '..', rel), 'utf8');
      // 全词原子字号（text-sm/text-xs/text-[13px]…）应为 0；阶梯角色应出现
      expect(src.match(/(?<![\w-])text-(xs|sm|base|lg|xl|2xl|\[1[13]px\])(?![\w-])/), `${rel} 残留原子字号`).toBeNull();
    }
  });

  it('动效 token：三档时长存在且被 .ab-transition / 弹层动画消费', () => {
    expect(css).toMatch(/--ab-dur-fast: 120ms;/);
    expect(css).toMatch(/--ab-dur-base: 150ms;/);
    expect(css).toMatch(/--ab-dur-pop: 160ms;/);
    expect(css).toMatch(/\.ab-transition \{[^}]*transition-duration: var\(--ab-dur-base\);/s);
    expect(css).toMatch(/animation: ab-pop-in var\(--ab-dur-pop\)/);
  });
});
