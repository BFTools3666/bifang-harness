import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createLogoFixture } from './logo-fixture.mjs';
import { engineArgs, engineFile } from './workspace.mjs';

function fixture(t) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-workspace-git-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'workspace');
  const request = path.join(scratch, 'request.json');
  const logo = createLogoFixture(scratch);
  function execute(command, args, cwd = scratch) {
    return spawnSync(command, args, {
      cwd, env: { ...process.env, BIFANG_PR_CLI: '' }, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
    });
  }
  function success(result) {
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result.stdout.trim();
  }
  const cliAt = (directory, operation, ...args) => execute(process.execPath,
    [engineFile, ...engineArgs([operation, '--root', directory, ...args])]);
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
    fs.writeFileSync(request, JSON.stringify({ projectId: id, nameZh: '账单服务', nameEn: id,
      owner: 'Git Fixture', purpose: '管理账单', targetPlatforms: ['server'], ...logo }));
    const { member } = run('add', '--request', request, '--select', 'go-server.adapter', '--apply');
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
  add('billing_api');
  add('audit_api');
  assert.match(cli('finalize', '--project', 'billing_api').stderr, /同时选择：audit_api/u);
  const selected = ['--project', 'billing_api', '--project', 'audit_api'];
  const snapshot = run('verify', '--snapshot', ...selected);
  assert.deepEqual(snapshot.projects.map(item => item.id), ['billing_api', 'audit_api']);
  const preview = run('finalize', ...selected);
  assert.equal(preview.sourceSha256, snapshot.sourceSha256);
  write('unrelated.txt', 'A separate staged change\n');
  git('add', '--', 'unrelated.txt');
  const result = run('finalize', ...selected, '--apply', preview.sha256);
  assert.equal(result.status, 'finalized');
  assert.equal(result.head, git('rev-parse', 'HEAD'));
  assert.equal(git('status', '--porcelain'), 'A  unrelated.txt');
  for (const id of ['audit_api', 'billing_api']) {
    assert.ok(!fs.existsSync(path.join(root, id, '.git')));
    const state = JSON.parse(git('show', 'HEAD:' + id + '/.harness/verification.json'));
    assert.equal(state.sourceSha256, preview.sourceSha256);
  }
  assert.deepEqual(JSON.parse(git('show', 'HEAD:workspace.json')).projects.map(item => item.id), ['billing_api', 'audit_api']);
  add('third_api');
  const next = run('finalize', '--project', 'third_api');
  run('finalize', '--project', 'third_api', '--apply', next.sha256);
  assert.equal(git('status', '--porcelain'), 'A  unrelated.txt');
  assert.ok(git('diff-tree', '--name-only', '--no-commit-id', '-r', 'HEAD').split('\n')
    .every(file => file.startsWith('third_api/') || file === 'workspace.json'));
});

