import assert from 'node:assert/strict';
import test from 'node:test';
import { callers, snapshotKey } from './nsh/ci.mjs';
import { repoOf, runUrl, ticketName } from './nsh/coordinate.mjs';
import { parseTicket, reconcile, register } from './nsh/result.mjs';

const sources = callers.map((id, i) => ({ id, branch: 'main', commit: String(i + 1).repeat(40),
  url: 'https://github.com/BFTools3666/bifang-' + (i ? 'skills-for-' : '') + id }));
const key = snapshotKey(sources);
const now = Date.parse('2026-01-01T00:00:00Z');
const [producer, caller] = sources.map((source, i) => {
  const repository = { full_name: repoOf(source) };
  return { repository, head_repository: repository, head_sha: source.commit, created_at: new Date(now).toISOString(),
    id: i + 101, event: 'push', path: '.github/workflows/nsh-regression.yml', head_branch: 'main',
    status: 'completed', conclusion: 'success', run_attempt: 1 };
});
const repo = caller.repository.full_name;
const workflow = repo + '/actions/workflows/nsh-result.yml';
const commit = repo + '/statuses/' + caller.head_sha;
const lookup = producer.repository.full_name + '/actions/runs/' + producer.id;
const name = ticketName(key, 'harness', producer, 1);
const ticket = { id: 10, name, workflow_run: { id: caller.id, head_sha: caller.head_sha,
  head_branch: 'main', repository_id: 1, head_repository_id: 1 } };
const job = { name: 'NSH full ' + key, run_id: producer.id, run_attempt: 1, conclusion: 'success' };
const report = { id: 20, name: 'nsh-regression-' + key + '-1', expired: false, size_in_bytes: 100,
  workflow_run: { id: producer.id, head_sha: producer.head_sha } };
const remove = repo + '/actions/artifacts/' + ticket.id;
const waiting = { status: 'in_progress', conclusion: null };

function fixture(options = {}) {
  const reads = [], writes = [];
  async function api(path, method = 'GET', body) {
    if (method !== 'GET') {
      writes.push({ method, path, body });
      if (options.rejectStatus && method === 'POST') throw Error('status unavailable');
      return;
    }
    reads.push(path);
    switch (path) {
      case workflow: return { state: options.timer ?? 'active' };
      case repo + '/actions/artifacts?per_page=100&page=1': return { artifacts: options.tickets ?? [ticket] };
      case repo + '/actions/runs/' + caller.id: return { ...caller, ...options.caller };
      case lookup: return { ...producer, ...options.producer };
      case lookup + '/jobs': return { jobs: [{ ...job, ...options.job }] };
      case lookup + '/artifacts': return { artifacts: options.reports ?? [report] };
      default: assert.fail(path);
    }
  }
  return { reads, writes, api, check: () => reconcile(repo, api, () => options.sources ?? sources, options.now ?? now) };
}

test('registration uses a local status and reactivates only the idle result workflow', async () => {
  assert.equal(parseTicket(name).url, runUrl(producer));
  assert.equal(parseTicket(name.replace('-harness-', '-unknown-')), undefined);
  for (const timer of ['active', 'disabled_manually']) {
    const { api, writes } = fixture({ timer });
    await register({ GITHUB_REPOSITORY: repo, GITHUB_SHA: caller.head_sha, GITHUB_RUN_ATTEMPT: '1', NSH_TICKET: name }, api);
    const post = writes.pop();
    assert.equal(post.path, commit);
    assert.equal(post.method, 'POST');
    assert.equal(post.body.context, 'NSH / verified snapshot');
    assert.equal(post.body.state, 'pending');
    assert.equal(post.body.target_url, runUrl(producer));
    assert.deepEqual(writes.map(w => w.path), timer === 'active' ? [] : [workflow + '/enable']);
  }
});

test('an unfinished run is queried once without waiting, re-enqueueing or removing its reference', async () => {
  const { check, reads, writes } = fixture({ producer: waiting });
  assert.deepEqual(await check(), { pending: 1, verified: [], failed: [] });
  assert.equal(reads.filter(path => path.startsWith(lookup)).length, 1);
  assert.deepEqual(writes, []);
});

test('a matching proof updates the original commit before removing the ticket and stopping the timer', async () => {
  const { check, writes } = fixture();
  const result = await check();
  assert.deepEqual(result.verified, [{ sha: caller.head_sha, key, url: runUrl(producer), artifact: report.id }]);
  assert.deepEqual(writes.map(w => [w.method, w.path]), [['POST', commit], ['DELETE', remove], ['PUT', workflow + '/disable']]);
  assert.equal(writes[0].body.state, 'success');
  assert.equal(writes[0].body.target_url, runUrl(producer));
});

test('bad or missing proof, a changed snapshot, a failed run and timeouts fail the originating commit', async () => {
  for (const options of [
    ...['failure', 'cancelled', 'timed_out'].map(conclusion => ({ producer: { conclusion } })),
    { producer: { event: 'pull_request' } }, { producer: { run_attempt: 2 } }, { caller: { conclusion: 'cancelled' } },
    { job: { run_attempt: 2 } }, { job: { name: 'NSH full ' + '0'.repeat(64) } }, { job: { conclusion: 'skipped' } },
    { reports: [] }, { reports: [{ ...report, expired: true }] }, { reports: [{ ...report, size_in_bytes: 0 }] },
    { reports: [{ ...report, workflow_run: { ...report.workflow_run, head_sha: caller.head_sha } }] },
    { sources: sources.slice(0, 2) }, { producer: waiting, now: now + 120 * 60_000 },
  ]) {
    const { check, writes } = fixture(options);
    const result = await check();
    assert.equal(result.failed.length, 1, JSON.stringify(options));
    assert.equal(result.verified.length, 0);
    assert.equal(writes[0].path, commit);
    assert.equal(writes[0].body.state, 'failure');
    assert.deepEqual(writes.slice(1).map(w => w.path), [remove, workflow + '/disable']);
  }
});

test('idle and unrelated records cannot post a status or delete arbitrary artifacts', async () => {
  for (const options of [{ tickets: [] }, { tickets: [report] }, { caller: { path: 'other.yml' } },
    { caller: { event: 'pull_request' } }, { tickets: [{ ...ticket, workflow_run: { ...ticket.workflow_run, head_repository_id: 2 } }] }]) {
    const { check, writes } = fixture(options);
    await check();
    assert.deepEqual(writes.map(w => w.path), [workflow + '/disable']);
  }
  const { check, writes } = fixture({ caller: { run_attempt: 2 } });
  await check();
  assert.deepEqual(writes.map(w => w.path), [remove, workflow + '/disable']);
});

test('a failed status write keeps the ticket for the next check', async () => {
  const { check, writes } = fixture({ rejectStatus: true });
  await assert.rejects(check(), /status unavailable/u);
  assert.deepEqual(writes.map(w => w.path), [commit]);
});
