import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadAcceptance, loadQaComponent } from '../scripts/qa-capability.mjs';
import { testCatalog } from './workspace.mjs';
import { releaseStages, spawnStage, stages } from '../scripts/stage-runner.mjs';

test('test releases read their own optional E2E routes, including on older stage configurations', async t => {
  const steps = [testCatalog().capabilities.get('qa.verify')];
  const { defaultStageConfiguration } = await loadQaComponent(steps, 'acceptance');
  const { releaseGateConfiguration, releaseGateResults } = await loadAcceptance(steps);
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

test('Windows package-manager shims preserve argv and report missing tools', { skip: process.platform !== 'win32' }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bifang-stage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'package manager bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'probe.cjs'), 'console.log(JSON.stringify(process.argv.slice(2)));');
  for (const name of ['npm', 'npx', 'pnpm']) {
    fs.writeFileSync(path.join(bin, name + '.cmd'), `@"${process.execPath}" "%~dp0probe.cjs" %*\r\n`);
  }
  fs.writeFileSync(path.join(bin, 'pnpm.bat'), '@exit /b 41\r\n');
  const args = ['two words', 'C:\\source dir\\', 'a&b', ''];
  for (const command of ['npm', 'npx', 'pnpm', 'pnpm.cmd']) {
    const result = spawnStage({ command, args }, root, 'test', { PATH: bin, PATHEXT: '.CMD;.BAT' }, { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr ?? result.error?.message);
    assert.deepEqual(JSON.parse(result.stdout), args);
  }
  assert.throws(() => spawnStage({ command: 'npm', args: ['%PATH%'] }, root, 'test', { PATH: bin }), /入口参数无效/u);
  assert.equal(spawnStage({ command: 'pnpm', args: [] }, root, 'test', { PATH: '' }).error.code, 'ENOENT');
});
