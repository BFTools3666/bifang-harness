import assert from 'node:assert/strict';
import test from 'node:test';
import { callers, snapshotKey } from './nsh/ci.mjs';
import { predecessors, evidence } from './nsh/coordinate.mjs';

const sources = [...callers, 'qa'].map((id, i) => ({
  id, url: 'https://github.com/BFTools3666/bifang-' + (i ? 'skills-for-' : '') + id,
  branch: 'main', commit: String(i).repeat(40),
}));
const key = snapshotKey(sources);
const runs = sources.slice(0, 3).map(({ url, commit }, index) => {
  const repository = { full_name: url.slice('https://github.com/'.length) };
  return { id: [30, 10, 20][index], repository, head_repository: repository, head_sha: commit,
    event: 'push', head_branch: 'main', path: '.github/workflows/nsh-regression.yml', run_attempt: 1,
    created_at: '2026-01-01T00:00:00Z', status: 'completed', conclusion: 'success' };
});
const env = run => ({ GITHUB_REPOSITORY: run.repository.full_name, GITHUB_SHA: run.head_sha,
  GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ID: String(run.id) });
const history = rows => async path => {
  const workflow_runs = rows.filter(run => path.startsWith(run.repository.full_name + '/') && path.endsWith(run.head_sha));
  return { workflow_runs, total_count: workflow_runs.length };
};

test('all remote identities participate, independent of listing order', () => {
  assert.equal(snapshotKey(sources.toReversed()), key);
  assert.notEqual(snapshotKey(sources.slice(0, 3)), key);
  for (const field of ['url', 'id', 'branch', 'commit']) {
    const changed = structuredClone(sources);
    changed[3][field] += 'a';
    assert.notEqual(snapshotKey(changed), key);
  }
});

test('simultaneous main pushes agree on one producer, a single Skills push needs no peers', async () => {
  for (const run of runs) {
    const prior = await predecessors(sources, env(run), history(runs));
    assert.equal((prior[0] ?? run).id, 10);
    assert(prior.every(peer => peer.id < run.id));
    assert.deepEqual(await predecessors(sources, env(run), history([run])), []);
  }
  const [current, other] = runs;
  for (const change of [{ event: 'pull_request' }, { head_branch: 'topic' }, { path: 'other' },
    { head_sha: '9'.repeat(40) }, { head_repository: { full_name: 'someone/fork' } },
    { created_at: '2026-01-02T00:00:00Z' }]) {
    assert.deepEqual(await predecessors(sources, env(current), history([current, { ...other, ...change }])), []);
  }
  await assert.rejects(predecessors(sources, env(current), history([])), /not visible/u);
});

const producer = runs[1];
const full = { name: 'regression / NSH full ' + key, run_id: producer.id, conclusion: 'success' };
const proof = { name: 'nsh-regression-' + key + '-1', id: 123, expired: false, size_in_bytes: 100,
  workflow_run: { id: producer.id, head_sha: producer.head_sha } };
const api = (job = full, artifact = proof, run = producer) => async path => {
  if (path.endsWith('/jobs')) return { jobs: [job] };
  if (path.endsWith('/artifacts')) return { artifacts: artifact ? [artifact] : [] };
  return run;
};
const noWait = () => assert.fail('Unexpected wait');

test('wait for the actual full job and its own matching report, including a delayed job start', async () => {
  const pending = { ...producer, status: 'in_progress', conclusion: null };
  let ticks = 0;
  const read = async path => {
    if (!ticks) return { jobs: [{ name: 'NSH snapshot' }] };
    return ticks === 1 ? api({ ...full, conclusion: null }, proof, pending)(path) : api()(path);
  };
  const result = await evidence(pending, key, read, () => ++ticks);
  assert.equal(ticks, 2);
  assert.equal(result.artifact, proof.id);
  assert(result.url.endsWith('/actions/runs/' + producer.id));
  assert.equal(await evidence(producer, key, api({ ...full, conclusion: 'skipped' }), noWait), undefined);
  assert.equal(await evidence(pending, 'a'.repeat(64), api(), noWait), undefined);
  const other = { name: 'NSH snapshot', steps: [{ name: 'NSH snapshot ' + 'a'.repeat(64) }] };
  assert.equal(await evidence(pending, key, api(other), noWait), undefined);
});

test('no green result on a failed, cancelled or mismatched producer, or a missing report', async () => {
  for (const conclusion of ['failure', 'cancelled', 'timed_out']) {
    await assert.rejects(evidence({ ...producer, conclusion }, key, api(), noWait), /failed or was cancelled/u);
  }
  await assert.rejects(evidence(producer, key, api({ ...full, conclusion: 'failure' }), noWait), /did not succeed/u);
  for (const artifact of [null, { ...proof, name: 'stale' }, { ...proof, expired: true },
    { ...proof, workflow_run: { ...proof.workflow_run, head_sha: sources[0].commit } }]) {
    await assert.rejects(evidence(producer, key, api(full, artifact), noWait), /Missing evidence/u);
  }
});
