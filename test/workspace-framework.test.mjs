import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { applyFrameworkChanges, frameworkChanges } from '../scripts/framework-migration.mjs';
import { writeTree } from '../scripts/lifecycle-io.mjs';
import { scanProject } from '../scripts/project-scan.mjs';
import { workspaceFiles, workspaceLock } from '../scripts/workspace-layout.mjs';
import { frameworkCoreReports } from '../scripts/workspace-rust-core.mjs';
import { inspectFramework } from '../scripts/workspace-framework.mjs';
import { applyWorkspaceMigration, planWorkspaceMigration } from '../scripts/workspace-migration.mjs';
import { createLogoFixture } from './logo-fixture.mjs';
import { spawnStage } from '../scripts/stage-runner.mjs';
import { engineArgs, engineFile, resource } from './workspace.mjs';

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-framework-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function write(root, relative, contents) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof contents === 'string' ? contents : JSON.stringify(contents, null, 2) + '\n');
  return file;
}

function read(root, relative) {
  return JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8'));
}

function command(root, name, args, env = process.env) {
  const result = spawnSync(name, args, { cwd: root, env, encoding: 'utf8', maxBuffer: 12 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return result.stdout.trim();
}

function run(root, action, ...args) {
  return JSON.parse(command(path.dirname(root), process.execPath, [engineFile, ...engineArgs([action, '--root', root, ...args])]));
}

function fails(root, pattern, action, ...args) {
  const result = spawnSync(process.execPath, [engineFile, ...engineArgs([action, '--root', root, ...args])],
    { cwd: path.dirname(root), encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, pattern);
}

function git(root, ...args) {
  return command(root, 'git', ['-c', 'user.name=Framework Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', ...args]);
}

test('moving an existing repo preserves HEAD, index changes, untracked files and the original directory name', t => {
  const root = path.join(fixture(t), 'My-app');
  write(root, 'tracked.txt', 'committed\n');
  write(root, 'package.json', { name: 'my-app', version: '1.0.0', packageManager: 'npm@10.0.0',
    scripts: { dev: 'node dev.mjs' } });
  write(root, 'dev.mjs', 'process.stdout.write("development: " + process.cwd());\n');
  write(root, 'smoke.test.mjs', "import test from 'node:test';\ntest('fixture smoke', () => {});\n");
  write(root, '.harness/stages.json', { schemaVersion: 1, test: { unit: [{ capability: 'workflow.workspace',
    cwd: '.', command: 'node', args: ['--test', '--test-reporter=tap', 'smoke.test.mjs'], reporter: 'tap' }] },
  beta: { e2e: [] }, release: { e2e: [] } });
  git(root, 'init', '-b', 'main');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'fixture initial');
  const head = git(root, 'rev-parse', 'HEAD');
  write(root, 'tracked.txt', 'staged\n');
  git(root, 'add', 'tracked.txt');
  write(root, 'tracked.txt', 'working\n');
  write(root, 'untracked.txt', 'keep\n');
  const index = fs.readFileSync(path.join(root, '.git/index'));
  const plan = run(root, 'upgrade', '--adopt');
  assert.equal(plan.migration.member.id, 'my_app');
  assert.equal(plan.migration.projectRoot, path.join(root, 'My-app'));
  assert.equal(plan.migration.git.head, head);
  assert.ok(!fs.existsSync(path.join(root, 'workspace.json')));
  const applied = run(root, 'upgrade', '--adopt', '--apply', plan.sha256);
  assert.equal(git(applied.root, 'rev-parse', 'HEAD'), head);
  assert.deepEqual(fs.readFileSync(path.join(applied.root, '.git/index')), index);
  assert.equal(git(applied.root, 'show', ':tracked.txt'), 'staged');
  assert.equal(fs.readFileSync(path.join(applied.root, 'tracked.txt'), 'utf8'), 'working\n');
  assert.equal(fs.readFileSync(path.join(applied.root, 'untracked.txt'), 'utf8'), 'keep\n');
  assert.ok(!fs.existsSync(path.join(root, '.git')));
  assert.ok(!fs.existsSync(path.join(root, workspaceLock)));
  assert.ok(fs.lstatSync(path.join(root, 'framework')).isDirectory());
  assert.match(command(root, process.execPath, ['.harness/run-workspace.mjs', 'list']), /My-app.*my_app/u);
  assert.ok(command(root, process.execPath, ['.harness/run-workspace.mjs', 'dev', 'my_app']).includes(applied.root));
  assert.equal(JSON.parse(command(root, process.execPath, ['.harness/run-workspace.mjs', 'test', 'my_app'])).results[0].passed, 1);
  assert.equal(run(applied.root, 'upgrade').migration.action, 'upgrade-member');
});

test('the approved extraction moves sources and reuses one library per ecosystem from a relocated Workspace', { timeout: 120_000 }, t => {
  const temporary = fixture(t);
  const root = path.join(temporary, 'first_app');
  const manifests = {
    node: { name: 'bifang-fixture-first', version: '1.0.0', type: 'module', dependencies: { '@bifang/fixture-rule': 'file:./libs/node' } },
    rust: '[package]\nname = "bifang_fixture_first"\nversion = "1.0.0"\nedition = "2021"\n' +
      '[dependencies]\nbifang_fixture_rule = { path = "./libs/rust" }\n',
    go: 'module fixture.test/first\n\ngo 1.24.0\n\nrequire fixture.test/rule v0.0.0\nreplace fixture.test/rule => ./libs/go\n',
  };
  const rust = 'pub fn total() -> u32 { bifang_fixture_rule::total(20, 22) }\n' +
    '#[test]\nfn forwards_to_rule() { assert_eq!(total(), 42); }\n';
  const go = 'package consumer\n\nimport "fixture.test/rule"\n\nfunc total() int { return rule.Total(20, 22) }\n';
  const goTest = 'package consumer\n\nimport "testing"\n\nfunc TestTotal(t *testing.T) { if total() != 42 { t.Fatal(total()) } }\n';
  const node = "import { total } from '@bifang/fixture-rule';\nif (total(20, 22) !== 42) process.exit(1);\n";
  for (const [file, contents] of [
    ['package.json', manifests.node], ['Cargo.toml', manifests.rust], ['go.mod', manifests.go],
    ['index.mjs', node], ['src/lib.rs', rust], ['consumer.go', go], ['consumer_test.go', goTest],
    ['libs/node/package.json', { name: '@bifang/fixture-rule', version: '1.0.0', type: 'module', exports: './index.js' }],
    ['libs/node/index.js', 'export const total = (a, b) => a + b;\n'],
    ['libs/rust/Cargo.toml', '[package]\nname = "bifang_fixture_rule"\nversion = "1.0.0"\nedition = "2021"\n'],
    ['libs/rust/src/lib.rs', 'pub fn total(a: u32, b: u32) -> u32 { a + b }\n' +
      '#[test]\nfn adds_inputs() { assert_eq!(total(20, 22), 42); }\n'],
    ['libs/go/go.mod', 'module fixture.test/rule\n\ngo 1.24.0\n'],
    ['libs/go/rule.go', 'package rule\n\nfunc Total(a, b int) int { return a+b }\n'],
  ]) write(root, file, contents);
  const rewritten = {
    'package.json': JSON.stringify({ ...manifests.node, dependencies: { '@bifang/fixture-rule': 'file:../framework/node-rule' } }),
    'Cargo.toml': manifests.rust.replace('./libs/rust', '../framework/rust-rule'),
    'go.mod': manifests.go.replace('./libs/go', '../framework/go-rule'),
  };
  const request = write(temporary, 'framework-plan.json', { schemaVersion: 1,
    moves: ['node', 'rust', 'go'].map(kind => ({ from: 'libs/' + kind, name: kind + '-rule' })),
    edits: [...Object.entries(rewritten).map(([file, content]) => ({ path: file, content })),
      { path: 'libs/node/bridge.mjs', afterMove: true, content: "export { total } from '@bifang/fixture-rule';\n" }],
    tests: ['两份应用从不同绝对路径构建和使用同一库'],
  });
  const selection = ['--adopt', '--framework-plan', request];
  const plan = run(root, 'upgrade', ...selection);
  assert.equal(plan.framework.moves.length, 3);
  assert.ok(plan.framework.references.some(item => item.reference === '../framework/rust-rule'));
  assert.ok(!fs.existsSync(path.join(root, 'framework')));
  const applied = run(root, 'upgrade', ...selection, '--apply', plan.sha256);
  assert.equal(applied.verification.framework.libraries.length, 3);
  assert.equal(fs.existsSync(path.join(applied.root, 'libs/node/package.json')), false);
  assert.ok(fs.existsSync(path.join(applied.root, 'libs/node/bridge.mjs')));
  assert.ok(fs.existsSync(path.join(root, 'framework/node-rule/index.js')));

  const second = path.join(root, 'second_app');
  write(second, 'package.json', rewritten['package.json'].replace('fixture-first', 'fixture-second'));
  write(second, 'Cargo.toml', rewritten['Cargo.toml'].replace('fixture_first', 'fixture_second'));
  write(second, 'go.mod', rewritten['go.mod'].replace('fixture.test/first', 'fixture.test/second'));
  for (const [file, contents] of [['index.mjs', node], ['src/lib.rs', rust], ['consumer.go', go], ['consumer_test.go', goTest]]) {
    write(second, file, contents);
  }
  const secondPlan = run(second, 'upgrade', '--adopt');
  assert.equal(secondPlan.migration.action, 'register');
  run(second, 'upgrade', '--adopt', '--apply', secondPlan.sha256);

  const other = path.join(temporary, 'relocated', 'another-root');
  fs.cpSync(root, other, { recursive: true });
  const libraries = run(applied.root, 'verify').framework.libraries;
  const tools = { ...process.env, CARGO_NET_OFFLINE: 'true', GOPROXY: 'off', GOSUMDB: 'off' };
  for (const name of ['first_app', 'second_app']) {
    const member = path.join(other, name);
    assert.deepEqual(run(member, 'verify').framework.libraries, libraries);
    const install = spawnStage({ command: 'npm', args: ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'] },
      member, 'test', undefined, { encoding: 'utf8' });
    assert.equal(install.status, 0, install.error?.message ?? install.stderr);
    command(member, process.execPath, ['index.mjs']);
    assert.match(command(member, 'cargo', ['test', '--offline', '--lib'], tools), /1 passed/u);
    assert.match(command(member, 'go', ['test', './...'], tools), /ok\s+fixture\.test/u);
    command(member, 'go', ['build', './...'], tools);
    assert.deepEqual(run(member, 'verify').framework.libraries, libraries);
  }
  const rustLibrary = path.join(other, 'framework/rust-rule');
  assert.ok(!fs.existsSync(path.join(rustLibrary, 'Cargo.lock')));
  assert.match(command(rustLibrary, 'cargo', ['test', '--offline', '--lib'], tools), /1 passed/u);
  assert.ok(fs.existsSync(path.join(rustLibrary, 'Cargo.lock')));
  assert.deepEqual(run(path.join(other, 'first_app'), 'verify').framework.libraries, libraries);
});

test('migration holds the Workspace write lock and retains concurrent changes on a rollback conflict', async t => {
  const temporary = fixture(t);
  const root = path.join(temporary, 'existing');
  write(root, 'README.md', '# Existing content\n');
  const { repositoryIdentity } = await import(pathToFileURL(resource('git.release', 'scripts/repository.mjs')).href);
  const migration = planWorkspaceMigration(root, null, scanProject(root), repositoryIdentity);
  await assert.rejects(applyWorkspaceMigration(migration, {}, () => {}, (project, workspace) => {
    assert.throws(() => fs.mkdirSync(path.join(workspace, workspaceLock)), { code: 'EEXIST' });
    assert.equal(fs.readFileSync(path.join(project, 'README.md'), 'utf8'), '# Existing content\n');
    write(workspace, 'workspace-notes.md', 'A concurrent edit.\n');
    throw new Error('verification failed');
  }), error => /请保留恢复目录/u.test(error.message) &&
    error.errors.some(cause => /有其他改动.*workspace-notes\.md/u.test(cause.message)));
  assert.equal(fs.readFileSync(path.join(root, 'workspace-notes.md'), 'utf8'), 'A concurrent edit.\n');
  assert.equal(fs.readFileSync(path.join(root, 'existing/README.md'), 'utf8'), '# Existing content\n');
  const recovery = fs.readdirSync(temporary).find(name => name.startsWith('.bifang-migrate-'));
  assert.equal(read(temporary, recovery + '/recovery.json').projectRoot, path.join(root, 'existing'));
});

test('rollback of a library edit preserves concurrent file content and the original backup', t => {
  const workspace = fixture(t);
  const root = path.join(workspace, 'existing');
  const plan = write(workspace, 'plan.json', { schemaVersion: 1, edits: [{ path: 'notes.md', content: 'Applied\n' }] });
  const file = write(root, 'notes.md', 'Original\n');
  const stage = fs.mkdtempSync(path.join(workspace, '.stage-'));
  const changes = frameworkChanges(root, workspace, plan);
  const undo = [];
  applyFrameworkChanges(root, workspace, changes, stage, undo);
  write(root, 'notes.md', 'Concurrent edit\n');
  assert.throws(undo.at(-1), /回退时发现迁移文件有其他改动/u);
  assert.equal(fs.readFileSync(file, 'utf8'), 'Concurrent edit\n');
  assert.equal(fs.readFileSync(path.join(stage, 'file-0'), 'utf8'), 'Original\n');
});

test('absolute references in ecosystem declarations, locks and aliases are reported before applying', t => {
  const root = path.join(fixture(t), 'old_project');
  write(root, 'package.json', { name: 'old', dependencies: { lib: 'file:/Users/example/lib' } });
  write(root, 'package-lock.json', { packages: { 'node_modules/lib': { resolved: 'file:///Users/example/lib' } } });
  write(root, 'pnpm-lock.yaml', "lockfileVersion: '9.0'\nresolution: {directory: 'link:C:/Library/core'}\n");
  write(root, 'Cargo.toml', '[dependencies]\nlib = { path = "C:\\\\Work\\\\lib" }\n');
  write(root, 'go.mod', 'module example.test/app\nreplace example.test/core => /tmp/core\n');
  write(root, 'tsconfig.json', { compilerOptions: { paths: { lib: ['/private/lib/*'] } } });
  const review = run(root, 'upgrade', '--adopt');
  assert.equal(review.status, 'needs-review');
  assert.equal(review.sha256, undefined);
  assert.deepEqual(review.framework.issues.map(issue => issue.file).sort(),
    ['Cargo.toml', 'go.mod', 'package-lock.json', 'package.json', 'pnpm-lock.yaml', 'tsconfig.json']);
  assert.ok(!fs.existsSync(path.join(root, 'workspace.json')));
});

test('a failed extraction restores original dependency bytes and the library and repository directories', t => {
  const temporary = fixture(t);
  const root = path.join(temporary, 'existing_app');
  const file = write(root, 'package.json', { name: 'existing', dependencies: { rule: 'file:./rule' } });
  write(root, 'rule/package.json', { name: 'rule', version: '1.0.0' });
  write(root, 'rule/index.js', 'module.exports = 42;\n');
  const original = fs.readFileSync(file);
  const request = write(temporary, 'framework-plan.json', { schemaVersion: 1, moves: [{ from: 'rule', name: 'rule' }],
    edits: [{ path: 'package.json', content: '{"name":"existing","dependencies":{"rule":"file:../framework/missing"}}' }],
  });
  const args = ['--adopt', '--framework-plan', request];
  const preview = run(root, 'upgrade', ...args);
  fails(root, /找不到对应的 framework/u, 'upgrade', ...args, '--apply', preview.sha256);
  assert.deepEqual(fs.readFileSync(file), original);
  assert.ok(fs.existsSync(path.join(root, 'rule/index.js')));
  assert.ok(!fs.existsSync(path.join(root, 'workspace.json')));
  assert.ok(!fs.existsSync(path.join(root, 'framework')));
  assert.deepEqual(fs.readdirSync(temporary).sort(), ['existing_app', 'framework-plan.json']);
});

test('a local framework path can resolve only within the current Workspace and approved library', t => {
  const root = fixture(t);
  const product = path.join(root, 'product');
  write(product, 'package.json', { dependencies: { bad: 'file:../other/private', okay: 'file:../framework/local' } });
  write(root, 'other/private/package.json', { name: 'private' });
  write(root, 'framework/local/package.json', { name: 'local' });
  const report = inspectFramework(product, root, { snapshot: true });
  assert.deepEqual(report.libraries.map(item => item.path), ['framework/local']);
  assert.match(report.issues[0].reason, /须放在当前 Workspace 的 framework/u);
  if (process.platform !== 'win32') {
    fs.symlinkSync('../other/private', path.join(root, 'framework/linked'), 'dir');
    write(product, 'package.json', { dependencies: { bad: 'file:../framework/linked' } });
    assert.equal(inspectFramework(product, root).issues.length, 1);
  }
  write(product, 'package.json', { name: 'product' });
  write(product, 'src/.gitkeep', '');
  write(root, 'framework/local/value.ts', 'export const value = 42;\n');
  for (const [base, target] of [['./src', '../../framework/local/value.ts'], ['../framework', 'local/value.ts']]) {
    write(product, 'tsconfig.json', '{\n// Alias paths use baseUrl\n"compilerOptions": {\n' +
      '"baseUrl": ' + JSON.stringify(base) + ', "paths": {"value": [' + JSON.stringify(target) + '],},\n},\n}\n');
    const alias = inspectFramework(product, root);
    assert.deepEqual(alias.issues, []);
    assert.deepEqual(alias.libraries.map(item => item.path), ['framework/local']);
  }
});

test('upgrading a legacy Workspace refreshes its launchers and registers a directory with a distinct ID', t => {
  const temporary = fixture(t);
  const workspace = path.join(temporary, 'existing-workspace');
  fs.mkdirSync(workspace);
  writeTree(workspace, workspaceFiles({ schemaVersion: 1, name: 'Legacy Workspace', projects: [] }));
  const agents = path.join(workspace, 'AGENTS.md');
  const legacy = fs.readFileSync(agents, 'utf8').replace(/从成员打包表单的 .*?从当前工作树构建。/u,
    '使用已启用的本机开发构建能力时，加 `--local go-server.local-build` 或 `--local rust-server.local-build` 从当前工作树构建。');
  fs.writeFileSync(agents, legacy + '\n用户保留的说明。\n');
  const runner = '.harness/run-workspace.mjs';
  write(workspace, runner, "throw new Error('legacy launcher');\n");
  fs.unlinkSync(path.join(workspace, '.harness/workspace-framework.mjs'));
  const member = path.join(workspace, 'My second-app');
  write(member, 'package.json', { name: 'second-app' });
  const preview = run(member, 'upgrade', '--adopt');
  assert.equal(preview.migration.action, 'register');
  assert.equal(preview.migration.member.id, 'my_second_app');
  assert.ok(preview.migration.workspaceFiles.some(file => file.path === runner && file.before));
  assert.ok(preview.migration.workspaceFiles.some(file => file.path === 'AGENTS.md' && file.before));
  assert.match(fs.readFileSync(agents, 'utf8'), /go-server\.local-build/u);
  const applied = run(member, 'upgrade', '--adopt', '--apply', preview.sha256);
  const upgraded = fs.readFileSync(agents, 'utf8');
  assert.doesNotMatch(upgraded, /go-server|rust-server/u);
  assert.match(upgraded, /localBuilds[\s\S]+用户保留的说明/u);
  assert.equal(applied.root, member);
  assert.equal(read(workspace, 'workspace.json').framework, 'framework');
  assert.match(command(workspace, process.execPath, [runner, 'list']), /My second-app.*my_second_app/u);
});

test('release and independent tagged packaging bind the framework library snapshot', t => {
  const temporary = fixture(t);
  const workspace = path.join(temporary, 'product_workspace');
  run(workspace, 'create', '--empty-workspace', '--apply');
  const request = write(temporary, 'web.json', {
    projectId: 'web_product', nameZh: '共享库测试', nameEn: 'Framework fixture',
    owner: 'Fixture', purpose: '覆盖共享库交付', adapterPlatforms: { 'react-web': ['web'] },
    ...createLogoFixture(temporary),
  });
  run(workspace, 'add', '--workspace-members', '--request', request, '--select', 'react-web.adapter', '--apply');
  const root = path.join(workspace, 'web_product_web');
  const stages = read(root, '.harness/stages.json');
  stages.test.unit = [{ capability: 'react-web.adapter', cwd: '.', command: 'node',
    args: ['--test', '--test-reporter=tap', '.harness/unit.test.mjs'], reporter: 'tap' }];
  write(root, '.harness/stages.json', stages);
  write(root, '.harness/unit.test.mjs', "import test from 'node:test';\ntest('framework fixture', () => {});\n");
  const packagePath = 'package.json';
  const manifest = read(root, packagePath);
  manifest.dependencies['@fixture/shared'] = 'file:../framework/shared';
  write(root, packagePath, manifest);
  write(workspace, 'framework/shared/package.json', { name: '@fixture/shared', version: '1.4.0' });
  write(workspace, 'framework/shared/index.js', 'export const total = 42;\n');
  git(workspace, 'config', 'user.name', 'Framework Fixture');
  git(workspace, 'config', 'user.email', 'fixture@example.test');
  git(workspace, 'config', 'commit.gpgsign', 'false');
  git(workspace, 'config', 'tag.gpgSign', 'false');
  git(workspace, 'config', 'core.hooksPath', path.join(temporary, 'fixture-hooks'));
  git(workspace, 'add', '.');
  git(workspace, 'commit', '-m', 'fixture app');
  const initial = git(workspace, 'rev-parse', 'HEAD');
  const remote = path.join(temporary, 'remote.git');
  git(workspace, 'init', '--bare', '--initial-branch=main', '--template=', remote);
  git(workspace, 'remote', 'add', 'origin', remote);
  git(workspace, 'push', 'origin', 'main');
  const releaseRequest = write(temporary, 'release.json', {
    branch: 'main', date: '2026-11-30', channel: 'release',
    gates: { e2e: { enabled: false }, semanticReview: { enabled: false } },
  });
  const preview = run(root, 'release', '--request', releaseRequest);
  assert.equal(preview.release.sourceHead, initial);
  const previousFramework = run(root, 'verify').framework.libraries;
  const upstream = path.join(temporary, 'upstream');
  git(workspace, 'clone', '--template=', remote, upstream);
  write(upstream, 'framework/shared/index.js', 'export const total = 43;\n');
  git(upstream, 'commit', '-am', 'fixture framework update');
  git(upstream, 'push', 'origin', 'main');
  fails(root, /发布预览摘要不匹配/u, 'release', '--request', releaseRequest, '--apply', preview.sha256);
  assert.equal(git(workspace, 'rev-parse', 'HEAD'), initial);
  const next = run(root, 'release', '--request', releaseRequest);
  const released = run(root, 'release', '--request', releaseRequest, '--apply', next.sha256);
  assert.equal(released.status, 'released');
  assert.equal(released.head, git(upstream, 'rev-parse', 'HEAD'));
  const { tag, framework } = released.release;
  assert.equal(framework[0].manifests[0].version, '1.4.0');
  assert.notEqual(framework[0].sourceSha256, previousFramework[0].sourceSha256);
  const packageArgs = ['--tag', tag, '--stage', 'release', '--capability', 'react-web.build', '--target', 'web'];
  const build = run(root, 'build', ...packageArgs);
  assert.equal(build.route.target, 'web');
  assert.deepEqual(build.framework, framework);
  const checkout = path.join(temporary, 'tagged-crlf');
  git(workspace, 'clone', '--config', 'core.autocrlf=true', '--template=', '--branch', tag, remote, checkout);
  assert.equal(git(checkout, 'branch', '--show-current'), '');
  const shipArgs = ['--project', 'web_product_web', ...packageArgs];
  const tagged = run(checkout, 'ship', ...shipArgs);
  assert.equal(tagged.releaseHead, released.head);
  assert.deepEqual(tagged.framework, framework);
  write(checkout, 'framework/shared/index.js', 'export const total = 44;\n');
  fails(checkout, /需要干净的工作区/u, 'ship', ...shipArgs);
});

test('a flat Rust app routes tests to its directly referenced framework core', t => {
  const workspace = fixture(t);
  const member = path.join(workspace, 'portal');
  write(member, 'Cargo.toml', '[package]\nname = "portal"\n[dependencies]\nportal_core = {path="../framework/business"}\n');
  write(workspace, 'framework/business/Cargo.toml', '[package]\nname = "portal_core"\nversion = "1.0.0"\n');
  const [report] = frameworkCoreReports([{ rustCore: 'portal_core' }], inspectFramework(member, workspace));
  assert.equal(report.frameworkCore, '../framework/business/Cargo.toml');
});

test('an external Rust member snapshots the version inherited from its Cargo workspace', t => {
  const directory = fixture(t);
  const workspace = path.join(directory, 'product');
  const app = path.join(workspace, 'mobile');
  const core = path.join(workspace, 'framework/core');
  const rootManifest = version => '[workspace]\nmembers = ["../framework/core"]\n[workspace.package]\nversion = "' + version +
    '"\n[dependencies]\ncore = { path = "../framework/core" }\n';
  write(app, 'Cargo.toml', rootManifest('1.3.2'));
  const memberManifest = owner => '[package]\nname = "core"\nversion.workspace = true\nworkspace = "' + owner + '"\n';
  write(core, 'Cargo.toml', memberManifest('../../mobile'));
  for (const snapshot of [false, true]) {
    const result = inspectFramework(app, workspace, { snapshot });
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.libraries[0].manifests, [{ kind: 'rust', name: 'core', version: '1.3.2' }]);
  }
  write(app, 'Cargo.toml', rootManifest('1.3.3'));
  assert.equal(inspectFramework(app, workspace, { snapshot: true }).libraries[0].manifests[0].version, '1.3.3');
  write(directory, 'outside/Cargo.toml', '[workspace.package]\nversion = "9.9.9"\n');
  write(core, 'Cargo.toml', memberManifest('../../../outside'));
  assert.throws(() => inspectFramework(app, workspace, { snapshot: true }), /当前 Workspace/u);
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.join(directory, 'outside'), path.join(workspace, 'alias'), 'dir');
    write(core, 'Cargo.toml', memberManifest('../../alias'));
    assert.throws(() => inspectFramework(app, workspace, { snapshot: true }), /符号链接/u);
  }
});

test('generated NSH manifests are skipped while release sources are still checked', t => {
  const workspace = fixture(t);
  const member = path.join(workspace, 'product');
  const manifests = ['.nsh/rust/Cargo.toml', '.workspace-assets/package.json',
    'app/.nsh/rust/Cargo.toml', 'src/release/Cargo.toml'];
  for (const file of manifests) {
    write(member, file, file.endsWith('Cargo.toml')
      ? '[dependencies]\nlocal = { path = "/old-checkout/crate" }\n'
      : { dependencies: { local: 'file:/old-checkout/crate' } });
  }
  assert.deepEqual(inspectFramework(member, workspace).issues.map(issue => issue.file), ['src/release/Cargo.toml']);
});
