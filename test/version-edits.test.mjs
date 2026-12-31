import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { planVersionEdits, readProjectVersion } from '../scripts/project-version.mjs';
import { planSelection } from '../scripts/selection.mjs';
import { testCatalog } from './workspace.mjs';

const oldVersion = '1.2.5';
const newVersion = '1.3.0';

function fixture(t, ...capabilities) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-version-edits-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'ledger');
  const plan = planSelection(testCatalog(), ['version.project', ...capabilities]);
  const read = file => fs.readFileSync(path.join(root, file), 'utf8');
  const write = (file, contents) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  };
  const planEdits = (stage = 'release', from = oldVersion, to = newVersion) => planVersionEdits(root, plan, stage, from, to);
  const apply = (edits, files) => {
    assert.deepEqual(edits.map(edit => edit.path).sort(), files.sort());
    for (const edit of edits) assert.deepEqual(fs.readFileSync(edit.file), edit.before);
    for (const edit of edits) fs.writeFileSync(edit.file, edit.payload);
  };
  const actual = async (stage = 'release') => (await readProjectVersion(root, plan, stage)).version;
  return { root, scratch, planEdits, actual, read, write, apply };
}

test('NSH updates inherited and explicit Cargo versions, declared JSON mirrors and a tracked lock', async t => {
  const { root, planEdits, actual, read, write, apply } = fixture(t, 'nsh.rust-core');
  const mirrors = ['desktop/package.json', 'desktop/nsh.json'];
  const paths = ['ledger_core', 'ledger_gui', 'utility'];
  write('Cargo.toml', ['[workspace]', 'resolver = "2"', 'members = ' + JSON.stringify(paths), '',
    '[workspace.package]', 'version = "' + oldVersion + '" # product', '',
    '[workspace.metadata.bifang-harness]', 'project-id = "ledger"', 'interfaces = ["gui"]',
    'target-platforms = ["macos"]', 'version-mirrors = ' + JSON.stringify(mirrors), ''].join('\n'));
  for (const name of paths) {
    const version = name === 'ledger_gui' ? 'version = "' + oldVersion + '"' : 'version.workspace = true';
    write(name + '/Cargo.toml', '[package]\nname = "' + name + '"\n' + version + '\nedition = "2021"\n');
    write(name + '/src/lib.rs', '');
  }
  for (const file of mirrors) write(file, JSON.stringify({ version: oldVersion, schema: oldVersion }) + '\n');
  const registry = 'registry+https://github.com/rust-lang/crates.io-index';
  const registryEntry = '[[package]]\nname = "ledger_core"\nversion = "' + oldVersion + '"\nsource = "' + registry + '"\n';
  const localLock = (version, dependencyVersion) => ['version = 4', ...paths.map(name =>
    '[[package]]\nname = "' + name + '"\nversion = "' + version + '"' +
    (name === 'ledger_gui' ? '\ndependencies = [\n "ledger_core ' + dependencyVersion + '",\n "ledger_core ' +
      oldVersion + ' (' + registry + ')",\n]' : '')), registryEntry].join('\n\n');
  write('Cargo.lock', localLock(oldVersion, oldVersion));
  execFileSync('git', ['init', '--template=', '--quiet', '--initial-branch=main'], { cwd: root });
  execFileSync('git', ['add', 'Cargo.lock'], { cwd: root });
  assert.equal(await actual(), oldVersion);
  apply(await planEdits(), ['Cargo.toml', 'Cargo.lock', 'ledger_gui/Cargo.toml', ...mirrors]);
  assert.equal(read('Cargo.lock'), localLock(newVersion, newVersion));
  assert.match(read('ledger_core/Cargo.toml'), /version\.workspace = true/u);
  for (const file of mirrors) assert.deepEqual(JSON.parse(read(file)), { version: newVersion, schema: oldVersion });
  assert.equal(await actual(), newVersion);
});

