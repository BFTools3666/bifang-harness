import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { temporaryDirectory, testCatalog, harnessJson } from './workspace.mjs';
import { patchPlan, stagePatches } from '../scripts/framework-patches.mjs';
import { buildPackage } from '../scripts/package-build.mjs';
import { collectionDirectory } from '../scripts/build-artifacts.mjs';
import { sha256 } from '../scripts/lifecycle-io.mjs';

async function fixture(t) {
  const root = temporaryDirectory(t, 'bifang-patch-');
  const catalog = testCatalog();
  const { patchFramework: framework } = await import(pathToFileURL(catalog.capabilities.get('nsh.package').hooks.ship));
  fs.writeFileSync(path.join(root, 'nsh.json'), '{}');
  fs.writeFileSync(path.join(root, 'Cargo.toml'), '[package]\nname="patch_fixture"\nversion="1.0.0"\n[lib]\npath="lib.rs"\n');
  fs.writeFileSync(path.join(root, 'lib.rs'), '');
  const file = path.join(root, 'framework-patches.json');
  const row = id => {
    const data = 'patch ' + id;
    fs.writeFileSync(path.join(root, id + '.patch'), data);
    return { id, file: id + '.patch', component: 'demo', sha256: sha256(data), dependsOn: [],
      targets: ['web'], sourceRevision: framework.revision, supportedVersions: [framework.version],
      reason: 'layout', verification: 'resize', retirementCondition: 'passes without patch' };
  };
  const first = row('base'), next = { ...row('follow'), dependsOn: ['base'] };
  function write(...patches) {
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, patches }));
    return patchPlan(file, framework, 'web').evidence;
  }
  return { root, catalog, first, next, row, write, file };
}

test('same-level patches keep manifest order even when the consumer lists them in reverse', async t => {
  const { first, next, row, write } = await fixture(t);
  const peer = row('peer');
  const plan = write({ ...next, dependsOn: [peer.id, first.id] }, first, peer);
  assert.deepEqual(plan.patches.map(p => p.id), ['base', 'peer', 'follow']);
});

test('a registered manifest cannot be ignored by an older packaging hook', async t => {
  const { root, first, write } = await fixture(t);
  write(first);
  assert.throws(() => stagePatches(root, root, undefined, 'web', {}), /未提供补丁协议/);
});

test('builds without applicable patches do not inherit a previous plan or receipt', async t => {
  const { root, catalog, first, write } = await fixture(t);
  write({ ...first, targets: ['android'] });
  const keys = ['BIFANG_PATCH_MANIFEST', 'BIFANG_PATCH_PLAN', 'BIFANG_PATCH_RECEIPT'];
  for (const key of keys) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    process.env[key] = 'stale';
  }
  const capability = 'nsh.package';
  const check = 'for (const key of ' + JSON.stringify(keys) + ') if (key in process.env) throw Error(key);';
  const result = await buildPackage({
    root, catalog, identity: { version: '1.0.0', stage: 'release' }, verify: () => ({}),
    route: { cwd: root, command: process.execPath, capability, target: 'web', buildOutputEnv: 'BIFANG_BUILD_OUTPUT',
      prepare: { command: process.execPath, args: ['-e', check] },
      args: ['-e', check + 'require("node:fs").writeFileSync(process.env.BIFANG_BUILD_OUTPUT + "/index.html","sample")'],
      collectionDirectory: collectionDirectory(root, capability, 'web', 'release', '1.0.0') },
  });
  assert.equal(JSON.parse(fs.readFileSync(result.manifest, 'utf8')).frameworkPatches, undefined);
});

test('patch metadata orders prerequisites and rejects stale, unsafe and incomplete series', async t => {
  const { first, next, file, write } = await fixture(t);
  const plan = write(next, first);
  assert.deepEqual(plan.patches.map(p => p.id), ['base', 'follow']);
  const check = target => harnessJson('patch', 'check', '--capability', 'nsh.package', '--target', target, '--request', file);
  assert.deepEqual(check('web'), { ...plan, status: 'metadata-only' });
  assert.equal(check('android').status, 'not-applicable');
  for (const change of [{ id: first.id }, { sourceRevision: 'outdated' }, { supportedVersions: ['0'] },
    { file: '../other.patch' }, { targets: ['android'] }, { sha256: 'wrong' }, { dependsOn: ['missing'] },
    { dependsOn: ['follow'] }, { retirementCondition: '' }, { file: first.file, sha256: first.sha256 }]) {
    assert.throws(() => write(first, { ...next, ...change }), /补丁/);
  }
});

test('archive only the matching ordered receipt for a build with applicable patches', async t => {
  const { root, catalog, first, next, write } = await fixture(t);
  const plan = write(next, first);
  const capability = 'nsh.package';
  const build = receipt => buildPackage({
    root, catalog, identity: { version: '1.0.0', stage: 'release' }, verify: () => ({}),
    route: { cwd: root, command: process.execPath, args: ['-e',
      'const fs = require("node:fs"),path = require("node:path"),assert = require("node:assert/strict");' +
      'const staged=process.env.BIFANG_PATCH_PLAN;' +
      'const selected=JSON.parse(fs.readFileSync(staged,"utf8"));' +
      'for(const [i,patch] of selected.patches.entries()){' +
        'const bytes=fs.readFileSync(path.join(path.dirname(staged), i+".patch"));' +
        'assert.equal(require("node:crypto").createHash("sha256").update(bytes).digest("hex"),patch.sha256);}' +
      'fs.writeFileSync(process.env.BIFANG_BUILD_OUTPUT + "/index.html","sample");' +
      (receipt ? 'fs.writeFileSync(process.env.BIFANG_PATCH_RECEIPT, ' + JSON.stringify(JSON.stringify(receipt)) + ')' : '')],
      capability, target: 'web', buildOutputEnv: 'BIFANG_BUILD_OUTPUT',
      collectionDirectory: collectionDirectory(root, capability, 'web', 'release', '1.0.0') },
  });
  await assert.rejects(build(), /补丁回执/);
  await assert.rejects(build({ ...plan, patches: plan.patches.slice().reverse() }), /不匹配/);
  const result = await build(plan);
  const manifest = JSON.parse(fs.readFileSync(result.manifest, 'utf8'));
  assert.deepEqual(manifest.frameworkPatches, { ...plan, status: 'reported' });
});
