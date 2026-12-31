import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readPackRegistry } from '../scripts/catalog.mjs';
import { digest, fileRecords, readEntry, walk } from '../scripts/lifecycle-io.mjs';
import { openCurrentRustCatalog, openPackCatalog } from '../scripts/pack-sources.mjs';
import { createLogoFixture } from './logo-fixture.mjs';

const harnessRoot = fileURLToPath(new URL('../', import.meta.url));
const governance = ['git', 'qa', 'release', 'version'];
const governanceRemotes = governance.map(id => ({ id, url: 'https://github.com/fixture/bifang-skills-for-' + id, branch: 'main' }));
const fixtureRegistry = [...readPackRegistry().filter(source => !governance.includes(source.id)), ...governanceRemotes];
const reactEntries = ['http-service', 'api-contract', 'api-documentation', 'i18n', 'auth-session',
  'access-control', 'write-recovery', 'event-stream'];

function write(root, relative, bytes) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}

function fixture(t) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-pack-sources-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const config = path.join(scratch, 'gitconfig');
  const cache = path.join(scratch, 'cache');
  const marker = path.join(scratch, 'hook-ran');
  const harnessCopy = path.join(scratch, 'harness');
  for (const name of ['scripts', '.agents', 'AGENTS.md', 'CAPABILITIES.md', 'README.md', 'WORKFLOWS.md']) {
    fs.cpSync(path.join(harnessRoot, name), path.join(harnessCopy, name), { recursive: true });
  }
  const engine = path.join(harnessCopy, 'scripts/harness.mjs');
  const catalog = JSON.parse(fs.readFileSync(path.join(harnessCopy, 'scripts/catalog.json'), 'utf8'));
  for (const { id, ...repository } of governanceRemotes) Object.assign(catalog.externalPacks[id], repository);
  write(harnessCopy, 'scripts/catalog.json', JSON.stringify(catalog));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' };
  // Only the fixture's local remotes may serve its synthetic revisions.
  delete env.GIT_CONFIG_COUNT;

  function run(bin, args, settings = {}) {
    return spawnSync(bin, args, { cwd: scratch, env, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, ...settings });
  }
  function git(...args) {
    const result = run('git', args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  function commit(directory) {
    git('-C', directory, 'add', '--all');
    git('-C', directory, '-c', 'user.name=Skill Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '--quiet', '-m', 'Fixture snapshot');
    return git('-C', directory, 'rev-parse', 'HEAD');
  }
  function engineRun(args, settings) {
    const options = args.includes('--cache-dir') ? args : [...args, '--cache-dir', cache];
    return run(process.execPath, [engine, ...options], settings);
  }
  function harness(...args) {
    const result = engineRun(args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  function worktree({ id }) {
    return path.join(scratch, 'remotes', id);
  }
  function serverHook(directory, version) {
    write(directory, 'workspace.mjs', "import fs from 'node:fs';\n" +
      "import path from 'node:path';\n" +
      "fs.writeFileSync(" + JSON.stringify(marker) + ", 'hook imported');\n" +
      "export function initialize({root}) { fs.writeFileSync(path.join(root, 'product.txt'), 'product'); }\n" +
      "export function version() { return '0.1.0'; }\n" +
      "export function detect() { return null; }\n" +
      "export function check() { return {status: " + JSON.stringify(version) + ", " +
      "unit: {cwd: '.', command: 'node', args: ['--test'], reporter: 'tap'}}; }\n");
  }

  const initial = new Map();
  for (const { id, url, branch } of fixtureRegistry) {
    const directory = worktree({ id });
    git('init', '--quiet', '--initial-branch=' + branch, directory);
    git('config', '--file', config, '--add', 'url.' + pathToFileURL(directory).href + '.insteadOf', url);
    if (governance.includes(id)) {
      const parent = process.env.BIFANG_TEST_PACKS_DIR ?? path.join(harnessRoot, '..');
      const source = path.resolve(parent, 'bifang-skills-for-' + id);
      fs.cpSync(path.join(source, '.agents'), path.join(directory, '.agents'), { recursive: true });
      const manifest = JSON.parse(fs.readFileSync(path.join(source, 'pack.json'), 'utf8'));
      write(directory, 'pack.json', JSON.stringify({ ...manifest, repository: { url, branch } }));
      initial.set(id, commit(directory));
      continue;
    }
    const entries = id === 'react' ? reactEntries : [id === 'rust-server' ? 'adapter' : id === 'rust' ? 'core' : 'demo'];
    const capabilities = entries.map(name => {
      const slug = id + '-' + name;
      const skill = '.agents/skills/' + slug + '/SKILL.md';
      const rustUrl = fixtureRegistry.find(repo => repo.id === 'rust').url + '/blob/main/.agents/skills/rust-core/SKILL.md';
      const reference = id === 'rust-server' ? '\n[Shared Rust Core](' + rustUrl + ')\n' : '';
      write(directory, skill, '---\nname: ' + slug + '\ndescription: Use ' + slug + ' for this fixture.\n---\n# Skill\n' + reference);
      return { id: id + '.' + name, title: slug, phase: id === 'rust' ? 'prepare' : 'implement', skill,
        ...(id === 'rust-server' ? { projectEntry: true, memberSuffix: 'server', workspaceLayout: 'flat', keywords: ['SQLite'],
          requires: ['rust.core'],
          hooks: { initialize: 'workspace.mjs', check: 'workspace.mjs', detect: 'workspace.mjs', version: 'workspace.mjs' } } : {}) };
    });
    write(directory, 'pack.json', JSON.stringify({ schemaVersion: 1, id, title: id, repository: { url, branch }, capabilities }));
    if (id === 'rust-server') serverHook(directory, 'initial');
    initial.set(id, commit(directory));
  }
  return { scratch, cache, marker, initial, harness, engineRun, env, git, commit, serverHook, server: worktree({ id: 'rust-server' }) };
}

test('the private knowledge cache reuses verified pins, repairs damage and never updates the project cache', t => {
  const { scratch, cache, initial, env, server, commit } = fixture(t);
  const cwd = path.join(scratch, 'harness');
  const packs = path.join(scratch, 'knowledge-cache/packs');
  const prepare = (damage = false) => {
    const pins = fixtureRegistry.map(source => ({ ...source, commit: initial.get(source.id) }));
    const code = `
      import { readPackRegistry } from './scripts/catalog.mjs';
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import { prepareKnowledgePacks, knowledgeViews, openPackCatalog, verifyKnowledgePacks } from './scripts/pack-sources.mjs';
      const cache = process.argv[1];
      const registry = readPackRegistry();
      const { reused, refreshed, catalog } = await prepareKnowledgePacks(cache, registry, JSON.parse(process.argv[2]), { 'rust-server': process.argv[4] });
      const pins = catalog.packSources.filter(s => s.id === 'nsh');
      const { scoped, restored } = knowledgeViews(cache, registry, pins);
      const views = [openPackCatalog(scoped, registry), openPackCatalog(restored, registry, pins)];
      await verifyKnowledgePacks(cache, catalog.packSources);
      if (process.argv[3] === 'damage') {
        fs.writeFileSync(catalog.capabilities.get('nsh.demo').skill, 'damaged');
        await assert.rejects(verifyKnowledgePacks(cache, catalog.packSources), /验证期间能力包缓存发生变化/u);
      }
      console.log(JSON.stringify({ reused, refreshed, views: views.map(v => v.packSources) }));
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', code, packs, JSON.stringify(pins), damage ? 'damage' : 'clean', server],
      { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const { reused, refreshed, views } = JSON.parse(result.stdout);
    assert.equal(reused.length + refreshed.length, pins.length);
    for (const view of views) assert.deepEqual(view, pins.filter(source => source.id === 'nsh'));
    return refreshed;
  };
  assert.equal(prepare().length, initial.size);
  const root = path.join(packs, 'snapshots/knowledge');
  const skill = path.join(root, 'bifang-skills-for-nsh/.agents/skills/nsh-demo/SKILL.md');
  const original = fs.readFileSync(skill, 'utf8');
  const first = fs.statSync(skill);
  assert.deepEqual(prepare(), []);
  assert.equal(fs.statSync(skill).ino, first.ino);
  write(server, 'README.md', 'a new snapshot');
  initial.set('rust-server', commit(server));
  write(server, 'README.md', 'unstaged');
  assert.deepEqual(prepare(), ['rust-server']);
  const copy = path.join(root, 'bifang-skills-for-rust-server/README.md');
  assert.equal(fs.readFileSync(copy, 'utf8'), 'a new snapshot');
  assert.equal(fs.readFileSync(path.join(server, 'README.md'), 'utf8'), 'unstaged');
  if (process.platform !== 'win32') {
    const stat = fs.statSync(copy);
    fs.writeFileSync(copy, 'a bad snapshot');
    fs.utimesSync(copy, stat.atime, stat.mtime);
    assert.equal(fs.statSync(copy).size, stat.size);
    assert.deepEqual(prepare(), ['rust-server']);
    assert.equal(fs.readFileSync(copy, 'utf8'), 'a new snapshot');
    fs.chmodSync(copy, 0o755);
    assert.deepEqual(prepare(), ['rust-server']);
    assert.equal(fs.statSync(copy).mode & 0o111, 0);
    fs.writeFileSync(path.join(path.dirname(copy), 'extra.md'), 'unknown');
    assert.deepEqual(prepare(), ['rust-server']);
  }
  assert.equal(fs.statSync(skill).mtimeMs, first.mtimeMs);
  assert.deepEqual(prepare(true), []);
  fs.rmSync(path.join(root, 'bifang-skills-for-rust'), { recursive: true });
  fs.writeFileSync(path.join(packs, 'current.json'), 'broken');
  assert.deepEqual(prepare(), ['nsh', 'rust']);
  assert.equal(fs.readFileSync(skill, 'utf8'), original);
  assert.equal(fs.existsSync(path.join(cache, 'current.json')), false);
  assert.deepEqual(fs.readdirSync(path.join(packs, 'snapshots')), ['knowledge']);
});

test('registered Git sources sync atomically and projects keep using their adopted revisions', t => {
  const { scratch, cache, marker, initial, harness, engineRun, env, commit, serverHook, server } = fixture(t);
  const root = path.join(scratch, 'sample_project');
  const request = path.join(scratch, 'request.json');
  write(scratch, 'request.json', JSON.stringify({
    projectId: 'sample_project', nameZh: '夹具', nameEn: 'Fixture', owner: 'Tester', targetPlatforms: ['server'],
    ...createLogoFixture(scratch),
  }));
  assert.match(engineRun(['map']).stderr, /packs sync/u);
  assert.ok(harness('packs', 'status').packs.every(pack => pack.status === 'missing'));
  assert.equal(harness('packs', 'sync').sources.length, fixtureRegistry.length);
  assert.ok(!fs.existsSync(marker), 'catalog validation must not run pack hooks');
  assert.ok(harness('packs', 'status').packs.every(pack => pack.status === 'current'));
  const matches = harness('discover', '--query', 'sqlite', '--pack', 'rust-server').matches;
  assert.deepEqual(matches.map(item => item.id), ['rust-server.adapter']);

  const created = harness('create', '--root', root, '--request', request, '--select', 'rust-server.adapter', '--apply');
  assert.equal(created.verified[0].status, 'initial');
  assert.ok(fs.existsSync(marker));
  const selection = path.join(root, '.harness/bifang/capabilities.json');
  const selectionArgs = ['load', '--selection', selection];
  const loadAdapter = steps => steps.find(step => step.id === 'rust-server.adapter');
  const first = loadAdapter(harness(...selectionArgs).steps);
  assert.equal(first.source.commit, initial.get('rust-server'));
  assert.equal(first.source.url.includes('/blob/' + first.source.commit + '/'), true);
  assert.equal(first.resources[0].url.includes('/blob/' + initial.get('rust') + '/'), true);
  assert.ok(fs.existsSync(first.resources[0].file));

  const manifest = JSON.parse(fs.readFileSync(path.join(server, 'pack.json'), 'utf8'));
  manifest.capabilities[0].requires = ['rust.missing'];
  write(server, 'pack.json', JSON.stringify(manifest));
  const invalid = commit(server);
  let current = harness('packs', 'status').packs.find(pack => pack.id === 'rust-server');
  assert.equal(current.status, 'update-available');
  assert.equal(current.latest, invalid);
  assert.match(engineRun(['packs', 'sync']).stderr, /rust\.missing/u);
  assert.equal(loadAdapter(harness('load', '--select', 'rust-server.adapter').steps).source.commit, first.source.commit);
  assert.deepEqual(fs.readdirSync(path.join(cache, 'snapshots')).filter(name => name.startsWith('.incoming-')), []);

  manifest.capabilities[0].requires = ['rust.core'];
  write(server, 'pack.json', JSON.stringify(manifest));
  serverHook(server, 'updated');
  const latest = commit(server);
  assert.equal(harness('packs', 'sync').sources.find(pack => pack.id === 'rust-server').commit, latest);
  current = harness('packs', 'status', '--root', root).packs.find(pack => pack.id === 'rust-server');
  assert.equal(current.status, 'update-available');
  assert.equal(current.installed, first.source.commit);
  assert.equal(loadAdapter(harness(...selectionArgs).steps).source.commit, first.source.commit);
  assert.equal(harness('verify', '--root', root).evidence[0].status, 'initial');

  const freshCache = ['--cache-dir', path.join(scratch, 'other-cache')];
  assert.match(engineRun(['load', '--root', root, ...freshCache]).stderr, /packs restore/u);
  assert.equal(harness('packs', 'restore', '--root', root, ...freshCache).status, 'restored');
  assert.equal(loadAdapter(harness('load', '--root', root, ...freshCache).steps).source.commit, first.source.commit);
  assert.match(engineRun(['map', ...freshCache]).stderr, /packs sync/u);
  const offline = { env: { ...env, GIT_ALLOW_PROTOCOL: '' } };
  assert.equal(engineRun(['packs', 'status'], offline).status, 1);
  assert.equal(engineRun(['load', '--select', 'rust-server.adapter'], offline).status, 0);

  const upgrade = harness('upgrade', '--root', root);
  assert.deepEqual(upgrade.packUpdates.map(({ id, before, after }) => [id, before, after]),
    [['rust-server', first.source.commit, latest]]);
  const applied = harness('upgrade', '--root', root, '--apply', upgrade.sha256);
  assert.equal(applied.status, 'applied');
  assert.equal(applied.verification.adapters[0].status, 'updated');
  assert.equal(applied.verification.inventorySha256, upgrade.after);
  assert.equal(harness('verify', '--root', applied.root).evidence[0].status, 'updated');
  assert.equal(fs.readFileSync(path.join(applied.root, 'product.txt'), 'utf8'), 'product');
});

test('old full snapshots omit retired packs without relaxing project pins or rewriting the cache', t => {
  const { cache, harness } = fixture(t);
  const { sources } = harness('packs', 'sync');
  const removed = ['go-server', 'tauri'].map(id => ({ id, branch: 'main', commit: 'a'.repeat(40),
    url: 'https://github.com/BFTools3666/bifang-skills-for-' + id }));
  const previous = [...sources, ...removed];
  const snapshot = list => path.join(cache, 'snapshots', digest(list));
  fs.renameSync(snapshot(sources), snapshot(previous));
  write(cache, 'current.json', JSON.stringify({ schemaVersion: 1, sources: previous }));
  const map = harness('map', '--format', 'json');
  assert.ok(map.capabilities.some(item => item.id === 'rust-server.adapter'));
  assert.ok(removed.every(source => !map.packs.some(pack => pack.id === source.id)));
  assert.throws(() => openPackCatalog(cache, fixtureRegistry, previous), /能力包版本与 Harness 登记不符/u);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cache, 'current.json'))).sources, previous);
});

test('sync and validate a Windows cache with long checkout paths', { skip: process.platform !== 'win32' }, t => {
  const { scratch, server, commit, engineRun } = fixture(t);
  const leaf = 'fixture-'.repeat(12) + '.txt';
  const relative = path.join('assets', leaf);
  write(server, relative, 'long checkout fixture\n');
  commit(server);

  const cache = path.join(scratch, 'deep-cache-'.repeat(6));
  const synced = engineRun(['packs', 'sync', '--cache-dir', cache]);
  assert.equal(synced.status, 0, synced.stderr);
  const snapshots = path.join(cache, 'snapshots');
  const [snapshot] = fs.readdirSync(snapshots);
  const file = path.join(snapshots, snapshot, 'bifang-skills-for-rust-server', relative);
  assert.ok(file.length > 260);
  assert.equal(fs.readFileSync(file, 'utf8'), 'long checkout fixture\n');

  const validated = engineRun(['validate', '--cache-dir', cache]);
  assert.equal(validated.status, 0, validated.stderr);
  assert.equal(JSON.parse(validated.stdout).valid, true);
});

test('scoped sync resolves prerequisites without contacting unrelated remotes or changing the full cache', t => {
  const { scratch, cache, env, initial, harness, engineRun, git, commit, server } = fixture(t);
  harness('packs', 'sync');
  const fullLock = path.join(cache, 'current.json');
  const full = fs.readFileSync(fullLock, 'utf8');
  const snapshot = path.join(cache, 'snapshots', fs.readdirSync(path.join(cache, 'snapshots'))[0]);
  const unrelatedFile = path.join(snapshot, 'bifang-skills-for-plasmo-extension', 'untracked.txt');
  const requiredFile = path.join(snapshot, 'bifang-skills-for-rust', 'untracked.txt');
  fs.writeFileSync(unrelatedFile, 'unrelated host');
  assert.equal(engineRun(['load', '--select', 'rust-server.adapter']).status, 0);
  assert.match(engineRun(['validate']).stderr, /缓存发生改动.*plasmo-extension/u);
  fs.writeFileSync(requiredFile, 'required dependency');
  assert.match(engineRun(['load', '--select', 'rust-server.adapter']).stderr, /缓存发生改动.*for-rust/u);
  fs.unlinkSync(requiredFile);
  fs.unlinkSync(unrelatedFile);
  const unrelated = path.join(scratch, 'remotes', 'plasmo-extension');
  fs.renameSync(unrelated, unrelated + '-offline');

  const source = path.join(scratch, 'unmanaged');
  const gitCache = ['--cache-dir', path.join(scratch, 'git-cache')];
  git('init', '--quiet', '--initial-branch=master', source);
  const branchSync = ['branch', 'sync', '--root', source, ...gitCache];
  assert.match(engineRun(branchSync).stderr, /packs sync --pack git/u);
  harness('packs', 'sync', '--pack', 'git', ...gitCache);
  assert.equal(harness(...branchSync).status, 'no-remote');

  assert.match(engineRun(['packs', 'sync', '--pack', 'not-registered']).stderr, /未登记的能力包/u);
  const scoped = harness('packs', 'sync', '--pack', 'rust-server');
  assert.equal(scoped.status, 'synced');
  assert.notEqual(scoped.cache, cache);
  const scopedIds = ['git', 'qa', 'release', 'rust', 'rust-server', 'version'];
  assert.deepEqual(scoped.sources.map(source => [source.id, source.commit]), scopedIds.map(id => [id, initial.get(id)]));
  assert.equal(fs.readFileSync(fullLock, 'utf8'), full);
  const useScope = ['--cache-dir', scoped.cache];
  assert.deepEqual(harness('packs', 'status', ...useScope).packs.map(pack => pack.id).sort(), scopedIds);
  const offline = { env: { ...env, GIT_ALLOW_PROTOCOL: '' } };
  assert.equal(openCurrentRustCatalog(cache, fixtureRegistry).packSources.find(source => source.id === 'rust').commit,
    initial.get('rust'));
  const currentRust = harness('packs', 'sync', '--pack', 'rust');
  const hostCatalog = openCurrentRustCatalog(scoped.cache, fixtureRegistry);
  assert.deepEqual(hostCatalog.packSources, currentRust.sources);
  const load = ['load', '--select', 'rust-server.adapter', ...useScope];
  const loaded = engineRun(load, offline);
  assert.equal(loaded.status, 0, loaded.stderr);
  assert.ok(JSON.parse(loaded.stdout).steps.some(step => step.id === 'rust.core'));

  const root = path.join(scratch, 'scoped_project');
  const request = path.join(scratch, 'request.json');
  write(scratch, 'request.json', JSON.stringify({
    projectId: 'scoped_project', nameZh: '定向项目', nameEn: 'Scoped Project', owner: 'Tester', targetPlatforms: ['server'],
    ...createLogoFixture(scratch),
  }));
  assert.equal(harness('create', '--root', root, '--request', request, '--select', 'rust-server.adapter',
    '--apply', ...useScope).status, 'created');
  const inventory = JSON.parse(fs.readFileSync(path.join(root, '.harness/bifang/inventory.json'), 'utf8'));
  assert.deepEqual(inventory.packSources, scoped.sources);
  const skill = fs.readFileSync(path.join(root, '.harness/bifang/skills/rust-server-adapter/SKILL.md'), 'utf8');
  assert.match(skill, /\[Shared Rust Core\]\(\.\.\/rust-core\/SKILL\.md\)/u);
  const verified = engineRun(['verify', '--root', root], offline);
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(JSON.parse(verified.stdout).evidence[0].status, 'initial');

  const qa = path.join(scratch, 'remotes', 'qa');
  fs.appendFileSync(path.join(qa, '.agents/skills/bifang-qa/SKILL.md'), '\nNew QA guidance\n');
  const reference = '.agents/skills/bifang-qa/references/async-consistency.md';
  fs.appendFileSync(path.join(qa, reference), '\nNew async checks\n');
  const latestQa = commit(qa);
  assert.deepEqual(harness('packs', 'sync', '--pack', 'qa').sources.map(source => source.id), ['qa']);
  assert.equal(harness('discover', '--pack', 'qa', '--query', '验收').matches[0].id, 'qa.verify');
  assert.equal(harness('load', '--select', 'qa.verify').steps[0].source.commit, latestQa);
  function testerCommit(...args) {
    const result = engineRun(['load', '--role', 'tester', '--task', '异步验收', ...args], offline);
    assert.equal(result.status, 0, result.stderr);
    const plan = JSON.parse(result.stdout);
    const guide = plan.taskGuides.find(g => g.capability === 'qa.verify');
    assert.ok(guide.file.endsWith('async-consistency.md'));
    assert.equal(guide.content.includes('New async checks'), !args.includes('--root'));
    if (args.includes('--root')) assert.ok(guide.file.startsWith(path.join(root, '.harness', 'bifang') + path.sep));
    return plan.steps.find(step => step.id === 'qa.verify').source.commit;
  }
  assert.equal(testerCommit(), latestQa);
  assert.equal(testerCommit('--root', root, '--focus', 'rust-server.adapter'), initial.get('qa'));

  const manifest = JSON.parse(fs.readFileSync(path.join(server, 'pack.json'), 'utf8'));
  manifest.capabilities[0].requires = ['rust.missing'];
  write(server, 'pack.json', JSON.stringify(manifest));
  commit(server);
  assert.match(engineRun(['packs', 'sync', ...useScope]).stderr, /rust\.missing/u);
  assert.equal(engineRun(load, offline).stdout, loaded.stdout);
  assert.equal(fs.readFileSync(fullLock, 'utf8'), full);
  assert.deepEqual(fs.readdirSync(path.join(cache, 'snapshots')).filter(name => name.startsWith('.incoming-')), []);
});

test('a pre-extraction inventory requires upgrade to adopt all four governance pins', t => {
  const { scratch, env, harness, engineRun } = fixture(t);
  const scoped = harness('packs', 'sync', '--pack', 'rust-server');
  const useScope = ['--cache-dir', scoped.cache];
  const root = path.join(scratch, 'legacy_project');
  const request = path.join(scratch, 'request.json');
  write(scratch, 'request.json', JSON.stringify({
    projectId: 'legacy_project', nameZh: '旧工程层', nameEn: 'Legacy Layer', owner: 'Tester', targetPlatforms: ['server'],
    ...createLogoFixture(scratch),
  }));
  harness('create', '--root', root, '--request', request, '--select', 'rust-server.adapter', '--apply', ...useScope);

  const layer = path.join(root, '.harness/bifang');
  const inventoryFile = path.join(layer, 'inventory.json');
  const { sha256, ...legacy } = JSON.parse(fs.readFileSync(inventoryFile, 'utf8'));
  legacy.packSources = legacy.packSources.filter(source => !governance.includes(source.id));
  legacy.active = legacy.active.filter(id => !['release.workflow', 'qa.verify'].includes(id))
    .map(id => id === 'version.project' ? 'workflow.version' : id);
  const map = path.join(layer, 'SKILLS.md');
  fs.writeFileSync(map, fs.readFileSync(map, 'utf8')
    .replace(/^\| `qa\.verify` \|[^\n]*\n/mu, '')
    .replace(/^\| `release\.workflow` \|[^\n]*\n/mu, '')
    .replace('| `version.project` |', '| `workflow.version` |'));
  fs.rmSync(path.join(layer, 'skills/bifang-qa'), { recursive: true });
  fs.rmSync(path.join(layer, 'skills/bifang-release-workflow'), { recursive: true });
  fs.rmSync(path.join(layer, 'skills/bifang-workflow-version/scripts'), { recursive: true });
  legacy.files = fileRecords(new Map([...walk(layer)].filter(([name]) => name !== 'inventory.json')
    .map(([name, file]) => [name, readEntry(file)])));
  const legacySha = digest(legacy);
  write(layer, 'inventory.json', JSON.stringify({ ...legacy, sha256: legacySha }));
  assert.notEqual(legacySha, sha256);

  const legacyCache = ['--cache-dir', path.join(scratch, 'legacy-cache')];
  assert.deepEqual(harness('packs', 'restore', '--root', root, ...legacyCache).sources, legacy.packSources);
  const offline = { env: { ...env, GIT_ALLOW_PROTOCOL: '' } };
  const load = engineRun(['load', '--root', root, ...legacyCache], offline);
  assert.notEqual(load.status, 0);
  assert.match(load.stderr, /需要缺失的能力 git\.release/u);
  assert.equal(JSON.parse(fs.readFileSync(inventoryFile)).sha256, legacySha);

  const synced = harness('packs', 'sync', '--root', root, ...legacyCache);
  assert.deepEqual(synced.sources.map(source => source.id), ['git', 'qa', 'release', 'rust', 'rust-server', 'version']);
  const syncArgs = ['--cache-dir', synced.cache];
  const upgrade = harness('upgrade', '--root', root, ...syncArgs);
  assert.equal(JSON.parse(fs.readFileSync(inventoryFile)).sha256, legacySha);
  const applied = harness('upgrade', '--root', root, '--apply', upgrade.sha256, ...syncArgs);
  assert.equal(applied.status, 'applied');
  const migrated = JSON.parse(fs.readFileSync(path.join(applied.root, '.harness/bifang/inventory.json')));
  assert.deepEqual(migrated.packSources, synced.sources);
  assert.ok(migrated.active.includes('qa.verify'));
  assert.ok(migrated.active.includes('version.project'));
  assert.ok(migrated.active.includes('release.workflow'));
  assert.ok(!migrated.active.includes('workflow.version'));
  const verify = engineRun(['verify', '--root', applied.root, ...syncArgs], offline);
  assert.equal(verify.status, 0, verify.stderr);
  const version = engineRun(['version', '--root', applied.root, '--expect', '0.1.0', ...syncArgs], offline);
  assert.equal(version.status, 0, version.stderr);
  assert.equal(JSON.parse(version.stdout).version, '0.1.0');
});
