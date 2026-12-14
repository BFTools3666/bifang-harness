import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { collectionDirectory } from '../scripts/build-artifacts.mjs';
import { buildPackage } from '../scripts/package-build.mjs';
import { loadAcceptance } from '../scripts/qa-capability.mjs';
import { testCatalog } from './workspace.mjs';
import { cargoBuildResource, spawnStage } from '../scripts/stage-runner.mjs';

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-rust-gate-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  function write(relative, text = '') {
    const file = path.join(directory, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  }
  const gate = `export function prepareCargoBuild({projectRoot, buildDirectory, manifestPath, environment, args}) {
    const checked = JSON.stringify({projectRoot, buildDirectory, manifestPath, args});
    if (environment.BIFANG_TEST_BLOCK_BUILD) throw new Error(checked);
    return {targetDirectory: projectRoot + '-shared-target', environment: {...environment, BIFANG_TEST_RUST_CONFIG: checked}};
  }`;
  return { directory, write, gate };
}

test('managed unit routes load the registered Monorepo Cargo gate and pass the workspace scope', async t => {
  const { directory, write, gate } = fixture(t);
  const member = path.join(directory, 'desktop');
  write('workspace.json', JSON.stringify({ repository: 'monorepo', projects: [
    { id: 'desktop', directory: 'desktop', stateDirectory: '.harness/projects/desktop' },
  ] }));
  write('.harness/run-workspace.mjs');
  write('.harness/projects/desktop/bifang/skills/bifang-rust-core/' + cargoBuildResource, gate);
  write('Cargo.toml');
  const runner = write('desktop/unit.mjs', `import assert from 'node:assert/strict';
    assert.equal(process.env.CARGO_TARGET_DIR, ${JSON.stringify(directory + '-shared-target')});
    assert.deepEqual(JSON.parse(process.env.BIFANG_TEST_RUST_CONFIG), ${JSON.stringify({
      projectRoot: directory, buildDirectory: member, args: [],
    })});
    console.log('test result: ok. 1 passed');`);
  const qa = await loadAcceptance([testCatalog().capabilities.get('qa.verify')], () => {
    throw new Error('current managed helper should take priority');
  });
  const result = qa.testProjectUnits(member, [{ capability: 'nsh.adapter' }], { unit: [{
    command: process.execPath, args: [runner], cwd: '.', capability: 'nsh.adapter', reporter: 'cargo',
  }] });
  assert.deepEqual(result, { stage: 'test', results: [{ capability: 'nsh.adapter', passed: 1 }] });
});

test('direct Cargo checks the selected manifest and flags from its actual working directory before spawn', t => {
  const { directory, write, gate } = fixture(t);
  const helper = write('host-gate.mjs', gate);
  write('core/Cargo.toml');
  const cwd = path.dirname(write('app/present'));
  const args = ['test', '--manifest-path=../core/Cargo.toml', '--target-dir=isolated'];
  assert.throws(() => spawnStage({ command: 'cargo', args: [...args, '--', 'filter'] }, cwd, 'test',
    { BIFANG_TEST_BLOCK_BUILD: '1' }, { projectRoot: directory, cargoConfigFile: () => helper }), error => {
    assert.deepEqual(JSON.parse(error.message), { projectRoot: directory, buildDirectory: cwd, args });
    return true;
  });
});

test('older NSH packaging routes fall back to the host gate and keep artifact staging separate', async t => {
  const { directory, write, gate } = fixture(t);
  const candidate = write('pinned/' + cargoBuildResource, 'export function resolveCargoDeviceTarget() {}');
  const helper = write('host-gate.mjs', gate);
  const hook = write('ship.mjs', 'export function collectArtifacts({buildOutput}) { return [buildOutput + "/app.zip"]; }');
  write('nsh_app/nsh.json', '{}');
  write('.harness/creation.json', JSON.stringify({ project: { nameEn: 'Demo' } }));
  const manifestPath = write('nsh_app/Cargo.toml');
  const runner = write('build.mjs', `import assert from 'node:assert/strict';
    import fs from 'node:fs';
    assert.equal(process.env.CARGO_TARGET_DIR, ${JSON.stringify(directory + '-shared-target')});
    fs.writeFileSync(process.env.BIFANG_BUILD_OUTPUT + '/app.zip', process.env.BIFANG_TEST_RUST_CONFIG);
    console.log(process.env.BIFANG_BUILD_OUTPUT);`);
  const capability = 'nsh.package';
  const target = 'macos';
  const identity = { stage: 'release', version: '1.0.0' };
  const catalog = { capabilities: new Map([
    ['rust.core', { skill: path.join(path.dirname(path.dirname(candidate)), 'SKILL.md') }],
    [capability, { hooks: { ship: hook } }],
  ]) };
  const result = await buildPackage({ catalog, root: directory, identity, verify: () => ({}), cargoConfigFile: () => helper,
    route: { capability, target, command: process.execPath, args: [runner], cwd: directory,
      buildOutputEnv: 'BIFANG_BUILD_OUTPUT', collectionDirectory: collectionDirectory(directory, capability, target,
        identity.stage, identity.version) } });
  assert.deepEqual(JSON.parse(fs.readFileSync(result.artifacts[0], 'utf8')), {
    projectRoot: directory, buildDirectory: path.dirname(manifestPath), manifestPath, args: [],
  });
  assert.equal(fs.existsSync(result.output), false, 'the per-build artifact staging directory was cleaned');
});

