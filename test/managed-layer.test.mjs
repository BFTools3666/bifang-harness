import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { digest, fileRecords, jsonBytes, writeTree } from '../scripts/lifecycle-io.mjs';
import { buildLayer, installLayer, layerPath, readLayer } from '../scripts/managed-layer.mjs';

const script = 'skills/example/scripts/check.mjs';
const document = 'notes [draft].md';

function fixture(t) {
  const repository = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-mode-'));
  t.after(() => fs.rmSync(repository, { recursive: true, force: true }));
  const project = path.join(repository, 'example');
  const layer = path.join(project, layerPath);
  const managed = 'example/' + layerPath;
  const files = new Map([
    [script, { bytes: Buffer.from('#!/usr/bin/env node\n'), executable: true }],
    [document, { bytes: Buffer.from('# Draft\n'), executable: false }],
  ]);
  const inventory = { schemaVersion: 1, selection: { schemaVersion: 1, selected: [] }, active: [], files: fileRecords(files) };
  const lock = { ...inventory, sha256: digest(inventory) };
  files.set('inventory.json', { bytes: jsonBytes(lock) });
  const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.filemode=false', ...args], {
    cwd: repository, encoding: 'utf8', windowsHide: true,
  });
  const init = () => git('init', '--quiet', '--template=');
  const setIndexMode = (relative, mode) => git('--literal-pathspecs', 'update-index', '--chmod=' + mode, '--', managed + '/' + relative);
  function stage() {
    git('add', '--', managed);
    setIndexMode(script, '+x');
    setIndexMode(document, '-x');
  }
  return { repository, project, layer, managed, bundle: { files, lock }, init, stage, git, setIndexMode,
    scriptPath: path.join(layer, script) };
}

function simulateWindows(t, scriptPath) {
  t.mock.property(process, 'platform', 'win32');
  const statSync = fs.statSync;
  t.mock.method(fs, 'statSync', (file, ...args) => {
    const result = statSync(file, ...args);
    if (file === scriptPath && result?.isFile()) result.mode = 0o100666;
    return result;
  });
}

test('Windows checks regular managed file modes from the enclosing Git index', async t => {
  const { project, layer, managed, bundle, init, stage, git, setIndexMode, scriptPath, repository } = fixture(t);
  writeTree(layer, bundle.files);
  simulateWindows(t, scriptPath);
  init();
  stage();
  const index = git('ls-files', '--stage');
  assert.match(index, /^100755 [a-f0-9]+ 0\texample\/.+\/check\.mjs$/mu);
  assert.match(index, /^100644 [a-f0-9]+ 0\texample\/.+\/notes \[draft\]\.md$/mu);
  assert.equal(fs.statSync(scriptPath).mode, 0o100666);
  assert.deepEqual(readLayer(project), bundle.lock);
  assert.equal(git('ls-files', '--stage'), index);

  setIndexMode(script, '-x');
  assert.throws(() => readLayer(project), /受管层存在本地修改.*check\.mjs/u);
  setIndexMode(script, '+x');
  setIndexMode(document, '+x');
  assert.throws(() => readLayer(project), /受管层存在本地修改.*notes \[draft\]\.md/u);
  setIndexMode(document, '-x');

  const trackedScript = managed + '/' + script;
  const object = git('ls-files', '--stage', '--', trackedScript).split(' ')[1];
  git('update-index', '--cacheinfo', '120000,' + object + ',' + trackedScript);
  assert.throws(() => readLayer(project), /Git 索引条目.*普通文件/u);
  git('update-index', '--cacheinfo', '100755,' + object + ',' + trackedScript);

  fs.appendFileSync(scriptPath, '// local change\n');
  assert.throws(() => readLayer(project), /受管层存在本地修改.*check\.mjs/u);
  fs.rmSync(scriptPath);
  assert.throws(() => readLayer(project), /受管层存在本地修改.*check\.mjs/u);

  await t.test('rejects a symbolic link to a file with the expected contents', t => {
    const source = path.join(project, 'payload.mjs');
    fs.writeFileSync(source, bundle.files.get(script).bytes);
    try { fs.symlinkSync(source, scriptPath, 'file'); }
    catch (error) {
      if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) return t.skip('file symlink unavailable: ' + error.code);
      throw error;
    }
    t.after(() => fs.rmSync(scriptPath));
    assert.throws(() => readLayer(project), /只能接管普通文件|拒绝符号链接/u);
  });

  fs.writeFileSync(scriptPath, bundle.files.get(script).bytes);
  fs.writeFileSync(path.join(repository, '.git/index'), 'invalid index');
  assert.throws(() => readLayer(project), /读取受管层 Git 索引失败/u);
});

