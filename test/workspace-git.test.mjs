import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createLogoFixture } from './logo-fixture.mjs';
import { engineArgs, engineFile } from './workspace.mjs';

  function fixture(t, { pullRequests = false, extraEnv = {} } = {}) {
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
  function execute(command, args, cwd = scratch, envOverrides = {}) {
    return spawnSync(command, args, {
      cwd, env: { ...process.env, BIFANG_PR_CLI: pullRequests ? prCli : '', BIFANG_TEST_PR_DIRECTORY: prDirectory, ...extraEnv, ...envOverrides },
      encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
    });
  }
  function success(result) {
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result.stdout.trim();
  }
  const cliAt = (directory, operation, ...args) => {
    const command = ['record', 'branch'].includes(operation) ? [operation, args.shift()] : [operation];
    return execute(process.execPath, [engineFile, ...engineArgs([...command, '--root', directory, ...args])]);
  };
  const cli = (...args) => cliAt(root, ...args);
  const runAt = (...args) => JSON.parse(success(cliAt(...args)));
  const run = (...args) => JSON.parse(success(cli(...args)));
  const cliWithEnv = (envOverrides, operation, ...args) => {
    const command = ['record', 'branch'].includes(operation) ? [operation, args.shift()] : [operation];
    return execute(process.execPath, [engineFile, ...engineArgs([...command, '--root', root, ...args])], scratch, envOverrides);
  };
  const runWithEnv = (...args) => JSON.parse(success(cliWithEnv(...args)));
  const git = (...args) => success(execute('git', args, root));
  const openHostedPr = (head, draft = false) => success(execute(process.execPath,
    [prCli, 'pr', 'create', '--base', 'main', '--head', head, '--draft=false'], root,
    { BIFANG_TEST_PR_FORCE_DRAFT: draft ? '1' : '' }));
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
  return { scratch, root, cli, cliAt, cliWithEnv, run, runAt, runWithEnv, git, openHostedPr, add, write, request };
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

test('Workspace push reuses a ready PR and both member tags publish the same merged commit', t => {
  const { scratch, root, cli, run, runAt, git, openHostedPr, add, request, write } = fixture(t, { pullRequests: true });
  add('billing_server');
  add('audit_server');
  const selected = ['--project', 'billing_server', '--project', 'audit_server'];
  const baseline = run('finalize', ...selected);
  run('finalize', ...selected, '--apply', baseline.sha256);
  const remote = path.join(scratch, 'remote.git');
  git('init', '--bare', '--initial-branch=main', '--template=', remote);
  git('remote', 'add', 'fixture', remote);
  assert.match(cli('push', '--project', 'billing_server').stderr, /同时选择：audit_server/u);
  const initial = run('push', ...selected);
  assert.deepEqual(initial.verification.map(item => item.id), ['billing_server', 'audit_server']);
  assert.match(cli('push', ...selected).stderr, /禁止直接向 main 推送/u);
  const workBranch = 'work/billing';
  git('switch', '-c', workBranch);
  write('billing_server/new.txt', 'Member source\n');
  git('add', '--', 'billing_server/new.txt');
  git('commit', '-m', 'feat: Update billing');
  openHostedPr(workBranch);
  const memberPush = run('push', '--project', 'billing_server');
  assert.equal(memberPush.verification[0].unit.results[0].passed, 1);
  assert.equal(memberPush.pullRequest.status, 'updated');
  assert.equal(memberPush.pullRequest.base, 'main');
  assert.equal(memberPush.pullRequest.head, workBranch);
  git('--git-dir', remote, 'update-ref', 'refs/heads/main', memberPush.head, initial.head);

  const data = { channel: 'release', date: '2026-11-30' };
  fs.writeFileSync(request, JSON.stringify({ ...data, tag: 'v0.1.0-custom' }));
  assert.match(cli('release', '--project', 'billing_server', '--request', request).stderr, /成员前缀 billing_server/u);
  fs.writeFileSync(request, JSON.stringify(data));
  for (const id of ['billing_server', 'audit_server']) {
    const args = ['release', '--project', id, '--request', request];
    const preview = run(...args);
    const released = run(...args, '--apply', preview.sha256);
    assert.equal(released.release.tag, id + '/v0.1.0-20261130');
    assert.equal(released.head, memberPush.head);
    assert.equal(released.release.channelRef, 'release');
    assert.equal(git('rev-parse', 'refs/heads/release'), released.head);
    assert.equal(git('--git-dir', remote, 'rev-parse', released.release.tag + '^{commit}'), released.head);
    assert.ok(!fs.existsSync(path.join(root, id, '.harness/release-context.json')));
  }
  const tag = 'billing_server/v0.1.0-20261130';
  const checkout = path.join(scratch, 'release-checkout');
  git('clone', '--depth=1', '--branch', tag, '--template=', pathToFileURL(remote).href, checkout);
  const checkoutGit = (...args) => git('-C', checkout, ...args);
  assert.equal(checkoutGit('rev-parse', '--is-shallow-repository'), 'true');
  assert.equal(checkoutGit('rev-parse', 'HEAD'), memberPush.head);
  const inventory = 'billing_server/.harness/bifang/inventory.json';
  assert.deepEqual(fs.readFileSync(path.join(checkout, inventory)), fs.readFileSync(path.join(root, inventory)));
  assert.equal(runAt(checkout, 'verify', '--project', 'billing_server').root, path.join(checkout, 'billing_server'));
  assert.equal(git('--git-dir', remote, 'rev-parse', 'main'), memberPush.head);
  assert.equal(git('status', '--porcelain'), '');
});

test('Workspace push scopes declared member documentation and records by path', t => {
  const { scratch, root, cli, run, git, add, write } = fixture(t);
  const billing = 'billing_server';
  const audit = 'adr';
  const auditSource = 'audit_server';
  add(auditSource);
  add(billing);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'workspace.json'), 'utf8'));
  const auditMember = manifest.projects.find(project => project.id === auditSource);
  auditMember.id = audit;
  auditMember.versionInputs = { base: 'saas', paths: ['docs/adr'] };
  manifest.backend.member = audit;
  manifest.projects.find(project => project.id === billing).versionInputs = { base: 'saas', paths: ['docs/' + billing] };
  write('workspace.json', JSON.stringify(manifest, null, 2) + '\n');
  const baseline = ['finalize', '--project', billing, '--project', audit];
  run(...baseline, '--apply', run(...baseline).sha256);
  const remote = path.join(scratch, 'records.git');
  git('init', '--bare', '--initial-branch=main', '--template=', remote);
  git('remote', 'add', 'fixture', remote);
  git('push', 'fixture', 'main');
  git('switch', '-c', 'work/records');
  const push = ['push', '--remote', 'fixture', '--preview'];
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
  write('docs/' + billing + '/README.md', 'Billing guide\n');
  write('docs/' + billing + '/integration/openapi.yaml', 'openapi: 3.1.0\n');
  commit('Add declared billing documentation');
  assert.deepEqual(run(...push, '--project', billing).projects.map(project => project.id), [billing]);
  blockedFor(audit, billing);
  syncBaseline();

  write(plan, 'Plan\n');
  write(adr, 'Decision\n');
  commit('Add billing records');
  assert.deepEqual(run(...push, '--project', billing).projects.map(project => project.id), [billing]);
  blockedFor(audit, billing);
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

  for (const record of ['docs/adr/_shared/interface.md', 'docs/changelog/legacy.md', 'docs/adr/unknown/new.md',
    'docs/_shared/guide.md', 'docs/' + auditSource + '/README.md']) {
    write(record, 'Workspace decision\n');
    commit('Add ' + record);
    blockedFor(billing, audit);
    blockedFor(audit, billing);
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
    const failed = cli(...args);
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
  const pushed = run(...args);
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
  git('push', 'fixture', 'main');
  fs.writeFileSync(request, JSON.stringify({ date: '2026-11-30', channel: 'release' }));
  const args = ['release', ...selected, '--request', request];
  const preview = run(...args);
  const released = run(...args, '--apply', preview.sha256);
  assert.equal(git('rev-parse', 'main'), released.head);
  assert.equal(git('--git-dir', remote, 'rev-parse', released.release.tag + '^{commit}'), released.head);
  assert.equal(fs.existsSync(path.join(root, statePath, 'release-context.json')), false);
  const replay = run(...args);
  assert.equal(run(...args, '--apply', replay.sha256).head, released.head);
  assert.equal(fs.existsSync(legacy), false);
  manifest.projects[0].stateDirectory = '../foreign';
  write('workspace.json', JSON.stringify(manifest));
  assert.match(cli('verify', ...selected).stderr, /stateDirectory/u);
  manifest.projects[0].stateDirectory = statePath;
  write('workspace.json', JSON.stringify(manifest));
  fs.mkdirSync(legacy);
  write(directory + '/.harness/stages.json', JSON.stringify(stages));
  assert.match(cli('verify', ...selected).stderr, /同时存在集中与本地/u);
});

