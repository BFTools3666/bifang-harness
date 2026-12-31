import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { artifactStamp, collectBuild, collectionDirectory, installerName } from '../scripts/build-artifacts.mjs';
import { applicationNameEn, buildPackage } from '../scripts/package-build.mjs';

const identity = { project: 'store', tag: 'store/v1.0.0', stage: 'release', version: '1.0.0' };
const passed = { e2e: { status: 'passed' } };
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const manifest = result => JSON.parse(fs.readFileSync(result.manifest, 'utf8'));

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-artifacts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, 'archive');
  function write(relative, bytes) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    return file;
  }
  const collect = (sources, verify = () => passed) => collectBuild({ directory, identity, sources, verify });
  return { root, directory, write, collect };
}

test('collection paths resolve the registered member ID and keep both parts of a native target', t => {
  const { root, write } = fixture(t);
  const member = path.join(root, 'Legacy API');
  fs.mkdirSync(member);
  const route = ['rust-server.package', 'macos/arm64', 'release', '1.0.0'];
  assert.equal(collectionDirectory(member, ...route),
    path.join(member, 'release/artifacts/Legacy API/release/1.0.0/rust-server.package/macos/arm64'));
  write('.harness/run-workspace.mjs', '');
  write('workspace.json', JSON.stringify({ schemaVersion: 1, name: 'Store', projects: [
    { id: 'store_api', directory: 'Legacy API', name: 'Store API', purpose: 'Orders', technologies: ['Rust'], development: [] },
  ] }));
  assert.equal(collectionDirectory(member, ...route),
    path.join(root, 'release/artifacts/store_api/release/1.0.0/rust-server.package/macos/arm64'));
  for (const invalid of ['../outside', 'linux/../outside', '/absolute', 'linux//arm64']) {
    assert.throws(() => collectionDirectory(member, route[0], invalid, route[2], route[3]));
  }
  assert.throws(() => collectionDirectory(member, route[0], route[1], route[2], '../escape'));
});

test('stamps distinguish absent, unchanged and freshly replaced static build outputs, including nested files', t => {
  const { root, write } = fixture(t);
  const file = path.join(root, 'dist/nested/site.js');
  const tree = path.join(root, 'dist');
  assert.equal(artifactStamp(file), null);
  write('dist/nested/site.js', 'first');
  const beforeFile = artifactStamp(file);
  const beforeTree = artifactStamp(tree);
  assert.equal(artifactStamp(file), beforeFile);
  assert.equal(artifactStamp(tree), beforeTree);
  const replacement = write('replacement.js', 'again');
  fs.renameSync(replacement, file);
  assert.notEqual(artifactStamp(file), beforeFile);
  assert.notEqual(artifactStamp(tree), beforeTree);
});

test('archives a file and an entire website, verifies their staged bytes, and keeps previous builds on retry', async t => {
  const { root, directory, write, collect } = fixture(t);
  const archive = write('originals/app.zip', Buffer.from([0, 1, 2, 255]));
  const site = path.join(root, 'originals/site');
  write('originals/site/index.html', 'page');
  write('originals/site/assets/app.js', 'version 1');
  const first = await collect([archive, site], copies => {
    assert.notDeepEqual(copies, [archive, site]);
    assert.deepEqual(fs.readFileSync(copies[0]), fs.readFileSync(archive));
    assert.equal(fs.readFileSync(path.join(copies[1], 'assets/app.js'), 'utf8'), 'version 1');
    return passed;
  });
  const firstManifest = manifest(first);
  assert.equal(firstManifest.tag, identity.tag);
  assert.deepEqual(firstManifest.verification, passed);
  const [zip, web] = firstManifest.artifacts;
  assert.equal(zip.source, archive);
  assert.equal(zip.type, 'file');
  assert.equal(zip.size, 4);
  assert.equal(zip.sha256, sha256(fs.readFileSync(first.artifacts[0])));
  assert.equal(web.type, 'directory');
  assert.equal(web.size, 13);
  assert.match(web.sha256, /^[a-f0-9]{64}$/u);
  for (const [index, record] of firstManifest.artifacts.entries()) {
    assert.equal(path.resolve(path.dirname(first.manifest), record.path), first.artifacts[index]);
  }
  const identical = await collect([archive, site]);
  assert.notEqual(identical.manifest, first.manifest);
  assert.equal(manifest(identical).artifacts[1].sha256, web.sha256);
  write('originals/site/assets/app.js', 'version 2');
  const latest = await collect([archive, site]);
  assert.notEqual(manifest(latest).artifacts[1].sha256, web.sha256);
  assert.equal(fs.readFileSync(path.join(first.artifacts[1], 'assets/app.js'), 'utf8'), 'version 1');
  assert.equal(fs.readFileSync(path.join(latest.artifacts[1], 'assets/app.js'), 'utf8'), 'version 2');
  assert.ok(fs.readdirSync(directory).every(name => name.startsWith('build-')));
});

