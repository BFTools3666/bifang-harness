import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLogoFixture } from './logo-fixture.mjs';
import { adapterPlatformsFor, engineArgs, engineFile, testCatalog } from './workspace.mjs';
import { generateIconSet } from '../.agents/skills/bifang-ui-identity/scripts/icons.mjs';
import { addWorkspaceProject, createWorkspace } from '../scripts/workspace-lifecycle.mjs';

const creationRecord = root => JSON.parse(fs.readFileSync(path.join(root, '.harness/creation.json'), 'utf8'));

function fixture(t) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-workspace-test-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'Product Workspace');
  const inventory = path.join(root, 'workspace.json');
  const manifest = () => JSON.parse(fs.readFileSync(inventory, 'utf8'));
  const runFrom = (cwd, command, ...args) => spawnSync(process.execPath, [engineFile, ...engineArgs([command, ...args])],
    { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  const cli = (...args) => runFrom(scratch, ...args);
  const harness = (command, ...args) => {
    const result = cli(command, ...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  function member(projectId, nameZh, purpose, adapter, targetPlatforms, details = {}) {
    const file = path.join(scratch, projectId + '.json');
    fs.writeFileSync(file, JSON.stringify({ projectId, nameZh, nameEn: projectId, owner: 'Fixture Owner',
      purpose, adapterPlatforms: adapterPlatformsFor([adapter], targetPlatforms), ...createLogoFixture(scratch), ...details }));
    return ['--root', root, '--workspace-members', '--request', file, '--select', adapter];
  }
  return { scratch, root, inventory, manifest, runFrom, cli, harness, member };
}

function rejected(result, message) {
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, message);
}

function workspaceMemberInputs(scratch, platforms, selections, fields = {}) {
  const request = path.join(scratch, 'member-suite.json');
  fs.writeFileSync(request, JSON.stringify({
    projectId: 'member_suite', nameZh: '成员演示', nameEn: 'Member Suite', owner: 'Fixture Owner',
    purpose: '演示同一 Workspace 的各端接线',
    ...(platforms ? { adapterPlatforms: adapterPlatformsFor(selections, platforms) } : {}),
    ...createLogoFixture(scratch), ...fields,
  }));
  return ['--workspace-members', '--request', request, ...selections.flatMap(id => ['--select', id])];
}

test('project creation without a capability does not create an empty Workspace', t => {
  const { scratch, root, cli } = fixture(t);
  const request = path.join(scratch, 'workspace-request.json');
  fs.writeFileSync(request, JSON.stringify({ nameZh: '毕方测试项目' }));
  for (const inputs of [[], ['--request', request]]) {
    for (const apply of [[], ['--apply']]) {
      const result = cli('create', '--root', root, ...inputs, ...apply);
      rejected(result, /form create/u);
      assert.match(result.stderr, /--phase capabilities/u);
      assert.match(result.stderr, /--empty-workspace/u);
      assert.ok(!fs.existsSync(root));
    }
  }

  const selection = path.join(scratch, 'selection.json');
  fs.writeFileSync(selection, JSON.stringify({ schemaVersion: 1, selected: ['go-server.adapter'] }));
  for (const inputs of [['--select', 'go-server.adapter'], ['--selection', selection]]) {
    const result = cli('create', '--root', root, '--empty-workspace', ...inputs, '--apply');
    rejected(result, /--empty-workspace/u);
    assert.match(result.stderr, /--select/u);
  }
  assert.deepEqual(fs.readdirSync(scratch).sort(), ['selection.json', 'workspace-request.json']);
});

test('Workspace creation preserves bilingual names under an English directory', t => {
  const { scratch, harness } = fixture(t);
  const root = path.join(scratch, 'bifang-test-project');
  const request = path.join(scratch, 'workspace-request.json');
  const name = '毕方测试项目';
  const nameEn = 'Bifang Test Project';
  fs.writeFileSync(request, JSON.stringify({ nameZh: name }));
  const args = ['--empty-workspace', '--root', root, '--request', request];
  const legacy = harness('create', ...args);
  assert.equal(legacy.name, name);
  assert.ok(!Object.hasOwn(legacy, 'nameEn'));

  fs.writeFileSync(request, JSON.stringify({ nameZh: name, nameEn }));
  const preview = harness('create', ...args);
  assert.equal(preview.root, root);
  assert.equal(preview.name, name);
  assert.equal(preview.nameEn, nameEn);
  assert.ok(!fs.existsSync(root));
  const created = harness('create', ...args, '--apply');
  assert.deepEqual(created, { ...preview, status: 'created' });
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'workspace.json'), 'utf8'));
  assert.equal(manifest.name, name);
  assert.equal(manifest.nameEn, nameEn);
  const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  assert.match(agents, /多个子项目共用的资源放在 Workspace 根 `assets\/`/u);
  assert.match(agents, /允许提交到 Git 的 key 文件可放在根 `keys\/`/u);
});

test('Workspace creation preserves files added to a previously empty target before installation', async t => {
  const { scratch, root, inventory } = fixture(t);
  const harnessRoot = path.dirname(path.dirname(engineFile));
  const catalog = testCatalog();
  const concurrent = path.join(root, 'concurrent.txt');
  fs.mkdirSync(root);
  const removeDirectory = fs.rmdirSync;
  fs.rmdirSync = (directory, ...args) => {
    if (directory === root) fs.writeFileSync(concurrent, 'concurrent user data');
    return removeDirectory(directory, ...args);
  };
  try {
    await assert.rejects(createWorkspace({ values: { root, apply: true }, harnessRoot, catalog }),
      { syscall: 'rmdir', path: root });
  } finally {
    fs.rmdirSync = removeDirectory;
  }

  assert.equal(fs.readFileSync(concurrent, 'utf8'), 'concurrent user data');
  assert.ok(!fs.existsSync(inventory));
  assert.deepEqual(fs.readdirSync(scratch), [path.basename(root)]);
});

test('Workspace preview and apply reject Han in supplied and resolved creation paths', t => {
  const { scratch, cli } = fixture(t);
  const hanParent = path.join(scratch, '项目目录');
  const englishParent = path.join(scratch, 'english-directory');
  fs.mkdirSync(hanParent);
  fs.mkdirSync(englishParent);
  const englishAlias = path.join(scratch, 'english-alias');
  const hanAlias = path.join(scratch, '目录别名');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(hanParent, englishAlias, linkType);
  fs.symlinkSync(englishParent, hanAlias, linkType);
  const targets = [path.join(scratch, '毕方测试项目'), path.join(scratch, '𠀀-project'),
    path.join(hanParent, 'new-workspace'), path.join(englishAlias, 'new-workspace'), path.join(hanAlias, 'new-workspace')];
  for (const root of targets) {
    rejected(cli('create', '--empty-workspace', '--root', root), /不能包含汉字/u);
    rejected(cli('create', '--empty-workspace', '--root', root, '--apply'), /不能包含汉字/u);
    assert.ok(!fs.existsSync(root));
  }
  assert.deepEqual(fs.readdirSync(hanParent), []);
  assert.deepEqual(fs.readdirSync(englishParent), []);
});

