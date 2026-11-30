import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { engineArgs, engineFile } from './workspace.mjs';
import { generateIconSet } from '../.agents/skills/bifang-ui-identity/scripts/icons.mjs';

function fixture(t) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-workspace-test-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'Product Workspace');
  const inventory = path.join(root, 'workspace.json');
  const manifest = () => JSON.parse(fs.readFileSync(inventory, 'utf8'));
  const cli = (command, ...args) => spawnSync(process.execPath, [engineFile, ...engineArgs([command, ...args])],
    { cwd: scratch, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  const harness = (command, ...args) => {
    const result = cli(command, ...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  function member(projectId, nameZh, purpose, adapter, targetPlatforms, details = {}) {
    const file = path.join(scratch, projectId + '.json');
    fs.writeFileSync(file, JSON.stringify({ projectId, nameZh, nameEn: projectId, owner: 'Fixture Owner',
      purpose, targetPlatforms, ...details }));
    return ['--root', root, '--request', file, '--select', adapter];
  }
  return { scratch, root, inventory, manifest, cli, harness, member };
}

test('Workspace starts empty and accepts many separate projects of different and repeated types', t => {
  const { root, inventory, manifest, harness, cli, member } = fixture(t);
  fs.mkdirSync(root);
  const preview = harness('create', '--root', root);
  assert.equal(preview.status, 'preview');
  assert.deepEqual(fs.readdirSync(root), []);
  const created = harness('create', '--root', root, '--apply');
  assert.equal(created.name, 'Product Workspace');
  assert.deepEqual(manifest().projects, []);
  const packagePath = path.join(root, 'package.json');
  const packageBytes = fs.readFileSync(packagePath);
  assert.deepEqual(Object.keys(JSON.parse(packageBytes).scripts), ['projects', 'dev', 'debug', 'test']);
  const serverForm = harness('form', 'add', '--select', 'go-server.adapter');
  assert.match(serverForm.fields.map(field => field.id).join(','), /owner,purpose,requirements,framework/u);
  assert.equal(serverForm.forms[0].capability, 'go-server.adapter');
  const projects = [
    ['billing_api', '业务服务', '管理账单业务', 'go-server.adapter', ['server'], 'Go'],
    ['infra_api', '基础设施服务', '管理监控和配置', 'go-server.adapter', ['server'], 'Go'],
    ['nsh_desktop', 'NSH 桌面', '提供系统操作界面', 'nsh.desktop', ['macos'], 'NSH'],
    ['tauri_desktop', 'Tauri 桌面', '提供账单管理桌面界面', 'tauri.adapter', ['macos'], 'Tauri'],
    ['web_portal', 'Web 门户', '提供业务查询界面', 'react-web.adapter', ['web'], 'Vite'],
    ['extension', '浏览器扩展', '提供浏览器内的快捷入口', 'plasmo-extension.adapter', ['extension'], 'Plasmo'],
  ];
  for (const [id, name, purpose, adapter, hosts, technology] of projects) {
    const requirements = id === 'billing_api' ? '受理账单查询\n返回单次交易明细' : undefined;
    const details = requirements ? { framework: adapter, requirements } : {};
    const args = member(id, name, purpose, adapter, hosts, details);
    const before = fs.readFileSync(inventory);
    const preview = harness('add', ...args);
    assert.equal(preview.status, 'preview');
    assert.equal(preview.requirements, requirements);
    assert.ok(!fs.existsSync(path.join(root, id)));
    assert.deepEqual(fs.readFileSync(inventory), before);
    const added = harness('add', ...args, '--apply');
    assert.equal(added.status, 'added');
    assert.equal(added.root, path.join(root, id));
    assert.equal(added.member.directory, id);
    assert.equal(added.member.purpose, purpose);
    assert.ok(added.member.technologies.includes(technology));
    assert.equal(JSON.parse(fs.readFileSync(path.join(added.root, '.harness/creation.json'), 'utf8')).requirements, requirements);
    assert.ok(fs.existsSync(path.join(added.root, '.harness/bifang/inventory.json')));
    assert.ok(fs.existsSync(path.join(added.root, '.harness/bifang/stage-runner.mjs')));
    assert.ok(fs.existsSync(path.join(added.root, '.harness/bifang/skills/bifang-workflow-stages/SKILL.md')));
    const stages = JSON.parse(fs.readFileSync(path.join(added.root, '.harness/stages.json'), 'utf8'));
    assert.deepEqual(stages.test.unit.map(unit => unit.capability), added.verified.map(item => item.capability));
    assert.deepEqual(fs.readFileSync(packagePath), packageBytes);
  }
  assert.deepEqual(manifest().projects.map(item => item.id), projects.map(row => row[0]));
  const web = path.join(root, 'web_portal');
  const skill = path.join(web, '.harness/bifang/skills/web-implement-list-view/SKILL.md');
  assert.ok(!fs.existsSync(skill));
  const addSkill = ['--root', web, '--select', 'react-web.list-view'];
  const workspaceBefore = fs.readFileSync(inventory);
  const upgrade = harness('upgrade', ...addSkill);
  const applied = harness('upgrade', ...addSkill, '--apply', upgrade.sha256);
  assert.ok(applied.verification.skills.includes('react-web.list-view'));
  assert.ok(fs.existsSync(skill));
  assert.ok(harness('load', '--root', web, '--focus', 'react-web.list-view').steps.some(item => item.id === 'react-web.list-view'));
  assert.deepEqual(fs.readFileSync(inventory), workspaceBefore);
  assert.deepEqual(manifest().projects.find(item => item.id === 'tauri_desktop').development, [
    { id: 'tauri', cwd: 'tauri_desktop_gui', command: 'pnpm', args: ['run', 'tauri', 'dev'] },
  ]);
  assert.ok(fs.existsSync(path.join(root, 'nsh_desktop/Cargo.toml')));
  assert.ok(fs.existsSync(path.join(root, 'tauri_desktop/Cargo.toml')));
  assert.ok(!fs.existsSync(path.join(root, 'Cargo.toml')));
  assert.ok(fs.lstatSync(path.join(root, '.git')).isDirectory());
  assert.equal(manifest().repository, 'monorepo');
  assert.ok(projects.every(([id]) => !fs.existsSync(path.join(root, id, '.git'))));
  for (const command of ['scope', 'load']) {
    const args = ['--root', root, '--project', 'nsh_desktop', '--project', 'web_portal'];
    const selected = harness(command, ...args, ...(command === 'load' ? ['--role', 'developer'] : []));
    assert.deepEqual(selected.projects.map(item => item.id), ['nsh_desktop', 'web_portal']);
    if (command === 'load') {
      assert.ok(selected.projects[0].result.steps.some(step => step.id === 'nsh.adapter'));
      assert.ok(!selected.projects[0].result.steps.some(step => step.id === 'react-web.adapter'));
      assert.ok(selected.projects[1].result.steps.some(step => step.id === 'react-web.adapter'));
      assert.ok(selected.projects[1].result.steps.some(step => step.id === 'workflow.records'));
    }
  }
  assert.match(cli('scope', '--root', root, '--project', 'unknown').stderr, /未登记子项目/u);
  assert.match(cli('scope', '--root', root, '--project', 'web_portal', '--project', 'web_portal').stderr, /不同的 --project/u);
  assert.equal(manifest().framework, 'framework');
  for (const id of ['nsh_desktop', 'tauri_desktop']) {
    const facade = fs.readFileSync(path.join(root, id, id + '_core/src/lib.rs'), 'utf8');
    assert.match(facade, new RegExp('pub use ' + id + '_domain', 'u'));
    const core = path.join(root, 'framework', id + '_domain', 'Cargo.toml');
    assert.ok(fs.lstatSync(core).isFile());
    const stages = JSON.parse(fs.readFileSync(path.join(root, id, '.harness/stages.json'), 'utf8'));
    assert.ok(stages.test.unit[0].args.includes('../framework/' + id + '_domain/Cargo.toml'));
  }
  assert.equal(harness('verify', '--root', path.join(root, 'nsh_desktop')).evidence[0].capability, 'nsh.adapter');
  assert.deepEqual(manifest().projects.find(item => item.id === 'extension').development.map(entry => entry.id),
    ['chrome-mv3', 'firefox-mv2']);

  const bytes = fs.readFileSync(inventory);
  const [id, name, purpose, adapter, platforms] = projects[0];
  const duplicate = cli('add', ...member(id, name, purpose, adapter, platforms), '--apply');
  assert.match(duplicate.stderr, /子项目 ID 或目录已存在/u);
  const broken = cli('add', ...member('incomplete', '不支持的配置', '校验失败回滚', 'tauri.autostart', ['macos']), '--apply');
  assert.match(broken.stderr, /补齐自动接线/u);
  const reserved = path.join(root, 'manual');
  fs.mkdirSync(reserved);
  fs.writeFileSync(path.join(reserved, 'own.txt'), 'owner data');
  const occupied = cli('add', ...member('manual', '保留目录', '检查冲突', 'go-server.adapter', ['server']), '--apply');
  assert.match(occupied.stderr, /子项目 ID 或目录已存在/u);
  assert.equal(fs.readFileSync(path.join(reserved, 'own.txt'), 'utf8'), 'owner data');
  assert.ok(!fs.existsSync(path.join(root, 'incomplete')));
  assert.deepEqual(fs.readFileSync(inventory), bytes);
  assert.deepEqual(fs.readdirSync(path.join(root, '.harness')).sort(),
    ['lifecycle-io.mjs', 'run-workspace.mjs', 'stage-runner.mjs', 'workspace-framework.mjs']);
  const next = member('scheduled_jobs', '调度服务', '处理定时任务', 'go-server.adapter', ['server']);
  const lock = path.join(root, '.harness/workspace-add.lock');
  fs.mkdirSync(lock);
  assert.match(cli('add', ...next, '--apply').stderr, /有另一次添加正在进行/u);
  fs.rmdirSync(lock);
  assert.deepEqual(fs.readFileSync(inventory), bytes);
  assert.equal(harness('add', ...next, '--apply').member.id, 'scheduled_jobs');
  assert.equal(manifest().projects.length, projects.length + 1);
});

test('Harness records one approved Logo and dispatches the same asset to the selected adapters', t => {
  const { scratch, root, harness } = fixture(t);
  const master = fs.readFileSync(new URL('../.agents/skills/bifang-ui-identity/assets/defaults/icon.png', import.meta.url));
  fs.writeFileSync(path.join(scratch, 'approved.png'), master);
  harness('create', '--root', root, '--apply');
  const inputs = [
    ['desktop', 'nsh.adapter', ['macos'], ['nsh.desktop', 'nsh.about'], 'desktop_nsh/assets/logo.png'],
    ['portal', 'react-web.adapter', ['web'], ['react-web.adapter'], 'portal_web/public/logo.png'],
  ];
  const expected = generateIconSet(master).get('logo.png');
  for (const [projectId, framework, targetPlatforms, selections, logo] of inputs) {
    const request = path.join(scratch, projectId + '.json');
    fs.writeFileSync(request, JSON.stringify({ projectId, framework, targetPlatforms, nameZh: projectId,
      nameEn: projectId, owner: 'Fixture Owner', purpose: '核对身份资源派发', logoMaster: 'approved.png',
      ...(framework === 'nsh.adapter' ? { brandSupportRoot: 'bifang' } : {}) }));
    const added = harness('add', '--root', root, '--request', request,
      ...selections.flatMap(id => ['--select', id]), '--apply');
    assert.deepEqual(fs.readFileSync(path.join(added.root, added.identityResources.logo.master)), master);
    assert.deepEqual(fs.readFileSync(path.join(added.root, logo)), expected);
    const creation = fs.readFileSync(path.join(added.root, '.harness/creation.json'), 'utf8');
    assert.ok(!creation.includes(scratch));
    if (framework === 'nsh.adapter') assert.equal(added.identityResources.brandSupport.source, 'bifang');
  }
});

test('root development scripts dispatch to the registered member directory and propagate exit status', {
  skip: process.platform === 'win32',
}, t => {
  const { scratch, root, harness, manifest, member } = fixture(t);
  harness('create', '--root', root, '--apply');
  harness('add', ...member('api', '业务接口', '提供管理业务 API', 'go-server.adapter', ['server']), '--apply');
  harness('add', ...member('desktop', 'NSH 桌面', '用于管理业务', 'nsh.desktop', ['macos']), '--apply');
  const tools = path.join(scratch, 'bin');
  fs.mkdirSync(tools);
  for (const tool of ['go', 'pnpm']) {
    fs.writeFileSync(path.join(tools, tool), '#!/usr/bin/env node\n' +
      'console.log(JSON.stringify({args:process.argv.slice(2), cwd:process.cwd(), rust:process.env.RUST_BACKTRACE, ' +
      'stage:process.env.BIFANG_STAGE, app:process.env.APP_ENV}));\n' +
      'process.exitCode=Number(process.env.BIFANG_TEST_EXIT ?? 0);\n', { mode: 0o755 });
  }
  const runner = path.join(root, '.harness/run-workspace.mjs');
  const launch = (args, override = {}) => spawnSync(process.execPath, [runner, ...args], { cwd: root, encoding: 'utf8',
    env: { ...process.env, PATH: tools + path.delimiter + process.env.PATH, ...override } });
  const listing = launch(['list']);
  assert.equal(listing.status, 0, listing.stderr);
  assert.match(listing.stdout, /api\/[\s\S]+提供管理业务 API[\s\S]+Go \/ Gin[\s\S]+desktop\//u);
  assert.match(launch(['dev']).stderr, /请选择要启动或测试的项目 ID/u);

  const api = launch(['dev', 'api'], { BIFANG_STAGE: 'release', APP_ENV: 'prod', BIFANG_TEST_EXIT: '23' });
  assert.equal(api.status, 23, api.stderr);
  assert.deepEqual(JSON.parse(api.stdout).args, ['run', './cmd/server']);
  assert.equal(JSON.parse(api.stdout).cwd, path.join(root, 'api/api_server'));
  assert.equal(JSON.parse(api.stdout).stage, 'dev');
  assert.equal(JSON.parse(api.stdout).app, 'dev');
  const desktop = launch(['debug', 'desktop'], { RUST_BACKTRACE: 'full', APP_ENV: 'fixture' });
  assert.equal(desktop.status, 0, desktop.stderr);
  assert.deepEqual(JSON.parse(desktop.stdout), {
    args: ['run', 'dev:desktop'], cwd: path.join(root, 'desktop'), rust: 'full', stage: 'dev', app: 'fixture',
  });
  assert.equal(manifest().projects[1].development[0].id, 'nsh-desktop');
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(packageJson.scripts.dev, 'node .harness/run-workspace.mjs dev');
  assert.equal(packageJson.scripts.test, 'node .harness/run-workspace.mjs test');
  const config = path.join(root, 'api/.harness/stages.json');
  const go = JSON.parse(fs.readFileSync(config, 'utf8')).test.unit[0];
  assert.equal(go.reporter, 'go-json');
  fs.writeFileSync(path.join(tools, 'go'), '#!/usr/bin/env node\n' +
    'if (process.env.BIFANG_STAGE !== "test" || process.env.APP_ENV !== "test") process.exit(32);\n' +
    'console.log(JSON.stringify({ Action: "pass", Test: "TestFixture" }));\n', { mode: 0o755 });
  const tested = launch(['test', 'api']);
  assert.equal(tested.status, 0, tested.stderr);
  assert.deepEqual(JSON.parse(tested.stdout), { stage: 'test', results: [{ capability: 'go-server.adapter', passed: 1 }] });
});
