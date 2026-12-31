import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { projectStatePath } from '../scripts/lifecycle-io.mjs';
import { planVersionEdits } from '../scripts/project-version.mjs';
import { planSelection } from '../scripts/selection.mjs';
import { createLogoFixture } from './logo-fixture.mjs';
import { engineArgs, engineFile, testCatalog } from './workspace.mjs';

function fixture(t) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-cli-mcp-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'entry_fixture');
  function harness(...args) {
    const result = spawnSync(process.execPath, [engineFile, ...engineArgs(args)], {
      cwd: scratch, encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
    });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    return JSON.parse(result.stdout);
  }
  return { root, scratch, harness };
}

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');

test('Workspace passes literal arguments only to an opted-in development route', t => {
  const { root, harness } = fixture(t);
  harness('create', '--empty-workspace', '--root', root, '--apply');
  const member = path.join(root, 'example');
  fs.mkdirSync(member);
  fs.writeFileSync(path.join(member, 'args.mjs'),
    'console.log(JSON.stringify(process.argv.slice(2)));\nprocess.exitCode = process.argv.includes("fail") ? 7 : 0;\n');
  const workspace = path.join(root, 'workspace.json');
  const config = readJson(workspace);
  config.projects.push({ id: 'example', directory: 'example', name: 'Example', purpose: 'Fixture', technologies: ['Node.js'],
    development: [
      { id: 'help', cwd: '.', command: 'node', args: ['args.mjs', '--help'], default: true },
      { id: 'cli-run', cwd: '.', command: 'node', args: ['args.mjs'], forwardArgs: true },
    ] });
  writeJson(workspace, config);

  const runner = path.join(root, '.harness/run-workspace.mjs');
  const launch = (...args) => spawnSync(process.execPath, [runner, ...args], { cwd: root, encoding: 'utf8' });
  const defaultRoute = launch('dev', 'example');
  assert.equal(defaultRoute.status, 0, defaultRoute.stderr);
  assert.deepEqual(JSON.parse(defaultRoute.stdout), ['--help']);
  const forwarded = launch('debug', 'example', 'cli-run', '--', 'fail', 'value with space', '--', '$literal');
  assert.equal(forwarded.status, 7, forwarded.stderr);
  assert.deepEqual(JSON.parse(forwarded.stdout), ['fail', 'value with space', '--', '$literal']);
  assert.match(launch('dev', 'example', 'help', '--', 'extra').stderr, /未启用开发参数透传/u);
});

test('adopts existing CLI and stdio MCP binary names without renaming Cargo crates', async t => {
  const { root, harness } = fixture(t);
  fs.mkdirSync(root);
  const write = (file, text) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  };
  write('Cargo.toml', '[workspace]\nresolver = "3"\nmembers = ["command", "server", "domain"]\n' +
    '[workspace.package]\nversion = "0.4.7"\n');
  write('command/Cargo.toml', '[package]\nname = "command-tools"\nversion.workspace = true\nedition = "2024"\n' +
    '[[bin]]\nname = "public-command"\npath = "src/main.rs"\n[dependencies]\nclap = "4"\n');
  write('command/src/main.rs', 'fn main() { let _ = clap::Command::new("public-command"); }\n');
  write('server/Cargo.toml', '[package]\nname = "server-tools"\nversion = "0.4.7"\nedition = "2024"\n' +
    '[[bin]]\nname = "public-server"\npath = "src/main.rs"\n' +
    '[dependencies]\nrmcp = { version = "3", features = ["transport-io"] }\n');
  write('server/src/main.rs', 'fn main() { let _ = rmcp::transport::stdio(); }\n');
  write('domain/Cargo.toml', '[package]\nname = "unrelated-domain"\nversion.workspace = true\nedition = "2024"\n');
  write('domain/src/lib.rs', 'pub fn state() {}\n');
  write('Cargo.lock', 'version = 4\n\n' + ['command-tools', 'server-tools', 'unrelated-domain']
    .map(name => '[[package]]\nname = "' + name + '"\nversion = "0.4.7"\n').join('\n'));
  for (const args of [['init', '-q'], ['add', 'Cargo.lock']]) {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }

  const preview = harness('upgrade', '--root', root, '--adopt');
  assert.equal(preview.status, 'preview', JSON.stringify(preview.issues));
  assert.deepEqual(Object.values(preview.rustAdapterBindings.adapters).map(({ binary }) => binary),
    ['public-command', 'public-server']);
  const applied = harness('upgrade', '--root', root, '--adopt', '--apply', preview.sha256);
  assert.equal(applied.status, 'applied');
  const verified = harness('verify', '--root', applied.root);
  assert.deepEqual(verified.evidence.map(({ capability, workspace }) => {
    const args = workspace.development[0].args;
    return [capability, args[args.indexOf('--bin') + 1]];
  }),
    [['cli.adapter', 'public-command'], ['mcp.adapter', 'public-server']]);
  assert.equal(harness('version', '--root', applied.root).version, '0.4.7');
  const plan = planSelection(testCatalog(), applied.selection);
  const edits = await planVersionEdits(applied.root, plan, 'release', '0.4.7', '0.4.8');
  const byPath = new Map(edits.map(edit => [edit.path, edit.payload.toString()]));
  assert.deepEqual([...byPath.keys()].sort(), ['Cargo.lock', 'command/Cargo.toml', 'server/Cargo.toml']);
  assert.match(byPath.get('command/Cargo.toml'), /version = "0\.4\.8"/u);
  assert.match(byPath.get('server/Cargo.toml'), /version = "0\.4\.8"/u);
  assert.match(byPath.get('Cargo.lock'), /name = "command-tools"\nversion = "0\.4\.8"/u);
  assert.match(byPath.get('Cargo.lock'), /name = "server-tools"\nversion = "0\.4\.8"/u);
  assert.match(byPath.get('Cargo.lock'), /name = "unrelated-domain"\nversion = "0\.4\.7"/u);
});

