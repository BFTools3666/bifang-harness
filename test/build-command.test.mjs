import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLogoFixture } from './logo-fixture.mjs';
import { engineArgs, engineFile } from './workspace.mjs';
import { projectStatePath } from '../scripts/lifecycle-io.mjs';

const capability = 'rust-server.local-build';
function fixture(t, { local = false } = {}) {
  const adapter = local ? 'rust-server' : 'plasmo-extension';
  const project = local ? 'sample_server' : 'sample_extension';
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-build-cli-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'workspace');
  const request = path.join(scratch, 'request.json');
  function run(command, args, cwd) {
    return spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  }
  function output(result) {
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result.stdout.trim();
  }
  const cli = (command, ...args) => {
    const entry = command === 'form' ? [command, args.shift()] : [command];
    return run(process.execPath, [engineFile, ...engineArgs([...entry, '--root', root, ...args])], scratch);
  };
  const harness = (...args) => JSON.parse(output(cli(...args)));
  const git = (...args) => output(run('git', args, root));
  fs.writeFileSync(request, JSON.stringify({ projectId: 'sample', nameZh: '构建服务', nameEn: 'Build Service',
    owner: 'Build Fixture', purpose: 'Exercise the local build command',
    adapterPlatforms: { [adapter]: local ? ['server'] : ['chrome-mv3', 'firefox-mv2'] },
    ...createLogoFixture(scratch) }));
  const select = local ? ['--select', capability] : [];
  harness('create', '--workspace-members', '--request', request, '--select', adapter + '.adapter', ...select, '--apply');
  git('config', '--local', 'user.name', 'Build Fixture');
  git('config', '--local', 'user.email', 'fixture@example.invalid');
  git('config', '--local', 'commit.gpgsign', 'false');
  git('config', '--local', 'tag.gpgsign', 'false');
  git('config', '--local', 'core.hooksPath', path.join(scratch, 'no-hooks'));
  const main = path.join(root, project, 'server/src/main.rs');
  const source = message => 'fn main() { println!(' + JSON.stringify(message) + '); }\n';
  if (local) {
    // Keep the native build focused on the fixture entry point, without compiling the server framework.
    const manifest = path.join(root, project, 'server/Cargo.toml');
    const header = fs.readFileSync(manifest, 'utf8').split('[features]')[0];
    fs.writeFileSync(manifest, header + '[dependencies]\n' +
      'axum = { workspace = true, optional = true }\ntokio = { workspace = true, optional = true }\n');
    fs.writeFileSync(path.join(root, project, 'server/src/lib.rs'), '');
    fs.writeFileSync(main, source('baseline'));
  }
  git('add', '--all');
  if (!local) git('commit', '-m', 'Create local build fixture');
  return { scratch, root, project, request, cli, harness, git, run, output, main, source };
}

function rejected(result, message) {
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, message);
}

