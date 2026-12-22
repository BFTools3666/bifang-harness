import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { hook } from '../scripts/lifecycle-io.mjs';
import { loadProjectDetectors, scanProject } from '../scripts/project-scan.mjs';
import { planSelection } from '../scripts/selection.mjs';
import { planWorkspaceAgentRules } from '../scripts/workspace-agent-rules.mjs';
import { createLogoFixture } from './logo-fixture.mjs';
import { engineArgs, engineFile, resource, testCatalog } from './workspace.mjs';

const layer = '.harness/bifang';

function fixture(t, name) {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-adoption-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const root = path.join(directory, name);
  fs.mkdirSync(root);
  return root;
}

function write(root, relative, contents = '') {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof contents === 'string' ? contents : JSON.stringify(contents) + '\n');
  return file;
}

function invoke(command, root, ...args) {
  return invokeFrom(path.dirname(root), command, root, ...args);
}

function invokeFrom(cwd, command, root, ...args) {
  return spawnSync(process.execPath, [engineFile, ...engineArgs([command, '--root', root, ...args])],
    { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
}

function output(command, root, ...args) {
  const { status, stdout, stderr, error } = invoke(command, root, ...args);
  assert.equal(status, 0, stderr || error?.message);
  return stdout;
}

function run(command, root, ...args) {
  return JSON.parse(output(command, root, ...args));
}

function fails(command, root, pattern, ...args) {
  const result = invoke(command, root, ...args);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, pattern);
}

function web(root, member, { entry = true, scripts = {}, manager = 'pnpm' } = {}) {
  const file = name => path.posix.join(member, name);
  write(root, file('package.json'), {
    name: 'legacy-web', version: '1.2.3', packageManager: manager + '@10.0.0',
    dependencies: { react: '^19.0.0' }, devDependencies: { vite: '^7.0.0' },
    scripts: { dev: 'vite', build: 'vite build', test: 'vitest run', ...scripts },
  });
  if (manager === 'pnpm') write(root, file('pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
  else write(root, file('package-lock.json'), { lockfileVersion: 3 });
  for (const name of ['index.html', 'vite.config.ts', ...(entry ? ['src/main.tsx'] : [])]) write(root, file(name));
}

test('a mixed project is scanned before approval and evidence changes invalidate the same Plan', t => {
  const root = fixture(t, 'existing_product');
  const frontend = 'existing_product_web';
  const backend = 'existing_product_server';
  const sentinel = path.join(root, 'executed-target-script');
  web(root, frontend, { scripts: { dev: 'node -e ' + JSON.stringify(
    'require("node:fs").writeFileSync(' + JSON.stringify(sentinel) + ', "")') } });
  write(root, backend + '/go.mod', 'module example.invalid/service\n\nrequire github.com/gin-gonic/gin v1.12.0\n');
  for (const file of ['cmd/server/main.go', 'configs/config.yaml', 'internal/api/router.go']) write(root, backend + '/' + file);
  const projectRules = '# Existing project rules\n';
  const nestedRule = frontend + '/src/build/aGeNtS.md';
  const duplicateRule = backend + '/internal/AGENTS.md';
  const nestedRules = '# Existing frontend rules\n\nKeep the frontend route documentation current.\n';
  write(root, 'AGENTS.md', projectRules);
  write(root, nestedRule, nestedRules);
  write(root, duplicateRule, nestedRules);
  const dependencyRule = 'node_modules/external/AGENTS.md';
  write(root, dependencyRule, 'Dependency rules stay inside their package.\n');
  const outputRule = frontend + '/dist/AGENTS.md';
  const outputRules = 'Generated distribution rules stay in the output.\n';
  write(root, outputRule, outputRules);
  const initial = run('upgrade', root, '--adopt');
  assert.equal(initial.status, 'preview');
  assert.equal(initial.mode, 'adapter');
  assert.deepEqual(initial.scan.projects.map(item => item.directory), [backend, frontend]);
  assert.ok(initial.scan.projects.find(item => item.directory === frontend).technologies.includes('React'));
  assert.ok(initial.packSources?.some(item => item.id === 'react-web') || process.env.BIFANG_TEST_PACKS_DIR);
  assert.ok(initial.operations.some(item => item.path === 'inventory.json' && item.action === 'add'));
  for (const expectedPath of ['AGENTS.md', nestedRule, duplicateRule]) {
    assert.equal(initial.framework.files.find(item => item.path === expectedPath)?.after, null);
  }
  assert.ok(!initial.framework.files.some(item => item.path === outputRule));
  assert.deepEqual(initial.decisions.map(item => [item.capability, item.status]), [
    ['go-server.adapter', 'selected'], ['react-web.adapter', 'selected'],
  ]);
  assert.equal(initial.lifecycle.find(item => item.capability === 'go-server.adapter').package.length, 0);
  assert.equal(initial.lifecycle.find(item => item.capability === 'react-web.adapter').test, 'declared');
  const rendered = output('upgrade', root, '--adopt', '--format', 'markdown');
  assert.match(rendered, /既有项目接入 Plan/u);
  assert.match(rendered, /^- 生成 AGENTS\.md$/mu);
  assert.ok(rendered.includes(initial.sha256));
  assert.ok(rendered.includes(frontend + '/package.json'));
  assert.equal(fs.existsSync(path.join(root, '.harness')), false);

  write(root, frontend + '/pnpm-lock.yaml', "lockfileVersion: '9.0'\n# lockfile changed\n");
  fails('upgrade', root, /预览摘要不匹配/u, '--adopt', '--apply', initial.sha256);
  assert.equal(fs.existsSync(path.join(root, '.harness')), false);
  const approved = run('upgrade', root, '--adopt');
  const applied = run('upgrade', root, '--adopt', '--apply', approved.sha256);
  const member = path.join(root, 'existing_product');
  assert.equal(applied.root, member);
  assert.equal(applied.migration.workspaceRoot, root);
  assert.equal(applied.migration.action, 'wrap');
  assert.equal(applied.verification.inventorySha256, approved.after);
  assert.equal(applied.verification.adapters.length, 2);
  assert.equal(fs.existsSync(path.join(member, 'AGENTS.md')), false);
  assert.equal(fs.existsSync(path.join(member, nestedRule)), false);
  assert.equal(fs.existsSync(path.join(member, duplicateRule)), false);
  assert.ok(fs.existsSync(path.join(member, dependencyRule)));
  assert.equal(fs.readFileSync(path.join(member, outputRule), 'utf8'), outputRules);
  const centralized = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  assert.ok(centralized.includes(projectRules));
  assert.ok(centralized.includes('existing_product/' + nestedRule));
  assert.ok(centralized.includes('existing_product/' + duplicateRule));
  assert.equal(centralized.split(nestedRules).length, 2);
  assert.doesNotMatch(centralized, /Dependency rules stay inside their package/u);
  assert.ok(!centralized.includes(outputRules));
  assert.equal(fs.existsSync(sentinel), false);
  assert.ok(fs.existsSync(path.join(member, layer, 'SKILLS.md')));
  const upgrade = run('upgrade', member);
  assert.equal(upgrade.action, 'upgrade');
  assert.deepEqual(upgrade.operations, []);
  assert.ok(!upgrade.migration.workspaceFiles.some(item => item.path === 'AGENTS.md'));
  assert.deepEqual(upgrade.selection, applied.selection);
  assert.ok(upgrade.scan.evidence.find(file => file.path === frontend + '/pnpm-lock.yaml').sha256);
  assert.match(output('upgrade', member, '--format', 'markdown'), /^# 下游项目升级 Plan/u);
});

test('Go adoption fingerprints the Node packaging entry without executing it', t => {
  const root = fixture(t, 'existing_go_server');
  write(root, 'go.mod', 'module example.invalid/service\n\nrequire github.com/gin-gonic/gin v1.12.0\n');
  for (const file of ['cmd/server/main.go', 'configs/config.yaml', 'internal/api/router.go']) write(root, file);
  const nodeEntry = 'scripts/harness-release.mjs';
  const sentinel = path.join(root, 'executed-packaging-script');
  const script = "import fs from 'node:fs';\nfs.writeFileSync(" + JSON.stringify(sentinel) + ", '');\n";
  write(root, nodeEntry, script);

  const preview = () => run('upgrade', root, '--adopt');
  const fingerprint = (plan, file) => plan.scan.evidence.find(item => item.path === file)?.sha256;
  const assertPackaging = plan => {
    assert.equal(plan.status, 'preview');
    const lifecycle = plan.lifecycle.find(item => item.capability === 'go-server.adapter');
    assert.deepEqual(lifecycle.version, ['go-server.adapter']);
    assert.deepEqual(lifecycle.package, ['go-server.package']);
  };
  const node = preview();
  assertPackaging(node);
  assert.match(fingerprint(node, nodeEntry), /^[a-f0-9]{64}$/u);

  write(root, nodeEntry, script + '// updated packaging code\n');
  const updated = preview();
  assert.notEqual(fingerprint(updated, nodeEntry), fingerprint(node, nodeEntry));
  assert.notEqual(updated.sha256, node.sha256);

  assert.equal(fs.existsSync(sentinel), false);
  assert.equal(fs.existsSync(path.join(root, '.harness')), false);
});

test('a standalone Cargo project gets structure review guidance during automatic adoption', t => {
  const root = fixture(t, 'legacy_cargo');
  write(root, 'Cargo.toml', '[package]\nname = "legacy_cargo"\nversion = "0.1.0"\n');
  write(root, 'src/lib.rs');
  const url = 'https://github.com/deterministic-machines/deslop-please';
  const listing = '# 能力地图\n\n[deslop-please](' + url + ') 诊断代码 module-cycle、tangle、field-leak、shallow-module。\n';
  write(root, 'AGENTS.md', listing);
  const preview = run('upgrade', root, '--adopt');
  assert.equal(preview.mode, 'workflow');
  assert.ok(preview.selection.includes('rust.best-practices'));
  // 无适配器的既有项目接入后也要能直接使用 branch 与 push。
  assert.ok(preview.selection.includes('git.release'));
  assert.ok(preview.framework.files.some(item => item.path === 'AGENTS.md' && item.after === null));
  const adopted = run('upgrade', root, '--adopt', '--apply', preview.sha256);
  const agents = path.join(root, 'AGENTS.md');
  const instructions = fs.readFileSync(agents, 'utf8');
  assert.ok(instructions.includes(listing));
  assert.match(instructions, /`deslop-please --lang rust`/u);
  assert.match(instructions, /SeaORM.*Entity.*SeaQuery.*SQLx.*Rustls/su);
  assert.equal(fs.existsSync(path.join(adopted.root, 'AGENTS.md')), false);

  const manual = '# Existing Rust rules\n\nUse [deslop-please](' + url + ') to review module structure.\n' +
    'Check layers for module-cycle and tangle. Encapsulate field-leak and shallow-module together.\n' +
    'Draw a diagram of the current and proposed module structure.\n';
  fs.writeFileSync(agents, manual);
  const upgrade = run('upgrade', adopted.root);
  assert.ok(upgrade.migration.workspaceFiles.some(item => item.path === 'AGENTS.md'));
  run('upgrade', adopted.root, '--apply', upgrade.sha256);
  const updated = fs.readFileSync(agents, 'utf8');
  assert.ok(updated.startsWith(manual));
  assert.equal(updated.split(url).length, 2);
  assert.match(updated, /SeaORM.*Entity.*SeaQuery.*SQLx.*Rustls/su);
  assert.ok(!run('upgrade', adopted.root).migration.workspaceFiles.some(item => item.path === 'AGENTS.md'));
});

test('an existing frontend can adopt the workflow and later enable its adapter', t => {
  const root = fixture(t, 'legacy_web');
  web(root, '.', { entry: false });
  write(root, 'node_modules/example/package.json', { dependencies: { plasmo: '*' } });
  write(root, 'target/example/package.json', { dependencies: { plasmo: '*' } });
  if (process.platform !== 'win32') fs.symlinkSync(path.dirname(root), path.join(root, 'outside'), 'dir');
  const preview = run('upgrade', root, '--adopt');
  assert.equal(preview.mode, 'workflow');
  assert.ok(preview.selection.includes('workflow.workspace'));
  assert.ok(preview.selection.includes('react.foundation'));
  assert.equal(preview.selection.includes('react-web.adapter'), false);
  assert.deepEqual(preview.scan.projects.map(project => project.directory), ['.']);
  assert.match(preview.decisions[0].reason, /src\/main\.tsx/u);
  const adopted = run('upgrade', root, '--adopt', '--apply', preview.sha256);
  assert.equal(adopted.verification.adapters.length, 0);
  assert.deepEqual(run('verify', adopted.root).evidence, []);

  write(adopted.root, 'src/main.tsx');
  const next = run('upgrade', adopted.root, '--select', 'react-web.adapter');
  assert.equal(next.mode, 'adapter');
  assert.deepEqual(next.addedCapabilities, ['react-web.adapter']);
  const applied = run('upgrade', adopted.root, '--select', 'react-web.adapter', '--apply', next.sha256);
  assert.equal(applied.verification.adapters[0].capability, 'react-web.adapter');
  assert.ok(applied.verification.skills.includes('react.foundation'));
  assert.equal(run('upgrade', adopted.root).mode, 'adapter');
});

test('the scan identifies desktop projects and incompatible package managers without forcing a host', t => {
  const root = fixture(t, 'legacy_suite');
  web(root, 'desktop', { manager: 'npm' });
  web(root, 'npm-website', { manager: 'npm' });
  write(root, 'desktop/src-tauri/tauri.conf.json', { identifier: 'com.example.desktop' });
  write(root, 'desktop/src-tauri/Cargo.toml', '[package]\nname = "desktop"\nversion = "0.1.0"\n');
  write(root, 'nsh-app/Cargo.toml', '[package]\nname = "existing_nsh"\nversion = "0.1.0"\n[dependencies]\nnsh-core = "0.9"\n');
  write(root, 'service/pyproject.toml', '[project]\nname = "existing_service"\n');
  const preview = run('upgrade', root, '--adopt');
  assert.equal(preview.status, 'needs-review');
  assert.match(preview.issues.join('\n'), /互斥宿主 tauri\.adapter 与 nsh\.adapter/u);
  assert.equal(preview.sha256, undefined);
  assert.deepEqual(preview.scan.projects.map(project => project.directory), ['desktop', 'npm-website', 'nsh-app', 'service']);
  const desktop = preview.scan.projects[0];
  assert.ok(desktop.technologies.includes('Tauri') && desktop.technologies.includes('React'));
  assert.deepEqual(desktop.candidates.map(candidate => candidate.id), ['tauri.adapter']);
  const standalone = run('upgrade', path.join(root, 'desktop'), '--adopt');
  assert.equal(standalone.mode, 'workflow');
  assert.ok(standalone.selection.includes('rust.best-practices'));
  assert.match(standalone.decisions[0].reason, /Cargo 工作区/u);
  const website = run('upgrade', path.join(root, 'npm-website'), '--adopt');
  assert.equal(website.mode, 'workflow');
  assert.match(website.decisions[0].reason, /npm.*pnpm/u);
  const service = run('upgrade', path.join(root, 'service'), '--adopt');
  assert.equal(service.mode, 'workflow');
  assert.deepEqual(service.scan.projects[0].technologies, ['Python']);
});

test('Plasmo preserves the configured browser target', t => {
  const root = fixture(t, 'legacy_extension');
  write(root, 'package.json', { name: 'legacy-extension', version: '1.2.3', packageManager: 'pnpm@10.0.0',
    manifest: { permissions: [] }, devDependencies: { plasmo: '^0.90.0' },
    dependencies: { react: '^19.0.0' }, scripts: { dev: 'plasmo dev --target=firefox-mv2', package: 'plasmo package' } });
  write(root, 'extension-targets.json', ['firefox-mv2']);
  for (const file of ['src/popup.tsx', 'src/options.tsx']) write(root, file);
  write(root, 'locales/en/messages.json', {});
  const preview = run('upgrade', root, '--adopt');
  assert.equal(preview.mode, 'adapter');
  assert.deepEqual(preview.scan.projects[0].targets, ['firefox-mv2']);
  assert.deepEqual(preview.verified[0].targets, ['firefox-mv2']);
  assert.equal(preview.selection.includes('react-web.adapter'), false);
  fs.unlinkSync(path.join(root, 'extension-targets.json'));
  const ambiguous = run('upgrade', root, '--adopt');
  assert.equal(ambiguous.mode, 'workflow');
  assert.match(ambiguous.decisions[0].reason, /缺少 extension-targets\.json.*浏览器目标/u);
});

test('automatic adoption reuses verified NSH and Tauri workspace selections', async t => {
  const catalog = testCatalog();
  const detectors = await loadProjectDetectors(catalog);
  for (const item of [
    { name: 'existing_nsh', hosts: ['nsh.desktop', 'nsh.single-instance', 'nsh.deep-link', 'nsh.tray'], adapter: 'nsh.adapter' },
    { name: 'existing_tauri', hosts: ['tauri.adapter', 'tauri.single-instance', 'tauri.deep-link'], adapter: 'tauri.adapter' },
  ]) {
    const root = fixture(t, item.name);
    const request = write(path.dirname(root), 'request.json', {
      projectId: item.name, nameZh: '既有项目', nameEn: 'Existing project', owner: 'Test owner',
      targetPlatforms: ['macos'], ...createLogoFixture(path.dirname(root)),
    });
    const args = item.hosts.flatMap(host => ['--select', host]);
    const created = run('create', root, '--request', request, ...args, '--apply');
    assert.equal(created.scan, undefined);
    fs.rmSync(path.join(root, layer), { recursive: true });
    assert.equal(detectors.has(item.adapter), Boolean(catalog.capabilities.get(item.adapter).hooks.detect));
    const detected = scanProject(root, detectors);
    assert.deepEqual(scanProject(root).projects.flatMap(project => project.candidates), []);
    if (item.adapter === 'nsh.adapter') {
      const policy = resource(item.adapter, 'scripts/nsh_runtime_policy.mjs');
      const { NSH_STABLE_VERSION } = await import(pathToFileURL(policy));
      const unsupportedReason = new RegExp(`Harness NSH 仅支持官方 v${NSH_STABLE_VERSION.replaceAll('.', '\\.')}`, 'u');
      const manifest = path.join(root, 'Cargo.toml');
      const supported = fs.readFileSync(manifest, 'utf8');
      const unsupported = supported.replace(/^(nsh-core = \{ version = )"[^"]+"/mu, '$1"=0.0.0"');
      assert.notEqual(unsupported, supported);
      fs.writeFileSync(manifest, unsupported);
      const rejected = run('upgrade', root, '--adopt');
      assert.equal(rejected.mode, 'workflow');
      assert.equal(rejected.verified.length, 0);
      assert.equal(rejected.decisions[0].capability, item.adapter);
      assert.equal(rejected.decisions[0].status, 'pending');
      assert.match(rejected.decisions[0].reason, unsupportedReason);
      fails('upgrade', root, unsupportedReason, '--adopt', ...args);
      assert.equal(fs.existsSync(path.join(root, layer)), false);
      fs.writeFileSync(manifest, supported);
    }
    const preview = run('upgrade', root, '--adopt');
    assert.deepEqual(preview.scan, detected);
    assert.equal(preview.mode, 'adapter', JSON.stringify(preview.decisions));
    for (const choice of item.hosts) assert.ok(preview.selection.includes(choice), choice);
    assert.ok(preview.verified.some(report => report.capability === item.adapter));
    const applied = run('upgrade', root, '--adopt', '--apply', preview.sha256);
    assert.ok(applied.verification.adapters.some(report => report.capability === item.adapter));
    assert.equal(fs.existsSync(path.join(applied.root, 'Cargo.lock')), false);
    assert.ok(fs.existsSync(path.join(root, 'framework', item.name + '_domain', 'Cargo.toml')));
    const evidence = run('verify', applied.root).evidence.find(report => report.capability === item.adapter);
    assert.equal(evidence.frameworkCore, '../framework/' + item.name + '_domain/Cargo.toml');
  }
});

test('automatic adoption selects only the declared CLI and MCP binary crates', async t => {
  const catalog = testCatalog();
  for (const interfaces of [['cli'], ['mcp'], ['cli', 'mcp']]) {
    const projectId = 'existing_' + interfaces.join('_');
    const root = fixture(t, projectId);
    const identity = { projectId, targetPlatforms: ['macos'] };
    const adapters = interfaces.map(name => name + '.adapter');
    const plan = planSelection(catalog, adapters);
    for (const adapter of adapters) {
      const initialize = await hook(plan.steps.find(step => step.id === adapter), 'initialize');
      await initialize({ root, identity, plan });
    }

    const preview = run('upgrade', root, '--adopt');
    assert.equal(preview.status, 'preview', JSON.stringify(preview.issues));
    assert.equal(preview.mode, 'adapter');
    assert.deepEqual(preview.decisions.map(({ directory, capability, status }) => [directory, capability, status]),
      interfaces.map(name => [projectId + '_' + name, name + '.adapter', 'selected']));
    assert.equal(fs.existsSync(path.join(root, '.harness')), false);

    const applied = run('upgrade', root, '--adopt', '--apply', preview.sha256);
    assert.equal(applied.status, 'applied');
    assert.deepEqual(applied.verification.adapters.map(({ capability }) => capability), adapters);
    assert.deepEqual(run('verify', applied.root).evidence.map(({ capability }) => capability), adapters);
  }
});

test('an unverified installation is rolled back without changing the existing project', t => {
  const root = fixture(t, 'broken_wiring');
  web(root, '.', { scripts: { support: 'node .harness/bifang/missing.mjs' } });
  const agents = write(root, 'aGenTs.md', '# Original project rule\r\n');
  const nested = write(root, 'src/AGENTS.md', '# Original source rule\n');
  const rules = [agents, nested].map(file => fs.readFileSync(file));
  const manifest = fs.readFileSync(path.join(root, 'package.json'));
  const preview = run('upgrade', root, '--adopt');
  fails('upgrade', root, /已撤回此次安装[\s\S]+缺失的受管脚本/u, '--adopt', '--apply', preview.sha256);
  assert.equal(fs.existsSync(path.join(root, '.harness')), false);
  assert.equal(fs.existsSync(path.join(root, 'workspace.json')), false);
  assert.deepEqual(fs.readFileSync(path.join(root, 'package.json')), manifest);
  assert.ok(fs.readdirSync(root).includes('aGenTs.md'));
  assert.deepEqual([agents, nested].map(file => fs.readFileSync(file)), rules);
});

test('adoption requires a concrete existing downstream project', t => {
  const root = fixture(t, 'workspace_scope');
  fails('upgrade', root, /空目录请通过 create 或 add/u, '--adopt');
  const harnessRoot = path.dirname(path.dirname(engineFile));
  fails('upgrade', harnessRoot, /下游根须位于 Harness 与能力包目录之外/u, '--adopt');
  const created = run('create', root, '--empty-workspace', '--apply');
  assert.equal(created.status, 'created');
  assert.equal(created.scan, undefined);
  const workspace = run('upgrade', root, '--adopt');
  assert.equal(workspace.status, 'needs-review');
  assert.match(workspace.issues.join('\n'), /实际下游子项目/u);

  const monorepo = fixture(t, 'monorepo');
  web(monorepo, 'apps/portal');
  web(monorepo, 'apps/store');
  const preview = run('upgrade', monorepo, '--adopt');
  assert.equal(preview.status, 'needs-review');
  assert.match(preview.issues.join('\n'), /apps\/portal、apps\/store/u);
  assert.equal(preview.sha256, undefined);
  fails('upgrade', monorepo, /多个项目目录/u, '--adopt', '--apply', 'invalid');
  assert.equal(run('upgrade', path.join(monorepo, 'apps/portal'), '--adopt').mode, 'adapter');
});

test('Windows blocks directory replacement from inside the target and rejects reserved creation names', {
  skip: process.platform !== 'win32',
}, t => {
  const root = fixture(t, 'legacy_windows');
  web(root, '.');
  const preview = invokeFrom(root, 'upgrade', root, '--adopt');
  assert.equal(preview.status, 0, preview.stderr);
  const blocked = invokeFrom(root, 'upgrade', root, '--adopt', '--apply', JSON.parse(preview.stdout).sha256);
  assert.equal(blocked.status, 1, blocked.stderr);
  assert.match(blocked.stderr, /当前工作目录.*--root/u);
  assert.ok(fs.existsSync(path.join(root, 'package.json')));
  assert.ok(!fs.existsSync(path.join(root, 'workspace.json')));
  assert.deepEqual(fs.readdirSync(path.dirname(root)), [path.basename(root)]);

  const empty = fixture(t, 'empty_windows');
  const created = invokeFrom(empty, 'create', empty, '--empty-workspace', '--apply');
  assert.equal(created.status, 1, created.stderr);
  assert.match(created.stderr, /当前工作目录.*--root/u);
  assert.deepEqual(fs.readdirSync(empty), []);
  for (const name of ['NUL', 'COM1.backup', 'LPT²', 'name.', 'name ', 'file:stream']) {
    const invalid = invoke('create', path.join(path.dirname(empty), name), '--empty-workspace', '--apply');
    assert.equal(invalid.status, 1, invalid.stderr);
    assert.match(invalid.stderr, /Windows 保存位置包含无效或保留的目录名/u);
  }
  assert.deepEqual(fs.readdirSync(path.dirname(empty)), [path.basename(empty)]);
});

function checkWorkspaceRuleBaseline(t, rootAgentName) {
  const root = fixture(t, 'workspace_rules');
  run('create', root, '--empty-workspace', '--apply');
  const git = (...args) => {
    const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result.stdout.trim();
  };
  git('config', 'user.name', 'Adoption Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.autocrlf', 'true');
  const defaultAgents = path.join(root, 'AGENTS.md');
  if (rootAgentName !== 'AGENTS.md') fs.renameSync(defaultAgents, path.join(root, rootAgentName));
  write(root, rootAgentName, '\uFEFF' + fs.readFileSync(path.join(root, rootAgentName), 'utf8'));
  const member = path.join(root, 'legacy_portal');
  web(member, '.');
  const rule = 'Keep the portal route identifiers stable.';
  write(member, 'src/AGENTS.md', rule + '\r\n');
  git('add', '.');
  git('commit', '-m', 'chore: prepare existing Workspace');
  const adoption = run('upgrade', member, '--adopt');
  run('upgrade', member, '--adopt', '--apply', adoption.sha256);
  const addedRule = 'Keep the alternate portal routes grouped.';
  write(member, 'src/alternate/AGENTS.md', addedRule + '\n');
  const upgrade = run('upgrade', member);
  const receipt = path.join(member, '.harness', 'agent-rules-baseline.json');
  const priorReceipt = fs.readFileSync(receipt);
  fs.appendFileSync(receipt, '\n');
  fails('upgrade', member, /预览摘要不匹配/u, '--apply', upgrade.sha256);
  assert.ok(fs.existsSync(path.join(member, 'src/alternate/AGENTS.md')));
  fs.writeFileSync(receipt, priorReceipt);
  run('upgrade', member, '--apply', upgrade.sha256);
  const selected = ['--project', 'legacy_portal'];
  const snapshot = run('verify', root, '--snapshot', ...selected);
  const finalize = run('finalize', root, ...selected);
  assert.equal(finalize.sourceSha256, snapshot.sourceSha256);
  const agents = path.join(root, 'AGENTS.md');
  const appliedRules = fs.readFileSync(agents);
  fs.appendFileSync(agents, '\nUnrelated root edit.\n');
  fails('finalize', root, /Workspace Agent 规则与所选成员的已确认改动不一致/u,
    ...selected, '--apply', finalize.sha256);
  assert.ok(fs.readFileSync(agents, 'utf8').includes('Unrelated root edit.'));
  fs.writeFileSync(agents, appliedRules);
  write(root, 'unrelated.txt', 'Unrelated staged work.\n');
  git('add', 'unrelated.txt');
  const committed = run('finalize', root, ...selected, '--apply', finalize.sha256);
  assert.equal(committed.head, git('rev-parse', 'HEAD'));
  assert.match(git('show', 'HEAD:AGENTS.md'), /legacy_portal\/src\/AGENTS.md/u);
  assert.ok(git('show', 'HEAD:AGENTS.md').includes(rule));
  assert.ok(git('show', 'HEAD:AGENTS.md').includes(addedRule));
  assert.deepEqual(git('ls-tree', '--name-only', 'HEAD').split('\n').filter(name => /agents\.md/iu.test(name)), ['AGENTS.md']);
  assert.equal(git('ls-files', 'legacy_portal/src/AGENTS.md'), '');
  assert.equal(git('status', '--porcelain'), 'A  unrelated.txt');
}

test('finalize commits adopted member rules with their scoped deletion and rejects unrelated root edits',
  t => checkWorkspaceRuleBaseline(t, 'AGENTS.md'));

test('finalize commits a case-only rename of root Agent rules without staging unrelated changes',
  t => checkWorkspaceRuleBaseline(t, 'aGeNtS.md'));

test('adding pack Agent rules preserves CRLF and merges identical member rules into one group', t => {
  const root = fixture(t, 'workspace_rules_crlf');
  write(root, 'AGENTS.md', '<!-- bifang:workspace-agent-rules -->\r\n');
  const blocks = ['## Rust\n\nRun Cargo checks.\n', '## Database\n\nUse entities.\n'];
  const custom = 'Keep the public API stable.\n';
  const memberFiles = [
    { relative: 'src/AGENTS.md', bytes: Buffer.from(custom + blocks[0]) },
    { relative: 'tests/AGENTS.md', bytes: Buffer.from(custom + blocks.join('\n')) },
  ];
  const { after } = planWorkspaceAgentRules(root, {
    directory: 'legacy', memberFiles, moves: [], commonRules: blocks.map(text => ({ text, satisfiedBy: [] })),
  });
  const rules = after.toString('utf8');
  assert.equal(rules.split('Run Cargo checks.').length, 2);
  assert.equal(rules.split('Use entities.').length, 2);
  assert.equal(rules.match(/<!-- bifang:project-agent-rules:/gu)?.length, 1);
  assert.ok(rules.includes('legacy/src/AGENTS.md'));
  assert.ok(rules.includes('legacy/tests/AGENTS.md'));
  assert.doesNotMatch(rules, /(?<!\r)\n/u);
});
