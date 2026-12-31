import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { hook } from '../scripts/lifecycle-io.mjs';
import { planSelection } from '../scripts/selection.mjs';
import { engineArgs, engineFile as engine, resource, testCatalog } from './workspace.mjs';

const adapter = resource('nsh.adapter', 'scripts/add_nsh_adapter.mjs');
const template = resource('rust.core', 'assets/core-workspace');
const coreAudit = resource('rust.core-review', 'scripts/check_core_first.mjs');
const localHelpers = '.agents/skills/desktop-add-nsh-adapter/scripts/';
const identity = {
  projectId: 'example_tool', nameZh: '示例工具', nameEn: 'Example Tool', owner: 'Fixture Owner',
};

function execute(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return result.stdout;
}

function fixture(t, targetPlatforms, selections) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-nsh-adapter-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'application');
  fs.cpSync(template, root, { recursive: true });
  const cargo = path.join(root, 'Cargo.toml');
  fs.writeFileSync(cargo, fs.readFileSync(cargo, 'utf8').replace('target-platforms = []',
    'target-platforms = ' + JSON.stringify(targetPlatforms)));
  const options = path.join(scratch, 'options.json');
  const plan = path.join(scratch, 'plan.json');
  fs.writeFileSync(options, JSON.stringify({ ...identity, targetPlatforms }));
  const chosen = selections.flatMap(id => ['--select', id]);
  fs.writeFileSync(plan, execute(process.execPath, [engine, ...engineArgs(['plan', ...chosen])], root));
  const args = [adapter, '--root', root, '--options', options, '--plan', plan];
  return { root, cargo, args };
}

function read(root, leaf) {
  return fs.readFileSync(path.join(root, leaf), 'utf8');
}

test('a full Harness plan wires a real desktop and Web Mixed workspace', async t => {
  const host = { darwin: 'macos', win32: 'windows', linux: 'linux' }[process.platform];
  const chosen = ['nsh.desktop', 'nsh.web', 'nsh.single-instance', 'nsh.deep-link'];
  const { root, cargo, args } = fixture(t, [host ?? 'macos', 'web'], chosen);
  const core = read(root, 'example_tool_core/src/lib.rs');
  const result = JSON.parse(execute(process.execPath, args, root));
  assert.deepEqual(result.nshTargets, ['desktop', 'web']);
  assert.equal(result.corePreserved, true);
  assert.equal(read(root, 'example_tool_core/src/lib.rs'), core);

  const config = JSON.parse(read(root, 'example_tool_nsh/nsh.json'));
  assert.equal(config.singleInstance, true);
  assert.deepEqual(config.schemes, ['app-example-tool']);
  assert.equal(config.application.quitMode, 'lastWindowClosed');
  assert.match(read(root, 'example_tool_nsh/App.tsx'), /platform\.idiom|App\.shared/u);
  assert.match(read(root, 'example_tool_nsh/desktop.tsx'), /app-example-tool:\/\/restore/u);
  assert.match(read(root, 'docs/GUI_APP_PROFILE.md'), /^system_tray: disabled$/mu);

  const cargoMetadata = JSON.parse(execute('cargo', ['metadata', '--offline', '--no-deps', '--format-version', '1'], root));
  const facts = cargoMetadata.metadata['bifang-harness'];
  assert.deepEqual(facts.interfaces, ['nsh']);
  assert.deepEqual(facts['nsh-targets'], result.nshTargets);
  const app = cargoMetadata.packages.find(pkg => pkg.name === 'example_tool_nsh');
  assert.ok(app);
  const runtime = resource('nsh.adapter', 'scripts/nsh_runtime_policy.mjs');
  const { NSH_STABLE_VERSION } = await import(pathToFileURL(runtime));
  const nshCore = app.dependencies.find(dependency => dependency.name === 'nsh-core');
  assert.ok(nshCore);
  assert.equal(nshCore.source, 'registry+https://github.com/rust-lang/crates.io-index');
  assert.equal(nshCore.req, '=' + NSH_STABLE_VERSION);
  assert.doesNotMatch(read(root, 'Cargo.toml'), /^\[patch|github\.com\/longbridge\/nsh/mu);
  assert.equal(read(root, localHelpers + 'nsh_runtime_policy.mjs'), fs.readFileSync(runtime, 'utf8'));
  assert.ok(cargoMetadata.packages.every(pkg => pkg.rust_version === '1.100.0'));
  assert.equal(JSON.parse(execute(process.execPath, [coreAudit, '--workspace-root', root, '--json'], root)).ok, true);

  const manifest = JSON.parse(read(root, 'package.json'));
  for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    assert.deepEqual(Object.keys(manifest[key] ?? {}), []);
  }
  const { scripts } = manifest;
  for (const command of Object.values(scripts)) {
    const match = /^node (\S+)/u.exec(command);
    assert.ok(match, command);
    assert.ok(fs.existsSync(path.join(root, match[1])), command);
  }
  const runner = spawnSync(process.execPath, [path.join(root, localHelpers, 'run_scoped_tests.mjs'), 'rust'], {
    cwd: root, encoding: 'utf8',
  });
  assert.match(runner.stderr, /Rust 定向测试要求/u);

  if (host) {
    const catalog = testCatalog();
    const plan = planSelection(catalog, chosen);
    const ship = await hook(catalog.capabilities.get('nsh.package'), 'ship');
    for (const target of [host, 'web']) {
      const route = await ship({ root, target, version: '0.1.0', plan, stage: 'release' });
      assert.equal(route.buildOutputEnv, 'BIFANG_BUILD_OUTPUT');
      assert.equal(route.cwd, root);
      assert.deepEqual(route.args.slice(-6), ['--target', target, '--app-version', '0.1.0', '--out', '{buildOutput}']);
    }
  }

  const appliedCargo = fs.readFileSync(cargo, 'utf8');
  const retry = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
  assert.notEqual(retry.status, 0);
  assert.match(retry.stderr, /requires matching core-only workspace/u);
  assert.equal(fs.readFileSync(cargo, 'utf8'), appliedCargo);
});