test('build --local compiles the uncommitted Rust member and collects a runnable dev binary without a release', t => {
  const { root, project, cli, harness, git, run, output, main, source } = fixture(t, { local: true });
  const args = ['build', '--project', project, '--local', capability];
  fs.writeFileSync(main, source('working tree binary'));
  const dirty = git('status', '--porcelain');
  assert.ok(dirty.includes('server/src/main.rs'));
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

test('packages a batch from one local commit with release configuration and archives fresh extension ZIPs', t => {
  const { scratch, root, project, request, cli, harness, git } = fixture(t);
  const second = 'worker_extension';
  const target = 'chrome-mv3';
  fs.writeFileSync(request, JSON.stringify({ ...JSON.parse(fs.readFileSync(request)), projectId: 'worker', nameEn: 'Batch worker' }));
  harness('add', '--workspace-members', '--request', request, '--select', 'plasmo-extension.adapter', '--apply');
  const selected = [project, second];
  for (const id of selected) {
    const member = path.join(root, id);
    const stagesFile = projectStatePath(member, 'stages.json');
    const stages = JSON.parse(fs.readFileSync(stagesFile));
    stages.test.unit = [{ capability: 'plasmo-extension.adapter', cwd: '.', command: 'node', reporter: 'tap',
      args: ['--test', '--test-reporter=tap', 'package.test.mjs'] }];
    fs.writeFileSync(path.join(member, 'package.test.mjs'), 'import assert from "node:assert/strict";\n' +
      'import test from "node:test";\ntest("unit stage", () => assert.equal(process.env.BIFANG_STAGE, "test"));\n');
    // Use a real ZIP as the fixture payload without installing browser tooling in the commit snapshot.
    fs.rmSync(path.join(member, 'pnpm-lock.yaml'));
    git('archive', '--format=zip', '--prefix=' + id + '/', '--output=' + path.join(member, 'fixture.zip'), 'HEAD', 'workspace.json');
    fs.writeFileSync(path.join(member, 'scripts/build.mjs'), `import fs from 'node:fs';
import assert from 'node:assert/strict';
assert.equal(process.env.BIFANG_STAGE, 'release');
assert.deepEqual(process.argv.slice(2), ['package', '${target}']);
fs.mkdirSync('build', { recursive: true });
fs.copyFileSync('fixture.zip', 'build/${target}-release.zip');
`);
    stages.release.e2e = [{ cwd: '.', command: 'node', args: ['verify-build.mjs'] }];
    fs.writeFileSync(stagesFile, JSON.stringify(stages));
    fs.writeFileSync(path.join(member, 'verify-build.mjs'), `import fs from 'node:fs';
import assert from 'node:assert/strict';
assert.equal(process.env.BIFANG_STAGE, 'release');
const [zip] = JSON.parse(process.env.BIFANG_ARTIFACTS);
assert.equal(fs.readFileSync(zip).readUInt32LE(0), 0x04034b50);
`);
  }
  git('add', '--all');
  git('commit', '-m', 'Register checks for the formal local build');
  const head = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(root, 'workspace.json'), 'dirty and invalid workspace manifest');
  const stale = path.join(root, project, 'build', target + '-release.zip');
  fs.mkdirSync(path.dirname(stale), { recursive: true });
  fs.writeFileSync(stale, 'stale ZIP from another build');

  const flags = ['--commit', head, '--stage', 'release'];
  const unscoped = harness('form', 'package', ...flags);
  assert.equal(unscoped.buildSource.sourceHead, head);
  assert.deepEqual(unscoped.fields.map(field => field.id), ['projects']);
  assert.deepEqual(unscoped.fields[0].options.map(option => option.value), selected);
  assert.equal(unscoped.fields[0].multiple, true);
  assert.ok(!Object.hasOwn(unscoped.fields[0], 'default'));
  assert.match(unscoped.interaction.instructions, /先等用户选定项目/u);
  const form = harness('form', 'package', ...flags, '--project', project, '--project', second);
  assert.equal(form.buildSource.sourceHead, head);
  assert.equal(form.buildSource.stage, 'release');
  assert.deepEqual(form.fields, []);
  assert.deepEqual(form.projects.map(member => member.id), selected);
  assert.match(form.interaction.instructions, /每轮只展示当前项目/u);
  for (const { id, result } of form.projects) {
    const single = harness('form', 'package', ...flags, '--project', id);
    assert.deepEqual(result.fields, single.fields);
    assert.deepEqual(result.fields.map(field => field.id), ['targets']);
    const [targets] = result.fields;
    assert.equal(targets.multiple, true);
    assert.equal(targets.minItems, 1);
    assert.ok(!Object.hasOwn(targets, 'default'));
    assert.ok(targets.options.some(option => option.capability === 'plasmo-extension.package' && option.target === target));
  }
  const batch = path.join(scratch, 'build.json');
  const targets = selected.map(project => ({ project, capability: 'plasmo-extension.package', target }));
  const requestFor = projects => fs.writeFileSync(batch, JSON.stringify({ schemaVersion: 1, projects }));
  const args = ['build', ...flags, '--request', batch, '--e2e'];

  const alternate = form.projects[0].result.fields[0].options
    .find(option => option.target !== target);
  assert.ok(alternate);
  const repeatedProject = [...targets, { ...targets[0], target: alternate.target }];
  requestFor(repeatedProject);
  const targetPreview = harness(...args);
  assert.deepEqual(targetPreview.projects.map(({ project, route }) => ({ project, capability: route.capability, target: route.target })),
    repeatedProject);
  assert.equal(new Set(targetPreview.projects.map(row => row.route.collectionDirectory)).size, repeatedProject.length);
  assert.ok(!fs.existsSync(path.join(root, 'release/artifacts')));
  requestFor([...targets, targets[0]]);
  rejected(cli(...args), /重复/u);

  requestFor(targets);
  const preview = harness(...args);
  assert.equal(preview.stage, 'release');
  assert.equal(preview.source, 'commit');
  assert.equal(preview.sourceHead, head);
  assert.deepEqual(preview.projects.map(member => member.project), selected);
  assert.ok(preview.projects.every(member => member.route.target === target && /<源码快照>/u.test(member.route.cwd)));
  assert.ok(preview.projects.every(member => member.route.collectionDirectory.includes(path.join('release', head))));
  assert.equal(harness(...args).sha256, preview.sha256);
  const single = ['build', ...flags, '--project', project, '--local', 'plasmo-extension.package', '--target', target];
  assert.equal(harness(...single).projects[0].project, project);
  rejected(cli(...single, '--apply', preview.sha256), /摘要/u);
  requestFor(targets.slice().reverse());
  rejected(cli(...args, '--apply', preview.sha256), /摘要/u);
  requestFor(targets);

  const built = harness(...args, '--apply', preview.sha256);
  assert.equal(built.status, 'build-completed');
  assert.equal(built.artifacts.length, 2);
  for (const [index, { manifest: file }] of built.projects.entries()) {
    const manifest = JSON.parse(fs.readFileSync(file));
    assert.equal(manifest.project, selected[index]);
    assert.equal(manifest.stage, 'release');
    assert.equal(manifest.sourceHead, head);
    assert.equal(manifest.target, target);
    assert.equal(manifest.verification.e2e.status, 'passed');
    assert.deepEqual(fs.readFileSync(built.artifacts[index]), fs.readFileSync(path.join(root, selected[index], 'fixture.zip')));
    assert.equal(manifest.artifacts[0].sha256, createHash('sha256').update(fs.readFileSync(built.artifacts[index])).digest('hex'));
  }
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('tag', '--list'), '');
  assert.equal(fs.readFileSync(stale, 'utf8'), 'stale ZIP from another build');
  assert.equal(fs.readFileSync(path.join(root, 'workspace.json'), 'utf8'), 'dirty and invalid workspace manifest');
});

test('build keeps legacy source delivery and explicit package selection separate', t => {
  const { scratch, project, request, cli, harness, git } = fixture(t);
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
  stages.test.unit = [{ capability: 'plasmo-extension.adapter', cwd: '.', command: 'node', reporter: 'tap',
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

  const contextFile = path.join(state, 'release-context.json');
  const context = JSON.parse(fs.readFileSync(contextFile));
  fs.writeFileSync(contextFile, JSON.stringify({ ...context,
    after: { action: 'package', capability: 'plasmo-extension.package', target: 'chrome-mv3' } }));
  rejected(cli('build', ...scope), /form package/u);
  rejected(cli('build', ...scope, '--apply', ship.sha256), /form package/u);
});