test('a failed release stops on a fixed branch until the correction is pushed and merged', t => {
  const { scratch, cli, run, git, openHostedPr, add, request, write } = fixture(t, { pullRequests: true });
  const id = 'billing_server';
  add(id);
  add('audit_server');
  const baseline = ['finalize', '--project', id, '--project', 'audit_server'];
  run(...baseline, '--apply', run(...baseline).sha256);
  const unit = id + '/.harness/unit.test.mjs';
  const good = git('show', 'HEAD:' + unit);
  write(unit, 'import test from "node:test";\ntest("preserve export headers", () => { throw new Error("headers missing"); });\n');
  git('commit', '-am', 'Introduce a failing test fixture');
  const source = git('rev-parse', 'HEAD');
  const remote = path.join(scratch, 'fixed-release.git');
  git('init', '--bare', '--initial-branch=main', '--template=', remote);
  git('remote', 'add', 'origin', remote);
  git('push', 'origin', 'main');
  fs.writeFileSync(request, JSON.stringify({ channel: 'test', date: '2026-12-01' }));
  const args = ['release', '--project', id, '--request', request];
  const blocked = cli(...args, '--apply', run(...args).sha256);
  assert.equal(blocked.status, 1, blocked.stderr);
  const failed = JSON.parse(blocked.stdout);
  assert.equal(failed.status, 'needs-fix');
  assert.match(failed.failure.message, /headers missing/u);
  const branch = git('branch', '--show-current');
  assert.match(branch, /^fixed-\d{8}-release-/u);
  assert.equal(failed.fix.branch, branch);
  assert.equal(failed.fix.base, 'main');
  assert.equal(git('rev-parse', 'HEAD'), source);
  assert.equal(git('ls-remote', 'origin', 'refs/heads/test', 'refs/tags/*'), '');
  assert.equal(git('branch', '--list', 'test'), '');
  assert.equal(git('tag', '--list'), '');

  write(unit, good + '\n');
  git('commit', '-am', 'Fix missing export headers');
  const fixed = git('rev-parse', 'HEAD');
  openHostedPr(branch);
  const pushed = run('push', '--project', id);
  assert.equal(pushed.head, fixed);
  assert.equal(pushed.pullRequest.status, 'updated');
  assert.equal(pushed.pullRequest.base, 'main');
  assert.equal(pushed.pullRequest.head, branch);
  assert.equal(git('--git-dir', remote, 'rev-parse', branch), fixed);
  assert.equal(git('--git-dir', remote, 'rev-parse', 'main'), source);
  assert.equal(git('ls-remote', 'origin', 'refs/heads/test', 'refs/tags/*'), '');

  git('--git-dir', remote, 'update-ref', 'refs/heads/main', fixed, source);
  const released = run(...args, '--apply', run(...args).sha256);
  assert.equal(released.status, 'released');
  assert.equal(released.head, fixed);
  assert.equal(git('rev-parse', 'main'), fixed);
  assert.equal(git('rev-parse', 'test'), fixed);
  assert.equal(git('--git-dir', remote, 'rev-parse', 'test'), fixed);
  assert.equal(git('--git-dir', remote, 'rev-parse', released.release.tag + '^{commit}'), fixed);
});

