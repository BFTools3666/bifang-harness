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
    syncLocalModules({ workspace, project, member, core: 'sample_app_core', env: process.env, args, run });
  const snapshot = () => [root, host, config, lock].map(file => fs.existsSync(file) ? read(file) : null);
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
  return { workspace, project, member, root, host, config, lock, add, snapshot, cli };
}

test('new managed member installs the registration entry, reconciles raw adds and verifies without edits', async t => {
  const f = await fixture(t);
  const args = ['--init', '--path', 'ext/nsh-local', '--dev-dependency', 'nsh-engine'];
  await f.add(args, f.cli('nsh-local','ext/nsh-local'));
  const before = f.snapshot();
  await f.add(args);
  await f.add(['--path','ext/nsh-local']);
  assert.deepEqual(f.snapshot(), before);
  assert.match(read(f.root), /^nsh-engine = .*git = .*rev = /mu);
  assert.match(read(f.host), /^nsh-local\.workspace = true$/mu);
  const other = path.join(f.member, 'ext/other');
  fs.mkdirSync(path.join(other,'src'),{recursive:true});
  fs.writeFileSync(path.join(other,'src/lib.rs'), '');
  fs.writeFileSync(path.join(other,'Cargo.toml'), '[package]\nname = "different-name"\nversion = "0.1.0"\n' +
    'edition.workspace = true\n[dependencies]\nnsh-core.workspace = true\n');
  f.cli('different-name','ext/other')('nsh',['add','--path','ext/other'],{cwd:f.member,env:{NSH_PREBUILD:'0'}});
  await f.add(undefined);
  assert.match(read(f.host), /^different-name\.workspace = true$/mu);
  assert.match(read(f.root), /different-name = \{ path = "sample_app_nsh\/sample_app_nsh\/ext\/other" \}/u);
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