test('a registered Rust member updates its packages in the tracked Workspace root Cargo.lock', async t => {
  const { scratch, planEdits, actual, read, write, apply } = fixture(t, 'nsh.rust-core');
  const project = { id: 'ledger', directory: 'ledger', name: 'Ledger', purpose: 'Testing', technologies: ['Rust'], development: [] };
  const register = projects => write('../workspace.json', JSON.stringify({ schemaVersion: 1, name: 'Workspace', repository: 'monorepo', projects }));
  register([project]);
  write('../.harness/run-workspace.mjs', '');
  write('../Cargo.toml', ['[workspace]', 'members = ["ledger/ledger_core", "other"]', 'resolver = "2"',
    '[workspace.metadata.bifang-harness.projects.ledger]', 'project-id = "ledger"', 'interfaces = []', 'target-platforms = ["macos"]'].join('\n'));
  for (const [directory, name] of [['ledger_core', 'ledger_core'], ['../other', 'other']]) {
    write(directory + '/Cargo.toml', '[package]\nname = "' + name + '"\nversion = "' + oldVersion + '"\nedition = "2021"\n');
    write(directory + '/src/lib.rs', '');
  }
  execFileSync('git', ['init', '--template=', '--quiet', '--initial-branch=main'], { cwd: scratch });
  const lock = version => 'version = 4\n\n[[package]]\nname = "ledger_core"\nversion = "' + version +
    '"\n\n[[package]]\nname = "other"\nversion = "' + oldVersion + '"\n';
  write('../Cargo.lock', lock(oldVersion));
  execFileSync('git', ['add', 'Cargo.lock'], { cwd: scratch });
  const edits = await planEdits();

  register([]);
  await assert.rejects(planEdits(), /登记子项目/u);
  register([project]);
  await t.test('rejects a symbolic link in place of the Workspace lock', async t => {
    const lockPath = path.join(scratch, 'Cargo.lock');
    const backup = path.join(scratch, 'backup.lock');
    fs.renameSync(lockPath, backup);
    try {
      try { fs.symlinkSync(backup, lockPath, 'file'); }
      catch (error) {
        if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) return t.skip('file symlink unavailable: ' + error.code);
        throw error;
      }
      await assert.rejects(planEdits(), /拒绝符号链接/u);
    } finally {
      fs.rmSync(lockPath, { force: true });
      fs.renameSync(backup, lockPath);
    }
  });

  apply(edits, ['../Cargo.lock', 'ledger_core/Cargo.toml']);
  assert.equal(read('../Cargo.lock'), lock(newVersion));
  assert.equal(await actual(), newVersion);
});

test('combined Web and extension edits update each package and npm root lock entry', async t => {
  const { planEdits, actual, read, write, apply } = fixture(t, 'react-web.adapter', 'plasmo-extension.adapter');
  const hosts = [
    ['ledger_web', ['index.html', 'vite.config.ts', 'src/main.tsx'], 'package-lock.json'],
    ['ledger_extension', ['src/popup.tsx', 'src/options.tsx', 'locales/en/messages.json'], 'npm-shrinkwrap.json'],
  ];
  const files = [];
  for (const [member, markers, lockfile] of hosts) {
    for (const marker of markers) write(member + '/' + marker, '');
    const manifest = { name: member, version: oldVersion };
    write(member + '/package.json', JSON.stringify(manifest) + '\n');
    write(member + '/' + lockfile, JSON.stringify({ ...manifest, lockfileVersion: 3,
      packages: { '': manifest, 'node_modules/other': { version: oldVersion } } }, null, 2) + '\n');
    files.push(member + '/package.json', member + '/' + lockfile);
  }
  assert.equal(await actual(), oldVersion);
  apply(await planEdits(), files);
  for (const [member, , lockfile] of hosts) {
    const lock = JSON.parse(read(member + '/' + lockfile));
    assert.equal(lock.version, newVersion);
    assert.equal(lock.packages[''].version, newVersion);
    assert.equal(lock.packages['node_modules/other'].version, oldVersion);
  }
  assert.equal(await actual(), newVersion);
});
