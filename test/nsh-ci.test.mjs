import assert from 'node:assert/strict';
import test from 'node:test';
import { snapshotKey, summary, verifyPush } from './nsh/ci.mjs';

const sources = ['harness', 'nsh', 'rust'].map((id, index) => ({
  id, branch: 'main', commit: String(index + 1).repeat(40),
  url: 'https://github.com/BFTools3666/bifang-' + (id === 'harness' ? id : 'skills-for-' + id),
}));
const push = ({ url, commit }) => ({
  GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main',
  GITHUB_REPOSITORY: url.slice('https://github.com/'.length), GITHUB_SHA: commit,
});

test('the calling repository must match its own main push in the cold snapshot', () => {
  for (const source of sources) {
    const env = push(source);
    assert.equal(verifyPush(sources, env).sha, source.commit);
    for (const change of [{ GITHUB_EVENT_NAME: 'workflow_dispatch' }, { GITHUB_REF: 'refs/heads/topic' },
      { GITHUB_REPOSITORY: 'another-owner/bifang-harness' }, { GITHUB_SHA: 'a'.repeat(40) }]) {
      assert.throws(() => verifyPush(sources, { ...env, ...change }));
    }
  }
});

test('the CI summary rejects an incomplete run or evidence from another push', () => {
  const env = { ...push(sources[1]), BIFANG_NSH_SNAPSHOT: snapshotKey(sources) };
  const target = 'shared';
  const report = {
    passed: true, trigger: verifyPush(sources, env), sources, snapshot: snapshotKey(sources),
    suites: Object.fromEntries(sources.map(s => [s.id, { passed: 1 }])),
    graphs: Array.from({ length: 6 }, () => ({ unusedPatches: 0, target })),
    commands: [{ label: 'warning-control', expectedWarning: true }],
    platform: 'darwin', arch: 'arm64', cli: 'nsh', discovery: 1, loads: 1, states: [{}],
  };
  const success = summary(report, env, target);
  assert(success.includes(env.GITHUB_SHA));
  for (const source of sources) assert(success.includes(source.url + '/commit/' + source.commit));
  assert.throws(() => summary(report, push(sources[0]), target));
  assert.throws(() => summary(report, env, 'other'));
  for (const change of [{ passed: false }, { snapshot: 'other' }, { graphs: [] }, { commands: [] }, { suites: {} }]) {
    assert.throws(() => summary({ ...report, ...change }, env, target));
  }
  report.graphs[1].unusedPatches = 1;
  assert.throws(() => summary(report, env, target));
});
