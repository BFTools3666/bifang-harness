import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { queryKnowledge } from '../scripts/harness.mjs';
import { loadProjectDetectors, scanProject } from '../scripts/project-scan.mjs';
import { findCargoTargetOverrides, findPythonUsage } from '../scripts/script-policy.mjs';
import { engineFile as engine, harnessJson as harness, runHarness as run, temporaryDirectory, testCatalog } from './workspace.mjs';
import { createLogoFixture } from './logo-fixture.mjs';

const temporary = t => temporaryDirectory(t, 'bifang-arch-test-');

function runRaw(args, cwd) {
  return spawnSync(process.execPath, [engine, ...args], { cwd, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
}


test('pre-sync discover searches built-in and external pack summaries without synced cache', async t => {
  const cache = path.join(temporary(t), 'cold-cache');
  const nshRelease = JSON.parse(fs.readFileSync(new URL('../scripts/catalog.json', import.meta.url), 'utf8'))
    .externalPacks.nsh.keywords.find(word => /^NSH \d+\.\d+\.\d+$/u.test(word));
  assert.ok(nshRelease, 'NSH catalog must include the full release version');
  for (const query of [nshRelease, nshRelease.replace(' ', ''), '升级NSH到' + nshRelease.slice(4),
    '升级NSH相关知识到' + nshRelease.slice(4), '升级NSH知识库 到' + nshRelease.slice(4),
    'contextMenu', 'smoothWheel', 'Notifications.show', 'updater.replaces', 'fs/promises', 'FileDialog.openFolder', 'ShortcutInput', 'AlertDialog.show', 'nsh symbolicate', 'nshpkg --previous-package']) {
    const nsh = await queryKnowledge('discover', '--query', query, '--cache-dir', cache);
    assert.ok(nsh.matches.some(item => item.id === 'nsh.adapter' && item.synced === false), query);
  }

  const rust = runRaw(['discover', '--pack', 'rust-server', '--query', 'Axum', '--cache-dir', cache]);
  assert.equal(rust.status, 0, rust.stderr);
  const [rustPack] = JSON.parse(rust.stdout).matches;
  assert.equal(rustPack.id, 'rust-server.adapter');
  assert.equal(rustPack.pack, 'rust-server');
  assert.equal(rustPack.synced, false);
  assert.equal(rustPack.syncCommand, 'node scripts/harness.mjs packs sync --pack rust-server');
  for (const query of ['Docker 搭建 Redis', '本地 OSS 模拟器', 'oss-emulator']) {
    const result = await queryKnowledge('discover', '--query', query, '--cache-dir', cache);
    assert.ok(result.matches.some(item => item.id === 'rust-server.adapter' && item.synced === false), query);
  }
  const rustStandards = runRaw(['discover', '--query', 'Rust 技术标准', '--cache-dir', cache]);
  assert.equal(rustStandards.status, 0, rustStandards.stderr);
  const standardsMatches = JSON.parse(rustStandards.stdout).matches;
  assert.ok(standardsMatches.some(item => item.pack === 'rust' && item.synced === false));
  assert.ok(standardsMatches.some(item => item.id === 'rust-server.adapter' && item.synced === false));
  for (const term of ['SeaQuery', 'Rustls']) {
    const result = runRaw(['discover', '--query', term, '--cache-dir', cache]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).matches.map(item => item.pack).sort(), ['rust', 'rust-server']);
  }
  const rustTopics = runRaw(['discover', '--pack', 'rust-server', '--query', '事务发件箱 上游超时', '--cache-dir', cache]);
  assert.equal(rustTopics.status, 0, rustTopics.stderr);
  assert.ok(JSON.parse(rustTopics.stdout).matches.some(item => item.id === 'rust-server.adapter' && item.synced === false));
  const rustRecovery = runRaw(['discover', '--pack', 'rust-server', '--query', 'Webhook 备份还原', '--cache-dir', cache]);
  assert.equal(rustRecovery.status, 0, rustRecovery.stderr);
  assert.ok(JSON.parse(rustRecovery.stdout).matches.some(item => item.pack === 'rust-server' && item.synced === false));

  const release = runRaw(['discover', '--pack', 'release', '--query', '修复 PR', '--cache-dir', cache]);
  assert.equal(release.status, 0, release.stderr);
  const [releasePack] = JSON.parse(release.stdout).matches;
  assert.equal(releasePack.id, 'release');
  assert.equal(releasePack.synced, false);
  assert.ok(!fs.existsSync(cache), 'pre-sync discover must not mutate cache');
});

test('retired packs cannot be rediscovered, synced or loaded through saved selections', async t => {
  const dir = temporary(t);
  const cache = path.join(dir, 'empty-cache');
  const selection = path.join(dir, 'selection.json');
  for (const pack of ['go-server', 'tauri']) {
    // An old or damaged checkout must never even have its manifest opened.
    fs.mkdirSync(path.join(dir, 'bifang-skills-for-' + pack));
    const id = pack + '.adapter';
    fs.writeFileSync(selection, JSON.stringify({ schemaVersion: 1, selected: [id] }));
    assert.match(runRaw(['plan', '--select', id, '--packs-dir', dir]).stderr, /未知能力 /u);
    assert.match(runRaw(['load', '--selection', selection, '--packs-dir', dir]).stderr, /未知能力 /u);
    assert.match(runRaw(['packs', 'sync', '--pack', pack, '--cache-dir', cache]).stderr, /未登记的能力包/u);
    assert.match(runRaw(['discover', '--pack', pack, '--packs-dir', dir]).stderr, /未知能力包/u);
  }
  const map = runRaw(['map', '--packs-dir', dir]);
  assert.equal(map.status, 0, map.stderr);
  assert.doesNotMatch(map.stdout, /go-server|tauri/iu);
  for (const query of ['Tauri', 'Go Server', 'Go', 'Gin']) {
    assert.deepEqual((await queryKnowledge('discover', '--query', query, '--cache-dir', cache)).matches, []);
    assert.deepEqual(harness('discover', '--query', query).matches, []);
  }
  assert.ok(!fs.existsSync(cache));
});

test('adding a client never opts into a retired backend recorded by an older workspace', t => {
  const root = temporary(t);
  const backend = { member: 'api', baseUrls: { dev: 'http://127.0.0.1:8080' } };
  const member = { id: 'api', directory: 'api', name: 'API', purpose: 'Fixture', technologies: [], development: [] };
  fs.mkdirSync(path.join(root, '.harness'));
  fs.writeFileSync(path.join(root, '.harness/run-workspace.mjs'), '');
  fs.writeFileSync(path.join(root, 'workspace.json'), JSON.stringify({
    schemaVersion: 1, name: 'Example', repository: 'monorepo', backend, projects: [member],
  }));
  const state = path.join(root, 'api/.harness');
  fs.mkdirSync(path.join(state, 'bifang'), { recursive: true });
  const adapter = { capability: 'go-server.adapter' };
  for (const verified of [[adapter], [adapter, { capability: 'qa.verify' }], null]) {
    if (verified) fs.writeFileSync(path.join(state, 'creation.json'), JSON.stringify({ verified }));
    else {
      fs.unlinkSync(path.join(state, 'creation.json'));
      fs.writeFileSync(path.join(state, 'bifang/capabilities.json'), JSON.stringify({ selected: [adapter.capability] }));
    }
    const form = harness('form', 'add', '--workspace-members', '--phase', 'details', '--select', 'react-web.adapter', '--root', root);
    const mode = form.forms[0].fields.find(field => field.id === 'serverMode');
    assert.equal(mode.default, 'none');
    assert.deepEqual(mode.options.map(option => option.value), ['none', 'existing']);
    assert.deepEqual(form.workspaceBackend.baseUrls, backend.baseUrls);
  }
});

test('plasmo storage requires its adapter and browser storage is decoupled from the API contract', () => {
  const plasmoStorage = harness('plan', '--select', 'plasmo-extension.browser-storage');
  assert.ok(plasmoStorage.steps.some(step => step.id === 'plasmo-extension.adapter'));
  assert.ok(!plasmoStorage.steps.some(step => step.id === 'react.api-contract'));

  const reactStorage = harness('plan', '--select', 'react.browser-storage');
  assert.ok(reactStorage.steps.some(step => step.id === 'react.foundation'));
  assert.ok(!reactStorage.steps.some(step => step.id === 'react.api-contract'));
});

test('validate warns about Python while retaining catalog validation errors', t => {
  const dir = temporary(t);
  const makePack = (id, capability) => {
    const packRoot = path.join(dir, 'bifang-skills-for-' + id);
    const skillDir = path.join(packRoot, '.agents/skills/' + id + '-entry');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), `---\nname: ${id}-entry\ndescription: Fixture ${id}.\n---\n# ${id}\n`);
    fs.writeFileSync(path.join(packRoot, 'pack.json'), JSON.stringify({
      schemaVersion: 1, id, title: id,
      capabilities: [{ id: `${id}.entry`, title: id, phase: 'implement', skill: `.agents/skills/${id}-entry/SKILL.md`, ...capability }],
    }));
  };
  makePack('alpha', { conflicts: ['beta.entry'] });
  makePack('beta', {});
  const helper = path.join(dir, 'bifang-skills-for-beta', '.agents', 'skills', 'beta-entry', 'helper.py');
  fs.writeFileSync(helper, '');
  const asymmetric = runRaw(['validate', '--packs-dir', dir]);
  assert.equal(asymmetric.status, 1);
  assert.match(asymmetric.stderr, /conflicts 声明不对称/u);

  makePack('beta', { conflicts: ['alpha.entry'] });
  const conflict = runRaw(['plan', '--packs-dir', dir, '--select', 'alpha.entry', '--select', 'beta.entry']);
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /alpha\.entry 与 beta\.entry 互斥/u);
  const workflow = path.join(dir, 'bifang-skills-for-alpha', '.agents', 'skills', 'alpha-entry', 'workflow.yml');
  fs.writeFileSync(workflow, 'steps:\n  - uses: actions/' + 'setup-python@v5\n');
  const warned = runRaw(['validate', '--packs-dir', dir]);
  assert.equal(warned.status, 0, warned.stderr);
  assert.equal(JSON.parse(warned.stdout).valid, true);
  assert.match(warned.stderr, /\[警告\].*Python/u);
  assert.match(warned.stderr, /建议清理.*迁移到 Node\.js/u);
  assert.ok(warned.stderr.includes(helper), warned.stderr);
  assert.ok(warned.stderr.includes(workflow + ':2'), warned.stderr);

  fs.unlinkSync(helper);
  fs.unlinkSync(workflow);
  const clean = runRaw(['validate', '--packs-dir', dir]);
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(clean.stderr, '');
  assert.equal(clean.stdout, warned.stdout);
});