test('Workspace baseline includes a member registered through adoption', t => {
  const { root, cli, run, runAt, git, add, write } = fixture(t);
  add('billing_api');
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
  const selected = ['--project', 'billing_api', '--project', id];
  const snapshot = run('verify', '--snapshot', ...selected);
  assert.deepEqual(snapshot.projects.map(project => project.id), ['billing_api', id]);
  const preview = run('finalize', ...selected);
  assert.equal(preview.sourceSha256, snapshot.sourceSha256);
  write(id + '/src/main.tsx', 'export {};\n');
  const stale = cli('finalize', ...selected, '--apply', preview.sha256);
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /摘要不匹配/u);
  for (const project of ['billing_api', id]) {
    assert.equal(fs.existsSync(path.join(root, project, '.harness/verification.json')), false);
  }
  const refreshed = run('finalize', ...selected);
  const applied = run('finalize', ...selected, '--apply', refreshed.sha256);
  assert.equal(applied.head, git('rev-parse', 'HEAD'));
  for (const project of ['billing_api', id]) {
    const state = JSON.parse(git('show', 'HEAD:' + project + '/.harness/verification.json'));
    assert.equal(state.sourceSha256, refreshed.sourceSha256);
    assert.equal(state.inventorySha256, snapshot.projects.find(item => item.id === project).inventorySha256);
  }
  assert.equal(git('show', 'HEAD:' + id + '/src/main.tsx'), 'export {};');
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
    fs.appendFileSync(path.join(root, id, id + '_server', 'go.mod'),
      '\nrequire example.invalid/billing-rules v0.0.0\nreplace example.invalid/billing-rules => ../../' + library + '\n');
  }
  function finalize(...selection) {
    const preview = run('finalize', ...selection);
    return run('finalize', ...selection, '--apply', preview.sha256);
  }
  addConsumer('billing_api');
  const billing = finalize('--project', 'billing_api');
  const billingRecord = git('show', 'HEAD:billing_api/.harness/verification.json');
  addConsumer('reports_api');
  const reports = finalize('--project', 'reports_api');
  assert.equal(git('diff', '--name-only', billing.head, reports.head, '--', library), '');
  const reportsRecord = git('show', 'HEAD:reports_api/.harness/verification.json');

  addConsumer('audit_api');
  write(rules, 'package billingrules\n\nconst Rate = 2\n');
  write('billing_api/local.txt', 'Existing member change outside the new baseline\n');
  const denied = cli('finalize', '--project', 'audit_api');
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /framework.*同时选择/u);
  assert.match(denied.stderr, /billing_api/u);
  assert.match(denied.stderr, /reports_api/u);
  assert.equal(git('rev-parse', 'HEAD'), reports.head);
  assert.match(git('show', 'HEAD:' + rules), /Rate = 1/u);
  assert.equal(fs.existsSync(path.join(root, 'audit_api/.harness/verification.json')), false);

  const dependency = 'reports_api/reports_api_server/go.mod';
  const original = fs.readFileSync(path.join(root, dependency), 'utf8');
  const withoutLibrary = original.replace(/^.*example\.invalid\/billing-rules.*\n/gmu, '');
  assert.notEqual(withoutLibrary, original);
  assert.match(git('show', 'HEAD:' + dependency), /example\.invalid\/billing-rules/u);
  write(dependency, withoutLibrary);
  const stillDenied = cli('finalize', '--project', 'audit_api', '--project', 'billing_api');
  assert.notEqual(stillDenied.status, 0);
  assert.match(stillDenied.stderr, /reports_api/u);
  write(dependency, original);

  const audit = finalize('--project', 'audit_api', '--project', 'billing_api', '--project', 'reports_api');
  assert.equal(audit.head, git('rev-parse', 'HEAD'));
  assert.match(git('show', 'HEAD:' + rules), /Rate = 2/u);
  assert.equal(git('show', 'HEAD:billing_api/.harness/verification.json'), billingRecord);
  assert.equal(git('show', 'HEAD:reports_api/.harness/verification.json'), reportsRecord);
  assert.match(git('show', 'HEAD:audit_api/.harness/verification.json'), /sourceSha256/u);
  assert.equal(git('status', '--porcelain'), '?? billing_api/local.txt');
});

test('Workspace baseline keeps out-of-scope manifest edits out of the commit', t => {
  const { root, cli, run, git, add, write } = fixture(t);
  add('billing_api');
  const first = run('finalize', '--project', 'billing_api');
  const initial = run('finalize', '--project', 'billing_api', '--apply', first.sha256);
  add('audit_api');
  const original = fs.readFileSync(path.join(root, 'workspace.json'), 'utf8');
  const edited = JSON.parse(original);
  edited.projects.find(project => project.id === 'billing_api').purpose = 'Unreviewed change';
  write('workspace.json', JSON.stringify(edited));
  const denied = cli('finalize', '--project', 'audit_api');
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /workspace\.json.*未选项目/u);
  assert.equal(git('rev-parse', 'HEAD'), initial.head);
  assert.equal(fs.readFileSync(path.join(root, 'workspace.json'), 'utf8'), JSON.stringify(edited));
  write('workspace.json', original);
  const resumed = run('finalize', '--project', 'audit_api');
  run('finalize', '--project', 'audit_api', '--apply', resumed.sha256);
  assert.equal(git('status', '--porcelain'), '');
});

