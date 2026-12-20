import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readHarnessRepository, readPackRegistry } from '../../scripts/catalog.mjs';
import { callers, snapshotKey } from './ci.mjs';
import { eligible, evidence, github, repoOf } from './coordinate.mjs';
import { remoteSources } from './snapshot.mjs';

const context = 'NSH / verified snapshot';
const timer = '/actions/workflows/nsh-result.yml';
const timeout = 120 * 60_000;

// Only the metadata of trusted main-push artifacts is used. Never download or execute a ticket.
export function parseTicket(name) {
  const match = /^nsh-await-([a-f0-9]{64})-(harness|nsh|rust)-(\d+)-(\d+)-([a-f0-9]{40})-(\d+)$/u.exec(name);
  if (!match) return;
  const [, key, id, run, attempt, sha, callerAttempt] = match;
  const sources = [{ id: 'harness', ...readHarnessRepository() }, ...readPackRegistry()];
  const repo = repoOf(sources.find(s => s.id === id));
  return { key, repo, run: Number(run), attempt: Number(attempt), sha, callerAttempt: Number(callerAttempt),
    url: 'https://github.com/' + repo + '/actions/runs/' + run };
}

async function status(api, repo, sha, ticket, state, description, url = ticket.url) {
  return api(repo + '/statuses/' + sha, 'POST', {
    context, state, description: ticket.key.slice(0, 12) + ' · ' + description, target_url: url,
  });
}

export async function register(env, api) {
  const ticket = parseTicket(env.NSH_TICKET);
  assert(ticket && ticket.callerAttempt === Number(env.GITHUB_RUN_ATTEMPT));
  const repo = env.GITHUB_REPOSITORY;
  const workflow = repo + timer;
  if ((await api(workflow)).state !== 'active') await api(workflow + '/enable', 'PUT');
  await status(api, repo, env.GITHUB_SHA, ticket, 'pending', '等待跨仓全量回归和报告核对');
}

async function tickets(repo, api) {
  const result = [];
  for (let page = 1; ; page++) {
    const { artifacts } = await api(repo + '/actions/artifacts?per_page=100&page=' + page);
    for (const artifact of artifacts) {
      const ticket = parseTicket(artifact.name);
      const ref = artifact.workflow_run;
      if (!ticket || artifact.expired || ref?.head_branch !== 'main' || ref.head_repository_id !== ref.repository_id) continue;
      const caller = await api(repo + '/actions/runs/' + ref.id);
      if (caller.id === ref.id && eligible(caller, repo, ref.head_sha)) result.push({ artifact, caller, ticket });
    }
    if (artifacts.length < 100) return result;
  }
}

async function verify({ caller, ticket }, api, current, now) {
  if (caller.status === 'completed') assert.equal(caller.conclusion, 'success', 'Registration did not succeed');
  const run = await api(ticket.repo + '/actions/runs/' + ticket.run);
  assert(eligible(run, ticket.repo, ticket.sha) && run.id === ticket.run, 'Producer identity changed');
  assert.equal(run.run_attempt, ticket.attempt, 'Producer changed attempt');
  if (caller.status !== 'completed' || run.status !== 'completed') {
    assert(now - Date.parse(caller.created_at) < timeout, 'Timed out waiting for the full run');
    return;
  }
  const proof = await evidence(run, ticket.key, api);
  assert(proof?.artifact, 'Missing matching full job or report');
  const sources = current();
  assert.equal(snapshotKey(sources), ticket.key, 'Remote snapshot changed');
  for (const source of [caller, run]) {
    assert(sources.some(s => callers.includes(s.id) && repoOf(s) === source.repository.full_name &&
      s.commit === source.head_sha && s.branch === 'main'), 'Push is outside the verified snapshot');
  }
  return proof;
}

// Each scheduled invocation inspects each pending run once. Registration and idle shutdown share a lock.
export async function reconcile(repo, api, current, now = Date.now()) {
  const result = { pending: 0, verified: [], failed: [] };
  for (const item of await tickets(repo, api)) {
    const { artifact, caller, ticket } = item;
    if (caller.run_attempt === ticket.callerAttempt) {
      let proof, failure;
      try {
        proof = await verify(item, api, current, now);
      } catch (error) {
        failure = error;
      }
      if (failure) {
        await status(api, repo, caller.head_sha, ticket, 'failure', '全量回归或快照证据核对失败');
        result.failed.push({ sha: caller.head_sha, url: ticket.url, error: failure.message });
      } else if (proof) {
        await status(api, repo, caller.head_sha, ticket, 'success', '全量回归和快照证据已通过核对', proof.url);
        result.verified.push({ sha: caller.head_sha, key: ticket.key, ...proof });
      } else {
        result.pending++;
        continue;
      }
    }
    // Remove only this transient registration, after its terminal status is durable.
    await api(repo + '/actions/artifacts/' + artifact.id, 'DELETE');
  }
  if (!result.pending) await api(repo + timer + '/disable', 'PUT');
  return result;
}

if (import.meta.main && !process.env.NODE_TEST_CONTEXT) {
  const env = process.env;
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  if (env.GITHUB_EVENT_NAME === 'push') {
    await register(env, github);
  } else {
    assert.equal(env.GITHUB_EVENT_NAME, 'schedule');
    const result = await reconcile(env.GITHUB_REPOSITORY, github, remoteSources);
    console.log(JSON.stringify(result));
    const lines = ['未完成 ' + result.pending + ' · 已核对 ' + result.verified.length + ' · 失败 ' + result.failed.length];
    for (const proof of result.verified) {
      lines.push('[全量任务](' + proof.url + ') · [报告及日志](' + proof.url + '/artifacts/' + proof.artifact + ') · `' + proof.key + '`');
    }
    for (const failure of result.failed) lines.push('[核对失败](' + failure.url + ') · `' + failure.sha + '`');
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, lines.join('\n\n') + '\n');
    assert.equal(result.failed.length, 0, 'Shared NSH regression failed');
  }
}