test('Workspace push stops on draft PRs and preserves branches for ready-PR retry', t => {
  const { scratch, cli, cliWithEnv, run, runWithEnv, git, openHostedPr, add, write } = fixture(t, { pullRequests: true });
  add('billing_server');
  const selected = ['--project', 'billing_server'];
  run('finalize', ...selected, '--apply', run('finalize', ...selected).sha256);
  const remote = path.join(scratch, 'draft-gate.git');
  git('init', '--bare', '--initial-branch=main', '--template=', remote);
  git('remote', 'add', 'origin', remote);
  run('push', ...selected);
  const base = git('rev-parse', 'HEAD');
  git('--git-dir', remote, 'update-ref', 'refs/heads/maintenance', base);

  const start = ['branch', 'start', ...selected, '--type', 'fixed', '--summary', 'draft-gate'];
  const { branch } = run(...start, '--apply', run(...start).sha256);
  const branchRef = 'refs/heads/' + branch;
  const file = 'billing_server/invoice.txt';
  write(file, 'Invoice v1\n');
  git('add', '--', file);
  git('commit', '-m', 'fix: document invoice');
  const first = git('rev-parse', 'HEAD');
  assert.match(cli('push', ...selected, '--pr-title', '[WIP] Invoice').stderr, /禁止提交草稿 PR/u);
  assert.equal(git('ls-remote', 'origin', branchRef), '');

  const mockMerge = { BIFANG_TEST_PR_AUTO_MERGE_REMOTE: remote };
  const handoff = runWithEnv({ ...mockMerge, BIFANG_TEST_PR_FORCE_DRAFT: '1' }, 'push', ...selected);
  assert.equal(handoff.pullRequest.status, 'skipped');
  assert.equal(handoff.merge.status, 'skipped');
  assert.equal(handoff.cleanup.status, 'skipped');
  const prDirectory = path.join(scratch, 'pull-requests');
  assert.deepEqual(fs.readdirSync(prDirectory), []);
  assert.equal(git('branch', '--show-current'), branch);
  assert.equal(git('--git-dir', remote, 'rev-parse', 'main'), base);
  assert.equal(git('--git-dir', remote, 'rev-parse', branchRef), first);
  openHostedPr(branch, true);

  write(file, 'Invoice v2\n');
  git('add', '--', file);
  git('commit', '-m', 'fix: clarify invoice');
  const retry = cliWithEnv(mockMerge, 'push', ...selected);
  assert.notEqual(retry.status, 0);
  assert.match(retry.stderr, /禁止提交草稿 PR/u);
  assert.equal(git('--git-dir', remote, 'rev-parse', branchRef), first);
  assert.equal(git('branch', '--show-current'), branch);

  const [record] = fs.readdirSync(prDirectory);
  const recordPath = path.join(prDirectory, record);
  const draft = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
  assert.equal(draft.isDraft, true);
  fs.writeFileSync(recordPath, JSON.stringify({ ...draft, base: 'maintenance' }));
  const otherBase = cliWithEnv(mockMerge, 'push', ...selected);
  assert.notEqual(otherBase.status, 0);
  assert.match(otherBase.stderr, /禁止提交草稿 PR/u);
  assert.equal(git('--git-dir', remote, 'rev-parse', branchRef), first);
  assert.equal(git('branch', '--show-current'), branch);

  fs.writeFileSync(recordPath, JSON.stringify({ ...draft, isDraft: false }));
  const ready = runWithEnv(mockMerge, 'push', ...selected);
  assert.equal(ready.pullRequest.status, 'updated');
  assert.equal(ready.pullRequest.url, draft.url);
  assert.equal(ready.merge.status, 'merged');
  assert.equal(ready.cleanup.remoteDeleted, true);
});

