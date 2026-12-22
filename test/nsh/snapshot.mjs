import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parentPort } from 'node:worker_threads';
import { withKnowledgeBatch } from '../../scripts/harness.mjs';
import { readHarnessRepository, readPackRegistry } from '../../scripts/catalog.mjs';
import { ordinaryPath, writeTree } from '../../scripts/lifecycle-io.mjs';
import { buildLayer, checkInstalledSkills, diffFiles, layerPath, layerSourceCache, readLayer } from '../../scripts/managed-layer.mjs';
import { planSelection } from '../../scripts/selection.mjs';
import { validateTaskGuides } from '../../scripts/task-guides.mjs';
import { gitOptions, knowledgeViews, packCache, prepareKnowledgePacks, verifyKnowledgePacks } from '../../scripts/pack-sources.mjs';
import { harnessJson, packRoot, runHarness, testCatalog } from '../workspace.mjs';
import { record } from './commands.mjs';

const harnessRoot = path.resolve(import.meta.dirname, '../..');

export function network(operation) {
  for (let retry = 0; ; retry++) {
    try { return operation(); }
    catch (error) {
      if (retry >= 2 || !/SSL_connect|SSL_ERROR_SYSCALL|timed out|connection reset|early EOF|HTTP 5\d\d/iu.test(error.message)) throw error;
      console.warn('Retrying remote read', error.message);
    }
  }
}

function remoteSources() {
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
      assert.equal(pack.status, 'current', pack.id);
      assert.equal(pack.installed, pack.latest, pack.id);
    }
    return packs;
  });
  return [{ id: 'harness', url, branch, commit },
    ...packs.map(({ id, url, branch, latest }) => ({ id, url, branch, commit: latest }))];
}

export function synchronize(evidence, mode) {
  const cache = process.env.BIFANG_PACKS_CACHE;
  assert(cache && !process.env.BIFANG_TEST_PACKS_DIR && !fs.existsSync(cache), 'Expected an empty pack cache');
  if (mode === 'full') {
    const cold = harnessJson('discover', '--query', 'NSH CLI 补丁包未选用', '--pack', 'nsh');
    assert(cold.matches.some(item => item.id === 'nsh.adapter' && item.synced === false));
    assert(!fs.existsSync(cache));
  }
  network(() => harnessJson('packs', 'sync'));
  if (mode === 'full') {
    const validation = harnessJson('validate', '--check-map');
    assert.equal(validation.valid, true);
    record(evidence, 'validation', validation);
  }
  const sources = remoteSources();
  console.log('Checked remote sources', sources.length);
  return sources;
}