test('Workspace push gates affected members and ships independent product refs from an exact detached tag', t => {
  const { scratch, root, cli, cliAt, run, runAt, git, add, request, write } = fixture(t);
  add('billing_api');
  add('audit_api');
  const billingInventory = 'billing_api/.harness/bifang/inventory.json';
  const billingSelectionSha = JSON.parse(fs.readFileSync(path.join(root, billingInventory), 'utf8')).sha256;
  const selected = ['--project', 'billing_api', '--project', 'audit_api'];
  const baseline = run('finalize', ...selected);
  run('finalize', ...selected, '--apply', baseline.sha256);
  git('init', '--bare', '--initial-branch=main', '--template=', path.join(scratch, 'remote.git'));
  git('remote', 'add', 'fixture', path.join(scratch, 'remote.git'));
  const push = ['push', '--remote', 'fixture'];
  assert.match(cli(...push, '--project', 'billing_api').stderr, /同时选择：audit_api/u);
  const first = run(...push, ...selected);
  assert.deepEqual(run(...push, ...selected, '--apply', first.sha256).verification.map(item => item.id), ['billing_api', 'audit_api']);
  assert.match(cli(...push, ...selected).stderr, /禁止直接向 main 推送/u);
  const workBranch = 'work/billing';
  git('switch', '-c', workBranch);
  git('push', 'fixture', 'HEAD:refs/heads/' + workBranch);
  write('billing_api/new.txt', 'Member source\n');
  git('add', '--', 'billing_api/new.txt');
  git('commit', '-m', 'feat: 更新账单');
  const memberPush = run(...push, '--project', 'billing_api');
  const pushedMember = run(...push, '--project', 'billing_api', '--apply', memberPush.sha256);
  assert.equal(pushedMember.verification[0].unit.results[0].passed, 1);
  assert.equal(pushedMember.pullRequest.status, 'manual-required');
  assert.equal(pushedMember.pullRequest.base, 'main');
  assert.equal(pushedMember.pullRequest.head, workBranch);
  git('switch', 'main');
  git('merge', '--ff-only', workBranch);

  const data = { version: '0.1.0', branch: 'main', date: '2026-11-30', channel: 'release',
    notes: { featureOptimizations: [{ 'zh-CN': '增加查询', 'en-US': 'Added queries' }] },
    gates: { e2e: { enabled: false }, semanticReview: { enabled: false } }, after: { action: 'push', remote: 'fixture' } };
  fs.writeFileSync(request, JSON.stringify(data));
  for (const id of ['billing_api', 'audit_api']) {
    const args = ['release', '--project', id, '--request', request];
    const preview = run(...args);
    const released = run(...args, '--apply', preview.sha256);
    assert.equal(released.release.tag, id + '/v0.1.0-20261130');
    if (id === 'billing_api') assert.equal(released.release.selectionSha256, billingSelectionSha);
    assert.equal(released.head, git('rev-parse', released.release.tag));
    assert.deepEqual(git('diff-tree', '--name-only', '--no-commit-id', '-r', 'HEAD').split('\n'),
      [id + '/.harness/release-context.json', id + '/release-notes.json']);
    assert.equal(run(...args, '--apply', preview.sha256).head, released.head);
    if (id === 'audit_api') {
      const ship = run('ship', '--project', id);
      const shipped = run('ship', '--project', id, '--apply', ship.sha256);
      assert.deepEqual(shipped.refs.map(item => item.ref), ['refs/heads/' + id + '/release', 'refs/tags/' + released.release.tag]);
    }
  }
  const billingTag = 'billing_api/v0.1.0-20261130';
  const billingRef = 'refs/tags/' + billingTag;
  const billingHead = git('rev-parse', billingRef + '^{commit}');
  const mainHead = git('rev-parse', 'main');
  assert.notEqual(mainHead, billingHead);
  assert.equal(git('ls-remote', 'fixture', billingRef), '');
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
  const untracked = path.join(checkout, 'billing_api/after-tag.txt');
  fs.writeFileSync(untracked, 'Unreviewed source change\n');
  const dirty = cliAt(checkout, 'ship', '--project', 'billing_api');
  assert.notEqual(dirty.status, 0);
  assert.match(dirty.stderr, /干净的工作区/u);
  fs.unlinkSync(untracked);
  const detached = runAt(checkout, 'ship', '--project', 'billing_api');
  assert.equal(detached.releaseHead, billingHead);
  const shipped = runAt(checkout, 'ship', '--project', 'billing_api', '--apply', detached.sha256);
  assert.equal(shipped.status, 'refs-verified');
  assert.deepEqual(fs.readFileSync(taggedInventory), originalInventory);
  assert.deepEqual(shipped.refs.map(item => item.ref), ['refs/heads/billing_api/release', billingRef]);
  assert.equal(git('ls-remote', 'fixture', 'refs/heads/billing_api/release').split('\t')[0], billingHead);
  assert.equal(git('rev-parse', 'main'), mainHead);
  const tagObject = checkoutGit('rev-parse', billingRef);
  assert.equal(git('ls-remote', 'fixture', billingRef).split('\t')[0], tagObject);
  checkoutGit('fetch', '--no-tags', '--depth=1', 'origin', 'main');
  checkoutGit('update-ref', billingRef, mainHead, tagObject);
  const wrongTag = cliAt(checkout, 'ship', '--project', 'billing_api');
  assert.notEqual(wrongTag.status, 0);
  assert.match(wrongTag.stderr, /发布.*(?:标签|引用)/u);
  assert.equal(checkoutGit('rev-parse', 'HEAD'), billingHead);
  assert.equal(git('ls-remote', 'fixture', 'refs/heads/main').split('\t')[0], first.head);
  assert.equal(git('ls-remote', 'fixture', 'refs/heads/' + workBranch).split('\t')[0], memberPush.head);
  assert.equal(git('status', '--porcelain'), '');
  assert.ok(fs.existsSync(path.join(root, 'audit_api/release-notes.json')));
});
