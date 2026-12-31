import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createLogoFixture } from './logo-fixture.mjs';
import { harnessJson, temporaryDirectory } from './workspace.mjs';

const read = file => fs.readFileSync(file, 'utf8');

async function fixture(t) {
  const scratch = temporaryDirectory(t);
  const workspace = path.join(scratch, 'Workspace');
  const request = path.join(scratch, 'request.json');
  fs.writeFileSync(request, JSON.stringify({ projectId: 'sample_app', nameZh: '本地模块', nameEn: 'Local Modules',
    owner: 'Test', adapterPlatforms: { nsh: ['macos'] }, adapterOptions: { nsh: { serverMode: 'none' } },
    ...createLogoFixture(scratch) }));
  harnessJson('create', '--workspace-members', '--select', 'nsh.desktop', '--root', workspace, '--request', request, '--apply');
  const project = path.join(workspace, 'sample_app_nsh');
  const member = path.join(project, 'sample_app_nsh');
  const runtime = path.join(project, '.harness/bifang/skills/desktop-add-nsh-adapter/assets/runtime/nsh_local_modules.mjs');
  const { syncLocalModules } = await import(pathToFileURL(runtime));
  assert.match(JSON.parse(read(path.join(project, 'package.json'))).scripts['nsh:add'], /check_nsh_toolchain\.mjs -- add$/u);
  const root = path.join(workspace,'Cargo.toml');
  const host = path.join(member,'Cargo.toml');
  const config = path.join(member, 'nsh.json');
  const lock = path.join(member, 'nsh.lock');
  const add = (args, run = () => assert.fail('unexpected call to nsh')) =>
    syncLocalModules({ workspace, project, member, env: process.env, args, run });
  const state = path.join(workspace, '.harness/nsh-modules.json');
  const snapshot = () => [root, host, config, lock, state].map(file => fs.existsSync(file) ? read(file) : null);
  // Emulate the three files produced by the official CLI. Validation uses real cargo metadata.
  function cli(name, relative) {
    return (exe, argv, { cwd, env }) => {
      assert.equal(exe, 'nsh');
      assert.equal(cwd, member);
      assert.equal(env.NSH_PREBUILD, '0');
      assert.deepEqual(argv, ['add','--path',relative]);
      const app = JSON.parse(read(config));
      app.dependencies = { ...app.dependencies, [name]: { path: relative } };
      fs.writeFileSync(config, JSON.stringify(app));
      const packages = fs.existsSync(lock) ? JSON.parse(read(lock)).packages : [];
      packages.push({ name, version: '0.1.0', module: name, path: relative });
      fs.writeFileSync(lock, JSON.stringify({ version: 2, packages }));
      fs.writeFileSync(host, read(host).replace('[dependencies]', '[dependencies]\n' + name + ' = { path = "' + relative + '" }'));
      return { status: 0 };
    };
  }
  const change = (operation, args, run) => syncLocalModules({ workspace, project, member, operation, args, env: process.env, run });
  return { workspace, project, member, root, host, config, lock, add, snapshot, cli, change, state };
}

test('new managed member installs the registration entry, reconciles raw adds and verifies without edits', async t => {
  const f = await fixture(t);
  const host = read(f.host);
  const args = ['--init', '--path', 'ext/nsh-local', '--dev-dependency', 'nsh-engine'];
  await f.add(args, f.cli('nsh-local','ext/nsh-local'));
  const before = f.snapshot();
  await f.add(args);
  await f.add(['--path','ext/nsh-local']);
  assert.deepEqual(f.snapshot(), before);
  const core = read(f.root).match(/^nsh-core = .*$/mu)[0];
  assert.match(core, /^nsh-core = \{ version = "=\d+\.\d+\.\d+" \}$/u);
  assert.equal(read(f.root).match(/^nsh-engine = .*$/mu)[0], core.replace('nsh-core', 'nsh-engine'));
  assert.equal(read(f.host), host);
  assert.doesNotMatch(read(f.root), /^nsh-local = /mu);
  const other = path.join(f.member, 'ext/other');
  fs.mkdirSync(path.join(other,'src'),{recursive:true});
  fs.writeFileSync(path.join(other,'src/lib.rs'), '');
  fs.writeFileSync(path.join(other,'Cargo.toml'), '[package]\nname = "different-name"\nversion = "0.1.0"\n' +
    'edition.workspace = true\n[dependencies]\nnsh-core.workspace = true\n');
  f.cli('different-name','ext/other')('nsh',['add','--path','ext/other'],{cwd:f.member,env:{NSH_PREBUILD:'0'}});
  await f.add(undefined);
  assert.equal(read(f.host), host);
  assert.match(read(f.root), /"sample_app_nsh\/sample_app_nsh\/ext\/other",/u);
  assert.doesNotMatch(read(f.root), /^different-name = /mu);
  const after = f.snapshot();
  await f.add(undefined);
  assert.deepEqual(f.snapshot(), after);
  assert.equal(harnessJson('verify','--root',f.workspace,'--project','sample_app_nsh').evidence[0].status,'structure-verified');
});

