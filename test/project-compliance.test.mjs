import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { auditTargetCompliance } from '../scripts/project-compliance.mjs';

function fixture(t) {
  const workspace = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-compliance-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const root = path.join(workspace, 'website');
  fs.mkdirSync(root);
  const target = { kind: 'project', root, members: [{ id: 'website', root }] };
  return { workspace, root, audit: () => auditTargetCompliance(target) };
}

function write(root, relative, contents) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof contents === 'string' ? contents : JSON.stringify(contents, null, 2) + '\n');
}

test('Python usage is advisory but a missing Python script reference blocks compliance', t => {
  const { root, audit } = fixture(t);
  write(root, 'scripts/report.py', 'print("report")\n');
  write(root, 'requirements.txt', '# requirements\n');
  write(root, 'package.json', { scripts: { report: 'py' + 'thon3 scripts/report.py' } });
  const result = audit();
  assert.equal(result.passed, true);
  assert.equal(result.totalIssues, 0);
  assert.deepEqual(result.brokenReferences, []);
  assert.deepEqual(result.pythonWarnings.map(item => item.relative).sort(),
    ['package.json', 'requirements.txt', 'scripts/report.py']);
  assert.ok(result.pythonWarnings.every(item => item.recommendation));

  write(root, 'package.json', { scripts: { report: 'py' + 'thon3 scripts/missing.py' } });
  const broken = audit();
  assert.equal(broken.passed, false);
  assert.equal(broken.totalIssues, 1);
  assert.deepEqual(broken.brokenReferences.map(({ category, reference }) => [category, reference]),
    [['broken-reference', 'scripts/missing.py']]);
});

test('Node test globs resolve from the stage cwd and require a regular file match', t => {
  const { workspace, root, audit } = fixture(t);
  const stage = (cwd, command, args) => ({ cwd, command, args });
  const configure = (...unit) => write(root, '.harness/stages.json', { test: { unit } });
  const glob = '../../tests/website/*.test.mjs';
  fs.mkdirSync(path.join(root, 'source', 'nested'), { recursive: true });
  write(workspace, 'tests/website/report.test.mjs', 'export {};\n');
  fs.mkdirSync(path.join(workspace, 'tests/website/directory.test.mjs'));
  configure(stage('source', 'node', ['--test', '--test-reporter=tap', glob]));
  assert.equal(audit().passed, true);

  const missing = '../../tests/website/{missing,unknown}.test.mjs';
  const directory = '../../tests/website/directory*.test.mjs';
  const missingFile = '../../tests/website/missing.test.mjs';
  configure(
    stage('source', 'node', ['--test', '--test-name-pattern', '../suite/*.test.mjs', glob, missing, directory, missingFile]),
    stage('source/nested', 'node', ['--test', glob]),
    stage('source', 'sh', [glob]),
  );
  const broken = audit();
  assert.equal(broken.passed, false);
  assert.deepEqual(broken.brokenReferences.map(item => item.reference), [missing, directory, missingFile, glob, glob]);
});

test('Node test selectors exclude option operands and allow directory arguments', t => {
  const { root, audit } = fixture(t);
  const stage = (...args) => ({ cwd: '.', command: 'node', args });
  const configure = (...unit) => write(root, '.harness/stages.json', { test: { unit } });
  const preload = './scripts/setup[dev].mjs';
  const missing = 'test/missing.test.mjs';
  write(root, preload, 'export {};\n');
  write(root, 'test/report.test.mjs', 'export {};\n');
  write(root, 'wrapper.mjs', 'export {};\n');
  configure(
    stage('--import', preload, '--test', '--test-reporter', 'tap', '--test-reporter-destination', 'results[ci].tap', 'test/*.test.mjs'),
    stage('--test', 'test'),
    stage('--test', '--', 'test/report.test.mjs'),
    stage('wrapper.mjs', '--test', 'id[ab]'),
    stage('--', 'wrapper.mjs', '--test', 'id[ab]'),
  );
  assert.equal(audit().passed, true);

  fs.rmSync(path.join(root, preload));
  configure(
    stage('--test', '--import', preload, missing),
    stage('--test', '--import=' + preload, 'test'),
  );
  assert.deepEqual(audit().brokenReferences.map(item => item.reference), [preload, missing, preload]);
});