test('the macOS adapter preserves existing Cargo configuration in either filename', t => {
  for (const name of ['config', 'config.toml']) {
    const { root, args } = fixture(t, ['macos'], ['nsh.desktop']);
    const directory = path.join(root, '.cargo');
    fs.mkdirSync(directory);
    const config = '[profile.dev]\nopt-level = 0\n';
    fs.writeFileSync(path.join(directory, name), config);
    execute(process.execPath, args, root);
    assert.deepEqual(fs.readdirSync(directory), [name]);
    assert.equal(read(directory, name), config);
  }
});

test('a Web-only plan leaves desktop profile, code and protocol absent', t => {
  const { root, args } = fixture(t, ['web'], ['nsh.web']);
  const result = JSON.parse(execute(process.execPath, args, root));
  assert.deepEqual(result.nshTargets, ['web']);
  const app = JSON.parse(read(root, 'example_tool_nsh/nsh.json'));
  for (const key of ['singleInstance', 'schemes', 'application', 'window']) assert.ok(!Object.hasOwn(app, key));
  for (const file of ['docs/GUI_APP_PROFILE.md', 'example_tool_nsh/desktop.tsx']) {
    assert.ok(!fs.existsSync(path.join(root, file)), file);
  }
});

test('direct initialization works without a pre-created _core crate and passes architecture check', t => {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-nsh-nocore-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'application');
  fs.mkdirSync(root);
  const options = path.join(scratch, 'options.json');
  const plan = path.join(scratch, 'plan.json');
  fs.writeFileSync(options, JSON.stringify({ ...identity, targetPlatforms: ['web'] }));
  fs.writeFileSync(plan, execute(process.execPath, [engine, ...engineArgs(['plan', '--select', 'nsh.web'])], root));
  const result = JSON.parse(execute(process.execPath, [adapter, '--root', root, '--options', options, '--plan', plan], root));
  assert.equal(result.corePreserved, false);
  assert.equal(fs.existsSync(path.join(root, 'example_tool_core')), false);
  assert.doesNotMatch(read(root, 'example_tool_nsh/Cargo.toml'), /example_tool_core/u);
  assert.equal(JSON.parse(execute(process.execPath, [coreAudit, '--workspace-root', root, '--json'], root)).ok, true);
});

test('NSH desktop embedded CLI and MCP pass Rust checks, core boundary audit, and verify', t => {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-nsh-cli-mcp-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'application');
  fs.mkdirSync(root);
  const options = path.join(scratch, 'options.json');
  const plan = path.join(scratch, 'plan.json');
  fs.writeFileSync(options, JSON.stringify({ ...identity, targetPlatforms: ['macos'] }));
  const chosen = ['nsh.desktop', 'nsh.cli', 'nsh.mcp'];
  fs.writeFileSync(plan, execute(process.execPath, [engine, ...engineArgs(['plan', ...chosen.flatMap(id => ['--select', id])])], root));
  execute(process.execPath, [adapter, '--root', root, '--options', options, '--plan', plan], root);

  assert.ok(fs.existsSync(path.join(root, 'example_tool_nsh/src/cli.rs')));
  assert.ok(fs.existsSync(path.join(root, 'example_tool_nsh/src/mcp.rs')));
  assert.equal(JSON.parse(execute(process.execPath, [coreAudit, '--workspace-root', root, '--json'], root)).ok, true);
  execute('cargo', ['fmt', '--all', '--check'], root);
  execute('cargo', ['clippy', '--offline', '--workspace', '--all-targets', '--', '-D', 'warnings'], root);
  execute('cargo', ['test', '--offline', '-p', 'example_tool_nsh', '--lib'], root);

  const checkHookResult = spawnSync(process.execPath, ['-e', `
    import(${JSON.stringify(pathToFileURL(resource('nsh.adapter', 'scripts/workspace.mjs')).href)})
      .then(mod => mod.check({ root: ${JSON.stringify(root)}, plan: JSON.parse(${JSON.stringify(read(scratch, 'plan.json'))}) }))
      .then(report => { console.log(JSON.stringify(report)); });
  `], { cwd: root, encoding: 'utf8' });
  assert.equal(checkHookResult.status, 0, checkHookResult.stderr);
  assert.equal(JSON.parse(checkHookResult.stdout).status, 'structure-verified');

  const upgrade = JSON.parse(execute(process.execPath, [engine, ...engineArgs(['upgrade', '--adopt', '--root', root])], root));
  assert.equal(upgrade.status, 'preview', JSON.stringify(upgrade));
  assert.ok(upgrade.selection.includes('nsh.cli'));
  assert.ok(upgrade.selection.includes('nsh.mcp'));
});
