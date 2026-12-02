import fs from 'node:fs';
import { ordinaryPath } from './lifecycle-io.mjs';

export const agentsPath = 'AGENTS.md';

export function rustAgentInstructions(bundle) {
  return bundle.files.get('skills/bifang-rust-best-practices/references/agents-deslop-please.md')?.bytes.toString('utf8');
}

export function appendRustAgentInstructions(content, instructions) {
  if (!instructions) return content;
  const text = content ?? '';
  // Accept complete upstream or localized rules in existing projects.
  if (text.includes('https://github.com/deterministic-machines/deslop-please') &&
      /(?:\b(?:run|use)\s+|(?:运行|执行|使用|用)\s*)(?:\[|\x60)*deslop-please\b|\bdeslop-please[ \t]+--lang[ \t]+rust\b/iu.test(text) &&
      ['module-cycle', 'tangle', 'field-leak', 'shallow-module'].every(rule => text.includes(rule)) &&
      /\bdiagram\b|结构图|模块图|关系图|绘图|画图|用图/iu.test(text)) return content;

  const newline = text.match(/\r?\n/u)?.[0] ?? '\n';
  const separator = !text || text.endsWith(newline.repeat(2)) ? '' :
    text.endsWith(newline) ? newline : newline.repeat(2);
  return text + separator + instructions.trimEnd().replace(/\r?\n/gu, newline) + newline;
}

export function planRustAgentInstructions(root, instructions) {
  if (!instructions) return null;
  const file = ordinaryPath(root, agentsPath);
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (entry && !entry.isFile()) throw new Error('项目入口应为普通文件：' + file);
  const before = entry ? fs.readFileSync(file) : null;
  const original = before?.toString('utf8') ?? null;
  const content = appendRustAgentInstructions(original, instructions);
  if (content === original) return null;
  return { relative: agentsPath, file, before, after: Buffer.from(content), mode: entry?.mode };
}
