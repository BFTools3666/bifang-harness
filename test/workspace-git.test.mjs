import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createLogoFixture } from './logo-fixture.mjs';
import { engineArgs, engineFile } from './workspace.mjs';

function fixture(t, { pullRequests = false } = {}) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-workspace-git-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'workspace');
  const request = path.join(scratch, 'request.json');
  const logo = createLogoFixture(scratch);
  const prCli = path.join(scratch, 'pr-cli.mjs');
  const prDirectory = path.join(scratch, 'pull-requests');
  if (pullRequests) {
    fs.copyFileSync(new URL('./fixtures/multiuser-pr-cli.mjs.txt', import.meta.url), prCli);
    fs.chmodSync(prCli, 0o755);
    fs.mkdirSync(prDirectory);
  }
  function execute(command, args, cwd = scratch) {
    return spawnSync(command, args, {
      cwd, env: { ...process.env, BIFANG_PR_CLI: pullRequests ? prCli : '', BIFANG_TEST_PR_DIRECTORY: prDirectory },
      encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
    });
  }
  function success(result) {
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result.stdout.trim();
  }
  const cliAt = (directory, operation, ...args) => {
    const command = operation === 'record' ? [operation, args.shift()] : [operation];
    return execute(process.execPath, [engineFile, ...engineArgs([...command, '--root', directory, ...args])]);
  };
  const cli = (...args) => cliAt(root, ...args);
  const runAt = (...args) => JSON.parse(success(cliAt(...args)));
  const run = (...args) => JSON.parse(success(cli(...args)));
  const git = (...args) => success(execute('git', args, root));
  const write = (relative, contents) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  };
  function add(id) {
    const projectId = id.replace(/_server$/u, '');
    fs.writeFileSync(request, JSON.stringify({ projectId, nameZh: '账单服务', nameEn: projectId,
      owner: 'Git Fixture', purpose: '管理账单', adapterPlatforms: { 'go-server': ['server'] }, ...logo }));
    const [member] = run('add', '--workspace-members', '--request', request, '--select', 'go-server.adapter', '--apply').projects;
    const stagesFile = id + '/.harness/stages.json';
    const stages = JSON.parse(fs.readFileSync(path.join(root, stagesFile), 'utf8'));
    stages.test.unit = [{ capability: 'go-server.adapter', cwd: '.', command: 'node',
      args: ['--test', '--test-reporter=tap', '.harness/unit.test.mjs'], reporter: 'tap' }];
    write(stagesFile, JSON.stringify(stages));
    write(id + '/.harness/unit.test.mjs', 'import { equal } from "node:assert/strict";\n' +
      'import test from "node:test";\ntest("unit stage", () => equal(process.env.BIFANG_STAGE, "test"));\n');
    return member;
  }
  run('create', '--empty-workspace', '--apply');
  git('config', '--local', 'user.name', 'Workspace Git Fixture');
  git('config', '--local', 'user.email', 'fixture@example.invalid');
  git('config', '--local', 'commit.gpgsign', 'false');
  git('config', '--local', 'tag.gpgsign', 'false');
  git('config', '--local', 'core.hooksPath', path.join(scratch, 'unused-hooks'));
  return { scratch, root, cli, cliAt, run, runAt, git, add, write, request };
}

test('one Workspace baseline commits reviewed members and leaves unrelated staging intact', t => {
  const { root, cli, run, git, add, write } = fixture(t);
  add('billing_server');
  add('audit_server');
  assert.match(cli('finalize', '--project', 'billing_server').stderr, /同时选择：audit_server/u);
  const selected = ['--project', 'billing_server', '--project', 'audit_server'];
  const snapshot = run('verify', '--snapshot', ...selected);
  assert.deepEqual(snapshot.projects.map(item => item.id), ['billing_server', 'audit_server']);
  const preview = run('finalize', ...selected);
  assert.equal(preview.sourceSha256, snapshot.sourceSha256);
  write('unrelated.txt', 'A separate staged change\n');
  git('add', '--', 'unrelated.txt');
  const result = run('finalize', ...selected, '--apply', preview.sha256);
  assert.equal(result.status, 'finalized');
  assert.equal(result.head, git('rev-parse', 'HEAD'));
  assert.equal(git('status', '--porcelain'), 'A  unrelated.txt');
  for (const id of ['audit_server', 'billing_server']) {
    assert.ok(!fs.existsSync(path.join(root, id, '.git')));
    const state = JSON.parse(git('show', 'HEAD:' + id + '/.harness/verification.json'));
    assert.equal(state.sourceSha256, preview.sourceSha256);
  }
  assert.deepEqual(JSON.parse(git('show', 'HEAD:workspace.json')).projects.map(item => item.id), ['billing_server', 'audit_server']);
  const cargo = git('show', 'HEAD:Cargo.toml');
  fs.appendFileSync(path.join(root, 'Cargo.toml'), '\n# Independent root change\n');
  add('third_server');
  const next = run('finalize', '--project', 'third_server');
  run('finalize', '--project', 'third_server', '--apply', next.sha256);
  assert.equal(git('show', 'HEAD:Cargo.toml'), cargo);
  assert.equal(git('diff', '--name-only'), 'Cargo.toml');
  assert.equal(git('diff', '--cached', '--name-only'), 'unrelated.txt');
  assert.ok(git('diff-tree', '--name-only', '--no-commit-id', '-r', 'HEAD').split('\n')
    .every(file => file.startsWith('third_server/') || file === 'workspace.json'));
});

