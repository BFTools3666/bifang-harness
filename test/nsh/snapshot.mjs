import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readHarnessRepository, readPackRegistry } from '../../scripts/catalog.mjs';
import { gitOptions } from '../../scripts/pack-sources.mjs';
import { harnessJson, packRoot, runHarness } from '../workspace.mjs';
import { record } from './commands.mjs';
import { verifyGuides } from './guides.mjs';

export function network(operation) {
  for (let retry = 0; ; retry++) {
    try { return operation(); }
    catch (error) {
      if (retry >= 2 || !/SSL_connect|SSL_ERROR_SYSCALL|timed out|connection reset|early EOF|HTTP 5\d\d/iu.test(error.message)) throw error;
      console.warn('Retrying remote read', error.message);
    }
  }
}

// The coordinator reads refs only. The full run additionally verifies every installed checkout.
export function remoteSources({ requireInstalled = false } = {}) {
  const { url, branch } = readHarnessRepository();
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], gitOptions).trim();
  const ref = 'refs/heads/' + branch;
  const head = network(() => execFileSync('git', ['ls-remote', '--exit-code', url + '.git', ref], gitOptions));
  assert.equal(head.trim(), commit + '\t' + ref, 'Harness advanced during verification');
  const packs = network(() => {
    const { packs } = harnessJson('packs', 'status');
    assert.deepEqual(packs.map(p => p.id).sort(), readPackRegistry().map(p => p.id).sort());
    for (const pack of packs) {
      assert.match(pack.latest ?? '', /^[0-9a-f]{40}$/u, pack.id + ' ' + (pack.error ?? pack.status));
      if (requireInstalled) {
        assert.equal(pack.status, 'current', pack.id);
        assert.equal(pack.installed, pack.latest, pack.id);
      }
    }
    return packs;
  });
  return [{ id: 'harness', url, branch, commit },
    ...packs.map(({ id, url, branch, latest }) => ({ id, url, branch, commit: latest }))];
}

export function synchronize(evidence) {
  const cache = process.env.BIFANG_PACKS_CACHE;
  assert(cache && !process.env.BIFANG_TEST_PACKS_DIR && !fs.existsSync(cache), 'Expected an empty pack cache');
  const cold = harnessJson('discover', '--query', 'NSH CLI 补丁包未选用', '--pack', 'nsh');
  assert(cold.matches.some(item => item.id === 'nsh.adapter' && item.synced === false));
  assert(!fs.existsSync(cache));
  network(() => harnessJson('packs', 'sync'));
  const validation = harnessJson('validate', '--check-map');
  assert.equal(validation.valid, true);
  record(evidence, 'validation', validation);
  const sources = remoteSources({ requireInstalled: true });
  console.log('Checked remote sources', sources.length);
  return sources;
}

function suites(evidence) {
  const snapshot = path.dirname(packRoot('nsh'));
  const harness = ['nsh-ci', 'nsh-coordination', 'nsh-result', 'knowledge-search', 'nsh-adapter', 'nsh-local-modules', 'local-cargo-dependency', 'app-update'];
  const suites = [
    ['harness', process.cwd(), harness.map(name => 'test/' + name + '.test.mjs')],
    ['nsh', packRoot('nsh'), ['test/*.test.mjs', '.agents/skills/desktop-add-nsh-adapter/scripts/*.test.mjs']],
    ['rust', packRoot('rust'), ['test/*.test.mjs']],
  ];
  const results = {};
  for (const [name, cwd, files] of suites) {
    const env = { ...process.env, BIFANG_TEST_PACKS_DIR: snapshot };
    delete env.BIFANG_NSH_REPORT;
    delete env.NODE_TEST_CONTEXT;
    const tests = files.flatMap(glob => {
      const matches = fs.globSync(glob, { cwd });
      assert(matches.length, name + ' ' + glob);
      return matches;
    });
    const args = ['--test', '--test-reporter=tap', ...tests];
    const result = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (result.error) throw result.error;
    const log = result.stdout + result.stderr;
    fs.writeFileSync(path.join(evidence, 'logs', 'suite-' + name + '.log'), log);
    assert.equal(result.status, 0, name + '\n' + log.slice(-3000));
    const passed = Number(/^# pass (\d+)$/mu.exec(log)?.[1]);
    assert(passed > 0, name + ' did not run any passing tests');
    results[name] = { tests, passed };
  }
  return results;
}

export function verifySnapshot(sample, inventory, scratch, evidence) {
  const { id, root, report } = sample;
  const pinned = inventory.packSources;
  for (const name of ['nsh', 'rust']) assert(pinned.some(pack => pack.id === name), name);
  for (const pack of pinned) assert.equal(pack.commit, report.sources.find(s => s.id === pack.id).commit);
  const restored = path.join(scratch, 'restored');
  const missing = runHarness(['load', '--root', root, '--project', id, '--role', 'developer',
    '--task', 'TSX NSHM', '--cache-dir', restored]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /packs restore/u);
  const restore = network(() => harnessJson('packs', 'restore', '--root', root, '--project', id, '--cache-dir', restored));
  const scoped = network(() => harnessJson('packs', 'sync', '--pack', 'nsh', '--cache-dir', path.join(scratch, 'scoped')));
  for (const sync of [restore, scoped]) {
    for (const pack of pinned) assert.equal(sync.sources.find(s => s.id === pack.id).commit, pack.commit);
  }
  const guides = verifyGuides(sample, path.join(scratch, 'cold'), restored, scoped.cache);
  record(evidence, 'guides', guides);
  report.discovery = guides.discovery.length;
  report.loads = guides.loads.length;
  report.suites = suites(evidence);
  assert.deepEqual(remoteSources({ requireInstalled: true }), report.sources);
  console.log('Verified guides, roles and remote suites', report.discovery, report.loads,
    Object.values(report.suites).reduce((sum, suite) => sum + suite.passed, 0));
}