test('conflicts and interrupted registration restore CLI output and leave unrelated files intact', async t => {
  const f = await fixture(t);
  const start = f.snapshot();
  const rel = 'ext/nsh-local';
  const args = ['--init','--path',rel];
  const cli = f.cli('nsh-local',rel);
  for (const bad of ['../peer','ext/../outside','/absolute','ext/nsh-core']) {
    await assert.rejects(f.add(['--init','--path',bad]), /用法|运行时冲突/u);
  }
  await assert.rejects(f.add(args, (...input) => {
    cli(...input);
    return {status:1,stderr:'CLI failed'};
  }), /CLI failed/);
  await assert.rejects(f.add([...args,'--dev-dependency','not-registered'], cli), /not-registered/);
  await assert.rejects(f.add(args, (...input) => {
    cli(...input);
    fs.writeFileSync(f.lock,'{"packages":[]}');
    return {status:0};
  }), /nsh add/u);
  assert.deepEqual(f.snapshot(),start);
  assert.ok(!fs.existsSync(path.join(f.member,'ext')));
  fs.appendFileSync(f.root, '\n[workspace.dependencies.nsh-local]\nversion = "1"\n');
  const original = f.snapshot();
  await assert.rejects(f.add(args,cli), /nsh-local/u);
  assert.deepEqual(f.snapshot(),original);
  const guard = path.join(f.workspace,'.harness/workspace-add.lock');
  assert.ok(!fs.existsSync(guard));
  fs.mkdirSync(guard);
  await assert.rejects(f.add(args), /EEXIST/u);
  assert.ok(fs.existsSync(guard));
  assert.deepEqual(f.snapshot(),original);
});

async function createModule(f, name, ...deps) {
  const location = 'ext/' + name;
  await f.add(['--init', '--path', location, ...deps.flatMap(key => ['--dev-dependency', key])], f.cli(name, location));
  return path.join(f.member, location, 'Cargo.toml');
}

// Like the upstream CLI, removal can leave dotted workspace entries in the host.
function detach(f, ...names) {
  const config = JSON.parse(read(f.config));
  for (const name of names) delete config.dependencies[name];
  fs.writeFileSync(f.config, JSON.stringify(config));
  const packages = JSON.parse(read(f.lock)).packages.filter(pkg => !names.includes(pkg.name));
  if (packages.length) fs.writeFileSync(f.lock, JSON.stringify({ packages }));
  else fs.unlinkSync(f.lock);
  return { status: 0 };
}

test('updates reconcile changed dependencies, removal releases only the last reference and keeps sources', async t => {
  const f = await fixture(t);
  const start = read(f.root);
  const host = read(f.host);
  const first = await createModule(f, 'bridge-a', 'nsh-engine', 'nsh-updater');
  const second = await createModule(f, 'bridge-b', 'nsh-engine');
  await f.change('update', ['bridge-a','--version','0.2.0','--remove-dev-dependency','nsh-updater',
    '--dev-dependency','nsh-base'], (exe, args) => {
    assert.deepEqual(args, ['update','bridge-a']);
    const lock = JSON.parse(read(f.lock));
    lock.packages.find(x => x.name === 'bridge-a').version = '0.2.0';
    fs.writeFileSync(f.lock, JSON.stringify(lock));
    return { status: 0 };
  });
  assert.match(read(first), /version = "0.2.0"/u);
  assert.doesNotMatch(read(f.root), /nsh-updater/u);
  assert.match(read(f.root), /nsh-base = /u);
  const source = read(first);
  await f.change('remove', ['bridge-a'], () => detach(f,'bridge-a'));
  assert.doesNotMatch(read(f.root) + read(f.host), /bridge-a|nsh-base/u);
  assert.match(read(f.root), /nsh-engine = /u);
  assert.equal(read(first), source);
  detach(f,'bridge-b');
  await f.add(undefined);
  assert.ok(fs.existsSync(second));
  assert.equal(read(f.root), start);
  assert.equal(read(f.host), host);
  assert.ok(!fs.existsSync(f.state));
  const after = f.snapshot();
  await f.add(undefined);
  assert.deepEqual(f.snapshot(),after);
});