test('release freezes the merged engineering records for each promotion of the same version', t => {
  const { root, cli, run, git, add, request } = fixture(t);
  add('billing_server');
  add('audit_server');
  const baseline = ['finalize', '--project', 'billing_server', '--project', 'audit_server'];
  run(...baseline, '--apply', run(...baseline).sha256);
  const member = 'billing_server';
  const record = (kind, projects, id, title, fields) => {
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 1, id, title, date: '2026-12-01', ...fields }));
    return run('record', kind, ...projects.flatMap(project => ['--project', project]), '--request', request, '--apply').path;
  };
  record('plan', [member], 'export', '张三的导出计划', { goal: '导出账单', steps: ['实现导出'], verification: ['检查字段'] });
  record('adr', [member, 'audit_server'], 'csv', '采用统一列名', { context: '两个服务交换账单', decision: '共享列名', consequences: '兼容旧账单' });
  record('changelog', ['audit_server'], 'query', '仅审计服务可见', { changes: ['新增查询'] });
  git('add', '--', 'docs');
  git('commit', '-m', 'docs: 记录账单导出方案');
  const data = { branch: 'main', channel: 'test', version: '0.1.0', date: '2026-12-01',
    notes: { featureOptimizations: [{ 'zh-CN': '支持导出', 'en-US': 'Export billing data' }] },
    gates: { e2e: { enabled: false }, semanticReview: { enabled: false } }, after: { action: 'none' } };
  const args = ['release', '--project', member, '--request', request];
  fs.writeFileSync(request, JSON.stringify(data));
  const first = run(...args);
  assert.equal(first.release.recordsArchive.count, 2);
  assert.ok(!fs.existsSync(path.join(root, member, 'docs/releases')));
  record('changelog', [member], 'export', '李四修复空账单', { changes: ['空账单保留表头'] });
  git('add', '--', 'docs');
  git('commit', '-m', 'fix: 记录空账单兼容行为');
  fs.writeFileSync(request, JSON.stringify(data));
  assert.match(cli(...args, '--apply', first.sha256).stderr, /摘要不匹配/u);
  const archivePaths = new Set();
  for (const channel of ['test', 'beta', 'release']) {
    fs.writeFileSync(request, JSON.stringify({ ...data, channel }));
    const preview = run(...args);
    const archive = preview.release.recordsArchive;
    assert.equal(archive.count, 3);
    const file = member + '/' + archive.path;
    archivePaths.add(file);
    assert.ok(!fs.existsSync(path.join(root, file)));
    const applied = run(...args, '--apply', preview.sha256);
    assert.equal(git('rev-parse', 'refs/heads/' + channel), applied.head);
    const blob = spawnSync('git', ['show', applied.release.tag + ':' + file], { cwd: root });
    assert.equal(blob.status, 0);
    assert.equal(createHash('sha256').update(blob.stdout).digest('hex'), archive.sha256);
    const markdown = blob.stdout.toString('utf8');
    for (const title of ['张三的导出计划', '采用统一列名', '李四修复空账单', '空账单保留表头']) assert.ok(markdown.includes(title));
    assert.ok(!markdown.includes('仅审计服务可见'));
    assert.equal(run(...args, '--apply', preview.sha256).head, applied.head);
    assert.equal(git('status', '--porcelain'), '');
  }
  assert.equal(archivePaths.size, 3);
  for (const file of archivePaths) assert.ok(git('ls-files', '--', file));
});

