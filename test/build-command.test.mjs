import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLogoFixture } from './logo-fixture.mjs';
import { engineArgs, engineFile } from './workspace.mjs';

const capability = 'go-server.local-build';
const project = 'sample_server';

function fixture(t, includeLocalBuild) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-build-cli-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'workspace');
  const member = path.join(root, project);
  const request = path.join(scratch, 'request.json');
  function run(command, args, cwd) {
    return spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  }
  function output(result) {
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result.stdout.trim();
  }
  const cli = (command, ...args) => run(process.execPath, [engineFile, ...engineArgs([command, '--root', root, ...args])], scratch);
  const harness = (...args) => JSON.parse(output(cli(...args)));
  const git = (...args) => output(run('git', args, root));
  fs.writeFileSync(request, JSON.stringify({ projectId: 'sample', nameZh: '构建服务', nameEn: 'Build Service',
    owner: 'Build Fixture', purpose: 'Exercise the local build command', adapterPlatforms: { 'go-server': ['server'] },
    ...createLogoFixture(scratch) }));
  const select = includeLocalBuild ? ['--select', capability] : [];
  harness('create', '--workspace-members', '--request', request, '--select', 'go-server.adapter', ...select, '--apply');
  git('config', '--local', 'user.name', 'Build Fixture');
  git('config', '--local', 'user.email', 'fixture@example.invalid');
  git('config', '--local', 'commit.gpgsign', 'false');
  git('config', '--local', 'tag.gpgsign', 'false');
  git('config', '--local', 'core.hooksPath', path.join(scratch, 'no-hooks'));
  // Use a version probe without third-party Go modules, and compile an actual host executable.
  fs.writeFileSync(path.join(member, 'scripts/harness-release.mjs'),
    'import assert from "node:assert/strict";\nassert.equal(process.argv[2], "--version");\nconsole.log("0.1.0");\n');
  const main = path.join(member, 'cmd/server/main.go');
  const source = message => 'package main\nimport "fmt"\nfunc main() { fmt.Println(' + JSON.stringify(message) + ') }\n';
  fs.writeFileSync(main, source('baseline'));
  git('add', '--all');
  git('commit', '-m', 'Create local build fixture');
  return { scratch, root, request, cli, harness, git, run, output, main, source };
}

function rejected(result, message) {
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, message);
}

test('build --local compiles the uncommitted Go member and collects a runnable dev binary without a release', t => {
  const { root, cli, harness, git, run, output, main, source } = fixture(t, true);
  const args = ['build', '--project', project, '--local', capability];
  fs.writeFileSync(main, source('working tree binary'));
  const dirty = git('status', '--porcelain');
  assert.ok(dirty.includes('cmd/server/main.go'));
  assert.equal(git('tag', '--list'), '');

  const preview = harness(...args);
  assert.equal(preview.status, 'preview');
  assert.equal(preview.stage, 'dev');
  assert.equal(preview.source, 'working-tree');
  assert.match(preview.sha256, /^[a-f0-9]{64}$/u);
  for (const stage of ['test', 'beta', 'release']) rejected(cli(...args, '--stage', stage), /stage|dev|阶段/u);
  rejected(cli(...args, '--apply', 'incorrect-digest'), /摘要/u);
  assert.equal(fs.existsSync(path.join(root, 'release/artifacts')), false);

  const built = harness(...args, '--apply', preview.sha256);
  assert.equal(built.status, 'build-completed');
  const manifest = JSON.parse(fs.readFileSync(built.manifest, 'utf8'));
  assert.equal(manifest.stage, 'dev');
  assert.equal(manifest.source, 'working-tree');
  assert.equal(manifest.project, project);
  assert.equal(manifest.capability, capability);
  assert.ok(!manifest.tag);
  assert.equal(built.artifacts.length, 1);
  const [binary] = built.artifacts;
  const [artifact] = manifest.artifacts;
  assert.equal(artifact.type, 'file');
  assert.equal(path.resolve(path.dirname(built.manifest), artifact.path), binary);
  const bytes = fs.readFileSync(binary);
  assert.equal(artifact.size, bytes.length);
  assert.equal(artifact.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(output(run(binary, [], root)), 'working tree binary');
  assert.equal(git('status', '--porcelain'), dirty);
  assert.equal(git('tag', '--list'), '');
});

test('build keeps legacy source delivery and explicit package selection separate', t => {
  const { scratch, request, cli, harness, git } = fixture(t, false);
  const scope = ['--project', project];
  rejected(cli('build', ...scope, '--local', capability), /能力|选择/u);

  const remote = path.join(scratch, 'remote.git');
  git('init', '--bare', '--initial-branch=main', '--template=', remote);
  git('remote', 'add', 'fixture', remote);
  const member = path.join(path.dirname(request), 'workspace', project);
  const state = path.join(member, '.harness');
  const inventory = JSON.parse(fs.readFileSync(path.join(state, 'bifang/inventory.json')));
  const stagesFile = path.join(state, 'stages.json');
  const stages = JSON.parse(fs.readFileSync(stagesFile));
  stages.test.unit = [{ capability: 'go-server.adapter', cwd: '.', command: 'node', reporter: 'tap',
    args: ['--test', '--test-reporter=tap', 'legacy.test.mjs'] }];
  fs.writeFileSync(stagesFile, JSON.stringify(stages));
  fs.writeFileSync(path.join(member, 'legacy.test.mjs'), 'import test from "node:test";\ntest("legacy checkout", () => {});\n');
  git('add', '--all');
  git('commit', '-m', 'Register a historical release check');
  const notes = Buffer.from('{}\n');
  fs.writeFileSync(path.join(member, 'release-notes.json'), notes);
  const tag = project + '/v0.1.0-20261201';
  fs.writeFileSync(path.join(state, 'release-context.json'), JSON.stringify({
    schemaVersion: 1, project, sourceHead: git('rev-parse', 'HEAD'), branch: 'main', channel: 'release', channelRef: 'release',
    version: '0.1.0', tag, selectionSha256: inventory.sha256, notesSha256: createHash('sha256').update(notes).digest('hex'),
    after: { action: 'push', remote: 'fixture' },
  }));
  git('add', '--all');
  git('commit', '-m', 'Create a historical source delivery tag');
  git('tag', tag);
  git('branch', 'release');
  const ship = harness('ship', ...scope);
  assert.equal(ship.route.action, 'push');
  rejected(cli('build', ...scope), /打包|构建|package/u);
  rejected(cli('build', ...scope, '--apply', ship.sha256), /打包|构建|package/u);
  rejected(cli('build', ...scope, '--tag', tag), /--capability/u);
  assert.equal(git('--git-dir', remote, 'for-each-ref', '--format=%(refname)'), '');
  const delivered = harness('ship', ...scope, '--apply', ship.sha256);
  assert.equal(delivered.status, 'refs-verified');
  assert.equal(git('--git-dir', remote, 'for-each-ref', '--format=%(refname)'), 'refs/heads/release\nrefs/tags/' + tag);
  assert.equal(git('--git-dir', remote, 'rev-parse', 'release'), git('rev-parse', tag + '^{commit}'));
});