test('a retained module can use another module and its development dependencies transitively', async t => {
  const f = await fixture(t);
  const start = read(f.root);
  await createModule(f, 'bridge-a','nsh-engine');
  const second = await createModule(f, 'bridge-b','bridge-a');
  await f.change('remove', ['bridge-a'], () => detach(f,'bridge-a'));
  assert.match(read(f.root), /ext\/bridge-a/u);
  assert.match(read(f.root), /nsh-engine = /u);
  assert.doesNotMatch(read(f.host), /bridge-a/u);
  assert.match(read(second), /bridge-a.workspace/u);
  assert.match(read(f.root), /^bridge-a = \{ path = /mu);
  await f.change('remove', ['bridge-b'], () => detach(f,'bridge-b'));
  assert.equal(read(f.root), start);
});

test('failed CLI or invalid resolution restores the lock, registration and edited source manifest', async t => {
  const f = await fixture(t);
  const file = await createModule(f,'bridge-a','nsh-updater');
  const start = f.snapshot();
  const original = read(file);
  await assert.rejects(f.change('update', ['bridge-a','--version','0.2.0'], () => {
    fs.writeFileSync(f.lock, '{}');
    fs.writeFileSync(f.host,'broken');
    return {status:1,stderr:'broken update'};
  }), /broken update/u);
  assert.deepEqual(f.snapshot(),start);
  assert.equal(read(file),original);
  await assert.rejects(f.change('remove', ['bridge-a'], () => {
    detach(f,'bridge-a');
    return {status:1,stderr:'broken removal'};
  }), /broken removal/u);
  assert.deepEqual(f.snapshot(),start);
  await assert.rejects(f.change('remove',['unknown'],()=>assert.fail()), /unknown/u);
  assert.deepEqual(f.snapshot(),start);
});

function addSharedFrameworkCrate(f, name = 'sample_shared') {
  const domainDir = path.join(f.workspace, 'framework', name);
  fs.mkdirSync(path.join(domainDir, 'src'), { recursive: true });
  const domainManifest = path.join(domainDir, 'Cargo.toml');
  fs.writeFileSync(domainManifest, `[package]\nname = "${name}"\nversion = "0.1.0"\nedition.workspace = true\nrust-version.workspace = true\n`);
  fs.writeFileSync(path.join(domainDir, 'src/lib.rs'), 'pub fn ready() -> bool { true }\n');
  const rootCargo = read(f.root)
    .replace(/^members = \[/mu, `members = [\n  "framework/${name}",`)
    .replace(/^\[workspace\.dependencies\]$/mu, `[workspace.dependencies]\n${name} = { path = "framework/${name}" }`);
  fs.writeFileSync(f.root, rootCargo);
  return domainManifest;
}

test('only removes owned declarations and counts target-specific users outside the application', async t => {
  const f = await fixture(t);
  const domain = addSharedFrameworkCrate(f);
  const existing = read(f.root).replace(/^nsh-core = .*$/mu, line => line + '\n' + line.replace('nsh-core', 'nsh-updater'));
  fs.writeFileSync(f.root, existing);
  const previous = read(domain);
  await createModule(f, 'bridge-a', 'nsh-updater', 'nsh-engine');
  fs.appendFileSync(domain, "\n[target.'cfg(windows)'.build-dependencies]\nnsh-engine.workspace = true\n");
  await f.change('remove', ['bridge-a'], () => detach(f, 'bridge-a'));
  assert.match(read(f.root), /^nsh-engine = /mu);
  assert.match(read(f.root), /^nsh-updater = /mu);
  assert.doesNotMatch(read(f.root), /bridge-a/u);
  fs.writeFileSync(domain, previous);
  await f.add(undefined);
  assert.equal(read(f.root), existing);
  assert.ok(!fs.existsSync(f.state));
});

test('raw CLI path rewrites are reconciled and removing an unchecked local add keeps no stale entry', async t => {
  const f = await fixture(t);
  const initial = read(f.host);
  const root = read(f.root);
  await createModule(f, 'bridge-a');
  const expected = f.snapshot();
  fs.writeFileSync(f.host, read(f.host).replace('[dependencies]', '[dependencies]\nbridge-a = { path = "ext/bridge-a" }'));
  await f.add(undefined);
  assert.deepEqual(f.snapshot(), expected);
  await f.change('remove', ['bridge-a'], () => detach(f, 'bridge-a'));
  f.cli('bridge-a', 'ext/bridge-a')('nsh', ['add','--path','ext/bridge-a'], { cwd: f.member, env: { NSH_PREBUILD: '0' } });
  await f.change('remove', ['bridge-a'], () => detach(f, 'bridge-a'));
  assert.equal(read(f.host), initial);
  assert.equal(read(f.root), root);
});

test('failed dependency edits, stale locks and drifted owner lines leave all inputs unchanged', async t => {
  const f = await fixture(t);
  const file = await createModule(f, 'bridge-a', 'nsh-engine');
  const before = f.snapshot();
  const original = read(file);
  await assert.rejects(f.change('update', ['bridge-a', '--dev-dependency', 'missing-crate'], () => ({status: 0})), /missing-crate/u);
  assert.deepEqual(f.snapshot(), before);
  assert.equal(read(file), original);
  await assert.rejects(f.change('remove', ['bridge-a'], () => {
    fs.writeFileSync(f.config, JSON.stringify({ ...JSON.parse(read(f.config)), dependencies: {} }));
    return { status: 0 };
  }), /结果与请求不一致/u);
  assert.deepEqual(f.snapshot(), before);
  fs.writeFileSync(f.root, read(f.root).replace(/^nsh-engine = .*$/mu, '$& # project edit'));
  const edited = f.snapshot();
  await assert.rejects(f.change('remove', ['bridge-a'], () => detach(f, 'bridge-a')), /工作区依赖已被修改/u);
  assert.deepEqual(f.snapshot(), edited);
});

test('bare updates target local packages only and batch removal releases both owners', async t => {
  const f = await fixture(t);
  const initial = read(f.root);
  await createModule(f, 'bridge-a', 'nsh-engine');
  await createModule(f, 'bridge-b', 'nsh-engine');
  await f.change('update', [], (_, args) => {
    assert.deepEqual(args, ['update', 'bridge-a', 'bridge-b']);
    return { status: 0 };
  });
  await f.change('remove', ['bridge-a', 'bridge-b'], (_, args) => {
    assert.deepEqual(args, ['remove', 'bridge-a', 'bridge-b']);
    return detach(f, 'bridge-a', 'bridge-b');
  });
  assert.equal(read(f.root), initial);
  assert.ok(!fs.existsSync(f.state));
});

test('empty NSHM only consumes nsh-core and is registered without a Rust consumer edge', async t => {
  const f = await fixture(t);
  const host = read(f.host);
  const file = await createModule(f, 'nsh-blank');
  assert.equal(read(f.host), host);
  assert.equal(read(file).split('[dependencies]\n')[1], 'nsh-core.workspace = true\n');
  assert.doesNotMatch(read(f.root), /^nsh-blank = /mu);
  assert.match(read(f.root), /"sample_app_nsh\/sample_app_nsh\/ext\/nsh-blank",/u);
  assert.equal(JSON.parse(read(f.state)).bindings[0].line, '');
  const original = f.snapshot();
  await f.add(undefined);
  assert.deepEqual(f.snapshot(), original);
  assert.equal(harnessJson('verify','--root',f.workspace,'--project','sample_app_nsh').evidence[0].status,'structure-verified');
});

test('real Rust dependencies are opt-in and survive subsequent checks and CLI rewrites', async t => {
  const f = await fixture(t);
  addSharedFrameworkCrate(f, 'sample_shared');
  const host = read(f.host);
  const root = read(f.root);
  const file = await createModule(f, 'nsh-local');
  const original = read(file);
  await f.change('update', ['nsh-local', '--dependency', 'sample_shared'], () => ({ status: 0 }));
  assert.match(read(file), /^sample_shared\.workspace = true$/mu);
  assert.equal(read(f.host), host);
  await f.add(['--path', 'ext/nsh-local', '--host-dependency']);
  assert.match(read(f.host), /^nsh-local\.workspace = true$/mu);
  const linked = f.snapshot();
  fs.writeFileSync(f.host, read(f.host).replace('[dependencies]', '[dependencies]\nnsh-local = { path = "ext/nsh-local" }'));
  await f.add(undefined);
  assert.deepEqual(f.snapshot(), linked);
  await f.change('update', ['nsh-local', '--remove-dependency', 'sample_shared'], () => ({status: 0}));
  assert.equal(read(file), original);
  await f.change('remove', ['nsh-local'], () => detach(f,'nsh-local'));
  assert.equal(read(f.root), root);
  assert.equal(read(f.host), host);
});

test('a preexisting Rust consumer is retained without adopting its declaration', async t => {
  const f = await fixture(t);
  await createModule(f, 'bridge');
  const inherited = read(f.host).replace('[dependencies]', '[dependencies]\nbridge.workspace = true # Rust consumer');
  fs.writeFileSync(f.host, inherited.replace('[dependencies]', '[dependencies]\nbridge = { path = "ext/bridge" }'));
  await f.add(undefined);
  assert.equal(read(f.host), inherited);
  await f.change('remove', ['bridge'], () => detach(f,'bridge'));
  assert.equal(read(f.host), inherited);
  assert.match(read(f.root), /ext\/bridge/u);
});

test('Rust consumers alone control a local dependency key while its NSHM stays installed', async t => {
  const f = await fixture(t);
  const domain = addSharedFrameworkCrate(f, 'sample_shared');
  await createModule(f, 'bridge-a');
  await createModule(f, 'bridge-b', 'bridge-a');
  assert.match(read(f.root), /^bridge-a = /mu);
  assert.doesNotMatch(read(f.root), /^bridge-b = /mu);
  const run = () => ({ status: 0 });
  await f.change('update', ['bridge-b', '--remove-dev-dependency', 'bridge-a'], run);
  assert.doesNotMatch(read(f.root), /^bridge-a = /mu);
  assert.match(read(f.root), /ext\/bridge-a",/u);
  await f.change('update', ['bridge-b', '--dependency', 'bridge-a'], run);
  assert.match(read(f.root), /^bridge-a = /mu);
  await f.change('update', ['bridge-b', '--remove-dependency', 'bridge-a'], run);
  assert.doesNotMatch(read(f.root), /^bridge-a = /mu);
  await assert.rejects(f.change('update', ['bridge-b','--remove-dependency','nsh-core'], run), /nsh-core/u);
  const original = read(domain);
  fs.appendFileSync(domain, "\n[target.'cfg(windows)'.build-dependencies]\nbridge-a.workspace = true\n");
  await f.add(undefined);
  assert.match(read(f.root), /^bridge-a = /mu);
  fs.writeFileSync(domain, original);
  await f.add(undefined);
  assert.doesNotMatch(read(f.root), /^bridge-a = /mu);
});

test('init opts in to shared framework library only when requested, without confusing normal and development uses', async t => {
  const f = await fixture(t);
  addSharedFrameworkCrate(f, 'sample_shared');
  const rel = 'ext/bridge';
  const args = ['--init','--path',rel,'--dependency','sample_shared'];
  await f.add(args, f.cli('bridge',rel));
  const file = path.join(f.member,rel,'Cargo.toml');
  assert.match(read(file), /^sample_shared\.workspace = true$/mu);
  assert.doesNotMatch(read(f.host), /^bridge\.workspace = true$/mu);
  await f.add(args);
  await assert.rejects(f.add(['--init','--path',rel,'--dev-dependency','sample_shared']), /不覆盖/u);
});