test('a fresh autocrlf checkout verifies the original and centralized managed layers', t => {
  const { root, scratch, run, runAt, git, add, write } = fixture(t);
  const id = 'billing_server';
  const attributes = path.join(root, '.gitattributes');
  const productRule = 'product.txt text eol=crlf\n';
  fs.appendFileSync(attributes, productRule);
  add(id);
  const layer = id + '/.harness/bifang';
  const file = 'SKILLS.md';
  const expected = fs.readFileSync(path.join(root, layer, file));
  const options = ['--project', id];
  const preview = run('finalize', ...options);
  run('finalize', ...options, '--apply', preview.sha256);
  assert.ok(git('show', 'HEAD:.gitattributes').includes(productRule.trim()));
  git('tag', 'member-local');
  const central = '.harness/projects/' + id;
  fs.mkdirSync(path.dirname(path.join(root, central)), { recursive: true });
  fs.renameSync(path.join(root, id, '.harness'), path.join(root, central));
  write('product.txt', 'Product data\n');
  git('add', '--all');
  git('commit', '-m', 'Move the member state to the Workspace');

  const checkout = path.join(scratch, 'crlf-checkout');
  git('clone', '--config', 'core.autocrlf=true', '--template=', root, checkout);
  assert.deepEqual(fs.readFileSync(path.join(checkout, 'product.txt')), Buffer.from('Product data\r\n'));
  const check = relative => {
    assert.deepEqual(fs.readFileSync(path.join(checkout, relative, file)), expected);
    return runAt(checkout, 'verify', ...options).inventorySha256;
  };
  const current = check(central + '/bifang');
  git('-C', checkout, 'checkout', '--detach', 'member-local');
  assert.equal(check(layer), current);
});

test('Workspace baseline includes a member registered through adoption', t => {
  const { root, scratch, cli, run, runAt, git, add, write, request } = fixture(t);
  // Existing Monorepos may predate the generated Git attributes and root Cargo workspace.
  fs.unlinkSync(path.join(root, '.gitattributes'));
  fs.unlinkSync(path.join(root, 'Cargo.toml'));
  add('billing_server');
  const id = 'legacy_portal';
  const member = path.join(root, id);
  write(id + '/package.json', JSON.stringify({ name: 'legacy-portal', version: '1.2.3',
    packageManager: 'pnpm@10.0.0', dependencies: { react: '^19.0.0' }, devDependencies: { vite: '^7.0.0' },
    scripts: { dev: 'vite', test: 'vitest run' } }));
  write(id + '/pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  for (const file of ['index.html', 'vite.config.ts', 'src/main.tsx']) write(id + '/' + file, '\n');
  const adoption = runAt(member, 'upgrade', '--adopt');
  assert.equal(adoption.migration.action, 'register');
  const adopted = runAt(member, 'upgrade', '--adopt', '--apply', adoption.sha256);
  assert.equal(adopted.verification.adapters[0].capability, 'react-web.adapter');
  assert.equal(fs.existsSync(path.join(member, '.harness/creation.json')), false);
  const selected = ['--project', 'billing_server', '--project', id];
  const snapshot = run('verify', '--snapshot', ...selected);
  assert.deepEqual(snapshot.projects.map(project => project.id), ['billing_server', id]);
  const preview = run('finalize', ...selected);
  assert.equal(preview.sourceSha256, snapshot.sourceSha256);
  write(id + '/src/main.tsx', 'export {};\n');
  const stale = cli('finalize', ...selected, '--apply', preview.sha256);
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /摘要不匹配/u);
  for (const project of ['billing_server', id]) {
    assert.equal(fs.existsSync(path.join(root, project, '.harness/verification.json')), false);
  }
  const refreshed = run('finalize', ...selected);
  const applied = run('finalize', ...selected, '--apply', refreshed.sha256);
  assert.equal(applied.head, git('rev-parse', 'HEAD'));
  for (const project of ['billing_server', id]) {
    const state = JSON.parse(git('show', 'HEAD:' + project + '/.harness/verification.json'));
    assert.equal(state.sourceSha256, refreshed.sourceSha256);
    assert.equal(state.inventorySha256, snapshot.projects.find(item => item.id === project).inventorySha256);
  }
  assert.equal(git('show', 'HEAD:' + id + '/src/main.tsx'), 'export {};');
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('ls-files', '--', 'Cargo.toml'), '');

  fs.writeFileSync(request, JSON.stringify({ projectId: 'desk', nameZh: '账单桌面', nameEn: 'Desk',
    owner: 'Git Fixture', purpose: '查看账单', adapterPlatforms: { tauri: ['macos'] }, ...createLogoFixture(scratch) }));
  const [desktop] = run('add', '--workspace-members', '--request', request, '--select', 'tauri.adapter', '--apply').projects;
  const finalize = ['finalize', '--project', desktop.id];
  run(...finalize, '--apply', run(...finalize).sha256);
  assert.match(git('show', 'HEAD:Cargo.toml'), /desk_tauri\/desk_tauri_gui\/src-tauri/u);
  assert.equal(git('status', '--porcelain'), '');
});

