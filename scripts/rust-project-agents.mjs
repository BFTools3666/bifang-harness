import { appendBlock } from './lifecycle-io.mjs';

export function rustAgentInstructions(bundle) {
  const blocks = ['agents-deslop-please.md', 'agents-rust-commit.md', 'agents-database-tls.md']
    .map(name => bundle.files.get('skills/bifang-rust-best-practices/references/' + name)?.bytes.toString('utf8'))
    .filter(Boolean);
  return blocks.length ? blocks : undefined;
}

export function appendRustAgentInstructions(content, instructions, newline) {
  if (!instructions) return content;
  const text = (content ?? '').replace(/\r\n/gu, '\n');
  // Accept complete upstream or localized rules in existing projects.
  const deslop = 'https://github.com/deterministic-machines/deslop-please';
  const hasStructureRules = text.includes(deslop) &&
      /(?:\b(?:run|use)\s+|(?:运行|执行|使用|用)\s*)(?:\[|\x60)*deslop-please\b|\bdeslop-please[ \t]+--lang[ \t]+rust\b/iu.test(text) &&
      ['module-cycle', 'tangle', 'field-leak', 'shallow-module'].every(rule => text.includes(rule)) &&
      /\bdiagram\b|结构图|模块图|关系图|绘图|画图|用图/iu.test(text);

  for (const block of instructions) {
    if (hasStructureRules && block.includes(deslop)) continue;
    if (text.includes(block.trimEnd().replace(/\r\n/gu, '\n'))) continue;
    content = appendBlock(content ?? '', block, newline);
  }
  return content;
}
