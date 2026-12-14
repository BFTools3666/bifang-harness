import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readCatalog } from '../scripts/catalog.mjs';
import { loadProjectDetectors, scanProject } from '../scripts/project-scan.mjs';
import { planSelection } from '../scripts/selection.mjs';
import { engineArgs, engineFile, packRoot, testCatalog } from './workspace.mjs';

function harness(...args) {
  const result = spawnSync(process.execPath, [engineFile, ...engineArgs(args)], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bifang-scope-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('each selected host loads only its own adapter, shared dependencies and applicable task guides', () => {
  const hosts = {
    'react-web': /\bReact Web\b|react-web/u,
    'plasmo-extension': /\bPlasmo\b|plasmo-extension/u,
    tauri: /\bTauri\b|tauri\.adapter/u,
    nsh: /\bNSH\b|nsh\.adapter/u,
    'go-server': /\bGo\b|go-server|go-json|GOTRACEBACK/u,
    'rust-server': /Rust Server|rust-server|Rust 服务/u,
    cli: /Rust CLI|cli\.adapter/u,
    mcp: /\bMCP\b|mcp\.adapter/u,
  };
  const task = '登录 团队权限 测试报告 数据库迁移 业务页面 列表筛选 应用更新 邮箱验证码';
  for (const id of Object.keys(hosts)) {
    const plan = harness('load', '--role', 'developer', '--select', 'workflow.workspace',
      '--select', id === 'nsh' ? 'nsh.desktop' : id + '.adapter', '--task', task);
    assert.deepEqual(plan.steps.filter(s => s.projectEntry).map(s => s.pack), [id]);
    const content = [plan.role, ...plan.steps, ...plan.taskGuides].map(s => s.content).join('\n');
    for (const [other, pattern] of Object.entries(hosts)) {
      if (other === id) continue;
      assert.doesNotMatch(content, pattern, id + ' should not teach ' + other);
      assert.ok(!plan.taskGuides.some(g => g.capability.startsWith(other + '.')));
    }
    if (id === 'go-server') assert.ok(plan.steps.some(s => s.id === 'go-server.package'));
  }
});

test('unselected packages with broken manifests cannot block scoped reads, but the global catalog checks them', t => {
  const directory = temporary(t);
  const broken = path.join(directory, 'bifang-skills-for-unrelated');
  fs.mkdirSync(broken);
  fs.writeFileSync(path.join(broken, 'pack.json'), '{');
  for (const id of ['react-web', 'react', 'rust-server', 'rust', 'qa', 'release', 'git', 'version']) {
    fs.cpSync(packRoot(id), path.join(directory, 'bifang-skills-for-' + id), {
      recursive: true, filter: source => !['.git', 'node_modules', 'target'].includes(path.basename(source)),
    });
  }
  const args = ['--select', 'react-web.adapter', '--select', 'rust-server.adapter', '--packs-dir', directory];
  assert.equal(harness('form', 'create', '--workspace-members', '--phase', 'details', ...args).forms.length, 2);
  const { steps } = harness('load', ...args);
  assert.ok(steps.some(s => s.id === 'react.foundation'));
  assert.ok(steps.some(s => s.id === 'rust.core'));
  assert.ok(steps.some(s => s.id === 'qa.verify'));
  assert.throws(() => readCatalog(directory), /bifang-skills-for-unrelated/u);
});

test('a focused task does not search another selected host for matching guides', t => {
  const selection = path.join(temporary(t), 'selection.json');
  harness('select', '--select', 'react-web.adapter', '--select', 'rust-server.adapter', '--out', selection);
  const web = harness('load', '--selection', selection, '--focus', 'react-web.adapter', '--task', '团队权限 取消订单 业务页面');
  assert.ok(web.taskGuides.some(g => g.capability === 'ui.foundation'));
  assert.ok(!web.taskGuides.some(g => g.capability.startsWith('rust-server.')));
});

test('member scans skip unselected detector imports even with the full self-update catalog', async t => {
  const catalog = testCatalog();
  const root = temporary(t);
  fs.writeFileSync(path.join(root, 'go.mod'), 'module example.test/app\nrequire github.com/gin-gonic/gin v1.10.0\n');
  fs.writeFileSync(path.join(root, 'Cargo.toml'), '[package]\nname = "example"\n[dependencies]\naxum = "0.8"\ntauri = "2"\n');
  fs.writeFileSync(path.join(root, 'package.json'), '{"dependencies":{"react":"19","vite":"8","plasmo":"1"}}');
  for (const file of ['nsh.json', 'tauri.conf.json']) fs.writeFileSync(path.join(root, file), '{}');
  const scan = async (...ids) => {
    const active = new Set(planSelection(catalog, ids).steps.map(step => step.id));
    const detectors = await loadProjectDetectors(catalog, active);
    assert.deepEqual([...detectors.keys()].sort(), ids);
    return scanProject(root, detectors, active);
  };
  const go = await scan('go-server.adapter');
  assert.deepEqual(go.projects[0].technologies, ['Go', 'Gin']);
  assert.deepEqual(go.evidence.map(item => item.path), ['go.mod']);
  catalog.capabilities.get('go-server.adapter').hooks.detect = path.join(root, 'missing.mjs');
  const webRust = await scan('react-web.adapter', 'rust-server.adapter');
  assert.deepEqual(webRust.projects[0].technologies, ['Node.js', 'React', 'Vite', 'Rust', 'Axum']);
  assert.deepEqual(webRust.evidence.map(item => item.path), ['Cargo.toml', 'package.json']);
  assert.deepEqual((await scan('react-web.adapter')).evidence.map(item => item.path), ['package.json']);
  assert.deepEqual((await scan('rust-server.adapter')).evidence.map(item => item.path), ['Cargo.toml']);
  await assert.rejects(loadProjectDetectors(catalog), /missing\.mjs/u);
});
