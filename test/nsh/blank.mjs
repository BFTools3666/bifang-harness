import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fingerprints, json, read } from './commands.mjs';

export function exerciseBlank({ id, root, app, ui, run, managed, check, verify, graphs, report }) {
  const name = 'nsh-blank';
  const relative = 'ext/' + name;
  const module = path.join(ui, relative);
  const host = id + '/' + id;
  const cargo = ['Cargo.toml', 'Cargo.lock', host + '/Cargo.toml'];
  const snapshot = () => fingerprints(root, [...cargo, '.harness/nsh-modules.json', host + '/nsh.json',
    host + '/nsh.lock', host + '/' + relative + '/Cargo.toml', host + '/' + relative + '/src/lib.rs']);
  const state = (label, version) => {
    check(label);
    run(label + '-cargo', root, 'cargo', ['check', '--workspace', '--locked']);
    const current = snapshot();
    const workspace = read(path.join(root, 'Cargo.toml'));
    const active = !!version;
    assert.equal(workspace.includes('"' + host + '/' + relative + '"'), active);
    assert.doesNotMatch(workspace, /^nsh-blank\s*=/mu);
    assert(!read(path.join(ui, 'Cargo.toml')).includes(name));
    assert.equal(read(path.join(root, 'Cargo.lock')).includes('name = "' + name + '"'), active);
    assert.equal(!!current['.harness/nsh-modules.json'], active);
    const packages = current[host + '/nsh.lock'] ? json(path.join(ui, 'nsh.lock')).packages : [];
    assert.equal(packages.length, active ? 1 : 0);
    const dependencies = json(path.join(ui, 'nsh.json')).dependencies ?? {};
    if (active) {
      assert.equal(dependencies[name].path, relative);
      assert.equal(packages[0].version, version);
      assert.equal(packages[0].path, relative);
      assert.equal(packages[0].name, name);
      const manifest = read(path.join(module, 'Cargo.toml'));
      assert.equal(manifest.split('[dependencies]')[1].trim(), 'nsh-core.workspace = true');
      assert(fs.existsSync(path.join(ui, '.nsh/types/' + name + '.d.ts')));
      assert(read(path.join(ui, '.nsh/rust-describe/describe/Cargo.toml')).includes('package = "' + name + '"'));
      assert.doesNotMatch(read(path.join(module, 'src/lib.rs')), /allow\(|expect\(| as _;|extern crate/u);
    } else {
      assert.deepEqual(dependencies, {});
      if (report.states.length) assert.deepEqual(fingerprints(root, cargo), report.states[0].cargo);
    }
    report.states.push({ label, version, cargo: fingerprints(root, cargo) });
    return current;
  };

  state('baseline');
  const init = ['--path', relative, '--init'];
  managed('add', 'add', ...init);
  const first = state('added', '0.1.0');
  managed('again', 'add', ...init);
  managed('all', 'update');
  assert.deepEqual(snapshot(), first);
  managed('version', 'update', name, '--version', '0.2.0');
  const updated = state('updated', '0.2.0');
  run('rollback', app, 'npm', ['run', 'nsh:update', '--', name, '--version', '0.3.0', '--dependency', 'missing-crate'],
    { failure: /missing-crate/u });
  assert.deepEqual(snapshot(), updated);

  const core = id.replace(/_nsh$/u, '_core');
  managed('control-add', 'update', name, '--dependency', core);
  run('warning-control', app, 'npm', ['run', 'nsh:check', '--', '-v'], {
    control: new RegExp('warning: unused dependency .?' + core, 'u'),
  });
  managed('control-remove', 'update', name, '--remove-dependency', core);
  assert.deepEqual(state('restored', '0.2.0'), updated);
  managed('remove', 'remove', name);
  state('removed');
  assert(fs.existsSync(path.join(module, 'src/lib.rs')));
  verify();

  const env = { ...process.env, NSH_PREBUILD: '0' };
  run('raw-add', ui, 'nsh', ['add', '--path', relative], { env });
  state('reconciled', '0.2.0');
  run('raw-remove', ui, 'nsh', ['remove', name], { env });
  state('unlinked');
  managed('reconnect', 'add', '--path', relative);
  state('delivered', '0.2.0');
  const inputs = snapshot();
  run('official-check', app, 'nsh', ['check', id, '-v']);
  run('official-build', app, 'nsh', ['build', id, '-v']);
  run('official-test', app, 'nsh', ['test', id + '/App.test.tsx', '-v']);
  assert.deepEqual(snapshot(), inputs);
  graphs();
  verify();
}
