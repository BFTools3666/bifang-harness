import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { releaseGateConfiguration, releaseGateResults } from '../scripts/project-gates.mjs';
import { defaultStageConfiguration, releaseStages, stages } from '../scripts/stage-runner.mjs';

test('test releases read their own optional E2E routes, including on older stage configurations', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bifang-test-gates-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.harness'));
  const configFile = path.join(root, '.harness/stages.json');
  const config = defaultStageConfiguration([]);
  assert.deepEqual(stages, ['dev', 'test', 'beta', 'release']);
  assert.deepEqual(releaseStages, ['test', 'beta', 'release']);
  assert.deepEqual(config.test, { unit: [], e2e: [] });
  delete config.test.e2e;
  const verify = {
    command: 'node', cwd: '.', args: ['-e', "require('node:assert/strict').equal(process.env.BIFANG_STAGE, 'test');" +
      "require('node:assert/strict').deepEqual(JSON.parse(process.env.BIFANG_ARTIFACTS), ['tested-file']);"],
  };
  config.release.e2e.push(verify);
  fs.writeFileSync(configFile, JSON.stringify(config));
  const release = { channel: 'test', gates: { semanticReview: { enabled: false }, e2e: { enabled: false } } };
  assert.deepEqual(releaseGateConfiguration(root, [], release).test, []);
  release.gates.e2e.enabled = true;
  assert.throws(() => releaseGateConfiguration(root, [], release), /test\.e2e/u);
  config.test.e2e = [verify];
  fs.writeFileSync(configFile, JSON.stringify(config));
  const actual = releaseGateConfiguration(root, [], release);
  assert.deepEqual(releaseGateResults(root, actual, release, {}, ['tested-file']).e2e, { status: 'passed', commands: 1 });
});