export function suites(evidence) {
  const snapshot = path.dirname(packRoot('nsh'));
  const harness = ['knowledge-search', 'pack-sources', 'nsh-impact', 'nsh-precommit', 'nsh-adapter', 'nsh-local-modules', 'local-cargo-dependency', 'app-update'];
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

// The hook pins all source heads before and after the check. Do not resolve them a second time here.
export async function prepareKnowledge(report, { sources, origins, local, prepared }) {
  assert.equal(path.basename(harnessRoot), 'harness');
  assert.equal(packCache(), path.resolve(harnessRoot, '../packs'));
  const harness = sources.find(s => s.id === 'harness');
  const pins = sources.filter(s => s !== harness);
  const [{ results, error }] = await once(prepared, 'message');
  if (error) throw error;
  const { catalog, ...packs } = await prepareKnowledgePacks(packCache(), readPackRegistry(), pins, local, results);
  report.sources = [harness, ...catalog.packSources];
  report.cache = { origins, packs };
  return catalog;
}

// Only the hook's private installation is replaceable. Always render the new layer from the pinned sources.
function installKnowledgeLayer(app, { files, lock }) {
  const root = ordinaryPath(app, layerPath);
  let changes;
  if (fs.existsSync(root)) {
    try {
      const previous = readLayer(app);
      if (previous.sha256 === lock.sha256) return;
      changes = diffFiles(previous.files, lock.files);
    } catch { /* Rebuild an incomplete or damaged private layer. */ }
    if (!changes || changes.some(item => item.action !== 'update')) fs.rmSync(root, { recursive: true });
    else {
      const updated = new Map();
      for (const name of ['inventory.json', ...changes.map(item => item.path)]) {
        fs.unlinkSync(ordinaryPath(root, name));
        updated.set(name, files.get(name));
      }
      files = updated;
    }
  }
  writeTree(root, files);
}

// Install only the selected Skills. No application creation hooks or native tools run here.
export async function verifyKnowledge(report, scratch, evidence, changes, catalog = testCatalog()) {
  const { guideCases } = await import('./impact.mjs');
  const cases = guideCases(catalog, changes);
  report.scope = cases.scope;
  report.fallback = cases.fallback;
  report.files = changes?.map(c => c.id + '/' + c.file);
  const skillName = entry => path.basename(path.dirname(entry.skill));
  const names = new Set(cases.matrix.flatMap(([, , expected]) => expected.map(file => file.split('/')[1])));
  for (const keyword of cases.keywords) names.add(skillName(catalog.capabilities.get(keyword.capability)));
  for (const probe of cases.probes) names.add(probe.file.split('/')[1]);
  report.roles = [...new Set([...cases.matrix.map(row => row[0]), ...cases.probes.map(p => p.role)])];
  for (const role of report.roles) names.add(skillName(catalog.roles.get(role)));
  const affected = cases.scope === 'affected';
  if (affected) report.skills = [...names];
  const capabilities = [...catalog.capabilities.values()].filter(c => !affected || names.has(skillName(c)));
  const cache = layerSourceCache();
  validateTaskGuides({ ...catalog, capabilities }, cache);
  const plan = planSelection(catalog, ['nsh.desktop']);
  const app = report.cache && process.platform !== 'win32' ? ordinaryPath(path.dirname(packCache()), 'installed') : path.join(scratch, 'knowledge');
  const bundle = buildLayer(plan, catalog, harnessRoot, cache);
  installKnowledgeLayer(app, bundle);
  const verify = async (lookup, inventory) => {
    assert.equal(inventory.sha256, bundle.lock.sha256);
    checkInstalledSkills(app, inventory, plan, catalog.roles, affected ? names : undefined);
    await verifySnapshot({ root: app, app, report, lookup }, inventory, scratch, evidence, cases);
    if (report.cache) parentPort.postMessage('guides-checked');
  };
  if (report.cache) {
    await withKnowledgeBatch(app, verify);
    await verifyKnowledgePacks(packCache(), catalog.packSources);
  } else await verify(undefined, readLayer(app));
}

export async function verifySnapshot({ id, root, app, report, lookup }, inventory, scratch, evidence, selected) {
  const { guideCases } = await import('./impact.mjs');
  const { verifyGuides } = await import('./guides.mjs');
  const cases = selected ?? guideCases();
  const begin = performance.now();
  const target = id ? ['--root', root, '--project', id] : ['--root', root];
  const pinned = inventory.packSources;
  for (const name of ['nsh', 'rust']) assert(pinned.some(pack => pack.id === name), name);
  for (const pack of pinned) assert.equal(pack.commit, report.sources.find(s => s.id === pack.id).commit);
  const empty = path.join(scratch, 'restored');
  const probe = cases.probes[0];
  const sample = cases.scope === 'all' ? ['developer', 'TSX NSHM'] : cases.matrix[0] ?? (probe && [probe.role, probe.query]);
  if (sample) {
    const args = ['load', ...target, '--role', sample[0], '--task', sample[1], '--cache-dir', empty];
    if (lookup) await assert.rejects(lookup(...args), /packs restore/u);
    else {
      const missing = runHarness(args);
      assert.notEqual(missing.status, 0);
      assert.match(missing.stderr, /packs restore/u);
    }
  }
  let restored = empty;
  let scoped;
  if (report.cache) {
    ({ restored, scoped } = knowledgeViews(packCache(), readPackRegistry(), pinned));
  } else {
    const restore = network(() => harnessJson('packs', 'restore', ...target, '--cache-dir', restored));
    const sync = network(() => harnessJson('packs', 'sync', '--pack', 'nsh', '--cache-dir', path.join(scratch, 'scoped')));
    for (const result of [restore, sync]) {
      for (const pack of pinned) assert.equal(result.sources.find(s => s.id === pack.id).commit, pack.commit);
    }
    scoped = sync.cache;
  }
  const guides = await verifyGuides({ app, target, lookup }, path.join(scratch, 'cold'), restored, scoped, cases);
  record(evidence, 'guides', guides);
  report.discovery = guides.discovery.length;
  report.loads = guides.loads.length;
  report.timingsMs.guides = Math.round(performance.now() - begin);
}

export function verifySources(report) {
  assert.deepEqual(remoteSources(), report.sources);
  console.log('Verified discovery and role loading', report.discovery, report.loads);
  if (report.suites) console.log('Passed tests', Object.values(report.suites).reduce((sum, suite) => sum + suite.passed, 0));
}
