import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { discoverSkills } from '../scripts/catalog.mjs';
import { prepareSearch } from '../scripts/knowledge-query.mjs';
import { planSelection } from '../scripts/selection.mjs';
import { loadTaskGuides, validateTaskGuides } from '../scripts/task-guides.mjs';
import { queryKnowledge, withKnowledgeBatch } from '../scripts/harness.mjs';
import { writeTree } from '../scripts/lifecycle-io.mjs';
import { buildLayer, layerPath } from '../scripts/managed-layer.mjs';
import { engineArgs, harnessJson, resource, temporaryDirectory, testCatalog } from './workspace.mjs';

const catalog = testCatalog();
const search = (query, filters = {}) => discoverSkills(catalog, { query, ...filters }).map(item => item.id);
const plan = planSelection(catalog, ['nsh.desktop']);
const guides = query => loadTaskGuides(catalog, plan, query).map(g =>
  g.file.endsWith('/SKILL.md') ? g.capability : path.basename(g.file));
const development = 'tsx-and-nshm.md';
const runtime = 'runtime-and-capabilities.md';
const qa = 'app-update-check.md';
const { NSH_STABLE_VERSION } = await import(pathToFileURL(resource('nsh.adapter', 'scripts/nsh_runtime_policy.mjs')));
const request = '从零创建一个NSH测试项目，验证升级、NSHM以及TSX的开发标准能否被正确检索、加载和执行';

test('repeated knowledge queries agree with independent CLI calls across catalogs and roles', async t => {
  const cache = temporaryDirectory(t);
  for (const args of [
    ['discover', '--query', 'NSHM', '--cache-dir', cache],
    ['discover', '--query', 'NSHM', '--pack', 'nsh'],
    ['load', '--select', 'nsh.desktop', '--role', 'developer', '--task', 'TSX NSHM'],
    ['load', '--select', 'nsh.desktop', '--role', 'tester', '--task', '升级逻辑'],
    ['discover', '--query', 'NSHM', '--cache-dir', cache],
  ]) assert.deepEqual(await queryKnowledge(...engineArgs(args)), harnessJson(...args));
  await assert.rejects(queryKnowledge('create'), /discover 和 load/u);
});

test('a fixed knowledge batch isolates filters and roles, reads each term and rejects changes to the installed layer', async t => {
  const app = temporaryDirectory(t);
  const directory = path.join(app, layerPath);
  writeTree(directory, buildLayer(plan, catalog, path.resolve(import.meta.dirname, '..')).files);
  const load = (role, task) => ['load', '--root', app, '--role', role, '--task', task];
  const probes = [
    ['discover', '--query', 'TSX'],
    ['discover', '--query', 'NSHM'],
    ['discover', '--query', 'NSHM', '--pack', 'react-web'],
    load('developer', 'TSX'), load('developer', 'OTA'), load('tester', 'OTA'), load('developer', 'TSX'),
  ];
  await withKnowledgeBatch(app, async query => {
    for (const args of probes) {
      const result = await query(...engineArgs(args));
      assert.deepEqual(JSON.parse(JSON.stringify(result)), await queryKnowledge(...engineArgs(args)), args.join(' '));
    }
    await assert.rejects(query(...engineArgs(load('developer', ' '))), /非空任务/u);
    await assert.rejects(query('create'), /discover 和 load/u);
  });
  await assert.rejects(withKnowledgeBatch(app, async query => {
    await query(...engineArgs(load('developer', 'TSX')));
    fs.appendFileSync(path.join(directory, 'SKILLS.md'), 'changed');
  }), /受管层存在本地修改/u);
});

test('guide topics must be distinct from phrase triggers and follow the same text rules', t => {
  const directory = temporaryDirectory(t);
  const skill = path.join(directory, 'SKILL.md');
  fs.writeFileSync(skill, 'Test');
  fs.mkdirSync(path.join(directory, 'references'));
  const fixture = { capabilities: new Map([['example', { skill, omitFromDownstream: [] }]]) };
  for (const topics of ['abc', [1], [''], ['ＡＢＣ'], ['中文', '中文']]) {
    fs.writeFileSync(path.join(directory, 'references/task-guides.json'),
      JSON.stringify([{ file: 'SKILL.md', triggers: ['abc'], topics }]));
    assert.throws(() => validateTaskGuides(fixture), /触发词/u);
  }
});

test('check the original relative links in indexed guides before rendering the installed layer', t => {
  const root = temporaryDirectory(t);
  const directory = path.join(root, 'references');
  fs.mkdirSync(directory);
  const capability = { id: 'fixture.guide', pack: 'fixture', skill: path.join(root, 'SKILL.md'), omitFromDownstream: [] };
  const source = { packs: [{ id: 'fixture', root }], capabilities: [capability] };
  fs.writeFileSync(path.join(directory, 'task-guides.json'), JSON.stringify([{ file: 'references/how.md', triggers: ['NSH'] }]));
  fs.writeFileSync(path.join(directory, 'how.md'), '[local](./detail.md#topic)');
  assert.throws(() => validateTaskGuides(source), /引用了缺失的文件.*detail\.md/u);
  fs.writeFileSync(path.join(directory, 'detail.md'), '# Topic');
  validateTaskGuides(source);
});