test('script policy catches executable dependencies in scripts, templates, workflows and docs', t => {
  const dir = temporary(t);
  const interpreter = 'python3';
  const legacyHelper = 'tool.py';
  const snippets = [
    ['helper', '#!/usr/bin/env -S ' + interpreter + ' -u'],
    ['helper.cmd', ['py', '-3', legacyHelper].join(' ')],
    ['helper.mjs', `spawnSync(\n  '${interpreter}', args);`],
    ['generator.mjs', `fs.writeFileSync(path.join(root, '${legacyHelper}'), source);`],
    ['package.json', JSON.stringify({ scripts: { test: interpreter + ' tools/check' } })],
    ['Dockerfile', 'RUN apt-get install -y ' + interpreter],
    ['workflow.yml', 'steps:\n  - uses: actions/' + 'setup-python@v5'],
    ['SKILL.md', ['~~~' + interpreter, 'pass', '~~~'].join('\n')],
    ['README.md', ['~~~sh', interpreter + ' tools/check', '~~~'].join('\n')],
    ['requirements-dev.txt', ''],
    ['helper.py.template', ''],
    ['requirements.txt.template', ''],
    ['pyproject.toml.tmpl', ''],
  ];
  for (const [name, contents] of snippets) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, contents);
    assert.deepEqual([...findPythonUsage(dir)].map(item => item.file), [file], name);
    fs.unlinkSync(file);
  }
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ language: 'Python', scripts: { test: 'node --test' } }));
  fs.writeFileSync(path.join(dir, 'README.md'), 'Python 项目可按清单名称识别。\n');
  fs.writeFileSync(path.join(dir, 'scan.mjs'), "const marker = 'pyproject.toml';\n");
  assert.deepEqual([...findPythonUsage(dir)], []);
});