test('copies relative symlinks inside a directory bundle and rejects absolute and escaping links', {
  skip: process.platform === 'win32' && 'POSIX application bundle symlinks',
}, async t => {
  const { root, directory, write, collect } = fixture(t);
  const app = path.join(root, 'Sample.app');
  const payload = write('Sample.app/Versions/A/tool', 'binary');
  fs.symlinkSync('A', path.join(app, 'Versions/Current'));
  fs.symlinkSync('Versions/Current/tool', path.join(app, 'tool'));
  const result = await collect([app]);
  assert.equal(fs.readlinkSync(path.join(result.artifacts[0], 'Versions/Current')), 'A');
  assert.equal(fs.readlinkSync(path.join(result.artifacts[0], 'tool')), 'Versions/Current/tool');
  assert.equal(fs.readFileSync(path.join(result.artifacts[0], 'tool'), 'utf8'), 'binary');
  const containers = fs.readdirSync(directory);
  const link = path.join(app, 'bad');
  fs.symlinkSync(payload, link);
  await assert.rejects(collect([app]), /链接/u);
  fs.unlinkSync(link);
  write('outside', 'private');
  fs.symlinkSync('../outside', link);
  await assert.rejects(collect([app]), /链接/u);
  assert.deepEqual(fs.readdirSync(directory), containers);
});

test('rejects missing, empty, colliding and recursive artifact inputs without publishing a partial set', async t => {
  const { root, directory, write, collect } = fixture(t);
  const first = write('one/package.zip', 'complete package');
  const collision = write('two/PACKAGE.zip', 'other');
  const empty = write('one/empty.zip', '');
  fs.mkdirSync(path.join(root, 'empty-dir'));
  for (const sources of [[], [first, collision], [first, empty], [path.join(root, 'empty-dir')],
    [first, path.join(root, 'missing')], ['relative.zip'], [root]]) {
    await assert.rejects(collect(sources));
    assert.deepEqual(fs.existsSync(directory) ? fs.readdirSync(directory) : [], []);
  }
  assert.equal(fs.readFileSync(first, 'utf8'), 'complete package');
});

test('a failed E2E or modified verified copy leaves the earlier published build intact', async t => {
  const { directory, write, collect } = fixture(t);
  const file = write('bundle', 'release');
  const first = await collect([file]);
  const containers = fs.readdirSync(directory);
  await assert.rejects(collect([file], () => { throw new Error('E2E failed'); }), /E2E failed/u);
  await assert.rejects(collect([file], ([copy]) => {
    fs.writeFileSync(copy, 'changed');
    return passed;
  }), /不一致/u);
  if (process.platform !== 'win32') {
    await assert.rejects(collect([file], ([copy]) => {
      fs.chmodSync(copy, fs.statSync(copy).mode ^ 0o100);
      return passed;
    }), /不一致/u);
  }
  assert.deepEqual(fs.readdirSync(directory), containers);
  assert.equal(fs.readFileSync(first.artifacts[0], 'utf8'), 'release');
  assert.equal(manifest(first).artifacts[0].sha256, sha256('release'));
});

test('executes a route with private output and rejects stale declared products from a successful command', async t => {
  const { root, write } = fixture(t);
  const capability = 'fixture.package';
  const route = { cwd: root, command: process.execPath, capability, target: 'web',
    collectionDirectory: collectionDirectory(root, capability, 'web', 'release', '1.0.0') };
  const identity = { tag: 'v1.0.0', version: '1.0.0', stage: 'release', releaseHead: 'ab'.repeat(20) };
  const dynamicHook = write('dynamic.mjs', 'export const collectArtifacts = ({buildOutput, stdout}) => {\n' +
    '  if (stdout.trim() !== buildOutput) throw Error("unexpected output directory");\n' +
    '  return [buildOutput + "/payload"]; };\n');
  const fixedHook = write('fixed.mjs', 'export {};');
  const catalog = { capabilities: new Map() };
  const run = (hook, options, input = {}) => {
    catalog.capabilities.set(capability, { hooks: { ship: hook } });
    return buildPackage({ catalog, root, identity, ...input, route: { ...route, ...options },
      verify: ([copy]) => {
        assert.match(fs.readFileSync(copy, 'utf8'), /^built$/u);
        return passed;
      } });
  };
  const script = write('build.cjs', 'const fs = require("node:fs");\n' +
    'const output = process.argv[2];\n' +
    'if (output !== process.env.BIFANG_BUILD_OUTPUT || fs.readdirSync(output).length) process.exit(2);\n' +
    'fs.writeFileSync(output + "/payload", "built");\nconsole.log(output);');
  const generated = await run(dynamicHook, { args: [script, '{buildOutput}'], buildOutputEnv: 'BIFANG_BUILD_OUTPUT' });
  assert.equal(fs.readFileSync(generated.artifacts[0], 'utf8'), 'built');
  assert.ok(!fs.existsSync(path.dirname(manifest(generated).artifacts[0].source)));
  const sourceHead = 'ab'.repeat(20);
  const fromCommit = await run(dynamicHook, { args: [script, '{buildOutput}'], buildOutputEnv: 'BIFANG_BUILD_OUTPUT',
    collectionDirectory: collectionDirectory(root, capability, 'web', 'release', sourceHead) }, {
    snapshot: root, identity: { source: 'commit', sourceHead, stage: 'release', version: '1.0.0' },
  });
  assert.equal(manifest(fromCommit).sourceHead, sourceHead);
  assert.equal(fs.readFileSync(fromCommit.artifacts[0], 'utf8'), 'built');
  write('stale.txt', 'old');
  await assert.rejects(run(fixedHook, { args: ['-e', ''], artifact: 'stale.txt' }), /未更新/u);
  const wrappedHook = write('wrapped.mjs', 'export const collectArtifacts = () => { throw Error("stale input reached collector"); };');
  await assert.rejects(run(wrappedHook, { args: ['-e', ''], artifact: 'stale.txt', collectsDeclaredArtifact: true }), /未更新/u);
  assert.equal(fs.readdirSync(route.collectionDirectory).length, 1);
  const selected = await run(dynamicHook, { args: [script, '{buildOutput}'], buildOutputEnv: 'BIFANG_BUILD_OUTPUT',
    artifacts: ['stale.txt'] });
  assert.equal(fs.readFileSync(selected.artifacts[0], 'utf8'), 'built');
});

