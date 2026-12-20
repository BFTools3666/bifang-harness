import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { callers, snapshotKey, verifyPush } from './ci.mjs';
import { remoteSources } from './snapshot.mjs';

const workflow = 'nsh-regression.yml';
const repoOf = source => new URL(source.url).pathname.slice(1);
const runUrl = run => 'https://github.com/' + run.repository.full_name + '/actions/runs/' + run.id;

async function github(path) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch('https://api.github.com/repos/' + path, {
        headers: { Authorization: 'Bearer ' + process.env.GH_TOKEN },
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) throw new Error('GitHub returned ' + response.status + ' for ' + path);
      return await response.json();
    } catch (error) {
      if (attempt === 3) throw error;
      await sleep(attempt * 2000);
    }
  }
}

function eligible(run, repo, sha) {
  return run.repository.full_name === repo && run.head_repository?.full_name === repo &&
    run.path === '.github/workflows/' + workflow && run.event === 'push' &&
    run.head_branch === 'main' && run.head_sha === sha;
}

// Only wait for earlier pushes. GitHub timestamps have second precision, so break ties by run ID.
export async function predecessors(sources, env, read) {
  const trigger = verifyPush(sources, env);
  const runs = await Promise.all(callers.map(async id => {
    const source = sources.find(s => s.id === id);
    const repo = repoOf(source);
    const path = repo + '/actions/workflows/' + workflow + '/runs?event=push&branch=main&head_sha=' + source.commit;
    const page = await read(path);
    assert.equal(page.workflow_runs.length, page.total_count, 'Incomplete push history for ' + repo);
    return page.workflow_runs.filter(run => eligible(run, repo, source.commit));
  }));
  const ordered = runs.flat().sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id - b.id);
  const index = ordered.findIndex(run => run.id === Number(env.GITHUB_RUN_ID) &&
    run.repository.full_name === trigger.repository);
  assert(index >= 0, 'Current main push is not visible in Actions');
  return ordered.slice(0, index);
}

// A successful caller may itself have skipped the macOS job. Only its actual producer counts.
export async function evidence(candidate, key, read, wait) {
  const repo = candidate.repository.full_name;
  const path = repo + '/actions/runs/' + candidate.id;
  let run = candidate;
  for (;;) {
    const { jobs } = await read(path + '/jobs');
    const full = jobs.find(job => /(?:^| \/ )NSH full [a-f0-9]{64}$/u.test(job.name));
    if (full) {
      if (!full.name.endsWith(key) || full.conclusion === 'skipped') return;
      if (run.status !== 'completed') console.log('Following', runUrl(run), key);
      break;
    }
    // A different snapshot may still be waiting for its own producer.
    const marker = jobs.flatMap(job => job.steps ?? []).find(step => /^NSH snapshot [a-f0-9]{64}$/u.test(step.name));
    if (marker && !marker.name.endsWith(key)) return;
    if (run.status === 'completed') return;
    await wait(10_000);
    run = await read(path);
  }
  while (run.status !== 'completed') {
    await wait(30_000);
    run = await read(path);
  }
  assert(eligible(run, repo, candidate.head_sha) && run.id === candidate.id);
  assert.equal(run.run_attempt, candidate.run_attempt, 'Producer changed attempt');
  assert.equal(run.conclusion, 'success', 'Full regression failed or was cancelled: ' + runUrl(run));
  const { jobs } = await read(path + '/jobs');
  const job = jobs.find(j => j.name.endsWith('NSH full ' + key));
  assert(job?.conclusion === 'success' && job.run_id === run.id, 'Full job did not succeed');
  const { artifacts } = await read(path + '/artifacts');
  const proof = artifacts.find(a => a.name === 'nsh-regression-' + key + '-' + run.run_attempt);
  assert(proof && !proof.expired && proof.size_in_bytes > 0 && proof.workflow_run.id === run.id &&
    proof.workflow_run.head_sha === run.head_sha, 'Missing evidence for ' + runUrl(run));
  return { url: runUrl(run), artifact: proof.id };
}

async function main() {
  const sources = remoteSources();
  const key = snapshotKey(sources);
  const env = process.env;
  if (process.argv[2] === 'snapshot') {
    fs.appendFileSync(env.GITHUB_OUTPUT, 'snapshot=' + key + '\n');
    return;
  }
  assert.equal(key, env.BIFANG_NSH_SNAPSHOT, 'Remote snapshot changed during planning');
  const earlier = await predecessors(sources, env, github);
  const note = line => fs.appendFileSync(env.GITHUB_STEP_SUMMARY, line + '\n\n');
  note('快照 `' + key + '` · ' + env.GITHUB_REPOSITORY + ' `' + env.GITHUB_SHA + '`');
  let proof;
  for (const run of earlier) {
    proof = await evidence(run, key, github, sleep);
    if (proof) break;
  }
  assert.equal(snapshotKey(remoteSources()), key, 'Remote snapshot changed during coordination');
  if (proof) {
    note('[全量回归通过](' + proof.url + ') · [验证报告及日志](' + proof.url + '/artifacts/' + proof.artifact + ')');
  } else {
    note('本次推送负责从空缓存建项并检查官方 CLI 诊断。');
  }
  console.log(JSON.stringify({ key, full: !proof, proof }));
  const output = ['snapshot=' + key, 'full=' + !proof];
  for (const id of ['harness', 'nsh']) output.push(id + '=' + sources.find(s => s.id === id).commit);
  fs.appendFileSync(env.GITHUB_OUTPUT, output.join('\n') + '\n');
}

if (import.meta.main && !process.env.NODE_TEST_CONTEXT) await main();