test('mixed Chinese and technical names resolve before and after pack sync', t => {
  const cache = temporaryDirectory(t);
  for (const query of ['TSX开发', 'ｎｓｈｍ开发', 'TSX、NSHM开发', 'TSX与NSHM 开发', 'TSX / NSHM', request]) {
    assert.ok(search(query).includes('nsh.adapter'), query);
    const cold = harnessJson('discover', '--query', query, '--cache-dir', cache);
    assert.ok(cold.matches.some(item => item.id === 'nsh.adapter' && item.synced === false), query);
  }
  assert.deepEqual(search('TSX开发', { pack: 'nsh' }), search('TSX 开发', { pack: 'nsh' }));
  assert.deepEqual(search('TSX9开发'), []);
  const version = 'NSH ' + NSH_STABLE_VERSION;
  for (const query of [version.replace(' ', ''), '升级NSH到' + NSH_STABLE_VERSION]) {
    assert.ok(search(query).includes('nsh.adapter'), query);
    assert.deepEqual(guides(query), [runtime], query);
  }
  assert.deepEqual(search('NSHM开发', { pack: 'react-web' }), []);
});

test('runner patch warnings lead to the runtime source checks before and after sync', t => {
  const cache = temporaryDirectory(t);
  assert.deepEqual(guides('NSH 补丁'), ['framework-patches.md']);
  assert.deepEqual(guides('warning: Patch `nsh-extra v' + NSH_STABLE_VERSION + '` was not used in the crate graph.'), [runtime]);
  for (const query of ['NSH 从零验证', 'NSH 从零回归', 'NSH 本地回归', 'NSH 提交前检查', 'NSH 回归耗时', 'NSH 文档提交', 'NSH CLI 回归测试', 'NSH CLI 补丁包未选用', 'NSH 补丁警告', 'patch was not used in the crate graph', 'NSH crates.io']) {
    assert.ok(search(query).includes('nsh.adapter'), query);
    const cold = harnessJson('discover', '--query', query, '--cache-dir', cache);
    assert.ok(cold.matches.some(item => item.id === 'nsh.adapter' && item.synced === false), query);
    assert.deepEqual(guides(query), [runtime], query);
    const [guide] = loadTaskGuides(catalog, plan, query);
    assert.ok(guide.content.includes(`nsh-core = { version = "=${NSH_STABLE_VERSION}" }`));
    assert.match(guide.content, /npm run nsh:check -- -v/u);
    assert.match(guide.content, /cargo metadata --locked/u);
    assert(guide.content.includes('pre-commit'));
    assert(guide.content.includes('暂存区'));
    assert(guide.content.includes('verification/results.json'));
    assert(guide.content.includes('timingsMs'));
    assert(guide.content.includes('检索和加载'));
    assert.match(guide.content, /\[\[patch\.unused\]\]/u);
  }
});

test('workspace registration is discoverable and the guide uses the generated entry', t => {
  const cache = temporaryDirectory(t);
  for (const query of ['nsh:add', 'nsh add', 'NSHM 接入', 'NSHM Cargo 工作区依赖登记',
    'nsh:update', 'nsh:remove', 'nsh update', 'nsh remove', 'NSHM更新', 'NSHM 移除', 'NSHM 依赖清理', 'NSHM 依赖同步',
    'NSHM 更新与移除', 'NSHM更新、移除时的Cargo工作区依赖同步', 'NSHM 空模块', 'NSHM空模块接入',
    'NSHM 未使用依赖', 'unused dependency', 'unused workspace dependency', 'NSHM空模块接入时未使用依赖的警告',
    'cargo::unused_dependencies', 'cargo::unused_workspace_dependencies']) {
    assert.ok(search(query).includes('nsh.adapter'), query);
    assert.ok(harnessJson('discover', '--query', query, '--cache-dir', cache).matches.some(x => x.id === 'nsh.adapter'));
    const guide = loadTaskGuides(catalog, plan, query).find(g => g.file.endsWith('/' + development));
    assert.match(guide.content, /npm run nsh:add -- --path ext\/.* --init/u);
    assert.match(guide.content, /npm run nsh:update -- <包名>/u);
    assert.match(guide.content, /npm run nsh:remove -- <包名>/u);
    assert.match(guide.content, /nsh:check.*自动完成登记/u);
    assert.match(guide.content, /空模块只依赖 .nsh-core./u);
    assert.match(guide.content, /--host-dependency/u);
    assert.match(guide.content, /--target.*open\(\)/u);
    assert.match(guide.content, /--dependency <项目ID>_core/u);
  }
});