test('Workspace baseline requires affected consumers only for a changed shared library', t => {
  const { root, cli, run, git, add, write } = fixture(t);
  const library = 'framework/billing_rules';
  const rules = library + '/rules.go';
  write(library + '/go.mod', 'module example.invalid/billing-rules\n\ngo 1.26.0\n');
  write(rules, 'package billingrules\n\nconst Rate = 1\n');
  function addConsumer(id) {
    add(id);
    fs.appendFileSync(path.join(root, id, 'go.mod'),
      '\nrequire example.invalid/billing-rules v0.0.0\nreplace example.invalid/billing-rules => ../' + library + '\n');
  }
  function finalize(...selection) {
    const preview = run('finalize', ...selection);
    return run('finalize', ...selection, '--apply', preview.sha256);
  }
  addConsumer('billing_server');
  const billing = finalize('--project', 'billing_server');
  const billingRecord = git('show', 'HEAD:billing_server/.harness/verification.json');
  addConsumer('reports_server');
  const reports = finalize('--project', 'reports_server');
  assert.equal(git('diff', '--name-only', billing.head, reports.head, '--', library), '');
  const reportsRecord = git('show', 'HEAD:reports_server/.harness/verification.json');

  addConsumer('audit_server');
  write(rules, 'package billingrules\n\nconst Rate = 2\n');
  write('billing_server/local.txt', 'Existing member change outside the new baseline\n');
  const denied = cli('finalize', '--project', 'audit_server');
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /framework.*同时选择/u);
  assert.match(denied.stderr, /billing_server/u);
  assert.match(denied.stderr, /reports_server/u);
  assert.equal(git('rev-parse', 'HEAD'), reports.head);
  assert.match(git('show', 'HEAD:' + rules), /Rate = 1/u);
  assert.equal(fs.existsSync(path.join(root, 'audit_server/.harness/verification.json')), false);

  const dependency = 'reports_server/go.mod';
  const original = fs.readFileSync(path.join(root, dependency), 'utf8');
  const withoutLibrary = original.replace(/^.*example\.invalid\/billing-rules.*\n/gmu, '');
  assert.notEqual(withoutLibrary, original);
  assert.match(git('show', 'HEAD:' + dependency), /example\.invalid\/billing-rules/u);
  write(dependency, withoutLibrary);
  const stillDenied = cli('finalize', '--project', 'audit_server', '--project', 'billing_server');
  assert.notEqual(stillDenied.status, 0);
  assert.match(stillDenied.stderr, /reports_server/u);
  write(dependency, original);

  const audit = finalize('--project', 'audit_server', '--project', 'billing_server', '--project', 'reports_server');
  assert.equal(audit.head, git('rev-parse', 'HEAD'));
  assert.match(git('show', 'HEAD:' + rules), /Rate = 2/u);
  assert.equal(git('show', 'HEAD:billing_server/.harness/verification.json'), billingRecord);
  assert.equal(git('show', 'HEAD:reports_server/.harness/verification.json'), reportsRecord);
  assert.match(git('show', 'HEAD:audit_server/.harness/verification.json'), /sourceSha256/u);
  assert.equal(git('status', '--porcelain'), '?? billing_server/local.txt');
});

test('Workspace baseline keeps out-of-scope manifest edits out of the commit', t => {
  const { root, cli, run, git, add, write } = fixture(t);
  add('billing_server');
  const first = run('finalize', '--project', 'billing_server');
  const initial = run('finalize', '--project', 'billing_server', '--apply', first.sha256);
  add('audit_server');
  const original = fs.readFileSync(path.join(root, 'workspace.json'), 'utf8');
  const edited = JSON.parse(original);
  edited.projects.find(project => project.id === 'billing_server').purpose = 'Unreviewed change';
  write('workspace.json', JSON.stringify(edited));
  const denied = cli('finalize', '--project', 'audit_server');
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /workspace\.json.*未选项目/u);
  assert.equal(git('rev-parse', 'HEAD'), initial.head);
  assert.equal(fs.readFileSync(path.join(root, 'workspace.json'), 'utf8'), JSON.stringify(edited));
  write('workspace.json', original);
  const resumed = run('finalize', '--project', 'audit_server');
  run('finalize', '--project', 'audit_server', '--apply', resumed.sha256);
  assert.equal(git('status', '--porcelain'), '');
});