test('custom NSH package scripts check the project cwd with the application manifest across route versions', t => {
  const { directory, write, gate } = fixture(t);
  const cargoConfigFile = write('host-gate.mjs', gate);
  write('app/nsh.json', '{}');
  const manifestPath = write('app/Cargo.toml');
  const legacy = { capability: 'nsh.package', command: 'pnpm', args: ['run', 'package:macos'] };
  const current = { ...legacy, cargo: { manifestPath: 'app/Cargo.toml', buildDirectory: '.' } };
  for (const route of [legacy, current]) {
    assert.throws(() => spawnStage(route, directory, 'release',
      { BIFANG_TEST_BLOCK_BUILD: '1' }, { cargoConfigFile }), error => {
      assert.deepEqual(JSON.parse(error.message), {
        projectRoot: directory, buildDirectory: directory, manifestPath, args: [],
      });
      return true;
    });
  }
});

test('malformed Rust route metadata fails before invoking its build wrapper', t => {
  const { directory } = fixture(t);
  const route = { command: process.execPath, args: ['--version'] };
  for (const cargo of [null, {}, [], { manifestPath: '/app/Cargo.toml' }, { manifestPath: 'app/Cargo.toml', buildDirectory: 'C:/app' }]) {
    assert.throws(() => spawnStage({ ...route, cargo }, directory, 'dev'), /相对于项目根/u);
  }
});

test('NSH executables and package-manager routes use the Cargo gate without a capability or NSH route ID', t => {
  const { directory, write, gate } = fixture(t);
  const cargoConfigFile = write('host-gate.mjs', gate);
  const block = { BIFANG_TEST_BLOCK_BUILD: '1', PATH: '' };
  for (const [command, args] of [
    ['nsh.exe', ['check']],
    ['pnpm', ['exec', 'nsh', 'check']],
    ['npm', ['exec', '--', 'nsh', 'check']],
    ['npx', ['--no-install', 'nsh', 'check']],
  ]) {
    assert.throws(() => spawnStage({ command, args, id: 'check' }, directory, 'dev', block, { cargoConfigFile }), error => {
      assert.deepEqual(JSON.parse(error.message), { projectRoot: directory, buildDirectory: directory, args: [] });
      return true;
    });
  }
});

test('NSH package-manager routes that select another directory declare the Cargo build location', t => {
  const { directory, write, gate } = fixture(t);
  const cargoConfigFile = write('host-gate.mjs', gate);
  const manifestPath = write('app/Cargo.toml');
  for (const route of [
    { command: 'pnpm', args: ['-C', 'app', 'exec', 'nsh', 'check'] },
    { command: 'npm', args: ['exec', '--workspace', 'app', '--', 'nsh', 'check'] },
  ]) {
    assert.throws(() => spawnStage(route, directory, 'dev', { PATH: '' }), /需要声明 cargo\.manifestPath/u);
    assert.throws(() => spawnStage({ ...route, cargo: { manifestPath: 'app/Cargo.toml' } }, directory, 'dev',
      { BIFANG_TEST_BLOCK_BUILD: '1' }, { cargoConfigFile }), error => {
      assert.deepEqual(JSON.parse(error.message), {
        projectRoot: directory, buildDirectory: path.dirname(manifestPath), manifestPath, args: [],
      });
      return true;
    });
  }
});

test('Tauri wrappers check the native Cargo directory and forward only Cargo passthrough flags', t => {
  const { directory, write, gate } = fixture(t);
  const helper = write('host-gate.mjs', gate);
  const cwd = path.dirname(write('gui/package.json', '{}'));
  const manifestPath = write('gui/src-tauri/Cargo.toml');
  const args = ['--config', 'build.target-dir="isolated"'];
  for (const [command, prefix] of [['pnpm', ['exec', 'tauri']], ['PNPM.cmd', ['exec', 'tauri']],
    ['npm', ['exec', '--', 'tauri']], ['npm', ['run', 'tauri', '--']], ['npx', ['--no-install', 'tauri']],
    ['npm', ['exec', '--package', '@tauri-apps/cli', '--', 'tauri']], ['npx', ['-p', '@tauri-apps/cli', '--', 'tauri']]]) {
    assert.throws(() => spawnStage({ command, args: [...prefix, 'build', '--config', 'overlay.json', '--', ...args] },
      cwd, 'release', { BIFANG_TEST_BLOCK_BUILD: '1' }, { projectRoot: directory, cargoConfigFile: helper }), error => {
      assert.deepEqual(JSON.parse(error.message), {
        projectRoot: directory, buildDirectory: path.dirname(manifestPath), manifestPath, args,
      });
      return true;
    });
  }
  for (const route of [
    { command: 'pnpm', args: ['--dir', cwd, 'exec', 'tauri', 'build'] },
    { command: 'npm', args: ['exec', '--workspace', 'gui', '--', 'tauri', 'build'] },
  ]) {
    assert.throws(() => spawnStage(route, directory, 'release'), /需要声明 cargo\.manifestPath/u);
    assert.throws(() => spawnStage({ ...route, cargo: { manifestPath: 'gui/src-tauri/Cargo.toml' } }, directory, 'release',
      { BIFANG_TEST_BLOCK_BUILD: '1' }, { cargoConfigFile: helper }), error => {
      assert.deepEqual(JSON.parse(error.message), { projectRoot: directory, buildDirectory: path.dirname(manifestPath), manifestPath, args: [] });
      return true;
    });
  }
});
