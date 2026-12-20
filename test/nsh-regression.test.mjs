import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { createLogoFixture } from './logo-fixture.mjs';
import { harnessJson, packRoot, temporaryDirectory } from './workspace.mjs';
import { exerciseBlank } from './nsh/blank.mjs';
import { commands, json, record } from './nsh/commands.mjs';

const id = 'regression_nsh';
const { values } = parseArgs({ options: { remote: { type: 'boolean' }, full: { type: 'boolean' } } });
const { remote } = values;
const full = remote || values.full;
const load = (pack, file) => import(pathToFileURL(path.join(packRoot(pack), file)));

test('NSH CLI and managed module lifecycle keep the release graph free of unused patches and dependencies', async t => {
  const scratch = temporaryDirectory(t, 'nsh-regression-');
  const output = process.env.BIFANG_NSH_REPORT ? path.resolve(process.env.BIFANG_NSH_REPORT) : path.join(scratch, 'run');
  fs.mkdirSync(output);
  const evidence = path.join(output, 'verification');
  fs.mkdirSync(evidence);
  const report = { passed: false, platform: process.platform, arch: process.arch, commands: [], states: [], graphs: [] };
  if (process.env.BIFANG_NSH_REPORT) t.after(() => record(evidence, 'results', report));
  if (remote) {
    const { synchronize } = await import('./nsh/snapshot.mjs');
    report.sources = synchronize(evidence);
    if (process.env.GITHUB_ACTIONS === 'true') {
      const { verifyPush, snapshotKey } = await import('./nsh/ci.mjs');
      report.trigger = verifyPush(report.sources, process.env);
      report.snapshot = snapshotKey(report.sources);
      assert.equal(report.snapshot, process.env.BIFANG_NSH_SNAPSHOT, 'Remote snapshot changed after CI planning');
    }
  }
  const policy = await load('nsh', '.agents/skills/desktop-add-nsh-adapter/scripts/nsh_runtime_policy.mjs');
  const rust = await load('rust', 'test/cargo-regression.mjs');
  const { checkRunnerGraph } = await load('nsh', 'test/runner-graph.mjs');
  const platform = policy.NSH_HOST_DESKTOP_PLATFORMS[process.platform];
  assert.ok(platform, 'NSH desktop tests need a supported host');
  const execute = commands(evidence, rust, report.commands);
  report.cli = execute('nsh-version', scratch, 'nsh', ['--version']).trim();
  policy.assertNshCliVersion(report.cli);
  const request = path.join(scratch, 'request.json');
  fs.writeFileSync(request, JSON.stringify({ projectId: 'regression', nameZh: '运行时验证', nameEn: 'Regression',
    owner: 'Test', adapterPlatforms: { nsh: [platform] }, adapterOptions: { nsh: { serverMode: 'none' } },
    ...createLogoFixture(scratch) }));

  function create(directory, prefix) {
    const root = path.join(directory, 'project');
    const app = path.join(root, id);
    const ui = path.join(app, id);
    const args = ['create', '--workspace-members', '--select', 'nsh.desktop', '--root', root, '--request', request];
    const preview = harnessJson(...args);
    assert.equal(preview.status, 'preview');
    assert.equal(preview.projects.length, 1);
    assert.equal(preview.projects[0].root, app);
    assert.deepEqual(preview.projects[0].identity.targetPlatforms, [platform]);
    assert(!fs.existsSync(root));
    assert.equal(harnessJson(...args, '--apply').status, 'created');
    for (const entry of ['nsh.lock', '.nsh']) assert(!fs.existsSync(path.join(ui, entry)));
    const verify = () => {
      const result = harnessJson('verify', '--root', root, '--project', id);
      assert.deepEqual(result.framework.issues, []);
      assert.equal(result.evidence[0].status, 'structure-verified');
    };
    verify();
    const target = rust.deviceTarget(root);
    assert.equal(policy.readNshCargoApp(app).name, id);
    // The raw CLI and the OTA test's nested CLI also need the verified device path on config-only hosts.
    const run = (label, cwd, command, args, options = {}) => execute(prefix + label, cwd, command, args,
      { ...options, env: policy.nshCargoEnvironment(target, options.env) });
    const managed = (label, operation, ...args) =>
      run(label, app, 'npm', ['run', 'nsh:' + operation, '--', ...args]);
    const check = label => managed(label, 'check', '-v');
    const graphs = () => {
      for (const dir of ['.', '.nsh/rust-describe', '.nsh/rust']) {
        const cwd = dir === '.' ? root : path.join(ui, dir);
        const graph = rust.lockedGraph(cwd, (label, args) =>
          run(path.basename(cwd) + '-' + label, cwd, 'cargo', args), target);
        const runtime = checkRunnerGraph(graph, dir === '.');
        report.graphs.push({ project: prefix ? 'linked' : 'blank', dir, runtime, target, unusedPatches: 0 });
      }
    };
    return { id, app, root, ui, platform, verify, check, managed, run, graphs, report };
  }

  const sample = create(output, '');
  const query = 'NSH CLI 补丁包未选用';
  const layer = path.join(sample.app, '.harness/bifang');
  const policies = harnessJson('load', '--root', sample.root, '--project', id, '--role', 'developer', '--task', query);
  assert(policies.taskGuides.some(g => g.file.startsWith(layer + path.sep) && g.content.includes('[[patch.unused]]')));
  exerciseBlank(sample);
  t.diagnostic('NSHM lifecycle and official CLI passed');
  if (full) {
    const { exerciseConsumers } = await load('nsh', 'test/module-workspace.mjs');
    exerciseConsumers(create(scratch, 'linked-'));
    t.diagnostic('Native desktop, shared dependencies and signed OTA passed');
  }
  if (remote) {
    const { verifySnapshot } = await import('./nsh/snapshot.mjs');
    verifySnapshot(sample, json(path.join(layer, 'inventory.json')), scratch, evidence);
  }
  report.passed = true;
  t.diagnostic('Verified Cargo graphs ' + report.graphs.length);
});