test('Workspace push gates affected members and fast-forwards the shared channel and ships member tags from an exact detached tag', t => {
  const { scratch, root, cli, cliAt, run, runAt, git, add, request, write } = fixture(t, { pullRequests: true });
  add('billing_server');
  add('audit_server');
  const billingInventory = 'billing_server/.harness/bifang/inventory.json';
  const billingSelectionSha = JSON.parse(fs.readFileSync(path.join(root, billingInventory), 'utf8')).sha256;
  const selected = ['--project', 'billing_server', '--project', 'audit_server'];
  const baseline = run('finalize', ...selected);
  run('finalize', ...selected, '--apply', baseline.sha256);
  git('init', '--bare', '--initial-branch=main', '--template=', path.join(scratch, 'remote.git'));
  git('remote', 'add', 'fixture', path.join(scratch, 'remote.git'));
  const push = ['push', '--remote', 'fixture'];
  assert.match(cli(...push, '--project', 'billing_server').stderr, /同时选择：audit_server/u);
  const first = run(...push, ...selected);
  assert.deepEqual(run(...push, ...selected, '--apply', first.sha256).verification.map(item => item.id), ['billing_server', 'audit_server']);
  assert.match(cli(...push, ...selected).stderr, /禁止直接向 main 推送/u);
  const workBranch = 'work/billing';
  git('switch', '-c', workBranch);
  git('push', 'fixture', 'HEAD:refs/heads/' + workBranch);
  write('billing_server/new.txt', 'Member source\n');
  git('add', '--', 'billing_server/new.txt');
  git('commit', '-m', 'feat: 更新账单');
  const memberPush = run(...push, '--project', 'billing_server');
  const pushedMember = run(...push, '--project', 'billing_server', '--apply', memberPush.sha256);
  assert.equal(pushedMember.verification[0].unit.results[0].passed, 1);
  assert.equal(pushedMember.pullRequest.status, 'created');
  assert.equal(pushedMember.pullRequest.base, 'main');
  assert.equal(pushedMember.pullRequest.head, workBranch);
  git('switch', 'main');
  git('merge', '--ff-only', workBranch);

  const data = { version: '0.1.0', branch: 'main', date: '2026-11-30', channel: 'release',
    notes: { featureOptimizations: [{ 'zh-CN': '增加查询', 'en-US': 'Added queries' }] },
    gates: { e2e: { enabled: false }, semanticReview: { enabled: false } }, after: { action: 'push', remote: 'fixture' } };
  fs.writeFileSync(request, JSON.stringify({ ...data, tag: 'v0.1.0-custom' }));
  assert.match(cli('release', '--project', 'billing_server', '--request', request).stderr, /成员前缀 billing_server/u);
  fs.writeFileSync(request, JSON.stringify(data));
  for (const id of ['billing_server', 'audit_server']) {
    const args = ['release', '--project', id, '--request', request];
    const preview = run(...args);
    const released = run(...args, '--apply', preview.sha256);
    assert.equal(released.release.tag, id + '/v0.1.0-20261130');
    if (id === 'billing_server') assert.equal(released.release.selectionSha256, billingSelectionSha);
    assert.equal(released.head, git('rev-parse', released.release.tag));
    assert.deepEqual(git('diff-tree', '--name-only', '--no-commit-id', '-r', 'HEAD').split('\n'),
      [id + '/.harness/release-context.json', id + '/' + released.release.recordsArchive.path, id + '/release-notes.json']);
    assert.equal(run(...args, '--apply', preview.sha256).head, released.head);
    assert.equal(released.release.channelRef, 'release');
    assert.equal(git('rev-parse', 'refs/heads/release'), released.head);
  }
  const billingTag = 'billing_server/v0.1.0-20261130';
  const billingRef = 'refs/tags/' + billingTag;
  const billingHead = git('rev-parse', billingRef + '^{commit}');
  const mainHead = git('rev-parse', 'main');
  assert.notEqual(mainHead, billingHead);
  assert.equal(git('ls-remote', 'fixture', billingRef), '');
  // Make the shallow sender's boundary reachable from an advertised ref on the receiver.
  git('push', 'fixture', billingHead + ':refs/heads/ci/shallow-base');
  const checkout = path.join(scratch, 'release-checkout');
  git('clone', '--depth=1', '--branch', billingTag, '--template=', pathToFileURL(root).href, checkout);
  const checkoutGit = (...args) => git('-C', checkout, ...args);
  checkoutGit('remote', 'add', 'fixture', path.join(scratch, 'remote.git'));
  assert.equal(checkoutGit('rev-parse', '--is-shallow-repository'), 'true');
  assert.equal(checkoutGit('rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD');
  assert.equal(checkoutGit('rev-parse', 'HEAD'), billingHead);
  const taggedInventory = path.join(checkout, billingInventory);
  const originalInventory = fs.readFileSync(taggedInventory);
  assert.equal(JSON.parse(originalInventory).sha256, billingSelectionSha);
  const untracked = path.join(checkout, 'billing_server/after-tag.txt');
  fs.writeFileSync(untracked, 'Unreviewed source change\n');
  const dirty = cliAt(checkout, 'ship', '--project', 'billing_server');
  assert.notEqual(dirty.status, 0);
  assert.match(dirty.stderr, /干净的工作区/u);
  fs.unlinkSync(untracked);
  const detached = runAt(checkout, 'ship', '--project', 'billing_server');
  assert.equal(detached.releaseHead, billingHead);
  const shipped = runAt(checkout, 'ship', '--project', 'billing_server', '--apply', detached.sha256);
  assert.equal(shipped.status, 'refs-verified');
  assert.deepEqual(fs.readFileSync(taggedInventory), originalInventory);
  assert.deepEqual(shipped.refs.map(item => item.ref), ['refs/heads/release', billingRef]);
  assert.equal(git('ls-remote', 'fixture', 'refs/heads/release').split('\t')[0], billingHead);
  assert.equal(git('rev-parse', 'main'), mainHead);
  const tagObject = checkoutGit('rev-parse', billingRef);
  assert.equal(git('ls-remote', 'fixture', billingRef).split('\t')[0], tagObject);
  const auditDelivery = run('ship', '--project', 'audit_server');
  const auditRefs = run('ship', '--project', 'audit_server', '--apply', auditDelivery.sha256).refs;
  assert.deepEqual(auditRefs.map(item => item.ref), ['refs/heads/release', 'refs/tags/audit_server/v0.1.0-20261130']);
  assert.equal(auditRefs[0].actual, mainHead);
  git('-C', path.join(scratch, 'remote.git'), 'update-ref', '-d', billingRef, tagObject);
  const rewind = cliAt(checkout, 'ship', '--project', 'billing_server', '--apply', detached.sha256);
  assert.notEqual(rewind.status, 0);
  assert.equal(git('ls-remote', 'fixture', billingRef), '');
  assert.equal(git('ls-remote', 'fixture', 'refs/heads/release').split('\t')[0], mainHead);
  checkoutGit('fetch', '--no-tags', '--depth=1', 'origin', 'main');
  checkoutGit('update-ref', billingRef, mainHead, tagObject);
  const wrongTag = cliAt(checkout, 'ship', '--project', 'billing_server');
  assert.notEqual(wrongTag.status, 0);
  assert.match(wrongTag.stderr, /发布.*(?:标签|引用)/u);
  assert.equal(checkoutGit('rev-parse', 'HEAD'), billingHead);
  assert.equal(git('ls-remote', 'fixture', 'refs/heads/main').split('\t')[0], first.head);
  assert.equal(git('ls-remote', 'fixture', 'refs/heads/' + workBranch).split('\t')[0], memberPush.head);
  assert.equal(git('status', '--porcelain'), '');
  assert.ok(fs.existsSync(path.join(root, 'audit_server/release-notes.json')));
});

test('Workspace push scopes member records by path, including deletions and both sides of a move', t => {
  const { scratch, root, cli, run, git, add, write } = fixture(t);
  const billing = 'billing_server';
  const audit = 'audit_server';
  add(billing);
  add(audit);
  const baseline = ['finalize', '--project', billing, '--project', audit];
  run(...baseline, '--apply', run(...baseline).sha256);
  const remote = path.join(scratch, 'records.git');
  git('init', '--bare', '--initial-branch=main', '--template=', remote);
  git('remote', 'add', 'fixture', remote);
  git('push', 'fixture', 'main');
  git('switch', '-c', 'work/records');
  const push = ['push', '--remote', 'fixture'];
  const blockedFor = (selected, omitted) => {
    const result = cli(...push, '--project', selected);
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes('请同时选择：' + omitted), result.stderr);
  };
  const commit = message => {
    git('add', '--all');
    git('commit', '-m', message);
  };
  const syncBaseline = () => git('push', 'fixture', 'HEAD:refs/heads/work/records');
  const plan = 'docs/work_plan/' + billing + '/invoice-export.md';
  const adr = 'docs/adr/' + billing + '/export-format.md';
  const change = 'docs/changelog/' + billing + '/export-available.md';
  write(plan, 'Plan\n');
  write(adr, 'Decision\n');
  commit('Add billing records');
  blockedFor(billing, audit); // A new remote branch retains the full Workspace baseline rule.
  syncBaseline();

  write(change, 'Change\n');
  fs.unlinkSync(path.join(root, adr));
  commit('Record the change and remove the old billing decision');
  assert.deepEqual(run(...push, '--project', billing).projects.map(project => project.id), [billing]);
  blockedFor(audit, billing);
  syncBaseline();
  const auditDirectory = path.join(root, 'docs/work_plan', audit);
  fs.mkdirSync(auditDirectory);
  fs.renameSync(path.join(root, plan), path.join(auditDirectory, 'invoice-export.md'));
  commit('Transfer the plan from billing to audit');
  blockedFor(billing, audit);
  blockedFor(audit, billing);
  assert.equal(run(...push, '--project', billing, '--project', audit).status, 'preview');
  syncBaseline();

  for (const record of ['docs/adr/_shared/interface.md', 'docs/changelog/legacy.md', 'docs/adr/unknown/new.md']) {
    write(record, 'Workspace decision\n');
    commit('Add ' + record);
    blockedFor(billing, audit);
    syncBaseline();
  }
});

