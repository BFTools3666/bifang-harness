import { appendBlock } from './lifecycle-io.mjs';

export function rustAgentInstructions(bundle) {
  return bundle.files.get('skills/bifang-rust-best-practices/references/agents-deslop-please.md')?.bytes.toString('utf8');
}

export function appendRustAgentInstructions(content, instructions, newline) {
  if (!instructions) return content;
  const text = content ?? '';
  // Accept complete upstream or localized rules in existing projects.
  if (text.includes('https://github.com/deterministic-machines/deslop-please') &&
      /(?:\b(?:run|use)\s+|(?:运行|执行|使用|用)\s*)(?:\[|\x60)*deslop-please\b|\bdeslop-please[ \t]+--lang[ \t]+rust\b/iu.test(text) &&
      ['module-cycle', 'tangle', 'field-leak', 'shallow-module'].every(rule => text.includes(rule)) &&
      /\bdiagram\b|结构图|模块图|关系图|绘图|画图|用图/iu.test(text)) return content;

  return appendBlock(text, instructions, newline);
}