test('CLI and MCP generation and upgrade preserve adapter tests without requiring a domain crate', t => {
  const { root, scratch, harness } = fixture(t);
  const platform = { darwin: 'macos', win32: 'windows', linux: 'linux' }[process.platform];
  const request = path.join(scratch, 'request.json');
  writeJson(request, { projectId: 'entry_fixture', nameZh: '组合验收', nameEn: 'Entry Fixture', owner: 'Tester',
    adapterPlatforms: { cli: [platform], mcp: [platform] }, ...createLogoFixture(scratch) });
  const created = harness('create', '--workspace-members', '--root', root, '--request', request,
    '--select', 'cli.adapter', '--select', 'mcp.adapter', '--apply');
  assert.equal(created.status, 'created');
  assert.equal(fs.existsSync(path.join(root, 'framework/entry_fixture_cli_domain')), false);
  assert.equal(fs.existsSync(path.join(root, 'framework/entry_fixture_mcp_domain')), false);
  const workspace = path.join(root, 'workspace.json');
  const config = readJson(workspace);
  for (const [index, type] of ['cli', 'mcp'].entries()) {
    const { id, development } = config.projects[index];
    const member = path.join(root, id);
    const file = projectStatePath(member, 'stages.json');
    const stages = readJson(file);
    assert.equal(stages.test.unit.length, 1);
    const [adapter] = stages.test.unit;
    assert.equal(adapter.capability, type + '.adapter');
    assert.ok(adapter.args.includes('-p'), JSON.stringify(adapter));
    assert.deepEqual(adapter.args.slice(0, 4), ['test', '--manifest-path', 'Cargo.toml', '-p']);
    const main = development.find(route => route.default);
    const run = development.find(route => route.id === (type === 'cli' ? 'cli-run' : 'mcp-stdio'));
    assert.ok(main && run, JSON.stringify(development));
    if (type === 'cli') {
      assert.equal(run.forwardArgs, true);
      assert.deepEqual(readJson(path.join(member, 'cli-smoke.json')).args, ['scaffold', 'status', '--json']);
    }
    const expectedBinary = id;
    assert.equal(run.args[run.args.indexOf('--bin') + 1], expectedBinary);
    if (type === 'mcp') {
      const example = path.join(member, path.dirname(run.args[run.args.indexOf('--manifest-path') + 1]), 'examples/product_tool.rs');
      const reference = projectStatePath(member, 'bifang/skills/desktop-add-mcp-adapter/references/product_tool.rs');
      assert.deepEqual(fs.readFileSync(example), fs.readFileSync(reference));
    }

    // Simulate an installed configuration from before this runtime and gate were added.
    const { default: _previousDefault, ...legacyEntry } = main;
    const registered = readJson(workspace);
    registered.projects[index].development = [legacyEntry];
    writeJson(workspace, registered);
    writeJson(file, { ...stages, test: { ...stages.test, unit: [{ ...adapter, args: [...adapter.args, '--quiet'] }] } });
    const preview = harness('upgrade', '--root', member);
    assert.equal(preview.status, 'preview');
    harness('upgrade', '--root', member, '--apply', preview.sha256);
    assert.deepEqual(readJson(workspace).projects[index].development, development);
    assert.deepEqual(readJson(file).test.unit, [{ ...adapter, args: [...adapter.args, '--quiet'] }]);
    assert.ok(!harness('upgrade', '--root', member).framework.files.some(item => item.path === '.harness/stages.json'));
  }
});
