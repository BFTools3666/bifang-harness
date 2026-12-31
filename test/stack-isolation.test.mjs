import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { readCatalog } from '../scripts/catalog.mjs';
import { loadProjectDetectors, scanProbesFor, scanProject } from '../scripts/project-scan.mjs';
import { planSelection } from '../scripts/selection.mjs';
import { harnessJson as harness, packRoot, temporaryDirectory, testCatalog } from './workspace.mjs';

const temporary = t => temporaryDirectory(t, 'bifang-scope-');

test('each selected host loads only its own adapter, shared dependencies and applicable task guides', () => {
  const hosts = {
    'react-web': /\bReact Web\b|react-web/u,
    'plasmo-extension': /\bPlasmo\b|plasmo-extension/u,
    nsh: /\bNSH\b|nsh\.adapter/u,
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

test('full project scans ignore retired server and desktop markers', async t => {
  const root = temporary(t);
  fs.mkdirSync(path.join(root, 'src-tauri'));
  fs.writeFileSync(path.join(root, 'src-tauri/tauri.conf.json'), '{}');
  fs.writeFileSync(path.join(root, 'go.mod'), 'module example.invalid/service\n');
  const scan = scanProject(root, await loadProjectDetectors(testCatalog()));
  assert.equal(scan.existing, true);
  assert.deepEqual(scan.projects, []);
  assert.deepEqual(scan.evidence, []);
  const manifest = { dependencies: { react: '19', vite: '8' }, packageManager: 'pnpm@10.0.0',
    scripts: { dev: 'tauri dev', 'dev:api': 'go run ./cmd', 'dev:web': 'vite' } };
  const file = path.join(root, 'package.json');
  fs.writeFileSync(file, JSON.stringify(manifest));
  const legacy = new Map([['react-web.adapter', { detect: () => assert.fail('embedded page reached a legacy detector') }]]);
  assert.deepEqual(scanProject(root, legacy).projects, []);
  fs.unlinkSync(path.join(root, 'src-tauri/tauri.conf.json'));
  fs.writeFileSync(file, JSON.stringify({ ...manifest, optionalDependencies: { '@tauri-apps/api': '2' } }));
  assert.deepEqual(scanProject(root, legacy).projects, []);
  fs.writeFileSync(file, JSON.stringify(manifest));
  const [web] = scanProject(root, await loadProjectDetectors(testCatalog())).projects;
  assert.deepEqual(web.scripts.map(script => script.name), ['dev:web']);
  assert.deepEqual(web.candidates.map(item => item.id), ['react-web.adapter']);
});

test('member scans skip unselected detector imports even with the full self-update catalog', async t => {
  const catalog = testCatalog();
  const root = temporary(t);
  fs.writeFileSync(path.join(root, 'Cargo.toml'), '[package]\nname = "example"\n[dependencies]\naxum = "0.8"\n');
  fs.writeFileSync(path.join(root, 'package.json'), '{"dependencies":{"react":"19","vite":"8","plasmo":"1"}}');
  fs.writeFileSync(path.join(root, 'nsh.json'), '{}');
  const scan = async (...ids) => {
    const active = new Set(planSelection(catalog, ids).steps.map(step => step.id));
    const detectors = await loadProjectDetectors(catalog, active);
    assert.deepEqual([...detectors.keys()].sort(), ids);
    return scanProject(root, detectors, scanProbesFor(catalog, active));
  };
  const extension = await scan('plasmo-extension.adapter');
  assert.deepEqual(extension.projects[0].technologies, ['Node.js', 'React', 'Vite', 'Plasmo']);
  assert.deepEqual(extension.evidence.map(item => item.path), ['package.json']);
  catalog.capabilities.get('plasmo-extension.adapter').hooks.detect = path.join(root, 'missing.mjs');
  const webRust = await scan('react-web.adapter', 'rust-server.adapter');
  assert.deepEqual(webRust.projects[0].technologies, ['Node.js', 'React', 'Vite', 'Rust', 'Axum']);
  assert.deepEqual(webRust.evidence.map(item => item.path), ['Cargo.toml', 'package.json']);
  assert.deepEqual((await scan('react-web.adapter')).evidence.map(item => item.path), ['package.json']);
  assert.deepEqual((await scan('rust-server.adapter')).evidence.map(item => item.path), ['Cargo.toml']);
  await assert.rejects(loadProjectDetectors(catalog), /missing\.mjs/u);
  // 线索由能力包声明，未知线索直接报错。
  catalog.packs.find(pack => pack.id === 'plasmo-extension').scanProbes = ['cobol'];
  assert.throws(() => scanProbesFor(catalog, new Set(['plasmo-extension.adapter'])), /未知扫描线索 cobol/u);
});