test('branch push runs registered units for workflow-only and adapter members', t => {
  const { scratch, root, cli, run, runAt, git, add, write } = fixture(t);
  add('billing_server');
  const id = 'legacy_app';
  const member = path.join(root, id);
  write(id + '/package.json', JSON.stringify({ name: 'legacy-app', version: '1.0.0' }));
  write(id + '/sum.mjs', 'export const sum = (a, b) => a + b;\n');
  const adopt = ['upgrade', '--adopt', '--select', 'git.release'];
  const adoption = runAt(member, ...adopt);
  assert.equal(adoption.mode, 'workflow');
  runAt(member, ...adopt, '--apply', adoption.sha256);
  const stages = id + '/.harness/stages.json';
  const unitFile = id + '/sum.test.mjs';
  const unit = { capability: 'product.unit', cwd: '.', command: 'node',
    args: ['--test', '--test-reporter=tap', 'sum.test.mjs'], reporter: 'tap' };
  const setUnits = routes => write(stages, JSON.stringify({
    schemaVersion: 1, test: { unit: routes }, beta: { e2e: [] }, release: { e2e: [] },
  }));
  setUnits([]);
  write(unitFile, 'import "./sum.mjs";\n');
  const selected = ['--project', id, '--project', 'billing_server'];
  const baseline = run('finalize', ...selected);
  run('finalize', ...selected, '--apply', baseline.sha256);
  const remote = path.join(scratch, 'push.git');
  git('init', '--bare', '--initial-branch=main', '--template=', remote);
  git('remote', 'add', 'fixture', remote);
  const args = ['push', '--remote', 'fixture', ...selected];
  function blockedApply(pattern) {
    const preview = run(...args);
    const failed = cli(...args, '--apply', preview.sha256);
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, pattern);
    assert.equal(git('ls-remote', 'fixture'), '');
  }
  blockedApply(/需要已登记的单元测试命令/u);
  setUnits([unit]);
  git('commit', '-am', 'Register the legacy test entry');
  blockedApply(/单元测试未报告非空通过结果/u);
  write(unitFile, 'import test from "node:test";\nimport assert from "node:assert/strict";\n' +
    'import { sum } from "./sum.mjs";\ntest("sum", () => assert.equal(sum(2, 3), 5));\n');
  const manifest = 'billing_server/go.mod';
  const original = fs.readFileSync(path.join(root, manifest));
  write(manifest, 'module broken.example/server\n');
  git('commit', '-am', 'Exercise the selected adapter check');
  const broken = cli(...args);
  assert.notEqual(broken.status, 0);
  assert.match(broken.stderr, /需要有效的 Go\/Gin 成员/u);
  assert.equal(git('ls-remote', 'fixture'), '');
  write(manifest, original);
  git('commit', '-am', 'Restore the Go adapter');
  const preview = run(...args);
  const pushed = run(...args, '--apply', preview.sha256);
  assert.deepEqual(pushed.verification.map(({ id, unit }) => [id, unit.results]), [
    ['legacy_app', [{ capability: 'product.unit', passed: 1 }]],
    ['billing_server', [{ capability: 'go-server.adapter', passed: 1 }]],
  ]);
  assert.equal(git('ls-remote', 'fixture', 'refs/heads/main').split('\t')[0], pushed.head);
});

