import path from 'node:path';
import { appendBlock, byCodeUnit } from './lifecycle-io.mjs';

const manifest = /^skills\/[^/]+\/references\/agent-rules\.json$/u;

/** 汇总已选 Skill 在 references/agent-rules.json 登记的下游 AGENTS.md 规则，多个成员的相同规则只保留一份。 */
export function agentRules(...bundles) {
  const rules = new Map();
  for (const { files } of bundles) {
    for (const name of [...files.keys()].filter(file => manifest.test(file)).sort(byCodeUnit)) {
      const entries = JSON.parse(files.get(name).bytes.toString('utf8'));
      if (!Array.isArray(entries)) throw new Error(name + ' 应为规则数组');
      for (const { file, satisfiedBy = [] } of entries) {
        const text = files.get(path.posix.join(path.posix.dirname(name), file))?.bytes.toString('utf8');
        if (!text || !Array.isArray(satisfiedBy)) throw new Error(name + ' 的规则文件或 satisfiedBy 无效：' + file);
        if (!rules.has(text)) rules.set(text, { text, satisfiedBy: satisfiedBy.map(source => new RegExp(source, 'iu')) });
      }
    }
  }
  return rules.size ? [...rules.values()] : undefined;
}

/** 追加缺少的规则。既有内容满足 satisfiedBy 的全部条件时，视为项目已有等价规则。 */
export function appendAgentRules(content, rules, newline) {
  const text = (content ?? '').replace(/\r\n/gu, '\n');
  for (const { text: block, satisfiedBy } of rules ?? []) {
    if (satisfiedBy.length && satisfiedBy.every(pattern => pattern.test(text))) continue;
    if (text.includes(block.trimEnd().replace(/\r\n/gu, '\n'))) continue;
    content = appendBlock(content ?? '', block, newline);
  }
  return content;
}