test('Workspace push syncs remote primary before checks, auto-merges PR when permitted, switches back to main and cleans branches', t => {
  const { scratch, root, cli, run, runWithEnv, git, openHostedPr, add, write } = fixture(t, { pullRequests: true });
  add('billing_server');
  add('audit_server');
  const selected = ['--project', 'billing_server', '--project', 'audit_server'];
  const baseline = run('finalize', ...selected);
  run('finalize', ...selected, '--apply', baseline.sha256);
  const remote = path.join(scratch, 'auto-merge.git');
  git('init', '--bare', '--initial-branch=main', '--template=', remote);
  git('remote', 'add', 'origin', remote);
  run('push', ...selected);

  // 另一个协作者向远端 main 推送新提交，模拟当前分支与主分支落后。
  const peer = path.join(scratch, 'peer');
  git('clone', '--no-local', '--template=', remote, peer);
  git('-C', peer, 'config', 'user.name', 'Peer');
  git('-C', peer, 'config', 'user.email', 'peer@example.invalid');
  git('-C', peer, 'config', 'commit.gpgsign', 'false');

  const startBranch = (type, summary) => {
    const preview = run('branch', 'start', '--project', 'billing_server', '--type', type, '--summary', summary, '--date', '2026-12-08');
    return run('branch', 'start', '--project', 'billing_server', '--type', type, '--summary', summary, '--date', '2026-12-08', '--apply', preview.sha256);
  };

  // 协作者推进远端 main 后，主工作区创建新需求分支，验证本地 main 自动对齐。
  fs.writeFileSync(path.join(peer, 'audit_server', 'peer-1.txt'), 'Peer update 1\n');
  git('-C', peer, 'add', '--', 'audit_server/peer-1.txt');
  git('-C', peer, 'commit', '-m', 'chore: peer update 1');
  git('-C', peer, 'push', 'origin', 'main');
  const peerHead1 = git('-C', peer, 'rev-parse', 'HEAD');
  assert.notEqual(git('rev-parse', 'main'), peerHead1);

  const task1 = startBranch('feature', 'auto-merge-flow');
  assert.equal(git('branch', '--show-current'), task1.branch);
  assert.equal(git('rev-parse', 'main'), peerHead1);

  // 业务分支开发期间，远端 main 再次推进。
  write('billing_server/invoice.txt', 'Invoice v1\n');
  const gateRuns = path.join(scratch, 'gate-heads');
  write('billing_server/.harness/unit.test.mjs', `import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import test from 'node:test';
test('advance the primary during the first verification', () => {
  if (process.env.BIFANG_TEST_ADVANCE_PRIMARY !== '1') return;
  const log = ${JSON.stringify(gateRuns)};
  if (!existsSync(log)) execFileSync('git', ['-C', ${JSON.stringify(peer)}, 'push', 'origin', 'main']);
  appendFileSync(log, execFileSync('git', ['rev-parse', 'HEAD']));
});\n`);
  git('add', '--', 'billing_server/invoice.txt', 'billing_server/.harness/unit.test.mjs');
  git('commit', '-m', 'feat: add invoice');
  const beforeSyncHead = git('rev-parse', 'HEAD');

  fs.writeFileSync(path.join(peer, 'audit_server', 'peer-2.txt'), 'Peer update 2\n');
  git('-C', peer, 'add', '--', 'audit_server/peer-2.txt');
  git('-C', peer, 'commit', '-m', 'chore: peer update 2');
  git('-C', peer, 'push', 'origin', 'main');
  const peerHead2 = git('-C', peer, 'rev-parse', 'HEAD');

  // 门禁期间远端主线前进，必须合入该提交并重新跑门禁。
  fs.writeFileSync(path.join(peer, 'audit_server', 'peer-3.txt'), 'Peer update 3\n');
  git('-C', peer, 'add', '--', 'audit_server/peer-3.txt');
  git('-C', peer, 'commit', '-m', 'chore: peer update during verification');
  const peerHead3 = git('-C', peer, 'rev-parse', 'HEAD');
  openHostedPr(task1.branch);
  const mergedPush = runWithEnv({ BIFANG_TEST_PR_AUTO_MERGE_REMOTE: remote, BIFANG_TEST_ADVANCE_PRIMARY: '1' },
    'push', '--project', 'billing_server');
  const verifiedHeads = fs.readFileSync(gateRuns, 'utf8').trim().split('\n');
  assert.equal(verifiedHeads.length, 2);
  assert.notEqual(verifiedHeads[0], verifiedHeads[1]);
  assert.equal(verifiedHeads[1], mergedPush.head);
  assert.equal(git('rev-parse', verifiedHeads[0] + '^2'), peerHead2);
  assert.equal(mergedPush.sync.status, 'synchronized');
  assert.equal(mergedPush.sync.baseHead, peerHead3);
  assert.notEqual(mergedPush.head, beforeSyncHead);
  assert.equal(mergedPush.pullRequest.status, 'updated');
  assert.equal(mergedPush.merge.status, 'merged');
  assert.equal(mergedPush.merge.strategy, 'merge');
  assert.equal(mergedPush.cleanup.status, 'completed');
  assert.equal(mergedPush.cleanup.switchedTo, 'main');
  assert.equal(mergedPush.cleanup.primaryAligned, true);
  assert.equal(mergedPush.cleanup.localDeleted, true);
  assert.equal(mergedPush.cleanup.remoteDeleted, true);
  assert.equal(git('branch', '--show-current'), 'main');
  assert.equal(git('rev-parse', 'main'), git('--git-dir', remote, 'rev-parse', 'main'));
  assert.equal(git('branch', '--list', task1.branch), '');
  assert.equal(git('ls-remote', 'origin', 'refs/heads/' + task1.branch), '');
  assert.ok(fs.existsSync(path.join(root, 'billing_server/invoice.txt')));
  assert.ok(fs.existsSync(path.join(root, 'audit_server/peer-2.txt')));

  // 无合并权限时：略过自动合并，切回 main，删除本地业务分支，保留远端业务分支支撑 open PR。
  const task2 = startBranch('fixed', 'no-merge-perm');
  write('billing_server/fix.txt', 'Fix v1\n');
  git('add', '--', 'billing_server/fix.txt');
  git('commit', '-m', 'fix: handle edge case');
  openHostedPr(task2.branch);
  const unmergedPush = runWithEnv({ BIFANG_TEST_PR_AUTO_MERGE_REMOTE: remote, BIFANG_TEST_PR_MERGE_DENIED: '1' },
    'push', '--project', 'billing_server');
  assert.equal(unmergedPush.sync.status, 'up-to-date');
  assert.equal(unmergedPush.pullRequest.status, 'updated');
  assert.equal(unmergedPush.merge.status, 'skipped');
  assert.equal(unmergedPush.cleanup.status, 'completed');
  assert.equal(unmergedPush.cleanup.switchedTo, 'main');
  assert.equal(unmergedPush.cleanup.localDeleted, true);
  assert.equal(unmergedPush.cleanup.remoteDeleted, false);
  assert.equal(git('branch', '--show-current'), 'main');
  assert.equal(git('branch', '--list', task2.branch), '');
  assert.equal(git('--git-dir', remote, 'rev-parse', task2.branch), unmergedPush.head);

  // 已推送的分支遇到同一行冲突时，保留合并现场，完成后续提同一个 PR。
  git('switch', '-c', task2.branch, unmergedPush.head);
  git('-C', peer, 'pull', '--ff-only');
  fs.writeFileSync(path.join(peer, 'billing_server', 'fix.txt'), 'Peer fix\n');
  git('-C', peer, 'add', '--', 'billing_server/fix.txt');
  git('-C', peer, 'commit', '-m', 'fix: add peer behavior');
  git('-C', peer, 'push', 'origin', 'main');
  const conflicting = cli('push', '--project', 'billing_server');
  assert.notEqual(conflicting.status, 0);
  assert.match(conflicting.stderr, /遇到内容冲突.*\n- "billing_server\/fix\.txt"\n.*merge --continue/u);
  assert.equal(git('rev-parse', 'MERGE_HEAD'), git('-C', peer, 'rev-parse', 'HEAD'));
  assert.equal(git('branch', '--show-current'), task2.branch);
  assert.equal(git('--git-dir', remote, 'rev-parse', task2.branch), unmergedPush.head);
  write('billing_server/fix.txt', 'Fix v1\nPeer fix\n');
  git('add', '--', 'billing_server/fix.txt');
  git('-c', 'core.editor=true', 'merge', '--continue');
  const resumed = runWithEnv({ BIFANG_TEST_PR_AUTO_MERGE_REMOTE: remote }, 'push', '--project', 'billing_server');
  assert.equal(resumed.pullRequest.status, 'updated');
  assert.equal(resumed.pullRequest.url, unmergedPush.pullRequest.url);
  assert.equal(resumed.merge.status, 'merged');
  assert.equal(resumed.cleanup.remoteDeleted, true);
  assert.equal(git('show', 'main:billing_server/fix.txt'), 'Fix v1\nPeer fix');
});