test('Windows verifies an installed script before Git tracks its mode', async t => {
  const { project, bundle, init, scriptPath } = fixture(t);
  simulateWindows(t, scriptPath);
  assert.deepEqual(await installLayer(project, bundle, null, layer => layer), bundle.lock);
  assert.deepEqual(readLayer(project), bundle.lock);
  init();
  assert.deepEqual(readLayer(project), bundle.lock);
  fs.appendFileSync(scriptPath, '// local change\n');
  assert.throws(() => readLayer(project), /受管层存在本地修改.*check\.mjs/u);
});

test('Windows source bundles use indexed modes and refresh preserves verified installed modes', async t => {
  const { repository, project, layer, bundle, init, stage, git, scriptPath } = fixture(t);
  writeTree(layer, bundle.files);
  const harness = path.join(repository, 'source');
  const fresh = 'skills/example/scripts/fresh.mjs';
  writeTree(harness, new Map([
    ['WORKFLOWS.md', { bytes: Buffer.from('# Workflows\n') }],
    ['scripts/stage-runner.mjs', { bytes: Buffer.from('') }],
    ['scripts/lifecycle-io.mjs', { bytes: Buffer.from('') }],
    ['skills/example/SKILL.md', { bytes: Buffer.from('# Example\n') }],
    [script, { bytes: Buffer.from('// revised script\n') }],
    [fresh, { bytes: Buffer.from('// new script\n') }],
  ]));
  simulateWindows(t, scriptPath);
  init();
  stage();
  git('-C', harness, 'init', '--quiet', '--template=');
  git('-C', harness, 'add', '--', '.');
  git('-C', harness, 'update-index', '--chmod=+x', '--', fresh);
  const installed = readLayer(project);
  const example = { id: 'example', title: 'Example', skill: path.join(harness, 'skills/example/SKILL.md') };
  const plan = { selected: ['example'], steps: [example] };
  const catalog = { roles: new Map() };
  const mode = (candidate, file) => candidate.lock.files.find(record => record.path === file)?.executable;
  const source = buildLayer(plan, catalog, harness);
  assert.equal(mode(source, script), false);
  assert.equal(mode(source, fresh), true);
  await assert.rejects(installLayer(project, source, installed.sha256, layer => layer), /已恢复原受管层.*check\.mjs/u);
  assert.deepEqual(readLayer(project), installed);
  assert.equal(mode(buildLayer(plan, catalog, harness, undefined, null), fresh), false);
  const updated = buildLayer(plan, catalog, harness, undefined, installed);
  assert.equal(mode(updated, script), true);
  assert.equal(mode(updated, fresh), false);
  assert.deepEqual(await installLayer(project, updated, installed.sha256, layer => layer), updated.lock);
  assert.equal(fs.readFileSync(scriptPath, 'utf8'), '// revised script\n');
});

test('POSIX detects chmod -x while Git still records an executable', { skip: process.platform === 'win32' }, async t => {
  const { project, bundle, init, stage, scriptPath } = fixture(t);
  init();
  assert.deepEqual(await installLayer(project, bundle, null, layer => layer), bundle.lock);
  stage();
  fs.chmodSync(scriptPath, 0o644);
  assert.throws(() => readLayer(project), /受管层存在本地修改.*check\.mjs/u);
});
