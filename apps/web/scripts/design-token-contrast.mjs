/**
 * 94dcf400 设计 token 对比度检查：解析 index.css 的 oklch 颜色，转 sRGB 后按 WCAG 相对亮度算对比度。
 * 用法：node scripts/design-token-contrast.mjs（CI/本地直跑，失败 exit 1）；导出的函数供 designTokens.test.ts 复用。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const CSS_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/index.css');

/** oklch(L C H / a?) → [r,g,b] 线性 0-1（OKLab→LMS→线性 sRGB，标准公式） */
export function oklchToLinearSrgb(L, C, H) {
  const h = (H * Math.PI) / 180;
  const l_ = L + 0.3963377774 * C * Math.cos(h) + 0.2158037573 * C * Math.sin(h);
  const m_ = L - 0.1055613458 * C * Math.cos(h) - 0.0638541728 * C * Math.sin(h);
  const s_ = L - 0.0894841775 * C * Math.cos(h) - 1.291485548 * C * Math.sin(h);
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function gamma(x) {
  const v = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
  return Math.min(1, Math.max(0, v));
}

/** WCAG 相对亮度（oklch 输入）。oklch→线性 sRGB 后直接加权（线性值不再做 gamma 编码） */
export function luminance(L, C, H) {
  const [r, g, b] = oklchToLinearSrgb(L, C, H).map((x) => Math.min(1, Math.max(0, x)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 对比度，两参均为 oklch 三元组 */
export function contrast(fg, bg) {
  const l1 = luminance(...fg);
  const l2 = luminance(...bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

const OKLCH_RE = /oklch\(\s*([\d.]+%?)\s+([\d.]+)\s+(-?[\d.]+)(?:deg)?\s*(?:\/\s*([\d.]+%?)\s*)?\)/;
const NUM = (s) => parseFloat(s.replace('%', '')) / (s.includes('%') && parseFloat(s) > 1 ? 100 : 1);

/** 从 index.css 抽取指定块（:root 或 .dark）的 --ab-* oklch 颜色表 */
export function readThemeColors(css = readFileSync(CSS_PATH, 'utf8')) {
  const out = {};
  for (const block of [':root', '.dark']) {
    const start = css.indexOf(`${block} {`);
    if (start === -1) throw new Error(`index.css 缺少 ${block} 块`);
    // 到下一个顶层 `}`（本文件变量块内没有嵌套花括号）
    const end = css.indexOf('\n}', start);
    const body = css.slice(start, end);
    for (const m of body.matchAll(/--ab-([\w-]+):\s*(oklch\([^)]+\))/g)) {
      const v = OKLCH_RE.exec(m[2]);
      if (!v) throw new Error(`--ab-${m[1]} 不是可解析的 oklch: ${m[2]}`);
      out[`${block}|--ab-${m[1]}`] = [NUM(v[1]), NUM(v[2]), NUM(v[3])];
    }
  }
  return out;
}

/** 验收①：钉死的对比度契约（亮暗两套都要过） */
const PAIRS = [
  ['--ab-ink', '--ab-card', 4.5],
  ['--ab-ink-2', '--ab-card', 4.5],
  ['--ab-ink-3', '--ab-card', 4.5],
  ['--ab-ink-3', '--ab-page', 4.5],
  ['--ab-ink-3', '--ab-raised', 4.5],
  ['--ab-accent-ink', '--ab-accent', 4.5],
  ['--ab-add', '--ab-card', 4.5],
  ['--ab-del', '--ab-card', 4.5],
  ['--ab-link', '--ab-card', 4.5],
];

export function checkContrast(colors = readThemeColors()) {
  const failures = [];
  const report = [];
  for (const block of [':root', '.dark']) {
    for (const [fg, bg, min] of PAIRS) {
      const key = `${block}|${fg}`;
      const bgKey = `${block}|${bg}`;
      if (!colors[key] || !colors[bgKey]) throw new Error(`缺 token: ${key}/${bgKey}`);
      const ratio = contrast(colors[key], colors[bgKey]);
      report.push(`${block} ${fg} on ${bg} = ${ratio.toFixed(2)}:1 (≥${min})`);
      if (ratio < min) failures.push(`${block} ${fg} on ${bg} = ${ratio.toFixed(2)}:1 < ${min}`);
    }
  }
  return { failures, report };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const { failures, report } = checkContrast();
  for (const line of report) console.log(line);
  if (failures.length) {
    console.error(`\nFAIL: ${failures.length} 对未达标`);
    process.exit(1);
  }
  console.log('\nOK: 全部对比度达标');
}
