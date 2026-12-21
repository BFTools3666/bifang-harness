import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { waitForProject } from './nsh/commands.mjs';
import { installNshChecks, nshSources } from '../scripts/git-capability.mjs';
import { relevant } from '../scripts/nsh-precommit.mjs';
import { temporaryDirectory, testCatalog } from './workspace.mjs';

// Exercise the real hook, indexes, clones and result check. Only the desktop run and tool versions are fixtures.
const runner = String.raw`
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
assert(!process.env.GIT_INDEX_FILE && !process.env.BIFANG_TEST_PACKS_DIR && !process.env.NODE_TEST_CONTEXT);
import { isMainThread, workerData } from 'node:worker_threads';
import { once } from 'node:events';
const config = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../scripts/catalog.json')));
const sources = [];
const mode = process.argv.includes('--knowledge') ? 'knowledge' : 'full';
const text = { mode };
assert.equal(isMainThread, mode === 'full');
let cwd = process.cwd();
if (mode === 'knowledge') {
  const [{ results, error }] = await once(workerData.prepared, 'message');
  if (error) throw error;
  for (const pack of results) assert.equal(pack.commit, workerData.sources.find(s => s.id === pack.id).commit);
  text.changes = workerData.changes;
  text.origins = workerData.origins;
  cwd = path.join(path.dirname(process.env.BIFANG_NSH_REPORT), 'clones');
  fs.mkdirSync(cwd);
}
for (const [id, { url }] of Object.entries({ harness: config.harnessRepository, ...config.externalPacks })) {
  execFileSync('git', ['clone', '-q', '--depth=1', url + (id === 'harness' ? '.git' : ''), id], { cwd });
  sources.push({ id, commit: execFileSync('git', ['-C', id, 'rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim() });
  const file = path.join(cwd, id, 'test/nsh.txt');
  text[id] = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : 'deleted';
}
fs.appendFileSync(process.env.TRACE, JSON.stringify(text) + '\n');
if (text.nsh === 'broken' || (mode === 'knowledge' && fs.existsSync(path.join(cwd, 'nsh/docs/fail.md')))) process.exit(1);
if (text.nsh === 'mismatch') sources[0].commit = 'old';
if (text.changes?.some(c => c.file === 'docs/exit.md')) process.exit(0);
if (text.nsh === 'pause' || text.changes?.some(c => c.file === 'docs/pause.md')) await new Promise(resolve => setTimeout(resolve, 1000));
const output = path.join(process.env.BIFANG_NSH_REPORT ?? process.argv[3], 'verification');
fs.mkdirSync(output, { recursive: true });
const files = text.changes?.map(c => c.id + '/' + c.file);
if (files?.includes('nsh/docs/incomplete.md')) files.pop();
fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify({ passed: true, sources, mode, scope: 'affected', files, discovery: 1, loads: 1 }));
`;

