import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from '../../scripts/lifecycle-io.mjs';
import { queryKnowledge } from '../../scripts/harness.mjs';
import { read } from './commands.mjs';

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

async function discover(empty, scoped) {
  const active = process.env.BIFANG_PACKS_CACHE;
  const ids = async (cache, query, ...args) => (await queryKnowledge('discover', '--query', query, ...args, '--cache-dir', cache))
    .matches.map(item => item.id);
  const appTopics = [...updates, '应用更新', 'OTA', '宿主能力'];
  const queries = [...ui, ...framework, ...appTopics, ...combined, 'ｎｓｈｍ开发', 'TSX / NSHM'];
  const discovery = [];
  for (const query of queries) {
    const cold = await ids(empty, query);
    const warm = await ids(active, query);
    const selected = await ids(active, query, '--pack', 'nsh');
    assert(cold.includes('nsh.adapter'), query);
    assert.deepEqual(warm.filter(x => x.startsWith('nsh.')), selected, query);
    if (combined.includes(query)) assert.deepEqual(warm.toSorted(), ['nsh.adapter', 'nsh.app-update'], query);
    else assert.equal(selected[0], appTopics.includes(query) ? 'nsh.app-update' : 'nsh.adapter', query);
    assert.deepEqual(await ids(scoped, query, '--pack', 'nsh'), selected, query);
    discovery.push({ query, cold, warm, selected });
  }
  for (const query of ['TSX9开发', 'NSHM Axum', 'TSX、NSHM，未知词']) {
    for (const cache of [empty, active]) assert.deepEqual(await ids(cache, query), [], query);
  }
  assert.deepEqual(await ids(active, combined.at(-1), '--phase', 'verify'), []);
  assert.deepEqual(await ids(active, 'NSHM开发', '--pack', 'tauri'), []);
  assert(!fs.existsSync(empty));
  return discovery;
}

export async function verifyGuides({ app, target }, empty, restored, scoped) {
  const layer = path.join(app, '.harness/bifang');
  const discovery = await discover(empty, scoped);
  const links = new Set();
  async function load(cache, role, query) {
    const result = await queryKnowledge('load', ...target, '--role', role, '--task', query, '--cache-dir', cache);
    if (role === 'developer') {
      const body = result.steps.find(s => s.id === 'nsh.app-update')?.content ?? '';
      assert(body.includes('checkForPackage') && body.includes('checkForUpdate'), query);
    }
    return result.taskGuides.map(g => {
      assert(g.file.startsWith(layer + path.sep) && g.content.trim() && g.matched.length, query);
      assert.equal(read(g.file), g.content);
      const file = path.relative(layer, g.file).split(path.sep).join('/');
      if (file === runtime) {
        for (const term of ['暂存区', 'pre-commit', 'verification/results.json', 'timingsMs', 'durationMs', 'knowledge', 'full', '检索和加载',
          'npm run nsh:check -- -v', 'cargo metadata --locked', '[[patch.unused]]']) {
          assert(g.content.includes(term), term);
        }
      }
      for (const [, url] of g.content.matchAll(/\]\((\.[^)]+)\)/gu)) {
        const target = path.resolve(path.dirname(g.file), url.split('#')[0]);
        assert(fs.existsSync(target), url);
        links.add(path.relative(layer, target));
      }
      return { file, matched: g.matched, sha256: sha256(g.content) };
    });
  }
  const loads = [];
  for (const [role, query, expected] of matrix) {
    const guides = await load(process.env.BIFANG_PACKS_CACHE, role, query);
    assert.deepEqual(guides.map(g => g.file).sort(), expected.toSorted(), role + ' / ' + query);
    for (const cache of [restored, scoped]) assert.deepEqual(await load(cache, role, query), guides, query);
    loads.push({ role, query, guides });
  }
  return { discovery, loads, verifiedRelativeLinkTargets: [...links] };
}
