import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createLogoFixture } from './logo-fixture.mjs';
import { packRoot, temporaryDirectory } from './workspace.mjs';
import { commands, json, record, waitForProject } from './nsh/commands.mjs';

const { values } = parseArgs({ options: { remote: { type: 'boolean' }, full: { type: 'boolean' }, knowledge: { type: 'boolean' },
  changes: { type: 'string' } } });
const { remote, knowledge } = values;
if (values.changes && !knowledge) throw new Error('--changes requires --knowledge');
if (knowledge && (!remote || values.full)) throw new Error('--knowledge requires --remote without --full');
const full = !knowledge && (remote || values.full);
const mode = knowledge ? 'knowledge' : full ? 'full' : 'blank';
const load = (pack, file) => import(pathToFileURL(path.join(packRoot(pack), file)));

test(knowledge ? 'NSH discovery and role loading on the installed skill layer'
  : 'NSH CLI and managed module lifecycle keep the release graph free of unused patches and dependencies', async t => {
  const start = performance.now();
  const scratch = temporaryDirectory(t, 'nsh-regression-');
  const output = process.env.BIFANG_NSH_REPORT ? path.resolve(process.env.BIFANG_NSH_REPORT) : path.join(scratch, 'run');
  fs.mkdirSync(output);
  const evidence = path.join(output, 'verification');
  fs.mkdirSync(evidence);
  const timingsMs = {};
  const report = { passed: false, mode, timingsMs, platform: process.platform, arch: process.arch, commands: [], states: [], graphs: [] };
  if (process.env.BIFANG_NSH_REPORT) t.after(() => record(evidence, 'results', report));
  const snapshot = remote && await import('./nsh/snapshot.mjs');
  const request = values.changes && json(values.changes);
  if (remote && !request) report.sources = snapshot.synchronize(evidence, mode);
  if (knowledge) {
    const catalog = request && await snapshot.prepareKnowledge(report, request);
    timingsMs.setup = Math.round(performance.now() - start);
    await snapshot.verifyKnowledge(report, scratch, evidence, request?.changes, catalog);
    if (!request) snapshot.verifySources(report);
    timingsMs.total = Math.round(performance.now() - start);
    report.passed = true;
    return;
  }
  const policy = await load('nsh', '.agents/skills/desktop-add-nsh-adapter/scripts/nsh_runtime_policy.mjs');
  const rust = await load('rust', 'test/cargo-regression.mjs');
  const platform = policy.NSH_HOST_DESKTOP_PLATFORMS[process.platform];
  assert.ok(platform, 'NSH desktop tests need a supported host');
  const execute = commands(evidence, rust, report.commands);
  report.cli = execute('nsh-version', scratch, 'nsh', ['--version']).trim();
  policy.assertNshCliVersion(report.cli);
  const logo = createLogoFixture(scratch);
  timingsMs.setup = Math.round(performance.now() - start);

  // Distinct crate and runner names keep both projects on the device's shared Cargo target.
  const cases = [{ kind: 'blank', directory: output, projectId: 'regression' }];
  if (full) cases.push({ kind: 'linked', directory: scratch, projectId: 'linked' });
  const parts = cases.map(() => ({}));
  const jobs = cases.map(async ({ kind, directory, projectId }, i) => {
    const request = path.join(scratch, kind + '.json');
    fs.writeFileSync(request, JSON.stringify({ projectId, nameZh: '运行时验证', nameEn: 'Regression', owner: 'Test',
      adapterPlatforms: { nsh: [platform] }, adapterOptions: { nsh: { serverMode: 'none' } }, ...logo }));
    const workerData = { kind, directory, projectId, request, evidence, platform };
    const worker = new Worker(new URL('./nsh/project.mjs', import.meta.url), { workerData });
    await waitForProject(worker, parts[i]);
    if (kind === 'blank' && remote) {
      // Restore and load only after all module transactions in this workspace have finished.
      const sample = parts[i].sample;
      const inventory = json(path.join(sample.app, '.harness/bifang/inventory.json'));
      await snapshot.verifySnapshot({ ...sample, report }, inventory, scratch, evidence);
    }
  });

  // The suites only read the synchronized sources. Always drain jobs before temporary directories are cleaned up.
  if (remote) jobs.push(Promise.resolve().then(() => {
    const begin = performance.now();
    report.suites = snapshot.suites(evidence);
    timingsMs.suites = Math.round(performance.now() - begin);
  }));
  const results = await Promise.allSettled(jobs);
  for (const [i, part] of parts.entries()) {
    timingsMs[cases[i].kind] = part.durationMs;
    for (const key of ['commands', 'states', 'graphs']) report[key].push(...(part[key] ?? []));
  }
  const failures = results.filter(result => result.status === 'rejected').map(result => result.reason);
  if (failures.length > 1) throw new AggregateError(failures, 'NSH 回归多项检查失败');
  if (failures.length) throw failures[0];
  if (remote) snapshot.verifySources(report);
  timingsMs.total = Math.round(performance.now() - start);
  t.diagnostic('NSH timings (ms) ' + JSON.stringify(timingsMs));
  assert.equal(report.graphs.length, full ? 6 : 3);
  assert(report.graphs.every(g => g.target === report.graphs[0].target && g.unusedPatches === 0));
  assert.deepEqual(report.commands.filter(c => c.expectedWarning).map(c => c.label), ['warning-control']);
  report.passed = true;
  t.diagnostic('Verified Cargo graphs ' + report.graphs.length);
});
