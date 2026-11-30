import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
      purpose, targetPlatforms, ...details }));
    return ['--root', root, '--request', file, '--select', adapter];
  }
  return { scratch, root, inventory, manifest, runFrom, cli, harness, member };
}

function rejected(result, message) {
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, message);
}

test('Workspace creation preserves bilingual names under an English directory', t => {
  const { scratch, harness } = fixture(t);
  const root = path.join(scratch, 'bifang-test-project');
  const request = path.join(scratch, 'workspace-request.json');
  const name = '毕方测试项目';
  const nameEn = 'Bifang Test Project';
  fs.writeFileSync(request, JSON.stringify({ name }));
  const args = ['--root', root, '--request', request];
  const legacy = harness('create', ...args);
  assert.equal(legacy.name, name);
  assert.ok(!Object.hasOwn(legacy, 'nameEn'));

  fs.writeFileSync(request, JSON.stringify({ name, nameEn }));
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
    rejected(cli('create', '--root', root), /不能包含汉字/u);
    rejected(cli('create', '--root', root, '--apply'), /不能包含汉字/u);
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
  const createFromSource = (...args) => runFrom(source, 'create', ...args);
  const blocked = result => rejected(result, /现有项目目录之外/u);

  blocked(createFromSource('--root', 'new-workspace'));
  blocked(cli('create', '--root', target, '--apply'));
  assert.ok(!fs.existsSync(target));

  const link = path.join(scratch, 'outside-alias');
  fs.symlinkSync(source, link, process.platform === 'win32' ? 'junction' : 'dir');
  blocked(cli('create', '--root', path.join(link, 'new-workspace'), '--apply'));
  assert.ok(!fs.existsSync(target));

  const repository = path.join(scratch, 'repository');
  fs.mkdirSync(repository);
  const git = spawnSync('git', ['init', '--quiet', '--template='], { cwd: repository, encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  const empty = path.join(repository, 'empty');
  fs.mkdirSync(empty);
  blocked(cli('create', '--root', empty));
  blocked(cli('create', '--root', empty, '--apply'));
  assert.deepEqual(fs.readdirSync(empty), []);
  assert.deepEqual(fs.readdirSync(repository).sort(), ['.git', 'empty']);

  fs.mkdirSync(path.join(scratch, '.harness'));
  const sibling = createFromSource('--root', root, '--apply');
  assert.equal(sibling.status, 0, sibling.stderr);
  assert.equal(JSON.parse(sibling.stdout).status, 'created');
  assert.ok(fs.existsSync(path.join(root, 'workspace.json')));

  const nested = path.join(root, 'framework', 'new-workspace');
  blocked(cli('create', '--root', nested));
  blocked(cli('create', '--root', nested, '--apply'));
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
    rejected(cli('create', '--root', target), /现有项目目录之外/u);
    rejected(cli('create', '--root', target, '--apply'), /现有项目目录之外/u);
    assert.ok(!fs.existsSync(target));
  }
});

test('Workspace, standalone and member creation require an explicit destination', t => {
  const { scratch, cli } = fixture(t);
  const routes = [['create'], ['create', '--select', 'go-server.adapter'], ['add', '--select', 'go-server.adapter']];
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
    targetPlatforms: ['server'] }));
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
  const { scratch, root, inventory, runFrom, cli, harness, member } = fixture(t);
  const [, , ...inputs] = member('api', '业务接口', '处理业务请求', 'go-server.adapter', ['server']);
  harness('create', '--root', root, '--apply');
  const bytes = fs.readFileSync(inventory);
  const workspaceFiles = fs.readdirSync(root).sort();
  const workspaceDirectory = path.join(root, 'framework');
  const preview = runFrom(workspaceDirectory, 'add', '--root', root, ...inputs);
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).root, path.join(root, 'api'));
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
  assert.equal(added.root, path.join(root, 'api'));
  assert.equal(added.member.name, '业务接口');
  assert.ok(fs.existsSync(path.join(root, 'api/.harness/creation.json')));
});

test('A legacy Workspace with Han in its path can still verify existing members', t => {
  const { scratch, root, harness, cli, member } = fixture(t);
  harness('create', '--root', root, '--apply');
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
  harness('verify', '--root', legacy, '--project', 'api');
});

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
  const baseForm = harness('form', 'add');
  assert.deepEqual(baseForm.fields.map(field => field.id), ['nameZh', 'root', 'projectId', 'nameEn', 'owner']);
  const serverForm = harness('form', 'add', '--select', 'go-server.adapter');
  assert.equal(serverForm.phase, 'details');
  assert.deepEqual(serverForm.fields.map(field => field.id), ['purpose', 'requirements']);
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
  for (const id of ['nsh_desktop', 'tauri_desktop']) {
    const scope = ['--root', root, '--project', id];
    const [form] = harness('form', 'package', ...scope).forms;
    assert.deepEqual(form.targets.map(target => target.value), ['macos']);
    const release = harness('form', 'release', ...scope);
    assert.deepEqual(release.packageTargets, [{ capability: form.capability, targets: form.targets }]);
  }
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

test('Harness previews the approved Logo and dispatches it on confirmed creation', t => {
  const { scratch, root, harness, inventory } = fixture(t);
  const master = fs.readFileSync(new URL('../.agents/skills/bifang-ui-identity/assets/defaults/icon.png', import.meta.url));
  const sha256 = createHash('sha256').update(master).digest('hex');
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
    const args = ['--root', root, '--request', request, ...selections.flatMap(id => ['--select', id])];
    const before = fs.readFileSync(inventory);
    const preview = harness('add', ...args);
    assert.equal(preview.status, 'preview');
    assert.equal(preview.root, path.join(preview.workspace, projectId));
    assert.equal(preview.identityResources.logo.sha256, sha256);
    assert.ok(!fs.existsSync(preview.root));
    assert.deepEqual(fs.readFileSync(inventory), before);
    const added = harness('add', ...args, '--apply');
    assert.deepEqual(added.identityResources, preview.identityResources);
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