async function fixture(t, withPeer = false) {
  const parent = temporaryDirectory(t, 'nsh hook ');
  const harness = path.join(parent, 'bifang-harness');
  const nsh = path.join(parent, 'bifang-skills-for-nsh');
  const rust = path.join(parent, 'bifang-skills-for-rust');
  const trace = path.join(parent, 'trace');
  const preload = path.join(parent, 'version.cjs');
  fs.writeFileSync(preload, "const api = require('node:child_process'), run = api.execFileSync;" +
    "api.execFileSync = (tool, ...args) => ['cargo', 'rustc', 'nsh'].includes(tool) ? (require('node:fs').appendFileSync(process.env.TRACE + '.tools', tool), 'fixture') : run(tool, ...args);" +
    "require('node:module').syncBuiltinESMExports();");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(parent, 'config'), GIT_CONFIG_NOSYSTEM: '1',
    NODE_OPTIONS: '--require ' + JSON.stringify(preload), TRACE: trace };
  const options = cwd => ({ cwd, env, encoding: 'utf8', stdio: 'pipe' });
  const git = (root, ...args) => execFileSync('git', args, options(root)).trim();
  const stage = (root, name, data) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), data);
    git(root, 'add', '--', name);
  };
  const repo = root => ({ url: 'https://github.com/BFTools3666/' + path.basename(root), branch: 'main' });
  const catalog = { harnessRepository: repo(harness), externalPacks: { nsh: repo(nsh), rust: repo(rust) } };
  const peer = path.join(parent, 'bifang-skills-for-go-server');
  if (withPeer) catalog.externalPacks['go-server'] = repo(peer);
  for (const root of [harness, nsh, rust, ...(withPeer ? [peer] : [])]) {
    git(parent, 'init', '--template=', '-b', 'main', root);
    git(root, 'config', 'user.name', 'Developer');
    git(root, 'config', 'user.email', 'tester@example.invalid');
    git(root, 'remote', 'add', 'origin', repo(root).url + '.git');
    fs.mkdirSync(path.join(root, 'test'));
    stage(root, 'test/nsh.txt', 'base');
    if (root === harness) {
      fs.mkdirSync(path.join(root, 'scripts'));
      stage(root, 'scripts/catalog.json', JSON.stringify(catalog));
      stage(root, 'test/nsh-remote.mjs', runner);
      stage(root, 'test/nsh-regression.test.mjs', runner);
    }
    if (root !== harness) stage(root, 'pack.json', JSON.stringify({ capabilities: [{ id: 'adapter', keywords: ['old'] }] }));
    git(root, 'commit', '-qm', 'Base');
  }
  const sources = nshSources(harness, parent, rust);
  assert.deepEqual(sources.roots, { harness, nsh, rust });
  await installNshChecks(sources, testCatalog());
  const calls = () => fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse) : [];
  const commit = (root, ...files) => promisify(execFile)('git', ['commit', '-qm', 'Change', ...files], options(root));
  const nativeTools = () => fs.existsSync(trace + '.tools');
  return { harness, nsh, rust, peer, stage, git, commit, calls, parent, nativeTools };
}

test('partial or missing results cannot pass a parallel project check', async () => {
  const worker = code => new Worker(code, { eval: true });
  const send = "require('node:worker_threads').parentPort.postMessage({ sample: { id: 'fixture' } });";
  const partial = {};
  await assert.rejects(waitForProject(worker(send + 'process.exitCode = 1;'), partial), /worker failed/u);
  assert.equal(partial.sample.id, 'fixture');
  await assert.rejects(waitForProject(worker(''), {}), /Missing NSH project result/u);
  await assert.rejects(waitForProject(worker("throw Error('unused dependency');"), {}), /unused dependency/u);
  const complete = {};
  await waitForProject(worker(send), complete);
  assert.equal(complete.sample.id, 'fixture');
});

test('NSH paths cover shared creation, guides, lifecycle, Cargo and warning checks', () => {
  for (const file of ['scripts/workspace-cargo.mjs', 'scripts/stage-runner.mjs', 'test/nsh/snapshot.mjs',
    'test/nsh-regression.test.mjs', 'scripts/task-guides.mjs', 'scripts/nsh-pack-files.mjs']) assert(relevant('harness', file), file);
  for (const file of ['test/cargo-regression.mjs', '.agents/skills/bifang-rust-core/assets/core-workspace/Cargo.toml']) {
    assert(relevant('rust', file), file);
  }
  assert(relevant('nsh', '.agents/skills/desktop-add-nsh-adapter/references/tsx-and-nshm.md'));
  assert(relevant('rust', '.agents/skills/bifang-rust-file-operations/references/task-guides.json'));
  assert(!relevant('nsh', '.gitignore'));
  assert(!relevant('rust', '.agents/skills/bifang-rust-migration/SKILL.md'));
  assert(!relevant('harness', 'scripts/release-lifecycle.mjs'));
});

