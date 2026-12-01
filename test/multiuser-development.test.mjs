import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createLogoFixture } from './logo-fixture.mjs';
import { engineArgs, engineFile } from './workspace.mjs';

const execute = promisify(execFile);
const member = 'orders_web';
const date = '2026-12-01';

function fixture(t) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-multiuser-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const remote = path.join(scratch, 'origin.git');
  const prDirectory = path.join(scratch, 'pull-requests');
  fs.mkdirSync(prDirectory);
  const cli = path.join(scratch, 'pr-cli.mjs');
  fs.copyFileSync(new URL('./fixtures/multiuser-pr-cli.mjs.txt', import.meta.url), cli);
  fs.chmodSync(cli, 0o755);
  const env = {
    ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull,
    GIT_TERMINAL_PROMPT: '0', BIFANG_PR_CLI: cli, BIFANG_TEST_PR_DIRECTORY: prDirectory,
  };
  const git = (root, ...args) => execFileSync('git', ['-C', root, ...args],
    { env, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim();
  const identify = (root, name) => {
    git(root, 'config', 'user.name', name);
    git(root, 'config', 'user.email', name.toLowerCase() + '@example.invalid');
  };
  const clone = name => {
    const root = path.join(scratch, name);
    git(scratch, 'clone', '--no-local', '--template=', remote, root);
    identify(root, name);
    return root;
  };
  const harness = async (root, ...args) => {
    const { stdout } = await execute(process.execPath, [engineFile, ...engineArgs([...args, '--root', root])],
      { env, cwd: scratch, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    return JSON.parse(stdout);
  };
  const run = (root, ...args) => harness(root, ...args, '--project', member);
  const apply = async (root, ...args) => {
    const preview = await run(root, ...args);
    assert.ok(preview.sha256, args.join(' ') + ' should return a preview digest');
    return run(root, ...args, '--apply', preview.sha256);
  };
  const commit = (root, filename, text, subject) => {
    fs.writeFileSync(path.join(root, member, filename), text);
    git(root, 'add', '--', member + '/' + filename);
    git(root, 'commit', '-m', subject);
    return git(root, 'rev-parse', 'HEAD');
  };
  const refs = root => git(root, 'for-each-ref', '--format=%(refname)', 'refs/heads').split('\n');
  const pullRequests = () => fs.readdirSync(prDirectory).filter(file => file.endsWith('.json')).map(file =>
    JSON.parse(fs.readFileSync(path.join(prDirectory, file), 'utf8')));
  const requestReleaseMerge = version => execFileSync(cli, ['pr', 'create', '--base', 'main', '--head', 'release',
    '--title', 'Publish ' + version, '--body', 'Merge the reviewed release metadata for ' + version], { env });
  const acceptPullRequest = (head, headRefOid, mergeOid, oldBase) => {
    const record = pullRequests().find(item => item.head === head && item.state === 'open');
    assert.ok(record, 'PR must exist before merging ' + head);
    execFileSync('git', ['-C', remote, 'update-ref', '--stdin'], { env, input:
      'verify refs/heads/' + head + ' ' + headRefOid + '\nupdate refs/heads/main ' + mergeOid + ' ' + oldBase + '\n' });
    fs.writeFileSync(path.join(prDirectory, record.number + '.json'), JSON.stringify({ ...record,
      state: 'merged', isCrossRepository: false, headRefName: head, baseRefName: record.base,
      headRefOid, mergeCommit: { oid: mergeOid } }));
  };
  return { scratch, remote, git, identify, clone, harness, run, apply, commit, refs, pullRequests, requestReleaseMerge, acceptPullRequest };
}

test('independent developers open and update PRs, release merged changes and clean only unchanged merged branches', async t => {
  const { scratch, remote, git, identify, clone, harness, run, apply, commit, refs, pullRequests, requestReleaseMerge, acceptPullRequest } = fixture(t);
  const maintainer = path.join(scratch, 'orders');
  const request = path.join(scratch, 'request.json');
  fs.writeFileSync(request, JSON.stringify({ projectId: 'orders', nameZh: '订单', nameEn: 'Orders',
    owner: 'Orders Team', purpose: '管理订单', adapterPlatforms: { 'react-web': ['web'] }, ...createLogoFixture(scratch) }));
  await harness(maintainer, 'create', '--workspace-members', '--select', 'react-web.adapter', '--request', request, '--apply');
  identify(maintainer, 'Maintainer');
  const manifestPath = path.join(maintainer, member, 'package.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, version: '1.2.5' }, null, 2) + '\n');
  const stagesFile = path.join(maintainer, member, '.harness/stages.json');
  const stages = JSON.parse(fs.readFileSync(stagesFile, 'utf8'));
  stages.test.unit = [{ capability: 'react-web.adapter', cwd: '.', command: 'node',
    args: ['--test', '--test-reporter=tap', 'orders.test.mjs'], reporter: 'tap' }];
  fs.writeFileSync(stagesFile, JSON.stringify(stages));
  fs.writeFileSync(path.join(maintainer, member, 'orders.test.mjs'),
    'import test from "node:test";\nimport assert from "node:assert/strict";\nimport fs from "node:fs";\n' +
    'const manifest = JSON.parse(fs.readFileSync(new URL("./package.json", import.meta.url)));\n' +
    'test("orders has a product version", () => assert.match(manifest.version, /^\\d+\\.\\d+\\.\\d+$/));\n');
  await apply(maintainer, 'finalize');

  const productVersion = () => JSON.parse(fs.readFileSync(manifestPath, 'utf8')).version;
  const release = async (version, { unchanged = false, publish = false } = {}) => {
    fs.writeFileSync(request, JSON.stringify({ branch: 'main', channel: 'release', date, ...(version ? { version } : {}),
      notes: { featureOptimizations: [{ 'zh-CN': '维护订单', 'en-US': 'Maintain orders' }] },
      gates: { e2e: { enabled: false }, semanticReview: { enabled: false } },
      after: publish ? { action: 'push', remote: 'origin' } : { action: 'none' } }));
    const args = ['release', '--request', request];
    const report = unchanged ? await run(maintainer, ...args) : await apply(maintainer, ...args);
    assert.equal(report.status, unchanged ? 'unchanged' : 'released');
    return report;
  };
  git(scratch, 'init', '--bare', '--template=', '--initial-branch=main', remote);
  git(maintainer, 'remote', 'add', 'origin', remote);
  const initial = await release('1.2.5', { publish: true });
  const push = root => apply(root, 'push', '--remote', 'origin');
  const bootstrap = await push(maintainer);
  assert.equal(git(remote, 'rev-parse', 'main'), bootstrap.head);
  for (const branch of ['main', 'master']) git(remote, 'config', '--add', 'receive.hideRefs', 'refs/heads/' + branch);
  assert.equal((await apply(maintainer, 'ship')).status, 'refs-verified');
  assert.equal(git(remote, 'rev-parse', 'main'), bootstrap.head);
  assert.equal(git(remote, 'rev-parse', 'refs/tags/' + initial.release.tag + '^{commit}'), initial.head);
  assert.equal(pullRequests().length, 0);
  for (const protectedName of ['main', 'master']) {
    if (protectedName === 'master') git(maintainer, 'switch', '-c', 'master');
    await assert.rejects(run(maintainer, 'push', '--remote', 'origin'), /禁止.*推送/u);
  }
  git(maintainer, 'switch', 'main');
  assert.deepEqual(refs(remote), ['refs/heads/main', 'refs/heads/release']);

  const alice = clone('Alice');
  const bob = clone('Bob');
  const hosting = clone('Hosting');
  const start = async (root, type, summary) => {
    await apply(root, 'branch', 'start', '--type', type, '--date', date, ...(summary ? ['--summary', summary] : []));
    const expected = type + '-20261201' + (type === 'reconstructor' ? '' : '-' + summary);
    assert.equal(git(root, 'branch', '--show-current'), expected);
    assert.equal(git(root, 'rev-parse', 'HEAD'), git(remote, 'rev-parse', 'main'));
    return expected;
  };
  const merge = (branch, mode = '--no-ff') => {
    const pr = pullRequests().find(item => item.head === branch && item.base === 'main' && item.state === 'open');
    assert.ok(pr, 'The hosting service needs an open PR to merge ' + branch);
    const oldBase = git(remote, 'rev-parse', 'refs/heads/main');
    const approvedHead = git(remote, 'rev-parse', 'refs/heads/' + branch);
    git(hosting, 'fetch', 'origin');
    git(hosting, 'switch', '--detach', oldBase);
    if (mode === '--squash') {
      git(hosting, 'merge', mode, approvedHead);
      git(hosting, 'commit', '-m', pr.title, '-m', pr.body);
    } else {
      git(hosting, 'merge', mode, approvedHead, '-m', 'Merge pull request #' + pr.number + ' from orders/' + branch);
    }
    const merged = git(hosting, 'rev-parse', 'HEAD');
    git(remote, 'fetch', '--no-tags', '--no-write-fetch-head', hosting, merged);
    acceptPullRequest(branch, approvedHead, merged, oldBase);
    git(maintainer, 'pull', '--ff-only', 'origin', 'main');
  };
  const remoteSnapshot = () => Object.fromEntries(git(remote, 'for-each-ref', '--format=%(refname) %(objectname)')
    .split('\n').map(line => line.split(' ')));
  const publish = async expectedVersion => {
    const before = remoteSnapshot();
    const result = await release(undefined, { publish: true });
    assert.equal(result.release.version, expectedVersion);
    assert.equal(productVersion(), expectedVersion);
    assert.deepEqual(remoteSnapshot(), before);
    const shipment = await apply(maintainer, 'ship');
    assert.equal(shipment.status, 'refs-verified');
    const tag = 'refs/tags/' + result.release.tag;
    assert.deepEqual(remoteSnapshot(), { ...before,
      'refs/heads/release': result.head, [tag]: git(maintainer, 'rev-parse', tag) });
    requestReleaseMerge(expectedVersion);
    merge('release', '--ff-only');
    assert.equal(git(remote, 'rev-parse', 'main'), result.head);
  };

  // Advance remote main after both clones exist. Neither developer fetches manually.
  const baseChange = await start(maintainer, 'reconstructor');
  commit(maintainer, 'labels.txt', 'Orders\n', 'refactor: centralize order labels');
  await push(maintainer);
  git(maintainer, 'switch', 'main');
  merge(baseChange);
  assert.notEqual(git(alice, 'rev-parse', 'HEAD'), git(remote, 'rev-parse', 'main'));

  const [feature, fixed] = await Promise.all([
    start(alice, 'feature', 'csv-export'), start(bob, 'fixed', 'empty-orders'),
  ]);
  commit(alice, 'export.txt', 'CSV export\n', 'Export orders as CSV');
  commit(bob, 'empty.txt', 'Keep headers\n', 'Keep headers for empty orders');
  assert.match(git(alice, 'log', '-1', '--format=%B'), /^Bifang-Change-Type: feature$/mu);
  assert.match(git(bob, 'log', '-1', '--format=%B'), /^Bifang-Change-Type: fixed$/mu);
  const [featurePr, fixPr] = await Promise.all([push(alice), push(bob)]);
  for (const [report, head] of [[featurePr, feature], [fixPr, fixed]]) {
    assert.equal(report.pullRequest.status, 'created');
    assert.equal(report.pullRequest.base, 'main');
    assert.equal(report.pullRequest.head, head);
    assert.equal(git(remote, 'rev-parse', head), report.head);
  }
  assert.equal(pullRequests().length, 3);
  merge(fixed, '--ff-only'); // Bob's PR merges while Alice is still revising hers.
  commit(alice, 'encoding.txt', 'UTF-8\n', 'feat: export UTF-8 rows');
  const updated = await push(alice);
  assert.equal(updated.pullRequest.status, 'updated');
  const record = pullRequests().find(item => item.head === feature);
  assert.equal(record.url, featurePr.pullRequest.url);
  assert.match(record.title, /export|CSV/iu);
  assert.ok(record.body.includes('export.txt') && record.body.includes('encoding.txt'));
  assert.ok(!record.body.includes('empty.txt'));
  assert.equal(pullRequests().length, 3);
  merge(feature);

  const next = () => run(maintainer, 'version', '--next');
  assert.equal((await next()).expectedVersion, '1.3.0');
  await assert.rejects(release('1.2.6'), /版本/u);
  assert.equal(productVersion(), '1.2.5');
  await publish('1.3.0');
  git(bob, 'switch', 'main');
  const patch = await start(bob, 'fixed', 'cancel-order');
  commit(bob, 'cancel.txt', 'Restore cancelled orders\n', 'fix: restore cancelled orders');
  await push(bob);
  merge(patch);
  assert.equal((await next()).expectedVersion, '1.3.1');
  await publish('1.3.1');

  // A second day permits an independent refactor after the earlier refactor was merged.
  git(bob, 'switch', 'main');
  await apply(bob, 'branch', 'start', '--type', 'reconstructor', '--date', '2026-12-02');
  const refactor = git(bob, 'branch', '--show-current');
  assert.equal(refactor, 'reconstructor-20261202');
  commit(bob, 'fields.txt', 'Shared field names\n', 'Share order field names');
  await push(bob);
  merge(refactor, '--squash');
  assert.equal((await next()).expectedVersion, '1.3.1');
  const before = git(maintainer, 'show-ref', '--head');
  await release('1.3.1', { unchanged: true });
  assert.equal(git(maintainer, 'show-ref', '--head'), before);

  // A late remote commit invalidates the previously reviewed cleanup in Alice's clone.
  git(alice, 'switch', 'main');
  git(alice, 'pull', '--ff-only', 'origin', 'main');
  const clean = ['branch', 'clean', '--remote', 'origin'];
  const preview = await run(alice, ...clean);
  git(bob, 'switch', fixed);
  const late = commit(bob, 'unmerged.txt', 'New review pending\n', 'fix: handle refunded orders');
  await push(bob);
  await assert.rejects(run(alice, ...clean, '--apply', preview.sha256));
  assert.equal(git(remote, 'rev-parse', fixed), late);
  assert.ok(refs(remote).includes('refs/heads/' + feature));

  // A branch may be merged on the server while a local owner has new, unpushed work.
  git(alice, 'fetch', 'origin');
  git(alice, 'switch', '-c', patch, 'origin/' + patch);
  const localOnly = commit(alice, 'draft.txt', 'Fix in progress\n', 'Handle another cancelled state');
  git(alice, 'switch', 'main');

  // Keep a checked-out merged branch alive while a developer has uncommitted work on it.
  git(alice, 'switch', feature);
  fs.appendFileSync(path.join(alice, member, 'export.txt'), 'uncommitted\n');
  try { await apply(alice, ...clean); }
  catch (error) { assert.match(error.stderr ?? error.message, /干净|未提交|工作区|变更/u); }
  assert.equal(git(alice, 'branch', '--show-current'), feature);
  assert.match(git(alice, 'status', '--porcelain'), /export\.txt/u);
  assert.equal(git(remote, 'rev-parse', feature), updated.head);
  git(alice, 'restore', '--', member + '/export.txt');
  git(alice, 'switch', 'main');

  await apply(alice, ...clean);
  assert.ok(!refs(alice).includes('refs/heads/' + feature));
  assert.ok(!refs(remote).includes('refs/heads/' + feature));
  assert.equal(git(remote, 'rev-parse', fixed), late);
  assert.equal(git(alice, 'rev-parse', patch), localOnly);
  assert.ok(refs(remote).includes('refs/heads/' + patch));
  assert.ok(!refs(remote).includes('refs/heads/' + refactor));
  assert.ok(refs(remote).includes('refs/heads/main'));
});