test('central member state supports verification, upgrade, test and idempotent release', t => {
  const { root, scratch, cli, run, git, add, write, request } = fixture(t);
  const id = 'billing_server';
  add(id);
  const directory = 'billing-app';
  const member = path.join(root, directory);
  fs.renameSync(path.join(root, id), member);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'workspace.json')));
  manifest.projects[0].directory = directory;
  write('workspace.json', JSON.stringify(manifest));
  const legacy = path.join(member, '.harness');
  const statePath = '.harness/projects/' + id;
  const state = path.join(root, statePath);
  fs.mkdirSync(path.dirname(state), { recursive: true });
  fs.renameSync(legacy, state);
  fs.renameSync(path.join(state, 'unit.test.mjs'), path.join(member, 'unit.test.mjs'));
  const stages = JSON.parse(fs.readFileSync(path.join(state, 'stages.json')));
  stages.test.unit[0].args[2] = 'unit.test.mjs';
  write(statePath + '/stages.json', JSON.stringify(stages));
  const selected = ['--project', id];
  assert.equal(run('version', ...selected).version, '0.1.0');
  const form = spawnSync(process.execPath, [engineFile, ...engineArgs(['form', 'package', '--root', root, ...selected])], { encoding: 'utf8' });
  assert.equal(form.status, 0, form.stderr);
  assert.equal(JSON.parse(form.stdout).stage, 'package');
  assert.ok(run('load', ...selected, '--role', 'developer'));
  manifest.projects[0].stateDirectory = statePath;
  write('workspace.json', JSON.stringify(manifest));
  const upgrade = run('upgrade', ...selected);
  assert.equal(upgrade.writeRoot, '../' + statePath + '/bifang');
  run('upgrade', ...selected, '--apply', upgrade.sha256);
  const verify = run('verify', ...selected);
  assert.equal(verify.root, member);
  assert.ok(!fs.existsSync(legacy));
  const stageTest = spawnSync(process.execPath, ['.harness/run-workspace.mjs', 'test', id], { cwd: root, encoding: 'utf8' });
  assert.equal(stageTest.status, 0, stageTest.stderr);
  assert.equal(JSON.parse(stageTest.stdout).results[0].passed, 1);
  const baseline = run('finalize', ...selected);
  run('finalize', ...selected, '--apply', baseline.sha256);
  assert.ok(git('ls-files', '--', statePath + '/verification.json'));
  const remote = path.join(scratch, 'central-release.git');
  git('init', '--bare', '--template=', remote);
  git('remote', 'add', 'fixture', remote);
  fs.writeFileSync(request, JSON.stringify({ version: '0.1.0', branch: 'main', date: '2026-11-30', channel: 'release',
    notes: { featureOptimizations: [{ 'zh-CN': '查询', 'en-US': 'Query' }] },
    gates: { e2e: { enabled: false }, semanticReview: { enabled: false } }, after: { action: 'push', remote: 'fixture' } }));
  const args = ['release', ...selected, '--request', request];
  const preview = run(...args);
  const released = run(...args, '--apply', preview.sha256);
  assert.deepEqual(git('diff-tree', '--name-only', '--no-commit-id', '-r', 'HEAD').split('\n'),
    [statePath + '/release-context.json', directory + '/' + released.release.recordsArchive.path, directory + '/release-notes.json']);
  const checkout = path.join(scratch, 'central-release-checkout');
  git('clone', '--config', 'core.autocrlf=true', '--template=', '--branch', released.release.tag, root, checkout);
  for (const relative of [statePath + '/release-context.json', directory + '/release-notes.json', directory + '/' + released.release.recordsArchive.path]) {
    const blob = spawnSync('git', ['show', released.head + ':' + relative], { cwd: root });
    assert.equal(blob.status, 0);
    assert.deepEqual(fs.readFileSync(path.join(checkout, relative)), blob.stdout);
  }
  assert.equal(run(...args, '--apply', preview.sha256).head, released.head);
  const ship = run('ship', ...selected);
  assert.equal(run('ship', ...selected, '--apply', ship.sha256).status, 'refs-verified');
  assert.equal(fs.existsSync(legacy), false);
  manifest.projects[0].stateDirectory = '../foreign';
  write('workspace.json', JSON.stringify(manifest));
  assert.match(cli('verify', ...selected).stderr, /stateDirectory/u);
  manifest.projects[0].stateDirectory = statePath;
  write('workspace.json', JSON.stringify(manifest));
  fs.mkdirSync(legacy);
  write(directory + '/.harness/stages.json', JSON.stringify(stages));
  assert.match(cli('verify', ...selected).stderr, /同时存在集中与本地/u);
  delete manifest.projects[0].stateDirectory;
  write('workspace.json', JSON.stringify(manifest));
  fs.rmSync(legacy, { recursive: true });
  fs.renameSync(state, legacy);
  fs.mkdirSync(state);
  assert.equal(run('verify', ...selected).root, member);
});