test('unrelated edits skip work, three staged trees share success, only selected paths enter the check', async t => {
  const { harness, nsh, rust, stage, git, commit, calls } = await fixture(t);
  stage(harness, 'README.md', 'ordinary change');
  await commit(harness);
  assert.equal(calls().length, 0);
  for (const root of [harness, nsh, rust]) stage(root, 'test/nsh.txt', 'changed');
  fs.writeFileSync(path.join(nsh, 'test/nsh.txt'), 'broken');
  fs.writeFileSync(path.join(harness, 'test/nsh-remote.mjs'), 'process.exit(1)');
  await commit(rust);
  assert.match((await commit(nsh)).stderr, /复用/u);
  assert.match((await commit(harness)).stderr, /复用/u);
  assert.deepEqual(calls(), [{ mode: 'full', harness: 'changed', nsh: 'changed', rust: 'changed' }]);
  assert.equal(fs.readFileSync(path.join(nsh, 'test/nsh.txt'), 'utf8'), 'broken');
  stage(nsh, 'another.md', 'unselected');
  fs.writeFileSync(path.join(nsh, 'test/nsh.txt'), 'selected');
  await commit(nsh, '--only', '--', 'test/nsh.txt');
  assert.equal(git(nsh, 'diff', '--cached', '--name-only'), 'another.md');
  assert.equal(calls().at(-1).nsh, 'selected');
  git(rust, 'mv', 'test/nsh.txt', 'unrelated.txt');
  await commit(rust);
  assert.equal(calls().at(-1).rust, 'deleted');
});

test('unstaged fixes, failed checks and mismatched reports cannot authorize a commit', async t => {
  const { nsh, git, stage, commit, calls } = await fixture(t);
  const before = git(nsh, 'rev-parse', 'HEAD');
  stage(nsh, 'test/nsh.txt', 'broken');
  fs.writeFileSync(path.join(nsh, 'test/nsh.txt'), 'fixed');
  await assert.rejects(commit(nsh), /提交已拦截/u);
  await assert.rejects(commit(nsh), /提交已拦截/u);
  assert.equal(calls().length, 2);
  assert.equal(git(nsh, 'show', ':test/nsh.txt'), 'broken');
  stage(nsh, 'test/nsh.txt', 'mismatch');
  await assert.rejects(commit(nsh), /版本与暂存区不符/u);
  assert.equal(git(nsh, 'rev-parse', 'HEAD'), before);
  stage(nsh, 'test/nsh.txt', 'fixed');
  await commit(nsh);
  assert.equal(calls().length, 4);
});

test('changes to a staged peer during verification invalidate the result', async t => {
  const { nsh, rust, stage, commit, calls } = await fixture(t);
  stage(nsh, 'test/nsh.txt', 'pause');
  const rejected = assert.rejects(commit(nsh), /回归期间源码/u);
  for (let i = 0; i < 150 && !calls().length; i++) await delay(50);
  stage(rust, 'test/nsh.txt', 'new');
  await rejected;
  stage(nsh, 'test/nsh.txt', 'ready');
  await commit(nsh);
  assert.equal(calls().at(-1).rust, 'new');
});

test('parallel commits reuse a single run and ignore unrelated repositories', async t => {
  const { harness, nsh, rust, git, parent, stage, commit, calls } = await fixture(t);
  stage(nsh, 'test/nsh.txt', 'pause');
  stage(rust, 'README.md', 'NSHM');
  await Promise.all([commit(nsh), commit(rust)]);
  assert.equal(calls().length, 1);
  git(nsh, 'remote', 'set-url', 'origin', 'https://github.com/another/project');
  assert.equal(nshSources(harness, parent, nsh), undefined);
  assert.equal(nshSources(harness, parent, parent), undefined);
  assert.deepEqual(nshSources(harness, parent, harness).roots, { harness, rust });
});

