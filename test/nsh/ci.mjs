import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { byCodeUnit, digest } from '../../scripts/lifecycle-io.mjs';

// Include every source, not only repositories with push workflows. Ignore enumeration order.
export function snapshotKey(sources) {
  return digest(sources.map(({ id, url, branch, commit }) => [id, url, branch, commit])
    .sort(([a], [b]) => byCodeUnit(a, b)));
}

export const callers = ['harness', 'nsh', 'rust'];

// In workflow_call the push belongs to the calling repository, not necessarily Harness.
export function verifyPush(sources, env) {
  const { GITHUB_REPOSITORY: repository, GITHUB_SHA: sha, GITHUB_REF: ref, GITHUB_EVENT_NAME: event } = env;
  assert.equal(event, 'push');
  assert.equal(ref, 'refs/heads/main');
  assert.match(sha, /^[a-f0-9]{40}$/u);
  const source = sources.find(s => s.url.toLowerCase() === ('https://github.com/' + repository).toLowerCase());
  assert.ok(source && callers.includes(source.id), 'Unknown NSH regression caller ' + repository);
  assert.equal(source.branch, 'main');
  assert.equal(source.commit, sha, 'Remote snapshot does not include the pushed commit of ' + repository);
  return { event, repository, ref, sha };
}

export function summary(report, env, target) {
  assert.equal(report.passed, true);
  assert.deepEqual(report.trigger, verifyPush(report.sources, env));
  assert.equal(report.snapshot, snapshotKey(report.sources));
  assert.equal(report.snapshot, env.BIFANG_NSH_SNAPSHOT);
  const { repository, sha } = report.trigger;
  const lines = ['## NSH 从零回归通过', '', repository + ' · `' + sha + '`', '',
    '全量验证快照 `' + report.snapshot + '`', '',
    '| 来源 | 远端提交 | 通过用例 |', '| --- | --- | ---: |'];
  for (const id of callers) {
    const source = report.sources.find(s => s.id === id);
    const { passed } = report.suites[id];
    assert(passed > 0);
    lines.push('| ' + id + ' | [' + source.commit.slice(0, 12) + '](' + source.url + '/commit/' + source.commit + ') | ' + passed + ' |');
  }
  assert.equal(report.graphs.length, 6);
  for (const graph of report.graphs) {
    assert.equal(graph.unusedPatches, 0);
    assert.equal(graph.target, target);
  }
  assert.deepEqual(report.commands.filter(c => c.expectedWarning).map(c => c.label), ['warning-control']);
  return [...lines, '', report.cli + ' · ' + report.platform + ' ' + report.arch,
    '', '检索 ' + report.discovery + ' 次，加载 ' + report.loads + ' 次，检查 ' + report.states.length + ' 个模块状态。',
    '6 份依赖图均无未使用补丁，未使用依赖的对照警告已检出。', ''].join('\n');
}

if (import.meta.main && !process.env.NODE_TEST_CONTEXT) {
  const report = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const target = fs.realpathSync(path.join(process.env.HOME, 'cargo-target'));
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(report, process.env, target));
}