test('a release rolls back partially staged metadata when Git ignores the archive and can retry', t => {
  const { root, cli, run, git, add, request, write } = fixture(t);
  const id = 'billing_server';
  add(id);
  const selected = ['--project', id];
  const baseline = run('finalize', ...selected);
  run('finalize', ...selected, '--apply', baseline.sha256);
  const refs = git('show-ref', '--head');
  const contents = file => fs.existsSync(file) ? fs.readFileSync(file) : null;
  const notesFile = path.join(root, id, 'release-notes.json');
  const contextFile = path.join(root, id, '.harness/release-context.json');
  const [notes, context] = [notesFile, contextFile].map(contents);
  write('.git/info/exclude', '/' + id + '/docs/releases/\n');
  fs.writeFileSync(request, JSON.stringify({ channel: 'test', branch: 'main', version: '0.1.0', date: '2026-12-01',
    notes: { bugFixes: [{ 'zh-CN': '修复导出', 'en-US': 'Fix export' }] },
    gates: { e2e: { enabled: false }, semanticReview: { enabled: false } }, after: { action: 'none' } }));
  const args = ['release', ...selected, '--request', request];
  const preview = run(...args);
  const failed = cli(...args, '--apply', preview.sha256);
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /git .*add .* failed/u);
  assert.equal(git('show-ref', '--head'), refs);
  assert.equal(git('status', '--porcelain', '--untracked-files=all'), '');
  assert.deepEqual(contents(notesFile), notes);
  assert.deepEqual(contents(contextFile), context);
  assert.ok(!fs.existsSync(path.join(root, id, 'docs/releases')));
  write('.git/info/exclude', '');
  assert.equal(run(...args, '--apply', preview.sha256).status, 'released');
  assert.ok(git('ls-files', '--', id + '/' + preview.release.recordsArchive.path));
});