test('documentation, Skill and keyword edits share one knowledge check without native tools', async t => {
  const { harness, nsh, rust, stage, git, commit, calls, nativeTools } = await fixture(t);
  const catalog = JSON.parse(git(harness, 'show', ':scripts/catalog.json'));
  catalog.externalPacks.nsh.keywords = ['NSHM'];
  stage(harness, 'scripts/catalog.json', JSON.stringify(catalog));
  stage(nsh, '.agents/skills/adapter/SKILL.md', 'NSH module');
  stage(nsh, '.agents/skills/adapter/references/task-guides.json', '[]');
  stage(nsh, '.agents/skills/adapter/references/guide.md', 'NSHM');
  stage(rust, 'pack.json', JSON.stringify({ capabilities: [{ id: 'adapter', keywords: ['new'] }] }));
  await commit(harness);
  await commit(nsh);
  await commit(rust);
  assert.deepEqual(calls().map(c => c.mode), ['knowledge']);
  assert.deepEqual(calls()[0].changes.map(c => c.id).sort(), ['harness', 'nsh', 'nsh', 'nsh', 'rust']);
  assert.match(calls()[0].changes.find(c => c.id === 'rust').before, /old/u);
  assert.equal(nativeTools(), false);
});

test('knowledge inputs reuse unchanged trees and rebuild a damaged runner before execution', async t => {
  const { harness, nsh, stage, commit, calls } = await fixture(t);
  const source = path.join(harness, '.git/bifang-nsh-check/knowledge-cache/harness/test/nsh-regression.test.mjs');
  stage(nsh, 'README.md', 'one');
  await commit(nsh);
  assert.deepEqual(calls()[0].origins.reused, []);
  stage(nsh, 'README.md', 'two');
  await commit(nsh);
  assert.deepEqual(calls()[1].origins.reused, ['harness', 'rust']);
  assert.deepEqual(calls()[1].origins.refreshed, ['nsh']);
  fs.writeFileSync(source, 'throw Error("stale runner");');
  stage(nsh, 'README.md', 'three');
  await commit(nsh);
  assert.deepEqual(calls()[2].origins.reused, ['rust']);
  assert.equal(fs.readFileSync(source, 'utf8'), runner);
  stage(nsh, 'docs/fail.md', 'bad');
  await assert.rejects(commit(nsh), /提交已拦截/u);
  await assert.rejects(commit(nsh), /提交已拦截/u);
  assert.equal(calls().length, 5);
  assert.deepEqual(calls()[4].origins.reused, ['harness', 'nsh', 'rust']);
});

test('an edited guide reuses unrelated files and falls back to Git if text cannot reproduce the blob',
  { skip: process.platform === 'win32' }, async t => {
    const { harness, nsh, stage, commit } = await fixture(t);
    const pack = path.join(harness, '.git/bifang-nsh-check/knowledge-cache/packs/snapshots/knowledge/bifang-skills-for-nsh');
    const stable = path.join(pack, 'test/nsh.txt');
    const guide = path.join(pack, 'README.md');
    stage(nsh, 'README.md', 'before');
    await commit(nsh);
    fs.utimesSync(stable, 1, 1);
    stage(nsh, 'README.md', '暂存内容\n');
    fs.writeFileSync(path.join(nsh, 'README.md'), 'not staged');
    await commit(nsh);
    assert.equal(fs.readFileSync(guide, 'utf8'), '暂存内容\n');
    assert.equal(fs.statSync(stable).mtimeMs, 1000);
    const binary = Buffer.from([0xff, 0x0a]);
    stage(nsh, 'README.md', binary);
    await commit(nsh);
    assert.deepEqual(fs.readFileSync(guide), binary);
    assert.notEqual(fs.statSync(stable).mtimeMs, 1000);
  });