test('validate blocks unauthorized Rust build target directory overrides in helper scripts and configs', t => {
  const dir = temporary(t);
  const packRoot = path.join(dir, 'bifang-skills-for-alpha');
  const skillDir = path.join(packRoot, '.agents/skills/alpha-entry');
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: alpha-entry\ndescription: Fixture alpha.\n---\n# alpha\n');
  fs.writeFileSync(path.join(packRoot, 'pack.json'), JSON.stringify({
    schemaVersion: 1, id: 'alpha', title: 'alpha',
    capabilities: [{ id: 'alpha.entry', title: 'alpha', phase: 'implement', skill: '.agents/skills/alpha-entry/SKILL.md' }],
  }));

  const violations = [
    ['scripts/build.mjs', "process.env.CARGO_TARGET_DIR = './target';\n"],
    ['scripts/env-obj.mjs', "spawnSync('cargo', ['build'], { env: { ...process.env, CARGO_BUILD_TARGET_DIR: '/tmp/x' } });\n"],
    ['scripts/flag.mjs', "spawnSync('cargo', ['build', '--target-dir', './out']);\n"],
    ['scripts/cfg.sh', "#!/usr/bin/env sh\ncargo build --config build.target-dir=\"local\"\n"],
    ['package.json', JSON.stringify({ scripts: { build: 'CARGO_TARGET_DIR=./target cargo build' } })],
    ['.cargo/config.toml', '[build]\ntarget-dir = "local-target"\n'],
    ['ci.yml', 'env:\n  CARGO_BUILD_BUILD_DIR: /tmp/build\n'],
    ['.cargo/config.toml.template', '[build]\ntarget-dir = "local-target"\n'],
    ['assets/cargo-config.toml', '[build]\nbuild-dir = "local-build"\n'],
    ['assets/test/gen.sh', 'export CARGO_TARGET_DIR=./out\n'],
    ['assets/package.json.template', JSON.stringify({ scripts: { build: 'cargo build --target-dir out' } })],
    ['assets/build.config.json', JSON.stringify({ build: { beforeBuildCommand: 'CARGO_TARGET_DIR=out cargo build' } })],
    ['.agents/skills/alpha-entry/references/build.md', '# Build\n\n~~~sh\ncargo build --target-dir out\n~~~\n'],
  ];
  for (const [relative, content] of violations) {
    const file = path.join(packRoot, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    assert.ok([...findCargoTargetOverrides(packRoot)].some(hit => hit.relative === relative), relative);
    const failed = runRaw(['validate', '--packs-dir', dir]);
    assert.equal(failed.status, 1, relative + ' must block validate');
    assert.match(failed.stderr, /私自修改 Rust 构建目录/u);
    fs.unlinkSync(file);
  }

  // 只读读取环境变量与注释不触发误报。
  const safe = path.join(packRoot, 'scripts/check.mjs');
  fs.mkdirSync(path.dirname(safe), { recursive: true });
  fs.writeFileSync(safe, "if (!process.env.CARGO_TARGET_DIR) console.log('ok');\n");
  fs.writeFileSync(path.join(packRoot, 'README.md'), '辅助脚本不得使用 `--target-dir` 或设置 `CARGO_TARGET_DIR`。\n');
  assert.deepEqual([...findCargoTargetOverrides(packRoot)], []);
  const clean = runRaw(['validate', '--packs-dir', dir]);
  assert.equal(clean.status, 0, clean.stderr);
});

test('project adapters expose hooks.detect and validateOptions catches invalid options at preview time', async t => {
  const catalog = testCatalog();
  const detectors = await loadProjectDetectors(catalog);
  for (const { id, projectEntry } of catalog.capabilities.values()) {
    if (!projectEntry) continue;
    assert.ok(detectors.has(id), 'missing detector for ' + id);
  }
  const scratch = temporary(t);
  const request = path.join(scratch, 'request.json');
  const logo = createLogoFixture(scratch);
  const checkRejected = (id, platforms, adapterOptions, pattern, extra = {}) => {
    const root = path.join(scratch, 'preview_reject_' + id.replace(/[^a-z0-9]/gu, '_'));
    fs.writeFileSync(request, JSON.stringify({
      projectId: path.basename(root), nameZh: '预览校验', nameEn: 'Preview Check', owner: 'Tester',
      targetPlatforms: platforms, adapterOptions, ...logo, ...extra,
    }));
    const result = run(['create', '--root', root, '--request', request, '--select', id]);
    assert.equal(result.status, 1, id + ' should fail at preview');
    assert.match(result.stderr, pattern);
    assert.ok(!fs.existsSync(root));
  };

  checkRejected('react-web.adapter', ['web'], { 'react-web': { serverMode: 'existing' } }, /需要 devBaseUrl/u);
  checkRejected('react-web.adapter', ['web'], { 'react-web': { serverMode: 'existing', devBaseUrl: 'not-a-url' } }, /HTTP\(S\) 地址/u);
  checkRejected('react-web.adapter', ['web'], { 'react-web': { primaryColor: 'blue' } }, /#RRGGBB/u);
  checkRejected('plasmo-extension.adapter', ['extension'], {}, /未提供目标平台：extension/u);
  // 后端参数由 Harness 统一校验，各端收到的只有规范化后的 { serverMode, baseUrls }。
  for (const [id, platforms, pack] of [['react-web.adapter', ['web'], 'react-web'],
    ['nsh.web', ['web'], 'nsh'], ['plasmo-extension.adapter', ['chrome-mv3'], 'plasmo-extension']]) {
    checkRejected(id, platforms, { [pack]: { serverMode: 'existing', devBaseUrl: 'https://token@server.test' } }, /HTTP\(S\) 地址/u);
    checkRejected(id, platforms, { [pack]: { serverMode: 'existing', devBaseUrl: 'https://dev.example.test',
      releaseBaseUrl: 'http://api.example.test' } }, /releaseBaseUrl 的远端地址须使用 HTTPS/u);
    checkRejected(id, platforms, { [pack]: { devBaseUrl: 'http://localhost:8080' } }, /serverMode=none 不能配置服务地址/u);
    checkRejected(id, platforms, { [pack]: { serverMode: 'create' } }, /serverMode=create 需要同批选择后端适配器/u);
  }
  checkRejected('rust-server.adapter', ['server'], { 'rust-server': { serverMode: 'none' } }, /rust-server 不接受后端参数/u);
  checkRejected('plasmo-extension.adapter', ['chrome-mv3'], {}, /最多 75 个字符/u, { nameEn: 'A'.repeat(76) });
  checkRejected('rust-server.adapter', ['server'], { 'rust-server': { serverDatabase: 'oracle' } }, /serverDatabase/u);
  checkRejected('nsh.web', ['web'], { nsh: { sidebarMode: 'compact' } }, /desktop|sidebarMode/u);
  checkRejected('react-web.adapter', ['web'], {}, /nameEn 应为英文名称/u, { nameEn: '纯中文名称' });

  const serverDir = path.join(scratch, 'server-sample');
  fs.mkdirSync(path.join(serverDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(serverDir, 'Cargo.toml'), '[package.metadata.bifang-harness]\nadapter = "rust-server"\n');
  fs.writeFileSync(path.join(serverDir, 'src/main.rs'), 'fn main() {}\n');
  const scan = scanProject(serverDir, detectors);
  assert.deepEqual(scan.projects[0].candidates.map(c => c.id), ['rust-server.adapter']);
});

test('form stability: release sub-schema, derived base fields, CLI guards, and upgrade --deselect', t => {
  const scratch = temporary(t);
  const base = harness('form', 'create', '--workspace-members');
  assert.equal(base.fields.find(f => f.id === 'projectId').derived, true);
  assert.equal(base.fields.find(f => f.id === 'nameEn').derived, true);

  assert.match(run(['form', 'create', '--phase', 'base', '--select', 'rust-server.adapter']).stderr, /不接受 --select/u);
  assert.match(run(['form', 'create', '--root', path.join(scratch, '中文路径', 'app')]).stderr, /不能包含汉字/u);

  const release = harness('form', 'release', '--select', 'react-web.adapter');
  const [channel, remote, branch] = release.fields;
  assert.deepEqual([channel.id, channel.required, channel.options], ['channel', true, ['test', 'beta', 'release']]);
  assert.deepEqual([remote.id, remote.required, remote.derived], ['remote', false, true]);
  assert.deepEqual([branch.id, branch.required, branch.options], ['branch', false, ['main', 'master']]);
  assert.ok(!release.fields.some(field => ['notes', 'after'].includes(field.id)));

  // Create a workspace with react-web + optional list-view, then verify scope selection and upgrade --deselect.
  const ws = path.join(scratch, 'dynamic-ws');
  const request = path.join(scratch, 'ws-request.json');
  fs.writeFileSync(request, JSON.stringify({
    projectId: 'demo', nameZh: '动态演进', nameEn: 'Dynamic Demo', owner: 'Tester',
    adapterPlatforms: { 'react-web': ['web'] },
    ...createLogoFixture(scratch),
  }));
  harness('create', '--workspace-members', '--root', ws, '--request', request,
    '--select', 'react-web.adapter', '--select', 'react-web.list-view', '--apply');

  const memberDir = path.join(ws, 'demo_web');
  assert.ok(!fs.existsSync(path.join(memberDir, 'LICENSE.zh-CN.md')));
  assert.ok(!fs.existsSync(path.join(memberDir, 'LICENSE.en.md')));
  const policy = fs.readFileSync(path.join(memberDir, 'docs/AGENT_POLICY.md'), 'utf8');
  assert.doesNotMatch(policy, /superpowers|task_worktrees|parallel_worktree_subagents/u);
  assert.match(policy, /完成 Git 同步后结束/u);
  assert.match(policy, /`branch start`，同时将本地主分支与远端对齐/u);
  const workspaceInstructions = fs.readFileSync(path.join(ws, 'AGENTS.md'), 'utf8');
  assert.match(workspaceInstructions, /`branch start` 从远端主分支创建对应分支，同时将本地主分支与远端对齐/u);
  for (const instructions of [policy, workspaceInstructions]) {
    assert.match(instructions, /qa\.verify/u);
    assert.match(instructions, /--task <业务描述>/u);
    assert.match(instructions, /`push` 同步主分支.*推送工作分支、创建或更新 PR 并尝试自动合并/u);
    assert.match(instructions, /遇到已有草稿 PR 或无法确认状态时，停止推送，保留原 PR 和工作分支/u);
    assert.match(instructions, /PR 的创建与合并不经过 GitHub Actions 或其他 CI\/CD.*禁止使用 `gh pr merge --auto`/u);
  }
  assert.match(workspaceInstructions, /最新远端 `main` 或 `master`.*`test`、`beta` 或 `release`/u);
  assert.match(workspaceInstructions, /建 `fixed` 分支.*推送、创建 PR 并尝试自动合并.*切回主分支并清理业务分支/u);
  assert.match(workspaceInstructions, /仅在用户明确要求打包时，从已发布标签/u);

  const unscoped = harness('form', 'release', '--root', ws);
  assert.deepEqual(unscoped.fields.map(field => field.id), ['projects']);
  assert.deepEqual(unscoped.fields[0].options.map(option => option.value), ['demo_web']);
  assert.ok(!Object.hasOwn(unscoped.fields[0], 'default'));

  const deselectCore = run(['upgrade', '--root', ws, '--project', 'demo_web', '--deselect', 'react-web.adapter']);
  assert.equal(deselectCore.status, 1);
  assert.match(deselectCore.stderr, /不能通过 --deselect 移除项目的核心适配器/u);

  const preview = harness('upgrade', '--root', ws, '--project', 'demo_web', '--deselect', 'react-web.list-view');
  assert.deepEqual(preview.removedCapabilities, ['react-web.list-view']);
  assert.ok(!preview.selection.includes('react-web.list-view'));

  const applied = harness('upgrade', '--root', ws, '--project', 'demo_web',
    '--deselect', 'react-web.list-view', '--apply', preview.sha256);
  assert.equal(applied.status, 'applied');
  assert.ok(!applied.verification.skills.includes('react-web.list-view'));
  const scoped = harness('load', '--root', ws, '--project', 'demo_web', '--role', 'tester', '--task', '列表验收 小字看不清 焦点丢失 交互验收');
  assert.deepEqual(scoped.steps.filter(step => step.id === 'qa.verify').map(step => step.explicit), [false]);
  assert.ok(!scoped.steps.some(step => step.id === 'react.list-page'));
  assert.ok(scoped.taskGuides.some(guide => guide.file ===
    path.join(memberDir, '.harness/bifang/skills/bifang-ui-foundation/references/data-grid.md')));
  for (const name of ['color-and-contrast.md', 'interaction-and-motion.md', 'interaction-continuity.md']) {
    const guide = scoped.taskGuides.find(item => path.basename(item.file) === name);
    assert.ok(guide?.file.startsWith(path.join(memberDir, '.harness/bifang/skills/')), name);
    assert.equal(guide.content, fs.readFileSync(guide.file, 'utf8'));
  }
  const verified = harness('verify', '--root', ws, '--project', 'demo_web');
  assert.equal(verified.evidence[0].capability, 'react-web.adapter');
});

test('packs status and packs sync support Monorepo --root --project and minimal per-member packSources', t => {
  const scratch = temporary(t);
  const ws = path.join(scratch, 'monorepo-packs');
  const request = path.join(scratch, 'request.json');
  fs.writeFileSync(request, JSON.stringify({
    projectId: 'mono', nameZh: '按需锁定', nameEn: 'Scoped Lock', owner: 'Tester',
    adapterPlatforms: { 'rust-server': ['server'] },
    ...createLogoFixture(scratch),
  }));
  harness('create', '--workspace-members', '--root', ws, '--request', request, '--select', 'rust-server.adapter', '--apply');

  // Calling packs status on Workspace root without --project reports helpful error.
  const noProject = runRaw(['packs', 'status', '--root', ws]);
  assert.equal(noProject.status, 1);
  assert.match(noProject.stderr, /请用 --project 指定本轮 Workspace 成员/u);

  // --project reaches the member layer. --packs-dir creation records no packSources; cache creation records the
  // member's minimal set; the exit code then reflects only whether some remote was unreachable.
  const withProject = runRaw(['packs', 'status', '--root', ws, '--project', 'mono_server']);
  if (process.env.BIFANG_TEST_PACKS_DIR) {
    assert.equal(withProject.status, 1);
    assert.match(withProject.stderr, /尚未记录能力包版本/u);
  } else {
    const { packs } = JSON.parse(withProject.stdout);
    assert.equal(withProject.status, packs.some(pack => pack.status === 'unreachable') ? 1 : 0, withProject.stderr);
    const ids = packs.map(pack => pack.id);
    assert.ok(ids.includes('rust-server') && ids.includes('git'), ids.join(','));
    assert.ok(!ids.includes('react-web') && !ids.includes('nsh'), ids.join(','));
  }
});
