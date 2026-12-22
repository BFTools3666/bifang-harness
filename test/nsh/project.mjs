import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
import { harnessJson, packRoot } from '../workspace.mjs';
import { commands } from './commands.mjs';

const load = (pack, file) => import(pathToFileURL(path.join(packRoot(pack), file)));

async function exercise({ directory, evidence, request, platform, projectId, kind }, report) {
  const policy = await load('nsh', '.agents/skills/desktop-add-nsh-adapter/scripts/nsh_runtime_policy.mjs');
  const rust = await load('rust', 'test/cargo-regression.mjs');
  const { checkRunnerGraph } = await load('nsh', 'test/runner-graph.mjs');
  const execute = commands(evidence, rust, report.commands);
  const prefix = kind === 'linked' ? 'linked-' : '';
  const id = projectId + '_nsh';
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
      report.graphs.push({ project: kind, dir, runtime, target, unusedPatches: 0 });
    }
  };
  const sample = { id, app, root, ui, platform, verify, check, managed, run, graphs, report };
  if (kind === 'linked') {
    const { exerciseConsumers } = await load('nsh', 'test/module-workspace.mjs');
    exerciseConsumers(sample);
  } else {
    const layer = path.join(app, '.harness/bifang');
    const policies = harnessJson('load', '--root', root, '--project', id, '--role', 'developer', '--task', 'NSH CLI 补丁包未选用');
    assert(policies.taskGuides.some(g => g.file.startsWith(layer + path.sep) && g.content.includes('[[patch.unused]]')));
    const { exerciseBlank } = await load('nsh', 'test/blank-module.mjs');
    exerciseBlank(sample);
  }
  assert.equal(report.graphs.length, 3);
  return { id, app, root };
}

if (parentPort) {
  const start = performance.now();
  const report = { commands: [], states: [], graphs: [] };
  try {
    report.sample = await exercise(workerData, report);
  } finally {
    report.durationMs = Math.round(performance.now() - start);
    parentPort.postMessage(report);
  }
}