test('the knowledge worker reads exact batched blobs, rechecks origins and cannot exit without a report', async t => {
  const { harness, nsh, stage, git, commit, calls } = await fixture(t);
  const previous = '第一行\n包含中文和空行\n\n';
  stage(nsh, 'docs/a.md', previous);
  stage(nsh, 'docs/b.md', 'two');
  await commit(nsh);
  stage(nsh, 'docs/a.md', '二\n');
  stage(nsh, 'docs/b.md', '');
  stage(nsh, 'docs/pause.md', 'NSH');
  const url = git(harness, 'remote', 'get-url', 'origin');
  const rejected = assert.rejects(commit(nsh), /Harness 仓库与源码登记不一致/u);
  for (let i = 0; i < 150 && calls().length < 2; i++) await delay(50);
  git(harness, 'remote', 'set-url', 'origin', 'https://github.com/another/harness');
  await rejected;
  git(harness, 'remote', 'set-url', 'origin', url);
  const changes = calls()[1].changes.filter(change => change.status === 'M');
  assert.deepEqual(changes.map(({ before, after }) => [before, after]), [[previous, '二\n'], ['two', '']]);
  git(nsh, 'rm', '--cached', 'docs/pause.md');
  stage(nsh, 'docs/exit.md', 'NSH');
  await assert.rejects(commit(nsh), /提交已拦截/u);
  assert.equal(JSON.parse(fs.readFileSync(path.join(harness, '.git/bifang-nsh-check/last.json'))).passed, false);
});

test('the same staged tree needs fresh checks for a different documentation delta', async t => {
  const { nsh, stage, git, commit, calls } = await fixture(t);
  stage(nsh, 'README.md', 'old');
  await commit(nsh);
  stage(nsh, 'README.md', 'new');
  fs.writeFileSync(path.join(nsh, 'README.md'), 'unstaged');
  await commit(nsh);
  const tree = git(nsh, 'write-tree');
  git(nsh, 'update-ref', 'HEAD', git(nsh, 'rev-parse', 'HEAD~2'));
  assert.equal(git(nsh, 'write-tree'), tree);
  await commit(nsh);
  assert.equal(calls().length, 3);
  assert.deepEqual(calls()[1].changes, [{ id: 'nsh', file: 'README.md', status: 'M', before: 'old', after: 'new' }]);
  assert.equal(calls()[2].changes[0].status, 'A');
});

test('prepared pins survive packed refs, reject changed bytes or a moved peer, and repair on retry',
  { skip: process.platform === 'win32' }, async t => {
    const { harness, nsh, peer, stage, git, commit, calls } = await fixture(t, true);
    const state = path.join(harness, '.git/bifang-nsh-check');
    const copy = path.join(state, 'knowledge-cache/packs/snapshots/knowledge/bifang-skills-for-go-server/test/nsh.txt');
    assert.equal(fs.readFileSync(copy, 'utf8'), 'base');
    const file = path.join(nsh, '.git/bifang-nsh-check/sources.json');
    const config = JSON.parse(fs.readFileSync(file));
    const pin = config.origins[peer];
    assert.equal(pin.files.commit, git(peer, 'rev-parse', 'HEAD'));
    pin.files.manifest = 'bad cached manifest\0';
    fs.writeFileSync(file, JSON.stringify(config));
    git(peer, 'pack-refs', '--all');
    stage(nsh, 'docs/pause.md', 'NSH');
    const before = git(nsh, 'rev-parse', 'HEAD');
    const blocked = assert.rejects(commit(nsh), /验证期间能力包缓存发生变化/u);
    for (let i = 0; i < 150 && !calls().length; i++) await delay(50);
    const stat = fs.statSync(copy);
    fs.writeFileSync(copy, 'fake');
    fs.utimesSync(copy, stat.atime, stat.mtime);
    await blocked;
    assert.equal(git(nsh, 'rev-parse', 'HEAD'), before);
    assert.equal(JSON.parse(fs.readFileSync(path.join(state, 'last.json'))).passed, false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(state, 'verification/results.json'))).passed, false);
    const moved = assert.rejects(commit(nsh), /回归期间源码/u);
    for (let i = 0; i < 150 && calls().length < 2; i++) await delay(50);
    assert.equal(fs.readFileSync(copy, 'utf8'), 'base');
    stage(peer, 'test/nsh.txt', 'next');
    await commit(peer);
    await moved;
    assert.equal(git(nsh, 'rev-parse', 'HEAD'), before);
    await commit(nsh);
    assert.equal(calls().at(-1)['go-server'], 'next');
    assert.equal(fs.readFileSync(copy, 'utf8'), 'next');
  });