test('Workspace preview and creation require a location outside existing projects', t => {
  const { scratch, root, runFrom, cli } = fixture(t);
  const current = path.join(scratch, 'Product');
  const source = path.join(current, 'src');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(current, 'package.json'), '{"name":"current-project"}');
  const target = path.join(source, 'new-workspace');
  const createWorkspace = (...args) => cli('create', '--empty-workspace', ...args);
  const createFromSource = (...args) => runFrom(source, 'create', '--empty-workspace', ...args);
  const blocked = result => rejected(result, /现有项目目录之外/u);

  blocked(createFromSource('--root', 'new-workspace'));
  blocked(createWorkspace('--root', target, '--apply'));
  assert.ok(!fs.existsSync(target));

  const link = path.join(scratch, 'outside-alias');
  fs.symlinkSync(source, link, process.platform === 'win32' ? 'junction' : 'dir');
  blocked(createWorkspace('--root', path.join(link, 'new-workspace'), '--apply'));
  assert.ok(!fs.existsSync(target));

  const repository = path.join(scratch, 'repository');
  fs.mkdirSync(repository);
  const git = spawnSync('git', ['init', '--quiet', '--template='], { cwd: repository, encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  const empty = path.join(repository, 'empty');
  fs.mkdirSync(empty);
  blocked(createWorkspace('--root', empty));
  blocked(createWorkspace('--root', empty, '--apply'));
  assert.deepEqual(fs.readdirSync(empty), []);
  assert.deepEqual(fs.readdirSync(repository).sort(), ['.git', 'empty']);

  fs.mkdirSync(path.join(scratch, '.harness'));
  const sibling = createFromSource('--root', root, '--apply');
  assert.equal(sibling.status, 0, sibling.stderr);
  assert.equal(JSON.parse(sibling.stdout).status, 'created');
  assert.ok(fs.existsSync(path.join(root, 'workspace.json')));

  const nested = path.join(root, 'framework', 'new-workspace');
  blocked(createWorkspace('--root', nested));
  blocked(createWorkspace('--root', nested, '--apply'));
  assert.ok(!fs.existsSync(nested));
});

test('Workspace creation rejects projects with standalone Tauri and Python manifests', t => {
  const { scratch, cli } = fixture(t);
  const desktop = path.join(scratch, 'desktop');
  const native = path.join(desktop, 'src-tauri');
  fs.mkdirSync(native, { recursive: true });
  fs.writeFileSync(path.join(native, 'tauri.conf.json'),
    '{"productName":"Existing Desktop","version":"0.1.0","identifier":"com.example.desktop"}');
  fs.writeFileSync(path.join(native, 'Cargo.toml'), '[package]\nname = "existing_desktop"\nversion = "0.1.0"\n');
  const python = path.join(scratch, 'python');
  fs.mkdirSync(python);
  fs.writeFileSync(path.join(python, 'pyproject.toml'), '[project]\nname = "existing-python"\nversion = "0.1.0"\n');

  for (const project of [desktop, python]) {
    const target = path.join(project, 'new-workspace');
    rejected(cli('create', '--empty-workspace', '--root', target), /现有项目目录之外/u);
    rejected(cli('create', '--empty-workspace', '--root', target, '--apply'), /现有项目目录之外/u);
    assert.ok(!fs.existsSync(target));
  }
});

test('Workspace, standalone and member creation require an explicit destination', t => {
  const { scratch, cli } = fixture(t);
  const routes = [['create', '--empty-workspace'], ['create', '--select', 'go-server.adapter'],
    ['add', '--workspace-members', '--select', 'go-server.adapter']];
  for (const args of routes) {
    rejected(cli(...args), /--root/u);
    rejected(cli(...args, '--apply'), /--root/u);
    rejected(cli(...args, '--root', ' ', '--cache-dir', path.join(scratch, 'missing-cache')), /--root/u);
  }
  assert.deepEqual(fs.readdirSync(scratch), []);
});

test('standalone creation rejects project descendants and accepts an explicit external directory', t => {
  const { scratch, runFrom, cli } = fixture(t);
  const current = path.join(scratch, 'current');
  const source = path.join(current, 'src');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(current, 'go.mod'), 'module example.com/current\n');
  const projectId = 'new_api';
  const request = path.join(scratch, 'standalone.json');
  fs.writeFileSync(request, JSON.stringify({ projectId, nameZh: '接口', nameEn: 'New API', owner: 'Test Owner',
    targetPlatforms: ['server'], ...createLogoFixture(scratch) }));
  const inputs = ['--request', request, '--select', 'go-server.adapter'];
  const alias = path.join(scratch, 'source-alias');
  fs.symlinkSync(source, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const occupied = path.join(source, projectId);
  fs.mkdirSync(occupied);
  const hanParent = path.join(scratch, '项目目录');
  fs.mkdirSync(hanParent);
  for (const apply of [[], ['--apply']]) {
    rejected(runFrom(source, 'create', '--root', projectId, ...inputs, ...apply), /现有项目目录之外/u);
    rejected(cli('create', '--root', path.join(alias, projectId), ...inputs, ...apply), /现有项目目录之外/u);
    rejected(cli('create', '--root', path.join(hanParent, projectId), ...inputs, ...apply), /不能包含汉字/u);
  }
  assert.deepEqual(fs.readdirSync(source), [projectId]);
  assert.deepEqual(fs.readdirSync(occupied), []);
  assert.deepEqual(fs.readdirSync(hanParent), []);

  const target = path.join(scratch, projectId);
  const relativeToHome = path.relative(os.homedir(), target);
  const providedPath = path.isAbsolute(relativeToHome) ? target : '~' + path.sep + relativeToHome;
  const preview = runFrom(source, 'create', '--root', providedPath, ...inputs);
  assert.equal(preview.status, 0, preview.stderr);
  const { root: previewRoot, identity } = JSON.parse(preview.stdout);
  assert.equal(previewRoot, target);
  assert.equal(identity.nameZh, '接口');
  assert.equal(identity.nameEn, 'New API');
  assert.ok(!fs.existsSync(target));
  const created = runFrom(source, 'create', '--root', providedPath, ...inputs, '--apply');
  assert.equal(created.status, 0, created.stderr);
  assert.equal(JSON.parse(created.stdout).root, target);
  const record = JSON.parse(fs.readFileSync(path.join(target, '.harness/creation.json'), 'utf8'));
  assert.equal(record.project.nameZh, identity.nameZh);
  assert.equal(record.project.nameEn, identity.nameEn);
});

test('member creation extends an explicitly selected Workspace and excludes the source Harness', t => {
  const { scratch, root, inventory, manifest, runFrom, cli, harness, member } = fixture(t);
  const [, , ...inputs] = member('api', '业务接口', '处理业务请求', 'go-server.adapter', ['server']);
  harness('create', '--empty-workspace', '--root', root, '--apply');
  const formArgs = ['--workspace-members', '--root', root];
  const base = harness('form', 'add', ...formArgs);
  assert.equal(base.phase, 'base');
  assert.equal(base.fields.at(-1).id, 'owner');
  assert.equal(base.fields.at(-1).required, true);
  const capabilities = harness('form', 'add', ...formArgs, '--phase', 'capabilities');
  const [requestedCapability] = capabilities.fields;
  assert.equal(requestedCapability.id, 'capabilities');
  assert.ok(requestedCapability.options.some(option => option.value === 'go-server.adapter'));
  const review = harness('form', 'add', ...formArgs, '--phase', 'review', '--select', 'go-server.adapter');
  assert.equal(review.review.title, '创建项目');
  const agents = path.join(root, 'AGENTS.md');
  const variant = 'aGeNtS.md';
  const rules = fs.readFileSync(agents, 'utf8') + '\nKeep the existing Workspace rule.\n';
  fs.unlinkSync(agents);
  fs.writeFileSync(path.join(root, variant), rules);
  const rulesHash = createHash('sha256').update(rules).digest('hex');
  const bytes = fs.readFileSync(inventory);
  const workspaceFiles = fs.readdirSync(root).sort();
  const workspaceDirectory = path.join(root, 'framework');
  const preview = runFrom(workspaceDirectory, 'add', '--root', root, ...inputs);
  assert.equal(preview.status, 0, preview.stderr);
  const project = JSON.parse(preview.stdout);
  assert.equal(project.title, '创建项目');
  assert.equal(project.projects[0].root, path.join(root, 'api_server'));
  assert.deepEqual(project.workspaceFiles, [
    { path: variant, action: 'remove', before: rulesHash, sha256: null },
    { path: 'AGENTS.md', action: 'add', before: null, sha256: rulesHash },
  ]);
  assert.equal(fs.readFileSync(path.join(root, variant), 'utf8'), rules);
  assert.deepEqual(fs.readFileSync(inventory), bytes);
  assert.deepEqual(fs.readdirSync(root).sort(), workspaceFiles);

  const harnessRoot = path.dirname(path.dirname(engineFile));
  const alias = path.join(scratch, 'source-parent-alias');
  fs.symlinkSync(path.dirname(harnessRoot), alias, process.platform === 'win32' ? 'junction' : 'dir');
  const sourceRoots = [harnessRoot, path.join(alias, path.basename(harnessRoot))];
  const caseVariant = path.join(path.dirname(harnessRoot), path.basename(harnessRoot).toUpperCase());
  const originalEntry = fs.statSync(harnessRoot, { bigint: true });
  const variantEntry = fs.statSync(caseVariant, { bigint: true, throwIfNoEntry: false });
  if (caseVariant !== harnessRoot && variantEntry?.dev === originalEntry.dev && variantEntry.ino === originalEntry.ino) {
    sourceRoots.push(caseVariant);
  }
  for (const sourceRoot of sourceRoots) {
    rejected(cli('add', '--root', sourceRoot, ...inputs), /Harness/u);
    rejected(cli('add', '--root', sourceRoot, ...inputs, '--apply'), /Harness/u);
  }

  const approved = runFrom(workspaceDirectory, 'add', '--root', root, ...inputs, '--apply');
  assert.equal(approved.status, 0, approved.stderr);
  const added = JSON.parse(approved.stdout);
  assert.equal(added.title, '创建项目');
  assert.equal(added.projects[0].name, '业务接口');
  assert.deepEqual(added.workspaceFiles, project.workspaceFiles);
  assert.deepEqual(fs.readdirSync(root).filter(name => name.toLowerCase() === 'agents.md'), ['AGENTS.md']);
  assert.equal(fs.readFileSync(agents, 'utf8'), rules);
  assert.deepEqual(manifest().projects.map(project => project.id), ['api_server']);
  assert.ok(fs.existsSync(path.join(root, 'api_server/.harness/creation.json')));
});

test('Workspace member creation reviews and creates NSH, Go and React Web as siblings', t => {
  const { scratch, root, manifest, harness } = fixture(t);
  const selections = ['nsh.desktop', 'nsh.mobile', 'go-server.adapter', 'react-web.adapter'];
  const adapters = ['nsh.adapter', 'go-server.adapter', 'react-web.adapter'];
  const inputs = workspaceMemberInputs(scratch, ['macos', 'ios', 'android', 'server', 'web'], selections,
    { purpose: undefined, adapterOptions: { 'react-web': { serverMode: 'create' } } });
  const scopes = selections.flatMap(id => ['--select', id]);
  const form = harness('form', 'create', '--workspace-members', '--phase', 'review', '--root', root, ...scopes);
  assert.equal(form.review.title, '创建项目');
  assert.deepEqual(form.review.args, ['--workspace-members']);

  const preview = harness('create', '--root', root, ...inputs);
  const ids = ['member_suite_nsh', 'member_suite_server', 'member_suite_web'];
  assert.equal(preview.status, 'preview');
  assert.equal(preview.workspace, root);
  assert.deepEqual(preview.projects.map(project => project.root), ids.map(id => path.join(root, id)));
  const purposes = ['NSH 全端应用', 'Go 后端服务', 'React Web'];
  assert.deepEqual(preview.projects.map(project => project.purpose), purposes);
  assert.ok(!fs.existsSync(root));
  assert.deepEqual(fs.readdirSync(scratch).sort(), ['logo-fixture', 'member-suite.json']);

  const [, , request] = inputs;
  const { logoMaster } = JSON.parse(fs.readFileSync(request, 'utf8'));
  const master = fs.readFileSync(logoMaster);
  const receipt = preview.projects[0].identityResources.logo;
  assert.equal(receipt.selectedCandidate, 'candidate-2');
  for (const project of preview.projects) assert.deepEqual(project.identityResources.logo, receipt);

  const created = harness('create', '--root', preview.workspace, ...inputs, '--apply');
  assert.equal(created.status, 'created');
  assert.deepEqual(created.projects, manifest().projects);
  assert.deepEqual(created.projects.map(project => project.id), ids);
  assert.deepEqual(created.projects.map(project => project.purpose), purposes);
  assert.ok(fs.lstatSync(path.join(root, '.git')).isDirectory());
  assert.ok(ids.every(id => !fs.existsSync(path.join(root, id, '.git'))));
  assert.ok(!fs.existsSync(path.join(root, 'member_suite')));
  for (const id of ids) {
    const member = path.join(root, id);
    assert.deepEqual(creationRecord(member).identityResources.logo, receipt);
    assert.deepEqual(fs.readFileSync(path.join(member, receipt.master)), master);
  }

  const [nsh, server, web] = created.projects;
  assert.deepEqual(nsh.targetPlatforms, ['macos', 'ios', 'android']);
  assert.deepEqual(nsh.development.map(route => route.id), ['nsh-desktop', 'nsh-android', 'nsh-ios']);
  const nshRoot = path.join(root, nsh.directory);
  const instructions = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  assert.match(instructions, /https:\/\/github\.com\/deterministic-machines\/deslop-please/u);
  for (const { directory } of [nsh, server, web]) {
    const member = path.join(root, directory);
    assert.ok(!fs.readdirSync(member).some(name => name.toLowerCase() === 'agents.md'));
    assert.doesNotMatch(fs.readFileSync(path.join(member, 'docs/AGENT_POLICY.md'), 'utf8'), /deslop-please/u);
  }
  assert.ok(!fs.existsSync(path.join(nshRoot, 'member_suite_nsh/backend.ts')));
  const core = fs.readFileSync(path.join(root, 'framework/member_suite_domain/src/lib.rs'), 'utf8');
  assert.match(core, /pub async fn scaffold_status/u);
  assert.match(core, /#\[tokio::test\]/u);
  assert.match(fs.readFileSync(path.join(nshRoot, 'member_suite_core/src/lib.rs'), 'utf8'), /pub use member_suite_domain::\*/u);
  const stages = JSON.parse(fs.readFileSync(path.join(nshRoot, '.harness/stages.json'), 'utf8'));
  assert.deepEqual(stages.test.unit[0].args, ['test', '--manifest-path', '../framework/member_suite_domain/Cargo.toml', '--lib']);

  assert.equal(server.development[0].cwd, '.');
  assert.equal(web.development[0].cwd, '.');
  assert.ok(fs.lstatSync(path.join(root, server.directory, 'go.mod')).isFile());
  assert.ok(fs.lstatSync(path.join(root, web.directory, 'package.json')).isFile());
  const webRoot = path.join(root, web.directory);
  assert.deepEqual(fs.readFileSync(path.join(nshRoot, 'member_suite_nsh/assets/logo.png')),
    fs.readFileSync(path.join(webRoot, 'public/logo.png')));
  assert.match(fs.readFileSync(path.join(webRoot, '.env.dev'), 'utf8'), /^VITE_API_BASE_URL=http:\/\/127\.0\.0\.1:8080$/mu);
  assert.ok(fs.existsSync(path.join(webRoot, 'src/data/api/system.ts')));
  const webLayer = JSON.parse(fs.readFileSync(path.join(webRoot, '.harness/bifang/inventory.json'), 'utf8'));
  assert.ok(webLayer.active.includes('react-web.adapter'));
  assert.ok(!webLayer.active.some(id => id.startsWith('go-server.')));
});

test('Workspace members can choose their own backend while Web add-ons stay scoped', t => {
  const { scratch, root, harness, cli } = fixture(t);
  const server = 'go-server.adapter';
  const desktop = ['nsh.web', 'tauri.adapter'];
  const webFeatures = ['react-web.identity-session', 'react-web.list-view'];
  const selection = [...desktop, ...webFeatures, server];
  const formArgs = ['form', 'create', '--workspace-members', '--phase', 'details'];
  const supportedModes = ids => Object.fromEntries(harness(...formArgs, ...ids.flatMap(id => ['--select', id])).forms
    .filter(form => ['nsh', 'tauri'].includes(form.pack))
    .map(form => [form.pack, form.fields.find(field => field.id === 'serverMode').options.map(option => option.value)]));
  assert.deepEqual(supportedModes(desktop), { nsh: ['none', 'existing'], tauri: ['none', 'existing'] });
  assert.deepEqual(supportedModes(selection), { nsh: ['none', 'existing', 'create'], tauri: ['none', 'existing', 'create'] });

  const create = ['create', '--root', root];
  const backend = { serverMode: 'create' };
  rejected(cli(...create, ...workspaceMemberInputs(scratch, ['web', 'macos'], desktop,
    { adapterOptions: { nsh: backend } })), /serverMode=create 需要同批选择后端适配器/u);
  rejected(cli(...create, ...workspaceMemberInputs(scratch, ['web', 'macos'], desktop,
    { adapterOptions: { tauri: { serverMode: 'existing' } } })), /devBaseUrl/u);
  assert.equal(harness(...create, ...workspaceMemberInputs(scratch, ['android', 'server'], ['nsh.mobile', server],
    { adapterOptions: { nsh: backend } })).status, 'preview');
  assert.ok(!fs.existsSync(root));

  const inputs = workspaceMemberInputs(scratch, undefined, selection, {
    adapterPlatforms: { nsh: ['web'], tauri: ['macos'], 'go-server': ['server'], 'react-web': ['web'] },
    adapterOptions: { nsh: backend, tauri: backend, 'react-web': { serverMode: 'none' } },
  });
  assert.equal(harness(...create, ...inputs).status, 'preview');
  assert.equal(harness(...create, ...inputs, '--apply').status, 'created');
  const read = file => fs.readFileSync(path.join(root, file), 'utf8');
  const active = id => JSON.parse(read(id + '/.harness/bifang/inventory.json')).active;
  const initialized = id => JSON.parse(read(id + '/.harness/creation.json')).initialized;
  assert.equal(initialized('member_suite_nsh').find(item => item.capability === 'nsh.adapter').serverMode, 'create');
  assert.match(read('member_suite_nsh/member_suite_nsh/backend.ts'), /http:\/\/127\.0\.0\.1:8080/u);
  assert.match(read('member_suite_nsh/package.json'), /--port 8790/u);
  assert.equal(initialized('member_suite_tauri').find(item => item.capability === 'tauri.adapter').serverMode, 'create');
  assert.match(read('member_suite_tauri/member_suite_tauri_gui/backend.config.json'), /http:\/\/127\.0\.0\.1:8080/u);
  assert.match(read('member_suite_web/.env.dev'), /^VITE_API_BASE_URL=$/mu);
  assert.ok([...webFeatures, 'react.auth-session'].every(id => active('member_suite_web').includes(id)));
  assert.ok([...webFeatures, 'react.auth-session'].every(id => !active('member_suite_tauri').includes(id)));
  for (const origin of ['http://127.0.0.1:8790', 'http://localhost:1420', 'http://127.0.0.1:1420']) {
    assert.ok(read('member_suite_server/configs/config-dev.yaml').split('\n').includes('    - ' + origin));
    assert.ok(!read('member_suite_server/configs/config.yaml').includes(origin));
  }
  assert.ok(!active('member_suite_nsh').includes(server) && !active('member_suite_tauri').includes(server));
});

test('Workspace member append rejects an occupied sibling before changing the Workspace', t => {
  const { scratch, root, inventory, harness, cli } = fixture(t);
  harness('create', '--empty-workspace', '--root', root, '--apply');
  const manual = path.join(root, 'member_suite_web');
  fs.mkdirSync(manual);
  fs.writeFileSync(path.join(manual, 'manual.txt'), 'pre-existing work');
  const before = fs.readFileSync(inventory);
  const beforeEntries = fs.readdirSync(root).sort();
  const args = ['add', '--root', root, ...workspaceMemberInputs(scratch, ['server', 'web'],
    ['go-server.adapter', 'react-web.adapter'])];

  for (const apply of [[], ['--apply']]) {
    rejected(cli(...args, ...apply), /子项目 ID 或目录已存在：member_suite_web/u);
    assert.deepEqual(fs.readFileSync(inventory), before);
    assert.deepEqual(fs.readdirSync(root).sort(), beforeEntries);
    assert.equal(fs.readFileSync(path.join(manual, 'manual.txt'), 'utf8'), 'pre-existing work');
  }
});

test('Workspace member append leaves no staged members or framework files after a later scaffold fails', async t => {
  const { scratch, root, inventory, harness, cli } = fixture(t);
  harness('create', '--empty-workspace', '--root', root, '--apply');
  const before = fs.readFileSync(inventory);
  const beforeEntries = fs.readdirSync(root).sort();
  const harnessEntries = fs.readdirSync(path.join(root, '.harness')).sort();
  const frameworkEntries = fs.readdirSync(path.join(root, 'framework')).sort();
  const invalidArgs = ['--root', root, ...workspaceMemberInputs(scratch, ['macos', 'web'],
    ['nsh.desktop', 'react-web.adapter'], { adapterOptions: { 'react-web': { serverMode: 'existing' } } })];
  rejected(cli('add', ...invalidArgs), /服务接线需要 devBaseUrl/u);

  const chosen = ['nsh.desktop', 'react-web.adapter'];
  const [, , request] = workspaceMemberInputs(scratch, ['macos', 'web'], chosen);
  const failingHook = path.join(scratch, 'failing-web.mjs');
  fs.writeFileSync(failingHook, 'export function initialize() { throw new Error("模拟第二个成员脚手架失败"); }\n');
  const catalog = testCatalog();
  const webAdapter = catalog.capabilities.get('react-web.adapter');
  catalog.capabilities.set('react-web.adapter', {
    ...webAdapter,
    hooks: { ...webAdapter.hooks, initialize: failingHook },
  });
  await assert.rejects(addWorkspaceProject({
    catalog,
    chosen,
    values: { root, request, 'workspace-members': true, apply: true },
    harnessRoot: path.dirname(path.dirname(engineFile)),
  }), /模拟第二个成员脚手架失败/u);
  assert.deepEqual(fs.readFileSync(inventory), before);
  assert.deepEqual(fs.readdirSync(root).sort(), beforeEntries);
  assert.deepEqual(fs.readdirSync(path.join(root, '.harness')).sort(), harnessEntries);
  assert.deepEqual(fs.readdirSync(path.join(root, 'framework')).sort(), frameworkEntries);
});

test('Workspace member append retains edits made after member installation when rollback is needed', async t => {
  const { scratch, root, inventory, manifest, harness } = fixture(t);
  harness('create', '--empty-workspace', '--root', root, '--apply');
  const chosen = ['go-server.adapter', 'react-web.adapter'];
  const [, , request] = workspaceMemberInputs(scratch, ['server', 'web'], chosen);
  const web = path.join(root, 'member_suite_web');
  const editedManifest = Buffer.concat([fs.readFileSync(inventory), Buffer.from('\n')]);
  const note = 'concurrent user edit';
  let recovery;
  const renameDirectory = fs.renameSync;
  fs.renameSync = (source, destination) => {
    const result = renameDirectory(source, destination);
    if (destination === web) {
      recovery = path.dirname(source);
      fs.writeFileSync(path.join(web, 'editor-note.txt'), note);
      fs.writeFileSync(inventory, editedManifest);
    }
    return result;
  };
  try {
    const values = { root, request, apply: true, 'workspace-members': true };
    await assert.rejects(addWorkspaceProject({ values, chosen, catalog: testCatalog(),
      harnessRoot: path.dirname(path.dirname(engineFile)) }), error => {
      assert.match(error.message + '\n' + (error.cause?.message ?? ''), /Workspace 清单已改变/u);
      assert.ok(recovery && error.message.includes(recovery));
      return true;
    });
  } finally {
    fs.renameSync = renameDirectory;
  }

  assert.deepEqual(fs.readFileSync(inventory), editedManifest);
  assert.deepEqual(manifest().projects, []);
  assert.ok(!fs.existsSync(web));
  assert.ok(!fs.existsSync(path.join(root, 'member_suite_server')));
  assert.ok(!fs.existsSync(path.join(root, '.harness/workspace-add.lock')));
  assert.equal(fs.readFileSync(path.join(recovery, 'member_suite_web/editor-note.txt'), 'utf8'), note);
  assert.ok(fs.lstatSync(path.join(recovery, 'member_suite_server/go.mod')).isFile());
});

test('A legacy Workspace with Han in its path can still verify existing members', t => {
  const { scratch, root, harness, cli, member } = fixture(t);
  harness('create', '--empty-workspace', '--root', root, '--apply');
  harness('add', ...member('api', '业务接口', '处理请求', 'go-server.adapter', ['server']), '--apply');
  const legacy = path.join(scratch, '旧项目');
  fs.renameSync(root, legacy);
  const inventory = path.join(legacy, 'workspace.json');
  const before = fs.readFileSync(inventory);
  const beforeEntries = fs.readdirSync(legacy).sort();
  const [, , ...memberInputs] = member('jobs', '任务服务', '调度任务', 'go-server.adapter', ['server']);
  const args = ['add', '--root', legacy, ...memberInputs];
  rejected(cli(...args), /不能包含汉字/u);
  rejected(cli(...args, '--apply'), /不能包含汉字/u);
  assert.deepEqual(fs.readFileSync(inventory), before);
  assert.deepEqual(fs.readdirSync(legacy).sort(), beforeEntries);
  harness('verify', '--root', legacy, '--project', 'api_server');
});

test('Workspace release and package forms select members and share one release gate answer', t => {
  const { scratch, root, manifest, harness, cli } = fixture(t);
  const args = workspaceMemberInputs(scratch, ['macos', 'ios', 'android', 'server', 'web'],
    ['nsh.desktop', 'nsh.mobile', 'nsh.tui', 'go-server.adapter', 'react-web.adapter'], { purpose: undefined });
  harness('create', '--root', root, ...args, '--apply');
  const members = manifest().projects;
  const ids = ['member_suite_web', 'member_suite_nsh'];
  const scope = ids.flatMap(id => ['--project', id]);
  const coldCache = path.join(scratch, 'empty-cache');
  const all = harness('form', 'package', '--root', root, ...members.flatMap(({ id }) => ['--project', id]));
  assert.deepEqual(all.projects.map(({ id }) => id), members.map(({ id }) => id));
  for (const command of ['release', 'ship']) {
    rejected(cli(command, '--root', root, ...scope), /每次只接受一个 --project/u);
  }
  const outsideScope = 'member_suite_server';
  fs.appendFileSync(path.join(root, outsideScope, '.harness/bifang/SKILLS.md'), '\nlocal edit\n');

  for (const stage of ['release', 'package']) {
    const formArgs = ['form', stage, '--root', root];
    const unscoped = harness(...formArgs, '--cache-dir', coldCache);
    assert.deepEqual(unscoped.fields.map(field => field.id), ['projects']);
    const [picker] = unscoped.fields;
    assert.equal(picker.multiple, true);
    assert.equal(picker.minItems, 1);
    assert.equal(picker.required, true);
    assert.equal(picker.cliOption, '--project');
    assert.ok(!Object.hasOwn(picker, 'default'));
    assert.deepEqual(picker.options.map(option => [option.value, option.label, option.description, option.directory]),
      members.map(member => [member.id, member.name, member.purpose, member.directory]));
    assert.ok(!fs.existsSync(coldCache));
    rejected(cli(...formArgs, ...scope, '--project', 'unknown'), /未登记子项目/u);
    rejected(cli(...formArgs, ...scope, '--project', ids[0]), /不同的 --project/u);
    rejected(cli(...formArgs, '--project', outsideScope), /受管层存在本地修改/u);

    const group = harness(...formArgs, ...scope);
    assert.equal(group.workspace, root);
    assert.deepEqual(group.projects.map(project => project.id), ids);
    assert.equal(group.interaction.mode, 'one-question-per-turn');
    if (stage === 'release') {
      assert.deepEqual(group.fields.map(field => field.id), ['gates']);
      const [gates] = group.fields;
      assert.equal(gates.multiple, true);
      assert.equal(gates.required, true);
      assert.equal(gates.minItems, 0);
      assert.ok(!Object.hasOwn(gates, 'default'));
      assert.deepEqual(gates.options.map(option => option.value), ['e2e', 'semanticReview']);
    } else {
      assert.deepEqual(group.fields, []);
      assert.match(unscoped.interaction.instructions, /先等用户选定项目/u);
      assert.match(group.interaction.instructions, /每轮只展示当前项目/u);
    }
    for (const { id, root: memberRoot, result } of group.projects) {
      assert.equal(memberRoot, path.join(root, id));
      const single = harness(...formArgs, '--project', id);
      assert.ok(!Object.hasOwn(single, 'projects'));
      if (stage === 'package') {
        assert.deepEqual(result.forms, single.forms);
        assert.deepEqual(result.fields, single.fields);
        assert.deepEqual(result.fields.map(field => field.id), ['targets']);
        const [targets] = result.fields;
        const web = id === 'member_suite_web';
        const capability = web ? 'react-web.build' : 'nsh.package';
        const expected = web ? ['web'] : ['macos', 'android', 'ios-simulator', 'ios'];
        assert.equal(targets.type, 'list');
        assert.equal(targets.required, true);
        assert.equal(targets.multiple, true);
        assert.equal(targets.minItems, 1);
        assert.deepEqual(targets.options.map(({ value, capability, target }) => ({ value, capability, target })),
          expected.map(target => ({ value: capability + ':' + target, capability, target })));
        assert.ok(targets.options.every(option => option.label));
        if (web) {
          assert.equal(targets.derived, true);
          assert.deepEqual(targets.default, ['react-web.build:web']);
        } else {
          assert.ok(!targets.derived && !Object.hasOwn(targets, 'default'));
          assert.ok(result.forms[0].targets.some(target => target.value === 'tui' && target.workflow === 'project'));
        }
      } else {
        assert.deepEqual(result.fields, single.fields.filter(field => field.id !== 'gates'));
        assert.equal(result.packageTargets, undefined);
        assert.equal(single.packageTargets, undefined);
        assert.ok(!result.fields.some(field => ['after', 'notes'].includes(field.id)));
        const [gateSchema] = result.inheritedFields;
        assert.equal(gateSchema.id, 'gates');
        assert.deepEqual(gateSchema.choices, single.fields.find(field => field.id === 'gates').choices);
        const semantic = gateSchema.choices.find(choice => choice.id === 'semanticReview');
        const evidence = semantic.fields.find(field => field.id === 'evidence');
        assert.deepEqual(evidence.requiredWhen, { enabled: true });
        assert.deepEqual(evidence.fields, ['file', 'sha256', 'sourceHead', 'summary']);
      }
    }
  }
});

test('an empty Workspace directs release and package forms to register a member', t => {
  const { root, harness, cli } = fixture(t);
  harness('create', '--empty-workspace', '--root', root, '--apply');
  for (const stage of ['release', 'package']) {
    const result = cli('form', stage, '--root', root);
    rejected(result, /尚未登记子项目/u);
    assert.match(result.stderr, /form add/u);
  }
});

test('Workspace starts empty and accepts many separate projects of different and repeated types', t => {
  const { root, inventory, manifest, harness, cli, member } = fixture(t);
  fs.mkdirSync(root);
  const preview = harness('create', '--empty-workspace', '--root', root);
  assert.equal(preview.status, 'preview');
  assert.deepEqual(fs.readdirSync(root), []);
  const created = harness('create', '--empty-workspace', '--root', root, '--apply');
  assert.equal(created.name, 'Product Workspace');
  assert.deepEqual(manifest().projects, []);
  const agents = path.join(root, 'AGENTS.md');
  fs.appendFileSync(agents, '\nKeep the local Workspace rules.\n');
  const originalAgents = fs.readFileSync(agents, 'utf8');
  const renamedAgents = path.join(root, 'Agents.md');
  const temporaryAgents = path.join(root, 'agents-saved');
  fs.renameSync(agents, temporaryAgents);
  fs.renameSync(temporaryAgents, renamedAgents);
  const deslopUrl = /https:\/\/github\.com\/deterministic-machines\/deslop-please/gu;
  const packagePath = path.join(root, 'package.json');
  const packageBytes = fs.readFileSync(packagePath);
  assert.deepEqual(Object.keys(JSON.parse(packageBytes).scripts), ['projects', 'dev', 'debug', 'test']);
  const baseForm = harness('form', 'add', '--workspace-members');
  assert.deepEqual(baseForm.fields.map(field => field.id), ['nameZh', 'root', 'projectId', 'nameEn', 'owner']);
  const serverForm = harness('form', 'add', '--workspace-members', '--select', 'go-server.adapter');
  assert.equal(serverForm.phase, 'details');
  assert.deepEqual(serverForm.fields, []);
  assert.equal(serverForm.forms[0].capability, 'go-server.adapter');
  const projects = [
    ['billing', '业务服务', '管理账单业务', 'go-server.adapter', ['server'], 'Go', 'billing_server'],
    ['infra', '基础设施服务', '管理监控和配置', 'go-server.adapter', ['server'], 'Go', 'infra_server'],
    ['ops', 'NSH 桌面', '提供系统操作界面', 'nsh.desktop', ['macos'], 'NSH', 'ops_nsh'],
    ['ledger', 'Tauri 桌面', '提供账单管理桌面界面', 'tauri.adapter', ['macos'], 'Tauri', 'ledger_tauri'],
    ['portal', 'Web 门户', '提供业务查询界面', 'react-web.adapter', ['web'], 'Vite', 'portal_web'],
    ['shortcut', '浏览器扩展', '提供浏览器内的快捷入口', 'plasmo-extension.adapter', ['chrome-mv3', 'firefox-mv2'],
      'Plasmo', 'shortcut_extension'],
  ];
  for (const [base, name, purpose, adapter, hosts, technology, id] of projects) {
    const requirements = base === 'billing' ? '受理账单查询\n返回单次交易明细' : undefined;
    const details = requirements ? { requirements } : {};
    const args = member(base, name, purpose, adapter, hosts, details);
    const before = fs.readFileSync(inventory);
    const preview = harness('add', ...args);
    assert.equal(preview.status, 'preview');
    assert.equal(preview.projects[0].requirements, requirements);
    assert.ok(!fs.existsSync(path.join(root, id)));
    assert.deepEqual(fs.readFileSync(inventory), before);
    const added = harness('add', ...args, '--apply');
    assert.equal(added.status, 'added');
    assert.deepEqual(fs.readdirSync(root).filter(name => name.toLowerCase() === 'agents.md'), ['AGENTS.md']);
    const [registered] = added.projects;
    const memberRoot = path.join(root, id);
    assert.equal(registered.directory, id);
    assert.ok(!fs.readdirSync(memberRoot).some(name => name.toLowerCase() === 'agents.md'));
    assert.equal(registered.purpose, purpose);
    assert.ok(registered.technologies.includes(technology));
    const creation = JSON.parse(fs.readFileSync(path.join(memberRoot, '.harness/creation.json'), 'utf8'));
    assert.equal(creation.requirements, requirements);
    assert.ok(fs.existsSync(path.join(memberRoot, '.harness/bifang/inventory.json')));
    assert.ok(fs.existsSync(path.join(memberRoot, '.harness/bifang/stage-runner.mjs')));
    assert.ok(fs.existsSync(path.join(memberRoot, '.harness/bifang/skills/bifang-workflow-stages/SKILL.md')));
    const stages = JSON.parse(fs.readFileSync(path.join(memberRoot, '.harness/stages.json'), 'utf8'));
    assert.deepEqual(stages.test.unit.map(unit => unit.capability), creation.verified.map(item => item.capability));
    assert.deepEqual(fs.readFileSync(packagePath), packageBytes);
    if (technology === 'Go') assert.equal(fs.readFileSync(agents, 'utf8'), originalAgents);
  }
  assert.deepEqual(manifest().projects.map(item => item.id), projects.map(row => row[6]));
  const appendedAgents = fs.readFileSync(agents, 'utf8');
  assert.ok(appendedAgents.startsWith(originalAgents));
  assert.equal([...appendedAgents.matchAll(deslopUrl)].length, 1);
  assert.equal(appendedAgents.split('SeaQuery').length, 2);
  assert.match(appendedAgents, /SeaORM.*Entity.*SeaQuery.*SQLx.*Rustls/su);
  fs.writeFileSync(agents, originalAgents);
  const rustMember = ['--root', root, '--project', 'ops_nsh'];
  const rustUpgrade = harness('upgrade', ...rustMember);
  assert.deepEqual(rustUpgrade.migration.workspaceFiles.map(item => item.path), ['AGENTS.md']);
  assert.equal(fs.readFileSync(agents, 'utf8'), originalAgents);
  harness('upgrade', ...rustMember, '--apply', rustUpgrade.sha256);
  assert.equal(fs.readFileSync(agents, 'utf8'), appendedAgents);
  for (const id of ['ops_nsh', 'ledger_tauri']) {
    const scope = ['--root', root, '--project', id];
    const [form] = harness('form', 'package', ...scope).forms;
    assert.deepEqual(form.targets.map(target => target.value), ['macos']);
    const release = harness('form', 'release', ...scope);
    assert.equal(release.packageTargets, undefined);
    assert.equal(release.forms, undefined);
  }
  const web = path.join(root, 'portal_web');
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
  assert.deepEqual(manifest().projects.find(item => item.id === 'ledger_tauri').development, [
    { id: 'tauri', cwd: 'ledger_tauri_gui', command: 'pnpm', args: ['run', 'tauri', 'dev'], env: {}, debugEnv: { RUST_BACKTRACE: '1' } },
  ]);
  // Rust 成员并入 Workspace 根唯一的 Cargo 工作区，成员只用 `.workspace = true` 引用根登记。
  for (const id of ['ops_nsh', 'ledger_tauri']) assert.ok(!fs.existsSync(path.join(root, id, 'Cargo.toml')));
  const cargo = fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8');
  const metadata = JSON.parse(spawnSync('cargo', ['metadata', '--offline', '--no-deps', '--format-version', '1'],
    { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).stdout);
  const crates = metadata.packages.map(pkg => path.relative(root, path.dirname(pkg.manifest_path)).split(path.sep).join('/')).sort();
  assert.deepEqual(crates, ['framework/ledger_tauri_domain', 'framework/ops_domain', 'ledger_tauri/ledger_tauri_core',
    'ledger_tauri/ledger_tauri_gui/src-tauri', 'ops_nsh/ops_core', 'ops_nsh/ops_nsh']);
  assert.deepEqual(Object.keys(metadata.metadata['bifang-harness'].projects).sort(), ['ledger_tauri', 'ops_nsh']);
  for (const name of ['tokio', 'tauri', 'nsh-core', 'ops_domain', 'ledger_tauri_domain']) {
    assert.equal(cargo.match(new RegExp('^' + name + ' = ', 'gmu'))?.length, 1, name);
  }
  for (const crate of crates) {
    const manifest = fs.readFileSync(path.join(root, crate, 'Cargo.toml'), 'utf8');
    for (const [, table, body] of manifest.matchAll(/^\[((?:dev-|build-)?dependencies)\]\n([^[]*)/gmu)) {
      for (const line of body.split('\n').filter(Boolean)) assert.match(line, /^[\w-]+\.workspace = true$/u, crate + ' ' + table);
    }
  }
  assert.match(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), /^\/Cargo\.lock$/mu);
  assert.ok(fs.lstatSync(path.join(root, '.git')).isDirectory());
  assert.equal(manifest().repository, 'monorepo');
  assert.ok(projects.every(row => !fs.existsSync(path.join(root, row[6], '.git'))));
  for (const command of ['scope', 'load']) {
    const args = ['--root', root, '--project', 'ops_nsh', '--project', 'portal_web'];
    const selected = harness(command, ...args, ...(command === 'load' ? ['--role', 'developer'] : []));
    assert.deepEqual(selected.projects.map(item => item.id), ['ops_nsh', 'portal_web']);
    if (command === 'load') {
      assert.ok(selected.projects[0].result.steps.some(step => step.id === 'nsh.adapter'));
      assert.ok(!selected.projects[0].result.steps.some(step => step.id === 'react-web.adapter'));
      assert.ok(selected.projects[1].result.steps.some(step => step.id === 'react-web.adapter'));
      assert.ok(selected.projects[1].result.steps.some(step => step.id === 'workflow.records'));
    }
  }
  assert.match(cli('scope', '--root', root, '--project', 'unknown').stderr, /未登记子项目/u);
  assert.match(cli('scope', '--root', root, '--project', 'portal_web', '--project', 'portal_web').stderr, /不同的 --project/u);
  assert.equal(manifest().framework, 'framework');
  for (const [id, crate] of [['ops_nsh', 'ops'], ['ledger_tauri', 'ledger_tauri']]) {
    const facade = fs.readFileSync(path.join(root, id, crate + '_core/src/lib.rs'), 'utf8');
    assert.match(facade, new RegExp('pub use ' + crate + '_domain', 'u'));
    const core = path.join(root, 'framework', crate + '_domain', 'Cargo.toml');
    assert.ok(fs.lstatSync(core).isFile());
    const stages = JSON.parse(fs.readFileSync(path.join(root, id, '.harness/stages.json'), 'utf8'));
    assert.ok(stages.test.unit[0].args.includes('../framework/' + crate + '_domain/Cargo.toml'));
  }
  assert.equal(harness('verify', '--root', path.join(root, 'ops_nsh')).evidence[0].capability, 'nsh.adapter');
  assert.deepEqual(manifest().projects.find(item => item.id === 'shortcut_extension').development.map(entry => entry.id),
    ['chrome-mv3', 'firefox-mv2']);

  const bytes = fs.readFileSync(inventory);
  const [id, name, purpose, adapter, platforms] = projects[0];
  const duplicate = cli('add', ...member(id, name, purpose, adapter, platforms), '--apply');
  assert.match(duplicate.stderr, /子项目 ID 或目录已存在/u);
  const broken = cli('add', ...member('incomplete', '不支持的配置', '校验失败回滚', 'tauri.autostart', ['macos']), '--apply');
  assert.match(broken.stderr, /补齐自动接线/u);
  const reserved = path.join(root, 'manual_server');
  fs.mkdirSync(reserved);
  fs.writeFileSync(path.join(reserved, 'own.txt'), 'owner data');
  const occupied = cli('add', ...member('manual', '保留目录', '检查冲突', 'go-server.adapter', ['server']), '--apply');
  assert.match(occupied.stderr, /子项目 ID 或目录已存在/u);
  assert.equal(fs.readFileSync(path.join(reserved, 'own.txt'), 'utf8'), 'owner data');
  assert.ok(!fs.existsSync(path.join(root, 'incomplete_tauri')));
  assert.deepEqual(fs.readFileSync(inventory), bytes);
  assert.deepEqual(fs.readdirSync(path.join(root, '.harness')).sort(),
    ['lifecycle-io.mjs', 'run-workspace.mjs', 'stage-runner.mjs', 'workspace-cargo.mjs', 'workspace-framework.mjs']);
  const next = member('scheduled_jobs', '调度服务', '处理定时任务', 'go-server.adapter', ['server']);
  const lock = path.join(root, '.harness/workspace-add.lock');
  fs.mkdirSync(lock);
  assert.match(cli('add', ...next, '--apply').stderr, /有另一次添加正在进行/u);
  fs.rmdirSync(lock);
  assert.deepEqual(fs.readFileSync(inventory), bytes);
  assert.equal(harness('add', ...next, '--apply').projects[0].id, 'scheduled_jobs_server');
  assert.equal(manifest().projects.length, projects.length + 1);
});

test('Harness previews the approved Logo and dispatches it on confirmed creation', t => {
  const { scratch, root, harness, inventory } = fixture(t);
  const logo = createLogoFixture(scratch);
  const master = fs.readFileSync(logo.logoMaster);
  const sha256 = createHash('sha256').update(master).digest('hex');
  const candidateDigests = Object.fromEntries(Object.entries(logo.logoCandidates).map(([id, file]) =>
    [id, createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));
  harness('create', '--empty-workspace', '--root', root, '--apply');
  const inputs = [
    ['desktop', 'desktop_nsh', ['macos'], ['nsh.desktop', 'nsh.about'], 'desktop_nsh/assets/logo.png', true],
    ['portal', 'portal_web', ['web'], ['react-web.adapter'], 'public/logo.png', false],
  ];
  const expected = generateIconSet(master).get('logo.png');
  for (const [projectId, memberId, platforms, selections, runtimeLogo, brand] of inputs) {
    const request = path.join(scratch, projectId + '.json');
    fs.writeFileSync(request, JSON.stringify({ projectId, adapterPlatforms: adapterPlatformsFor(selections, platforms),
      nameZh: projectId, nameEn: projectId, owner: 'Fixture Owner', purpose: '核对身份资源派发', ...logo }));
    const args = ['--root', root, '--workspace-members', '--request', request, ...selections.flatMap(id => ['--select', id])];
    const before = fs.readFileSync(inventory);
    const [preview] = harness('add', ...args).projects;
    const memberRoot = path.join(root, memberId);
    assert.equal(preview.root, memberRoot);
    assert.equal(preview.identityResources.logo.sha256, sha256);
    assert.equal(preview.identityResources.logo.selectedCandidate, 'candidate-2');
    assert.deepEqual(preview.identityResources.logo.candidates, candidateDigests);
    assert.ok(!fs.existsSync(memberRoot));
    assert.deepEqual(fs.readFileSync(inventory), before);
    harness('add', ...args, '--apply');
    const creation = JSON.parse(fs.readFileSync(path.join(memberRoot, '.harness/creation.json'), 'utf8'));
    assert.deepEqual(creation.identityResources, preview.identityResources);
    assert.deepEqual(fs.readFileSync(path.join(memberRoot, creation.identityResources.logo.master)), master);
    assert.deepEqual(fs.readFileSync(path.join(memberRoot, runtimeLogo)), expected);
    assert.ok(!JSON.stringify(creation).includes(scratch));
    if (brand) assert.equal(creation.identityResources.brandSupport.source, 'bifang');
  }
});

test('missing, duplicate and unconfirmed Logo candidates leave the Workspace untouched', t => {
  const { scratch, root, cli, harness, inventory } = fixture(t);
  const { logoCandidates, logoMaster } = createLogoFixture(scratch);
  const unconfirmed = path.join(scratch, 'unconfirmed.png');
  fs.copyFileSync(logoMaster, unconfirmed);
  harness('create', '--empty-workspace', '--root', root, '--apply');
  const entries = fs.readdirSync(root).sort();
  const registration = fs.readFileSync(inventory);
  const newRoot = path.join(scratch, 'Other Workspace');
  const cases = [
    [{ logoCandidates: undefined }, /logoCandidates/u],
    [{ logoMaster: undefined }, /logoMaster/u],
    [{ logoCandidates: { ...logoCandidates, 'candidate-1': unconfirmed } }, /不同的可见图案/u],
    [{ logoMaster: unconfirmed }, /logoMaster 须为用户选中/u],
  ];
  for (const [fields, error] of cases) {
    const inputs = workspaceMemberInputs(scratch, ['server'], ['go-server.adapter'], fields);
    for (const apply of [[], ['--apply']]) {
      rejected(cli('create', '--root', newRoot, ...inputs, ...apply), error);
      rejected(cli('add', '--root', root, ...inputs, ...apply), error);
      assert.ok(!fs.existsSync(newRoot));
      assert.deepEqual(fs.readdirSync(root).sort(), entries);
      assert.deepEqual(fs.readFileSync(inventory), registration);
    }
  }
});

test('root development scripts dispatch to the registered member directory and propagate exit status', {
  skip: process.platform === 'win32',
}, t => {
  const { scratch, root, harness, manifest, member } = fixture(t);
  harness('create', '--empty-workspace', '--root', root, '--apply');
  harness('add', ...member('api', '业务接口', '提供管理业务 API', 'go-server.adapter', ['server']), '--apply');
  harness('add', ...member('desktop', 'NSH 桌面', '用于管理业务', 'nsh.desktop', ['macos']), '--apply');
  harness('add', ...member('portal', '网页', '网页入口', 'react-web.adapter', ['web']), '--apply');
  // 旧版登记的入口没有环境变量声明，升级该成员时按能力包声明补上。
  const workspaceFile = path.join(root, 'workspace.json');
  const registered = JSON.parse(fs.readFileSync(workspaceFile, 'utf8'));
  const apiEntry = () => registered.projects.find(project => project.id === 'api_server').development[0];
  assert.deepEqual([apiEntry().env, apiEntry().debugEnv], [{ APP_ENV: 'dev' }, { GOTRACEBACK: 'all' }]);
  delete apiEntry().env;
  delete apiEntry().debugEnv;
  const portalEntry = registered.projects.find(project => project.id === 'portal_web').development[0];
  assert.deepEqual(portalEntry.env, {});
  delete portalEntry.env;
  fs.writeFileSync(workspaceFile, JSON.stringify(registered, null, 2) + '\n');
  // 单独升级一个成员并刷新 runner 时，只列出仍由旧版登记的其他成员；已登记 env 的成员不算。
  fs.appendFileSync(path.join(root, '.harness/run-workspace.mjs'), '// stale\n');
  const legacy = harness('upgrade', '--root', root, '--project', 'api_server');
  assert.deepEqual(legacy.migration.pendingDevelopmentEnv.members, ['portal_web']);
  harness('upgrade', '--root', root, '--project', 'api_server', '--apply', legacy.sha256);
  const upgradedApi = JSON.parse(fs.readFileSync(workspaceFile, 'utf8')).projects.find(project => project.id === 'api_server');
  assert.deepEqual([upgradedApi.development[0].env, upgradedApi.development[0].debugEnv], [{ APP_ENV: 'dev' }, { GOTRACEBACK: 'all' }]);
  const tools = path.join(scratch, 'bin');
  fs.mkdirSync(tools);
  for (const tool of ['go', 'pnpm']) {
    fs.writeFileSync(path.join(tools, tool), '#!/usr/bin/env node\n' +
      'console.log(JSON.stringify({args:process.argv.slice(2), cwd:process.cwd(), rust:process.env.RUST_BACKTRACE, ' +
      'go:process.env.GOTRACEBACK, stage:process.env.BIFANG_STAGE, app:process.env.APP_ENV}));\n' +
      'process.exitCode=Number(process.env.BIFANG_TEST_EXIT ?? 0);\n', { mode: 0o755 });
  }
  const runner = path.join(root, '.harness/run-workspace.mjs');
  const launch = (args, override = {}) => spawnSync(process.execPath, [runner, ...args], { cwd: root, encoding: 'utf8',
    env: { ...process.env, PATH: tools + path.delimiter + process.env.PATH,
      RUST_BACKTRACE: undefined, GOTRACEBACK: undefined, APP_ENV: undefined, ...override } });
  const listing = launch(['list']);
  assert.equal(listing.status, 0, listing.stderr);
  assert.match(listing.stdout, /api_server\/[\s\S]+提供管理业务 API[\s\S]+Go \/ Gin[\s\S]+desktop_nsh\//u);
  assert.match(launch(['dev']).stderr, /请选择要启动或测试的项目 ID/u);

  const api = launch(['dev', 'api_server'], { BIFANG_STAGE: 'release', APP_ENV: 'prod', BIFANG_TEST_EXIT: '23' });
  assert.equal(api.status, 23, api.stderr);
  assert.deepEqual(JSON.parse(api.stdout).args, ['run', './cmd/server']);
  assert.equal(JSON.parse(api.stdout).cwd, path.join(root, 'api_server'));
  assert.equal(JSON.parse(api.stdout).stage, 'dev');
  assert.equal(JSON.parse(api.stdout).app, 'dev');
  const apiDebug = JSON.parse(launch(['debug', 'api_server']).stdout);
  assert.equal(apiDebug.go, 'all');
  assert.equal(apiDebug.rust, undefined);
  assert.equal(JSON.parse(launch(['debug', 'api_server'], { GOTRACEBACK: 'system' }).stdout).go, 'system');
  const web = JSON.parse(launch(['debug', 'portal_web']).stdout);
  assert.equal(web.go, undefined);
  assert.equal(web.rust, undefined);
  assert.equal(web.app, undefined);
  assert.equal(JSON.parse(launch(['debug', 'desktop_nsh']).stdout).rust, '1');
  const desktop = launch(['debug', 'desktop_nsh'], { RUST_BACKTRACE: 'full', APP_ENV: 'fixture' });
  assert.equal(desktop.status, 0, desktop.stderr);
  assert.deepEqual(JSON.parse(desktop.stdout), {
    args: ['run', 'dev:desktop'], cwd: path.join(root, 'desktop_nsh'), rust: 'full', stage: 'dev', app: 'fixture',
  });
  assert.equal(manifest().projects[1].development[0].id, 'nsh-desktop');
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(packageJson.scripts.dev, 'node .harness/run-workspace.mjs dev');
  assert.equal(packageJson.scripts.test, 'node .harness/run-workspace.mjs test');
  const config = path.join(root, 'api_server/.harness/stages.json');
  const go = JSON.parse(fs.readFileSync(config, 'utf8')).test.unit[0];
  assert.equal(go.reporter, 'go-json');
  fs.writeFileSync(path.join(tools, 'go'), '#!/usr/bin/env node\n' +
    'if (process.env.BIFANG_STAGE !== "test" || process.env.APP_ENV !== "test") process.exit(32);\n' +
    'console.log(JSON.stringify({ Action: "pass", Test: "TestFixture" }));\n', { mode: 0o755 });
  const tested = launch(['test', 'api_server']);
  assert.equal(tested.status, 0, tested.stderr);
  assert.deepEqual(JSON.parse(tested.stdout), { stage: 'test', results: [{ capability: 'go-server.adapter', passed: 1 }] });
});
