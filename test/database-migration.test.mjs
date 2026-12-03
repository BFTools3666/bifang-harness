import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { projectStateDirectory } from '../scripts/lifecycle-io.mjs';
import { createLogoFixture } from './logo-fixture.mjs';
import { engineArgs, engineFile as engine } from './workspace.mjs';

const target = {
  instance: 'production/accounts', dialect: 'mysql', version: '5.7.44',
  migration: 'sha256:' + 'a'.repeat(64), historyRequired: true,
};
const backup = { instance: target.instance, pointInTime: '2026-12-03T08:00:00Z', recoverability: 'restore job restore-431 passed' };
const authorization = { instance: target.instance, migration: target.migration, reference: 'approved change CHG-294' };
const rehearsal = {
  migration: target.migration, reference: 'migration run CI-2341',
  assertions: ['accounts.status exists', 'all existing account states were backfilled'],
  history: 'migration recorded once after the previously applied migration',
};
const cloud = {
  id: 'cloud-copy', location: 'remote', authorized: true, available: true,
  instance: 'staging/accounts-rehearsal', dialect: target.dialect, version: target.version,
  isolation: 'separate instance with writes restricted to the rehearsal database',
};

function temporary(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-migration-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function fixture(t) {
  const root = temporary(t);
  const file = 'MIGRATIONS.md';
  const lines = [
    '核对目标实例的可恢复备份。',
    '在隔离副本上演练本次迁移并记录断言。',
    '演练库必须使用目标实例的数据库方言。',
    '隔离副本不得连接生产实例。',
    '生产执行需要针对本次变更的授权。',
    '演练使用与生产一致的数据库版本。',
    '根据实际 SQL 验证目标版本与演练版本的兼容性。',
    '已有云端隔离副本时无需仅使用本机数据库。',
    '本项目要求在本机隔离副本上演练。',
  ];
  fs.writeFileSync(path.join(root, file), lines.join('\r\n') + '\r\n');
  const rule = line => ({ file, line, text: lines[line - 1] });
  const rules = { backup: rule(1), rehearsal: rule(2), dialect: rule(3), isolation: rule(4), authorization: rule(5) };
  const request = path.join(root, 'request.json');
  function run(overrides) {
    fs.writeFileSync(request, JSON.stringify({ target, rules, backup, authorization, ...overrides }));
    return spawnSync(process.execPath, [engine, 'migration', 'check', '--root', root, '--request', request], { encoding: 'utf8' });
  }
  function check(overrides) {
    const result = run(overrides);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  return { check, run, rule, rules };
}

test('migration check accepts cloud rehearsal when the Windows machine has no database', t => {
  const { check } = fixture(t);
  const result = check({ inventoryComplete: true, candidates: [
    { id: 'windows-local', location: 'local', authorized: true, available: false },
    { ...cloud, rehearsal },
  ] });
  assert.equal(result.backup.status, 'verified');
  assert.equal(result.rehearsal.status, 'verified');
  assert.equal(result.rehearsal.candidate, cloud.id);
  assert.equal(result.authorization.status, 'verified');
  assert.equal(result.production.status, 'ready');
  assert.deepEqual(result.production.blocking, []);
  assert.deepEqual(result.rehearsal.candidates.map(({ id, location, status }) => ({ id, location, status })), [
    { id: 'windows-local', location: 'local', status: 'ineligible' },
    { id: cloud.id, location: 'remote', status: 'verified' },
  ]);
});

test('migration check enforces a cited exact-version rule and accepts the matching remote copy', t => {
  const { check, rule, rules } = fixture(t);
  const result = check({ rules: { ...rules, version: { mode: 'exact', source: rule(6) } }, candidates: [
    { ...cloud, id: 'local-copy', location: 'local', version: '5.7.41', rehearsal,
      compatibility: { status: 'compatible', detail: 'reviewed the SQL against both versions',
        migration: target.migration, targetVersion: target.version, environmentVersion: '5.7.41' } },
    { ...cloud, rehearsal },
  ] });
  assert.equal(result.rehearsal.candidates.find(candidate => candidate.id === 'local-copy').status, 'ineligible');
  assert.equal(result.rehearsal.status, 'verified');
  assert.equal(result.rehearsal.candidate, cloud.id);
  assert.equal(result.production.status, 'ready');
});

test('migration check reports the backup separately while a compatible remote copy awaits rehearsal', t => {
  const { check, rule, rules } = fixture(t);
  const version = '8.0.36';
  const candidate = { ...cloud, version, compatibility: { status: 'compatible', detail: 'verified the ALTER TABLE syntax on both versions',
    migration: target.migration, targetVersion: target.version, environmentVersion: version } };
  const versionRules = { ...rules, version: { mode: 'compatible', source: rule(7) } };
  const result = check({ rules: versionRules, candidates: [candidate] });
  assert.equal(result.backup.status, 'verified');
  assert.deepEqual(result.backup.missing, []);
  assert.equal(result.rehearsal.status, 'pending');
  assert.equal(result.rehearsal.candidates[0].status, 'ready');
  assert.equal(result.authorization.status, 'verified');
  assert.equal(result.production.status, 'hold');
  assert.deepEqual(result.production.blocking.map(item => item.condition), ['rehearsal']);

  const completed = check({ rules: versionRules, candidates: [{ ...candidate, rehearsal }] });
  assert.equal(completed.rehearsal.status, 'verified');
  assert.equal(completed.rehearsal.candidate, cloud.id);
  assert.equal(completed.production.status, 'ready');
});

test('migration check reports the SQL compatibility gap and cited blocker after authorized routes are exhausted', t => {
  const { check, rule, rules } = fixture(t);
  const version = '8.0.36';
  const detail = 'The migration uses ROW_NUMBER(), which is unavailable on the target 5.7.44.';
  const result = check({ inventoryComplete: true, rules: { ...rules, version: { mode: 'compatible', source: rule(7) } }, candidates: [
    { ...cloud, version, rehearsal, compatibility: { status: 'incompatible', detail,
      migration: target.migration, targetVersion: target.version, environmentVersion: version } },
    { ...cloud, id: 'unapproved-copy', authorized: false, rehearsal },
  ] });
  assert.equal(result.backup.status, 'verified');
  assert.equal(result.rehearsal.status, 'blocked');
  assert.equal(result.rehearsal.candidates.every(candidate => candidate.status === 'ineligible'), true);
  assert.ok(result.rehearsal.candidates[0].issues.some(issue => issue.includes('ROW_NUMBER()')));
  assert.equal(result.production.status, 'hold');
  const blocker = result.production.blocking.find(item => item.condition === 'rehearsal');
  assert.ok(blocker?.minimum);
  assert.deepEqual(blocker.source, rule(2));
  assert.ok(blocker.related.some(source => source.file === rule(7).file && source.line === rule(7).line));
});

test('migration check rejects evidence and authorization from a different migration', t => {
  const { check } = fixture(t);
  const previous = 'sha256:' + 'b'.repeat(64);
  const result = check({ candidates: [{ ...cloud, rehearsal: { ...rehearsal, migration: previous } }],
    authorization: { ...authorization, migration: previous } });
  assert.equal(result.backup.status, 'verified');
  assert.equal(result.rehearsal.status, 'pending');
  assert.equal(result.authorization.status, 'missing');
  assert.equal(result.production.status, 'hold');
  assert.deepEqual(result.production.blocking.map(item => item.condition).sort(), ['authorization', 'rehearsal']);
});

test('migration check rejects invented or truncated source lines for a local requirement', t => {
  const { run, rule, rules } = fixture(t);
  for (const [line, text] of [[2, '只能使用本机数据库。'], [8, '仅使用本机数据库。']]) {
    const result = run({ rules: { ...rules, location: { value: 'local', source: { ...rule(line), text } } },
      candidates: [{ ...cloud, rehearsal }] });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /MIGRATIONS\.md/u);
  }
});

test('migration check enforces location when the project explicitly requires it', t => {
  const { check, rule, rules } = fixture(t);
  const result = check({ inventoryComplete: true, rules: { ...rules, location: { value: 'local', source: rule(9) } },
    candidates: [{ ...cloud, rehearsal }] });
  assert.equal(result.rehearsal.status, 'blocked');
  assert.equal(result.production.status, 'hold');
  assert.match(result.production.blocking[0].minimum, /本机/u);
  assert.ok(result.production.blocking[0].related.some(source => source.line === 9));
});

test('migration check rejects the wrong dialect and production target even when the version matches', t => {
  const { check, rule, rules } = fixture(t);
  const result = check({ inventoryComplete: true, rules: { ...rules, version: { mode: 'exact', source: rule(6) } }, candidates: [
    { ...cloud, id: 'wrong-dialect', dialect: 'postgres', rehearsal },
    { ...cloud, id: 'production-target', instance: target.instance, rehearsal },
  ] });
  const [wrongDialect, production] = result.rehearsal.candidates;
  assert.equal(wrongDialect.status, 'ineligible');
  assert.ok(wrongDialect.issues.some(issue => issue.includes('方言')));
  assert.equal(production.status, 'ineligible');
  assert.ok(production.issues.some(issue => issue.includes('隔离')));
  assert.equal(result.rehearsal.status, 'blocked');
  assert.equal(result.production.status, 'hold');
});

test('migration check keeps an empty candidate inventory pending while alternatives can still be investigated', t => {
  const { check } = fixture(t);
  const result = check({ inventoryComplete: false, candidates: [] });
  assert.equal(result.backup.status, 'verified');
  assert.equal(result.rehearsal.status, 'pending');
  assert.equal(result.rehearsal.candidate, undefined);
  assert.equal(result.production.status, 'hold');
});

test('migration check retains completed rehearsal evidence when the cited backup gate is still missing', t => {
  const { check, rules } = fixture(t);
  const result = check({ backup: { ...backup, instance: 'production/another-database', recoverability: '' },
    candidates: [{ ...cloud, rehearsal }] });
  assert.equal(result.backup.status, 'missing');
  assert.equal(result.backup.missing.length, 2);
  assert.equal(result.rehearsal.status, 'verified');
  assert.equal(result.production.status, 'hold');
  assert.deepEqual(result.production.blocking.map(({ condition, source }) => ({ condition, source })),
    [{ condition: 'backup', source: rules.backup }]);
});

test('a created Workspace member and its loaded tester role reach the managed migration SOP', t => {
  const scratch = temporary(t);
  const root = path.join(scratch, 'Migration Workspace');
  const request = path.join(scratch, 'create.json');
  fs.writeFileSync(request, JSON.stringify({
    projectId: 'migration_fixture', nameZh: '迁移流程', nameEn: 'Migration Fixture', owner: 'Tester',
    adapterPlatforms: { 'react-web': ['web'] }, ...createLogoFixture(scratch),
  }));
  function harness(...args) {
    const result = spawnSync(process.execPath, [engine, ...engineArgs(args)],
      { cwd: scratch, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  const created = harness('create', '--root', root, '--workspace-members', '--select', 'react-web.adapter',
    '--request', request, '--apply');
  assert.equal(created.status, 'created');
  const [{ id, directory }] = created.projects;
  const member = path.join(root, directory);
  const managed = path.join(projectStateDirectory(member), 'bifang');
  const sop = path.join(managed, 'WORKFLOWS.md');
  const workflow = fs.readFileSync(sop, 'utf8');
  assert.match(workflow, /^## 数据库迁移$/mu);
  const requestLink = /\[检查请求格式\]\(([^)]+)\)/u.exec(workflow);
  assert.ok(requestLink);
  assert.match(fs.readFileSync(path.resolve(managed, requestLink[1]), 'utf8'), /migration check/u);
  assert.ok(fs.existsSync(path.join(root, 'AGENTS.md')));
  assert.ok(!fs.existsSync(path.join(member, 'AGENTS.md')));
  assert.match(fs.readFileSync(path.join(member, 'README.md'), 'utf8'), /\[Workspace 入口\]\(\.\.\/AGENTS\.md\)/u);
  const promptFile = path.join(member, 'docs/AGENT_POLICY.md');
  const prompt = fs.readFileSync(promptFile, 'utf8');
  assert.match(prompt, /\[Workspace 入口\]\(\.\.\/\.\.\/AGENTS\.md\)/u);
  assert.match(prompt, /引用工程中适用的强制门禁/u);
  assert.match(prompt, /可替换方案/u);
  const promptLink = /\[数据库迁移\]\(([^)#]+)#数据库迁移\)/u.exec(prompt);
  assert.ok(promptLink);
  assert.equal(path.resolve(path.dirname(promptFile), promptLink[1]), sop);
  const loaded = harness('load', '--root', root, '--project', id, '--role', 'tester');
  assert.equal(loaded.role.id, 'tester');
  assert.match(loaded.role.content, /精确版本或地点要求须引用工程条款/u);
  assert.match(loaded.role.content, /候选不合格时继续检查授权范围内的替代资源/u);
  assert.ok(loaded.steps.some(step => step.id === 'react-web.adapter'));
  const testerFile = path.join(managed, 'skills/bifang-role-tester/SKILL.md');
  const tester = fs.readFileSync(testerFile, 'utf8');
  const link = /\[数据库迁移 SOP\]\(([^)#]+)#数据库迁移\)/u.exec(tester);
  assert.ok(link);
  assert.equal(path.resolve(path.dirname(testerFile), link[1]), sop);
});