test('a knowledge receipt cannot authorize the same tree when its base lacks a script', async t => {
  const { nsh, stage, git, commit, calls, nativeTools } = await fixture(t);
  stage(nsh, 'README.md', 'NSH');
  await commit(nsh);
  const tree = git(nsh, 'write-tree');
  git(nsh, 'rm', '--cached', 'test/nsh.txt');
  const base = git(nsh, 'commit-tree', git(nsh, 'write-tree'), '-m', 'Base without test');
  git(nsh, 'update-ref', 'HEAD', base);
  git(nsh, 'add', 'test/nsh.txt');
  assert.equal(git(nsh, 'write-tree'), tree);
  await commit(nsh);
  assert.deepEqual(calls().map(c => c.mode), ['knowledge', 'full']);
  assert(nativeTools());
});

test('a staged peer script forces full checks even for a docs commit, then full success covers remaining docs', async t => {
  const { harness, nsh, rust, stage, commit, calls, nativeTools } = await fixture(t);
  stage(harness, 'GUIDE.md', 'NSH');
  stage(nsh, 'README.md', 'NSH');
  stage(rust, '.agents/skills/bifang-rust-core/scripts/workspace.mjs', 'export const change = 1;');
  await commit(harness);
  await commit(rust);
  await commit(nsh);
  assert.deepEqual(calls().map(c => c.mode), ['full']);
  assert(nativeTools());
});

test('templates, renames, configuration, dependencies and mixed index edits must run full checks', async t => {
  const { harness, nsh, rust, stage, git, commit, calls } = await fixture(t);
  const template = '.agents/skills/adapter/assets/template/README.md';
  stage(nsh, template, 'template');
  await commit(nsh);
  git(nsh, 'mv', template, 'README.md');
  await commit(nsh);
  stage(nsh, '.agents/skills/adapter/references/creation-form.json', '{}');
  await commit(nsh);
  stage(rust, 'Cargo.lock', 'lockfile');
  await commit(rust);
  stage(nsh, 'pack.json', JSON.stringify({ capabilities: [{ id: 'adapter', keywords: ['new'], requires: ['rust.core'] }] }));
  await commit(nsh);
  const catalog = JSON.parse(git(harness, 'show', ':scripts/catalog.json'));
  Object.assign(catalog.externalPacks.nsh, { keywords: ['new'], creation: { order: 2 } });
  stage(harness, 'scripts/catalog.json', JSON.stringify(catalog));
  await commit(harness);
  assert.deepEqual(calls().map(c => c.mode), Array(6).fill('full'));
});

test('knowledge failure blocks a staged change and commit --only ignores other staged code', async t => {
  const { nsh, stage, git, commit, calls, nativeTools } = await fixture(t);
  const head = git(nsh, 'rev-parse', 'HEAD');
  stage(nsh, 'docs/incomplete.md', 'NSH');
  await assert.rejects(commit(nsh), /缺少检索与加载验证范围/u);
  git(nsh, 'rm', 'docs/incomplete.md', '--cached');
  stage(nsh, 'docs/fail.md', 'NSH');
  fs.unlinkSync(path.join(nsh, 'docs/fail.md'));
  await assert.rejects(commit(nsh), /提交已拦截/u);
  assert.equal(git(nsh, 'rev-parse', 'HEAD'), head);
  assert.equal(git(nsh, 'show', ':docs/fail.md'), 'NSH');
  git(nsh, 'add', '-u');
  stage(nsh, 'test/nsh.txt', 'changed');
  stage(nsh, 'README.md', 'NSH');
  await commit(nsh, '--only', '--', 'README.md');
  assert.equal(git(nsh, 'diff', '--cached', '--name-only'), 'test/nsh.txt');
  assert.equal(nativeTools(), false);
  await commit(nsh);
  assert.deepEqual(calls().map(c => c.mode), ['knowledge', 'knowledge', 'knowledge', 'full']);
});
