import { sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { skillMetadata } from '../../scripts/catalog.mjs';
import { discoveryTerms, normalizeQuery } from '../../scripts/knowledge-query.mjs';
import { matchedTerms } from '../../scripts/task-guides.mjs';

const ui = [
  'NSHM 空模块', 'NSHM空模块接入', 'NSHM空模块接入时未使用依赖的警告', 'cargo::unused_dependencies',
  'cargo::unused_workspace_dependencies', 'unused dependency', 'unused workspace dependency',
  'nsh:update', 'nsh:remove', 'nsh update', 'nsh remove', 'NSHM更新', 'NSHM 移除', 'NSHM 依赖同步',
  'NSHM 依赖清理', 'NSHM 更新与移除', 'NSHM更新、移除时的Cargo工作区依赖同步', 'nsh:add', 'nsh add',
  'NSHM 接入', 'NSHM Cargo 工作区依赖登记', 'TSX', 'NSHM', 'TSX NSHM', 'TSX开发', 'NSHM开发',
  'TSX 开发', 'NSHM 开发', '原生模块', '请求编排', '事件订阅',
];
const framework = ['NSH 从零验证', 'NSH 从零回归', 'NSH 本地回归', 'NSH 提交前检查', 'NSH 回归耗时', 'NSH 文档提交', 'NSH CLI 回归测试', 'NSH CLI 补丁包未选用', 'NSH 补丁警告', 'patch was not used in the crate graph', 'NSH crates.io',
  'NSH 升级', 'NSH升级', 'NSH 框架升级', '升级 NSH'];
const updates = ['升级', '应用升级', '升级逻辑', '强更'];
const combined = ['TSX、NSHM 和升级逻辑', '验证升级、NSHM以及TSX的开发标准', 'TSX NSHM 升级逻辑',
  '从零创建一个NSH测试项目，验证升级、NSHM以及TSX的开发标准能否被正确检索、加载和执行'];
const ref = 'skills/desktop-add-nsh-adapter/references/';
const dev = ref + 'tsx-and-nshm.md';
const update = 'skills/bifang-nsh-app-update/SKILL.md';
const ota = 'skills/bifang-nsh-app-update/references/ota-packaging-and-keys.md';
const qa = 'skills/bifang-qa/references/app-update-check.md';
const runtime = ref + 'runtime-and-capabilities.md';
const matrix = [
  ...ui.map(q => ['developer', q, [dev]]),
  ...updates.map(q => ['developer', q, [update, qa]]),
  ...framework.map(q => ['developer', q, [runtime]]),
  ...combined.map(q => ['developer', q, [dev, update, qa]]),
  ['developer', '宿主能力', [update]],
  ['developer', '应用更新', [update, ota, qa]],
  ['developer', '热更新', [update]],
  ['developer', 'OTA', [update, ota, qa]],
  ['developer', 'TSX NSHM 升级逻辑 OTA', [dev, update, ota, qa]],
  ['developer', '验证升级', [update, qa]],
  ['developer', '升级NSHM', [dev]],
  ['developer', '共享订阅与请求乱序', [ref + 'async-consistency.md', 'skills/bifang-rust-best-practices/references/async-cancellation.md']],
  ['project-manager', '首发整包', [update, qa]],
  ['project-manager', 'TSX 与 NSHM', [dev]],
  ['tester', '强更', [update, qa]],
  ['tester', '升级逻辑', [update, qa]],
  ['tester', 'NSHM TSX OTA', [dev, update, ota, qa]],
  ['operations', 'OTA 打包', [update, ota, qa]],
  ...['开发新功能', '无关问题', '升级依赖', '升级 Harness'].map(q => ['developer', q, []]),
];

const appTopics = [...updates, '应用更新', 'OTA', '宿主能力'];
const variants = ['ｎｓｈｍ开发', 'TSX / NSHM'];
const queries = [...ui, ...framework, ...appTopics, ...combined, ...variants];
const exclusions = ['TSX9开发', 'NSHM Axum', 'TSX、NSHM，未知词'];
const all = { scope: 'all', queries, matrix, exclusions, phase: true, pack: true, probes: [], keywords: [] };
export { appTopics, combined, runtime, update };

const sections = new Map([
  ['harness/GUIDE.md', '### NSH 从零验证'],
  ['harness/AGENTS.md', '## NSH 源码回归'],
  ['nsh/README.md', '## 升级回归'],
  ['rust/README.md', '## NSH 从零回归'],
]);

// A general document can cover many capabilities. Only narrow a change confined to a known section.
function inSection({ id, file, before, after }) {
  const heading = sections.get(id + '/' + file);
  if (!heading) return false;
  function outside(text) {
    const lines = text.split('\n');
    const start = lines.indexOf(heading);
    if (start < 0 || start !== lines.lastIndexOf(heading)) return;
    const end = lines.findIndex((line, i) => i > start && /^#+ /u.test(line));
    return [lines.slice(0, start), end < 0 ? [] : lines.slice(end)];
  }
  const original = outside(before);
  return original && isDeepStrictEqual(original, outside(after));
}

function differences(a = [], b = []) {
  return [...a.filter(x => !b.includes(x)), ...b.filter(x => !a.includes(x))];
}

// Both sides matter: removing a trigger must still run its old assertions. A newly matching
// unrelated or negative case must also run, even if its expected files don't mention this Skill.
function indexCases(before, after, directory, rows, probes) {
  const previous = JSON.parse(before);
  const next = JSON.parse(after);
  if (!Array.isArray(previous) || !Array.isArray(next)) return false;
  const files = previous.map(entry => entry.file);
  if (new Set(files).size !== files.length || !isDeepStrictEqual(files, next.map(entry => entry.file))) return false;
  for (const name of files) {
    const a = previous.find(e => e.file === name);
    const b = next.find(e => e.file === name);
    if (isDeepStrictEqual(a, b)) continue;
    const file = directory + name;
    const related = matrix.filter(([, , expected]) => expected.includes(file));
    if (!related.length) return false;
    for (const row of matrix) {
      const query = normalizeQuery(row[1]);
      if (!isDeepStrictEqual(matchedTerms(a, query), matchedTerms(b, query))) rows.add(row);
    }
    // New aliases often have no fixed regression case. Exercise them on the owning roles.
    for (const query of new Set([...differences(a.triggers, b.triggers), ...differences(a.topics, b.topics)])) {
      const expected = matchedTerms(b, normalizeQuery(query));
      for (const role of new Set(related.map(row => row[0]))) {
        const fixed = matrix.find(row => row[0] === role && row[1] === query);
        if (fixed) rows.add(fixed);
        else probes.push({ role, query, file, expected });
      }
    }
  }
  return true;
}

function manifestTerms(id, before, after) {
  const words = [];
  const a = JSON.parse(before);
  const b = JSON.parse(after);
  const entries = manifest => id === 'harness' ? [manifest.externalPacks.nsh] : manifest.capabilities;
  const next = entries(b);
  for (const [i, entry] of entries(a).entries()) {
    const other = next[i];
    for (const query of differences(entry.keywords, other.keywords)) {
      words.push({ query, capability: id === 'harness' ? entry.creation.adapter : entry.id,
        cold: id === 'harness', present: other.keywords?.includes(query) ?? false });
    }
    delete entry.keywords;
    delete other.keywords;
  }
  if (isDeepStrictEqual(a, b)) return words;
}

export function guideCases(catalog, changes) {
  if (!changes?.length) return all;
  const rows = new Set();
  const terms = new Set();
  const probes = [];
  const keywords = [];
  const search = (word, previous = '') => {
    const text = normalizeQuery(word);
    const old = normalizeQuery(previous);
    const hits = [...queries, ...exclusions].filter(q => discoveryTerms(q).some(term => text.includes(term) !== old.includes(term)));
    for (const query of hits) {
      terms.add(query);
      for (const row of matrix) if (row[1] === query) rows.add(row);
    }
  };
  const include = predicate => {
    const hits = matrix.filter(predicate);
    for (const row of hits) rows.add(row);
    return hits.length > 0;
  };

  function select(change) {
    const { id, file, before, after, status } = change;
    if (status !== 'M' || before.includes('\0') || after.includes('\0')) return false;
    if (inSection(change)) return include(([, , files]) => files.includes(runtime));
    if (file === 'pack.json' || file === 'scripts/catalog.json') {
      const words = manifestTerms(id, before, after);
      if (!words?.length) return false;
      for (const entry of words) {
        if (!catalog.capabilities.has(entry.capability)) return false;
        keywords.push(entry);
        search(entry.query);
      }
      return true;
    }
    const path = /^\.agents\/(skills\/([^/]+)\/)(.+)$/u.exec(file);
    if (!path) return false;
    const [, directory, name, relative] = path;
    const owner = entry => entry.skill.endsWith(sep + name + sep + 'SKILL.md');
    if (id === 'harness') {
      const role = [...catalog.roles.values()].find(owner);
      return role && relative === 'SKILL.md' && include(([candidate]) => candidate === role.id);
    }
    const capability = [...catalog.capabilities.values()].find(c => c.pack === id && owner(c));
    if (!capability) return false;
    if (relative === 'references/task-guides.json') return indexCases(before, after, directory, rows, probes);
    if (relative !== 'SKILL.md') return include(([, , files]) => files.includes(directory + relative));
    const a = skillMetadata(capability, before);
    const b = skillMetadata(capability, after);
    if (a.description !== b.description) search(b.description, a.description);
    return include(([, , files]) => files.some(f => f.startsWith(directory)));
  }

  for (const change of changes) {
    // An unreadable base cannot narrow the run. Staged validation runs outside this catch.
    try {
      if (select(change)) continue;
    } catch (error) {
      return { ...all, fallback: change.id + '/' + change.file + ' (' + error.message + ')' };
    }
    return { ...all, fallback: change.id + '/' + change.file };
  }
  if (!rows.size && !queries.some(q => terms.has(q)) && !probes.length && !keywords.length) return { ...all, fallback: 'no matching cases' };
  for (const [, query] of rows) terms.add(query);
  if (terms.has('NSHM开发')) terms.add(variants[0]);
  if (terms.has('TSX NSHM')) terms.add(variants[1]);
  return { scope: 'affected', keywords, queries: queries.filter(q => terms.has(q)), matrix: matrix.filter(row => rows.has(row)),
    exclusions: exclusions.filter(q => terms.has(q)), phase: terms.has(combined.at(-1)), pack: terms.has('NSHM开发'), probes };
}
