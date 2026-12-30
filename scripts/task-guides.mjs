import fs from 'node:fs';
import path from 'node:path';
import { assertFields, checkReferences, readJson } from './catalog.mjs';
import { normalizeQuery as normalize, spaceWords, taskTopics } from './knowledge-query.mjs';
import { ordinaryPath, projectStatePath } from './lifecycle-io.mjs';

const index = 'references/task-guides.json';
const guidePath = /^(?:SKILL\.md|references\/[a-z0-9]+(?:-[a-z0-9]+)*\.md)$/u;

function matchesTrigger(query, term) {
  if (!query.includes(term)) return false;
  const start = /^[a-z0-9]/u.test(term) ? '(?<![a-z0-9])' : '';
  // 命令中的连字符属于子命令名，例如 tool update 不能命中 tool update-manifest。
  const end = /^[a-z][\w-]* [a-z][\w-]*$/u.test(term) ? '(?![a-z0-9]|-[a-z0-9])'
    : /[a-z0-9]$/u.test(term) ? '(?![a-z0-9])' : '';
  if (!start && !end) return query.includes(term);
  const escaped = term.replace(/[.*+?^\${}()|[\]\\]/gu, '\\$&');
  return new RegExp(start + escaped + end, 'u').test(query);
}

function readIndex(directory, capability) {
  const indexFile = ordinaryPath(directory, index);
  if (!fs.existsSync(indexFile)) return [];
  const entries = readJson(indexFile);
  if (!Array.isArray(entries) || !entries.length) throw new Error(indexFile + ' 应为非空知识索引');
  const seen = new Set();
  const omitted = file => capability.omitFromDownstream.some(name => file === name || file.startsWith(name + '/'));
  for (const entry of entries) {
    assertFields(entry, ['file', 'triggers', 'topics'], indexFile);
    if (typeof entry.file !== 'string' || !guidePath.test(entry.file) || seen.has(entry.file)) {
      throw new Error(indexFile + ' 的知识路径须为不重复的 Skill 正文或 references 中的 Markdown 文件');
    }
    seen.add(entry.file);
    if (omitted(index) || omitted(entry.file) || !fs.lstatSync(ordinaryPath(directory, entry.file), { throwIfNoEntry: false })?.isFile()) {
      throw new Error(indexFile + ' 的知识文件应存在且可随 Skill 安装：' + entry.file);
    }
    const { triggers, topics = [] } = entry;
    if (!Array.isArray(triggers) || !triggers.length || !Array.isArray(topics) ||
        [...triggers, ...topics].some(value => typeof value !== 'string' || !value.trim() || /[\r\n]/u.test(value)) ||
        new Set([...triggers, ...topics].map(normalize)).size !== triggers.length + topics.length) {
      throw new Error(indexFile + ' 的触发词须为非空且不重复的单行文字：' + entry.file);
    }
  }
  return entries;
}

export function validateTaskGuides(catalog, cache) {
  for (const capability of catalog.capabilities.values()) {
    const directory = path.dirname(capability.skill);
    for (const entry of readIndex(directory, capability)) {
      if (entry.file === 'SKILL.md') continue; // validateCatalog already checks the entry point.
      // Validate before installation turns unmapped relative links into plain text.
      const skill = path.join(directory, entry.file);
      const bytes = cache ? cache.read(skill) : fs.readFileSync(skill);
      checkReferences(catalog, { ...capability, skill }, bytes.toString('utf8'));
    }
  }
}

function prepareTerms(entry) {
  return { ...entry, phrases: entry.triggers.map(term => spaceWords(normalize(term))), subjects: entry.topics?.map(normalize) ?? [] };
}

export function matchedTerms(entry, query, topics = taskTopics(query)) {
  const { phrases, subjects } = entry.phrases ? entry : prepareTerms(entry);
  const spaced = spaceWords(query);
  const matched = entry.triggers.filter((trigger, i) => matchesTrigger(spaced, phrases[i]));
  for (const [i, topic] of (entry.topics ?? []).entries()) if (topics.has(subjects[i])) matched.push(topic);
  return matched;
}

/** 任务检索只读取同一项目已选择能力包的知识。读取参考不会激活能力。 */
export function loadTaskGuides(catalog, plan, task, project, installed) {
  return prepareTaskGuides(catalog, plan, project, installed)(task);
}

export function prepareTaskGuides(catalog, plan, project, installed, batch) {
  const packs = new Set(plan.steps.map(step => step.pack));
  const active = new Set(plan.steps.map(step => step.id));
  const files = new Set(installed?.files.map(record => record.path));
  const indexes = [];
  for (const capability of catalog.capabilities.values()) {
    if (!packs.has(capability.pack)) continue;
    // 普通检索允许查阅同包可选知识。聚焦时仅保留本次依赖和角色，图形页面始终要求实际启用基座。
    if (!active.has(capability.id) && (plan.focus?.length || capability.id === 'ui.foundation' ||
        capability.conflicts.some(id => active.has(id)))) continue;
    const source = path.dirname(capability.skill);
    const relative = 'skills/' + path.basename(source);
    const directory = files.has(relative + '/' + index)
      ? projectStatePath(project, 'bifang/' + relative) : source;
    const key = batch && JSON.stringify([directory, capability.omitFromDownstream]);
    const entries = batch?.indexes.get(key) ?? readIndex(directory, capability).map(prepareTerms);
    batch?.indexes.set(key, entries);
    indexes.push({ capability: capability.id, directory, entries });
  }
  return task => {
    const query = normalize(task);
    const topics = taskTopics(query);
    const guides = [];
    for (const { capability, directory, entries } of indexes) {
      for (const entry of entries) {
        const matched = matchedTerms(entry, query, topics);
        if (!matched.length) continue;
        const file = ordinaryPath(directory, entry.file);
        const content = batch?.contents.get(file) ?? fs.readFileSync(file, 'utf8');
        batch?.contents.set(file, content);
        guides.push({ capability, file, matched, content });
      }
    }
    return guides;
  };
}
