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
const authorization = { instance: target.instance, migration: target.migration, reference: 'approved change CHG-294',
  scope: ['service:accounts', 'database:accounts'] };
const migrator = 'deployed service @ build 24';
const mode = 'startup migration';
const pass = reference => ({ status: 'pass', reference });
const rehearsal = {
  migration: target.migration, reference: 'migration run CI-2341',
  assertions: ['accounts.status exists', 'all existing account states were backfilled'],
  history: 'migration recorded once after the previously applied migration', migrator, mode,
  cases: { empty: pass('empty-start-37'), historical: pass('restore-and-migrate-37'),
    repeat: pass('second-start-37'), interruptedRetry: pass('resumed-start-37') },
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
    '重复运行迁移器，确认台账不会重复写入。',
  ];
  fs.writeFileSync(path.join(root, file), lines.join('\r\n') + '\r\n');
  const rule = line => ({ file, line, text: lines[line - 1] });
  const rules = { backup: rule(1), rehearsal: rule(2), dialect: rule(3), isolation: rule(4), authorization: rule(5) };
  const request = path.join(root, 'request.json');
  function run(overrides) {
    fs.writeFileSync(request, JSON.stringify({ ...productionEvidence(), rules, backup, postCutover: undefined, ...overrides }));
    return spawnSync(process.execPath, [engine, ...engineArgs(['migration', 'check', '--root', root, '--request', request])], { encoding: 'utf8' });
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

test('migration check rejects requests without the current schema version', t => {
  const { run } = fixture(t);
  for (const schemaVersion of [undefined, 1]) {
    const result = run({ schemaVersion });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /schemaVersion 应为 2/u);
  }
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

function productionEvidence() {
  const identity = { instance: target.instance, migration: target.migration };
  const { scope } = authorization;
  const { historyRequired, ...targetIdentity } = target;
  return {
    schemaVersion: 2, target,
    inspection: { ...targetIdentity, migrator, mode, reference: 'inspection-37',
      configuration: 'runtime-config-37', schema: 'schema-digest-37', paths: 'path-diff-37',
      ledger: { status: 'matched', reference: 'ledger-digest-37' } },
    candidates: [
      { ...cloud, rehearsal: { ...rehearsal, migrator, mode, cases: {
        historical: pass('restore-and-migrate-37'),
        repeat: pass('second-start-37'),
        interruptedRetry: pass('resumed-start-37'),
      } } },
      { ...cloud, id: 'empty-copy', instance: 'staging/empty', rehearsal: {
        ...rehearsal, migrator, mode, history: undefined, cases: { empty: pass('empty-start-37') },
      } },
    ],
    cutover: { ...identity, scope, order: ['migrate with current build', 'switch traffic'],
      applicationRollback: 'incompatible', recovery: 'recovery-plan-37', restoreWrites: 'replay-plan-37' },
    authorization,
    postCutover: { ...identity, scope, migrator, mode, status: 'pass', reference: 'deploy-log-37',
      before: 'schema-and-deployed-build-36', after: 'schema-and-deployed-build-37',
      assertions: ['ledger does not contain duplicates', 'new binary can read and write accounts'] },
  };
}

test('production migration check combines scoped rehearsal evidence and tracks cutover separately', t => {
  const { check } = fixture(t);
  const evidence = productionEvidence();
  const before = check({ ...evidence, postCutover: undefined });
  assert.equal(before.production.status, 'ready');
  assert.equal(before.inspection.status, 'verified');
  assert.equal(before.rehearsal.status, 'verified');
  assert.equal(before.rehearsal.cases.empty.candidate, 'empty-copy');
  assert.equal(before.rehearsal.cases.historical.candidate, cloud.id);
  assert.equal(before.postCutover.status, 'pending');
  const after = check(evidence);
  assert.equal(after.postCutover.status, 'verified');
  assert.equal(after.postCutover.stage, 'after-production');
  assert.equal(check({ ...evidence, postCutover: { ...evidence.postCutover, status: 'fail' } }).postCutover.status, 'failed');
  const outOfScope = { ...evidence.postCutover, scope: [...evidence.postCutover.scope, 'gateway:another-route'] };
  assert.equal(check({ ...evidence, postCutover: outOfScope }).postCutover.status, 'failed');
});

test('production migration check rejects replacement migrators and a cutover outside the authorization scope', t => {
  const { check } = fixture(t);
  const evidence = productionEvidence();
  evidence.candidates[0].rehearsal.mode = 'raw SQL pasted into console';
  evidence.cutover.scope = [...evidence.cutover.scope, 'gateway:another-route'];
  const result = check(evidence);
  assert.equal(result.rehearsal.status, 'pending');
  assert.equal(result.rehearsal.cases.historical.status, 'pending');
  assert.match(result.rehearsal.candidates[0].issues.join('\n'), /相同的迁移器和迁移模式/u);
  assert.equal(result.authorization.status, 'missing');
  assert.equal(result.production.status, 'hold');
  assert.deepEqual(result.production.blocking.map(blocker => [blocker.condition, blocker.stage]),
    [['rehearsal', 'before-production'], ['authorization', 'before-production']]);
  assert.equal(result.postCutover.status, 'pending');
});

test('production migration check requires exact scoped provenance for historical differences', t => {
  const { check } = fixture(t);
  const evidence = productionEvidence();
  const { inspection } = evidence;
  const differences = [{
    instance: target.instance,
    recorded: { id: '19', name: 'old.sql', digest: 'digest-of-original-bytes' },
    expected: { id: '19', name: 'current.sql', digest: 'digest-of-checked-in-file' },
    reference: 'release-v1-migration-bytes',
  }];
  inspection.ledger = { ...inspection.ledger, status: 'known-difference', detail: 'verified original release', differences };
  assert.equal(check(evidence).production.status, 'ready');
  differences[0].instance = cloud.instance;
  assert.equal(check(evidence).inspection.status, 'pending');
  inspection.ledger.status = 'partially-applied';
  const result = check(evidence);
  assert.equal(result.inspection.status, 'failed');
  assert.equal(result.production.status, 'hold');
  assert.equal(result.production.blocking[0].condition, 'inspection');
});

test('a historical database without a ledger passes through the historical rehearsal, while an empty ledger conflicts', t => {
  const { check } = fixture(t);
  const evidence = productionEvidence();
  evidence.inspection.ledger = { status: 'not-applicable', reference: 'schema-snapshot-12', detail: 'AutoMigrate without a ledger' };
  assert.equal(check(evidence).inspection.status, 'verified');
  evidence.inspection.ledger.status = 'empty';
  assert.equal(check(evidence).inspection.status, 'failed');
});

test('production migration check enforces a cited rehearsal scenario after recording a skip', t => {
  const { check, rule, rules } = fixture(t);
  const evidence = productionEvidence();
  const cases = evidence.candidates[0].rehearsal.cases;
  cases.repeat = { status: 'authorized-skip', reference: 'approved skip CHG-294', detail: 'repeated execution covered by earlier rehearsal' };
  assert.equal(check(evidence).rehearsal.cases.repeat.status, 'authorized-skip');
  const covered = check({ ...evidence, rules: { ...rules, rehearsalCases: { repeat: rule(10) } } });
  assert.equal(covered.production.status, 'hold');
  assert.deepEqual(covered.production.blocking[0], { condition: 'rehearsal.repeat', source: rule(10),
    stage: 'before-production', minimum: '按条款验证演练场景 repeat' });
});

test('a created Workspace member and its loaded tester role reach the managed migration SOP', t => {
  const scratch = temporary(t);
  const root = path.join(scratch, 'Migration Workspace');
  const request = path.join(scratch, 'create.json');
  fs.writeFileSync(request, JSON.stringify({
    projectId: 'migration_fixture', nameZh: '迁移流程', nameEn: 'Migration Fixture', owner: 'Tester',
    adapterPlatforms: { 'rust-server': ['server'], 'react-web': ['web'] }, ...createLogoFixture(scratch),
  }));
  function harness(...args) {
    const result = spawnSync(process.execPath, [engine, ...engineArgs(args)],
      { cwd: scratch, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  const created = harness('create', '--root', root, '--workspace-members', '--select', 'react-web.adapter', '--select', 'rust-server.adapter',
    '--request', request, '--apply');
  assert.equal(created.status, 'created');
  const { id, directory } = created.projects.find(project => project.id === 'migration_fixture_web');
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
  assert.match(prompt, /load --root <项目根> --role <角色> --task <业务描述>/u);
  assert.match(workflow, /具体地点、工具或精确版本只有在规则明确指定或技术上确有必要时才成为门禁/u);
  const promptLink = /\[数据库迁移\]\(([^)#]+)#数据库迁移\)/u.exec(prompt);
  assert.ok(promptLink);
  assert.equal(path.resolve(path.dirname(promptFile), promptLink[1]), sop);
  const loaded = harness('load', '--root', root, '--project', id, '--role', 'tester');
  assert.equal(loaded.role.id, 'tester');
  const qa = loaded.steps.find(item => item.id === 'qa.verify');
  assert.match(qa.content, /精确版本或地点要求须引用工程条款/u);
  assert.match(qa.content, /候选不合格时继续检查授权范围内的替代资源/u);
  assert.ok(loaded.steps.some(step => step.id === 'react-web.adapter'));
  const testerFile = path.join(managed, 'skills/bifang-qa/SKILL.md');
  const tester = fs.readFileSync(testerFile, 'utf8');
  const link = /\[数据库迁移 SOP\]\(([^)#]+)#数据库迁移\)/u.exec(tester);
  assert.ok(link);
  assert.equal(path.resolve(path.dirname(testerFile), link[1]), sop);

  const server = created.projects.find(project => project.id === 'migration_fixture_server');
  const migration = harness('load', '--root', root, '--project', server.id, '--role', 'tester', '--task', '数据库迁移和生产切换');
  const guidance = migration.taskGuides.find(guide => guide.capability === 'rust-server.persistence');
  const serverState = projectStateDirectory(path.join(root, server.directory));
  assert.equal(guidance.file, path.join(serverState, 'bifang/skills/rust-server-persistence/references/query-and-migration.md'));
  assert.match(guidance.content, /Migrator::up/u);
  const format = migration.taskGuides.find(guide => guide.capability === 'qa.verify');
  assert.equal(format.file, path.join(serverState, 'bifang/skills/bifang-qa/references/database-migration-check.md'));
  const clause = { file: 'MIGRATIONS.md', line: 1, text: '核对目标实例的可恢复备份。' };
  fs.writeFileSync(path.join(root, clause.file), clause.text);
  const evidence = path.join(scratch, 'evidence.json');
  fs.writeFileSync(evidence, JSON.stringify({ schemaVersion: 2, target, rules: { backup: clause }, backup }));
  const checked = harness('migration', 'check', '--root', root, '--project', server.id, '--request', evidence);
  assert.equal(checked.backup.status, 'verified');
  assert.equal(checked.production.status, 'hold');
});
