import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { guideCases } from './nsh/impact.mjs';
import { packRoot, testCatalog } from './workspace.mjs';

const catalog = testCatalog();
const adapter = '.agents/skills/desktop-add-nsh-adapter/';
const app = '.agents/skills/bifang-nsh-app-update/';
const runtime = adapter + 'references/runtime-and-capabilities.md';
const ota = app + 'references/ota-packaging-and-keys.md';
const doc = (file, id = 'nsh', before = '', after = '') => ({ id, file, status: 'M', before, after });
const scope = (...changes) => guideCases(catalog, changes);
const roles = cases => [...new Set(cases.matrix.map(row => row[0]))];
function index(change) {
  const file = adapter + 'references/task-guides.json';
  const before = fs.readFileSync(path.join(packRoot('nsh'), file), 'utf8');
  const data = JSON.parse(before);
  change(data.find(entry => entry.file.endsWith('runtime-and-capabilities.md')));
  return doc(file, 'nsh', before, JSON.stringify(data));
}

test('OTA and runtime documentation select the relevant roles and all co-loaded Skills', () => {
  const cases = scope(doc(ota));
  assert.equal(cases.scope, 'affected');
  const expected = guideCases().matrix.filter(([, , files]) => files.some(file => ota.endsWith(file)));
  assert.deepEqual(new Set(cases.matrix), new Set(expected));
  for (const query of ['应用更新', 'OTA']) assert(cases.queries.includes(query));
  assert.deepEqual(roles(cases), ['developer', 'tester', 'operations']);
  assert(cases.matrix.some(([, , files]) => files.some(f => f.includes('bifang-qa')) && files.some(f => f.includes('tsx-and-nshm'))));
  const framework = scope(doc(runtime));
  assert.deepEqual(roles(framework), ['developer']);
  assert(framework.queries.includes('NSH 文档提交'));
  assert(!framework.queries.includes('TSX'));
  assert(!framework.pack && !framework.phase);
});

test('cross-repository changes select a union without duplicate roles or cases', () => {
  const rust = doc('.agents/skills/bifang-rust-best-practices/references/async-cancellation.md', 'rust');
  const guide = '### NSH 从零验证\nNSH 检查\n### Other\nbody';
  const cases = scope(doc(runtime), doc('GUIDE.md', 'harness', guide, guide.replace('检查', '提交')), rust);
  assert.equal(cases.scope, 'affected');
  assert.equal(cases.matrix.length, scope(doc(runtime)).matrix.length + 1);
  assert(cases.matrix.some(([, q, files]) => q === '共享订阅与请求乱序' && files.length === 2));
  const role = scope(doc('.agents/skills/bifang-role-tester/SKILL.md', 'harness'));
  assert.deepEqual(roles(role), ['tester']);
  assert(!role.queries.includes('TSX'));
});

test('an index edit considers removed and added triggers, negative cases and new aliases', () => {
  const cases = scope(index(entry => {
    entry.triggers = entry.triggers.filter(word => word !== 'NSH 文档提交');
    entry.triggers.push('升级依赖', '别名探针');
  }));
  assert.equal(cases.scope, 'affected');
  assert.deepEqual(cases.queries, ['NSH 文档提交']);
  assert(cases.matrix.some(([, q, files]) => q === '升级依赖' && files.length === 0));
  assert(cases.probes.some(p => p.query === '别名探针' && p.expected.includes('别名探针')));
  assert(!cases.matrix.some(([, q]) => q === 'TSX'));
});

test('Skill bodies, descriptions and manifest keywords include possible discovery collisions', () => {
  const file = app + 'SKILL.md';
  const body = fs.readFileSync(path.join(packRoot('nsh'), file), 'utf8');
  const base = scope(doc(file, 'nsh', body, body + '\nDocumentation'));
  assert(!base.queries.includes('TSX'));
  assert(base.queries.includes('OTA'));
  const header = scope(doc(file, 'nsh', body, body.replace('description:', 'description: TSX9开发 ')));
  assert(header.exclusions.includes('TSX9开发'));
  const manifest = keywords => JSON.stringify({ capabilities: [{ id: 'nsh.adapter', keywords }] });
  const terms = scope(doc('pack.json', 'nsh', manifest(['OTA']), manifest(['TSX'])));
  assert(terms.queries.includes('OTA') && terms.queries.includes('TSX'));
  assert(!terms.queries.includes('NSH 从零验证'));
});

test('new keywords keep their source and capability even without a previous matching query', () => {
  const term = '变更分流探针';
  const manifest = keywords => JSON.stringify({ capabilities: [{ id: 'nsh.adapter', keywords }] });
  const registry = keywords => JSON.stringify({ externalPacks: { nsh: { creation: { adapter: 'nsh.adapter' }, keywords } } });
  const cases = scope(doc('pack.json', 'nsh', manifest([]), manifest([term])),
    doc('scripts/catalog.json', 'harness', registry([]), registry([term])), index(entry => entry.triggers.push(term)));
  assert.equal(cases.scope, 'affected');
  assert.deepEqual(cases.keywords.map(e => [e.query, e.cold, e.present]), [[term, false, true], [term, true, true]]);
  assert.deepEqual(cases.probes.map(p => [p.role, p.query]), [['developer', term]]);
  assert.equal(cases.matrix.length + cases.queries.length, 0);
  const removed = scope(doc('pack.json', 'nsh', manifest([term]), manifest([])));
  assert.equal(removed.keywords[0].present, false);
});

test('unknown scope, deleted files and mixed edits restore the entire matrix', () => {
  const complete = guideCases();
  assert(complete.queries.length >= 59 && complete.matrix.length >= 72);
  for (const change of [doc('docs/new.md'), doc(runtime, 'rust'), { ...doc(runtime), status: 'D' },
    doc('GUIDE.md', 'harness', '### NSH 从零验证\na\n### End', '### NSH 从零验证\nb\n### Changed'),
    doc('pack.json', 'nsh', '{"capabilities":[]}', '{"capabilities":[],"title":"NSH"}')]) {
    const result = scope(doc(ota), change);
    assert.equal(result.scope, 'all');
    assert.equal(result.fallback, change.id + '/' + change.file);
    assert.deepEqual(result.matrix, complete.matrix);
    assert.deepEqual(result.queries, complete.queries);
  }
});