test('compound searches credit complete phrases only in the same pack and in word order', () => {
  const find = prepareSearch([
    ['a', 'storage', 'object storage'],
    ['a', 'backup', 'object backup'],
    ['a', 'query', 'SQL查询'],
    ['b', 'other', 'object'],
  ].map(([pack, id, name]) => ({ item: { pack, id }, fields: [name], detail: '' })));
  const ids = query => find(query).map(hit => hit.item.id);
  assert.deepEqual(ids('object storage、object backup、SQL查询'), ['storage', 'backup', 'query']);
  assert.deepEqual(ids('storage object、SQL查询'), []);
  assert.deepEqual(ids('object storages、SQL查询'), []);
  assert.deepEqual(ids('object storage、未知主题'), []);
  assert.deepEqual(ids('object、SQL查询'), []);
});

test('a compound search can span related capabilities without crossing packs or phases', () => {
  for (const query of ['TSX NSHM 升级逻辑', 'TSX、NSHM 和升级逻辑', '验证升级、NSHM以及TSX的开发标准', request]) {
    const ids = search(query);
    assert.ok(ids.includes('nsh.adapter') && ids.includes('nsh.app-update'), query + ' ' + ids);
    assert.ok(ids.every(id => id.startsWith('nsh.')));
  }
  assert.deepEqual(search('TSX NSHM 升级逻辑', { phase: 'verify' }), []);
  assert.deepEqual(search('TSX NSHM 不存在的主题'), []);
  assert.deepEqual(search('TSX、NSHM，未知词'), []);
  assert.deepEqual(search('NSHM Axum'), []);
});

test('Mixed implementation and OTA scheduling can be requested together without changing unrelated lookups', () => {
  const query = 'Mixed 项目 TSX 优先、OTA 暂存后检查整包';
  assert.deepEqual(search(query, { pack: 'nsh' }).sort(), ['nsh.adapter', 'nsh.app-update']);
  assert.deepEqual(guides(query).sort(), [development, 'mixed-tsx-first.md', 'nsh.app-update',
    'ota-packaging-and-keys.md', 'ota-scheduling.md', qa].sort());
  assert.deepEqual(guides('验证Mixed的开发标准'), ['mixed-tsx-first.md']);
  assert.deepEqual(guides('TSX9 优先'), []);
  assert.deepEqual(guides('mixed content'), []);
  assert.deepEqual(guides('TSX 请求编排'), [development]);
  assert.deepEqual(guides('OTA').sort(), ['nsh.app-update', 'ota-packaging-and-keys.md', qa].sort());
});

test('NSH file APIs resolve to the dedicated skill and the installed desktop guide', () => {
  for (const query of ['fs/promises', 'OPFS']) {
    assert.equal(search(query, { pack: 'nsh' })[0], 'nsh.file-operations');
    assert.deepEqual(guides(query), ['platform-capabilities.md']);
  }
});

test('app upgrade topics and framework updates have distinct meanings', () => {
  assert.deepEqual(guides('nsh update example-module'), [development]);
  assert.deepEqual(guides('nsh update-manifest --channel beta'), ['nsh.app-update']);
  assert.deepEqual(guides('nsh update-manifest 与 nsh update').sort(), ['nsh.app-update', development]);
  for (const query of ['升级', '验证升级', '应用升级', '升级逻辑']) {
    assert.deepEqual(new Set(guides(query)), new Set(['nsh.app-update', qa]), query);
  }
  for (const query of ['验证升级、NSHM以及TSX的开发标准', '升级、TSX、NSHM', '检查升级，TSX 与 NSHM', request]) {
    assert.deepEqual(new Set(guides(query)), new Set([development, 'nsh.app-update', qa]), query);
  }
  for (const query of ['NSH升级', 'NSH 升级', 'NSH 框架升级', '升级 NSH', '升级NSH到新版本']) {
    assert.deepEqual(guides(query), [runtime], query);
  }
  for (const query of ['NSH升级', 'NSH 升级', '升级 NSH', 'NSH 框架升级']) {
    assert.equal(search(query, { pack: 'nsh' })[0], 'nsh.adapter', query);
  }
  assert.equal(search('升级', { pack: 'nsh' })[0], 'nsh.app-update');
  for (const query of ['升级依赖', '数据库升级', '升级 Harness', '升级NSHM', '升级 NSHM', '依赖升级、TSX开发']) {
    assert.ok(!guides(query).some(file => [runtime, 'nsh.app-update', qa].includes(file)), query);
  }
  assert.deepEqual(guides('升级NSH，同时修复应用升级'), [runtime, 'nsh.app-update', qa]);
});