test('desktop installers always take the fixed name and other artifacts keep theirs', async t => {
  const { directory, write } = fixture(t);
  assert.equal(installerName({ nameEn: 'ExampleApp', version: '1.2.3', target: 'macos', arch: 'arm64' }),
    'ExampleApp_v1.2.3_arm64 for macOS.dmg');
  assert.equal(installerName({ nameEn: 'Bifang Test Project', version: '1.2.3', target: 'windows', arch: 'x64' }),
    'Bifang Test Project_v1.2.3_x64 for Windows.exe');
  for (const invalid of [{ nameEn: '毕方' }, { nameEn: 'A/B' }, { nameEn: undefined }, { version: undefined },
    { version: 'working-tree' }, { arch: 'ia32' }, { target: 'linux' }]) {
    assert.throws(() => installerName({ nameEn: 'ExampleApp', version: '1.2.3', target: 'macos', arch: 'arm64', ...invalid }));
  }
  const installer = { nameEn: 'ExampleApp', version: '1.2.3', arch: 'x64' };
  const target = { ...identity, target: 'windows' };
  const setup = write('out/ExampleApp_1.2.3_x64-setup.exe', 'setup');
  const portable = write('out/ExampleApp.zip', 'zip');
  const result = await collectBuild({ directory, identity: target, installer, sources: [setup, portable], verify: () => passed });
  assert.deepEqual(result.artifacts.map(file => path.basename(file)), ['ExampleApp_v1.2.3_x64 for Windows.exe', 'ExampleApp.zip']);
  assert.equal(manifest(result).artifacts[0].sourceName, 'ExampleApp_1.2.3_x64-setup.exe');
  assert.equal(manifest(result).artifacts[1].sourceName, undefined);
  const second = write('out/other-setup.EXE', 'other');
  await assert.rejects(collectBuild({ directory, identity: target, installer, sources: [setup, second], verify: () => passed }),
    /同名制品/u);
  await assert.rejects(collectBuild({ directory, identity: target, installer: { ...installer, nameEn: undefined },
    sources: [setup], verify: () => passed }), /应用英文名无效/u);
});

test('the application English name comes from the Workspace manifest or the standalone creation record', t => {
  const { root, write } = fixture(t);
  const member = path.join(root, 'store-gui');
  fs.mkdirSync(member);
  assert.throws(() => applicationNameEn(member), /project\.nameEn/u);
  write('store-gui/.harness/creation.json', JSON.stringify({ project: { nameEn: 'Store' } }));
  assert.equal(applicationNameEn(member), 'Store');
  write('.harness/run-workspace.mjs', '');
  const workspace = { schemaVersion: 1, name: 'Store', projects: [
    { id: 'store_gui', directory: 'store-gui', name: 'Store GUI', purpose: 'Orders', technologies: ['Rust'], development: [] },
  ] };
  write('workspace.json', JSON.stringify(workspace));
  fs.rmSync(path.join(member, '.harness'), { recursive: true });
  assert.throws(() => applicationNameEn(member), /workspace\.json 顶层登记 nameEn/u);
  write('workspace.json', JSON.stringify({ ...workspace, nameEn: 'Store App' }));
  assert.equal(applicationNameEn(member), 'Store App');
});

test('a desktop build without an English name stops before running the build command', async t => {
  const { root, write } = fixture(t);
  const marker = path.join(root, 'ran');
  const capability = 'fixture.package';
  const catalog = { capabilities: new Map([[capability, { hooks: { ship: write('hook.mjs', 'export {};') } }]]) };
  const route = { cwd: root, command: process.execPath, args: ['-e', `require("fs").writeFileSync(${JSON.stringify(marker)}, "")`],
    capability, target: 'macos', artifact: 'app.dmg', collectionDirectory: collectionDirectory(root, capability, 'macos', 'release', '1.0.0') };
  await assert.rejects(buildPackage({ catalog, root, route, identity: { stage: 'release', version: '1.0.0' }, verify: () => passed }),
    /应用英文名/u);
  assert.equal(fs.existsSync(marker), false);
});
