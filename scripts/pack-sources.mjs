import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { assertFields, readCatalog, readJson, validateCatalog } from './catalog.mjs';
import { byCodeUnit, digest, jsonBytes, ordinaryPath, walk } from './lifecycle-io.mjs';
import { orderCapabilities } from './selection.mjs';
import { dependencyPacks } from './pack-dependencies.mjs';

const runGit = promisify(execFile);
const oid = /^[a-f0-9]{40}$/u;
const scopesDirectory = '.bifang-pack-scopes';
const cacheGitConfig = ['-c', 'core.autocrlf=false', ...(process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : [])];
const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
// Git commands here address cache repositories, even when Harness is invoked from another Git process.
for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX']) delete gitEnv[key];
export const gitOptions = {
  encoding: 'utf8',
  timeout: 60_000,
  env: gitEnv,
};

export function packCache(override) {
  return path.resolve(override ?? process.env.BIFANG_PACKS_CACHE ??
    path.join(os.homedir(), '.cache', 'bifang-harness', 'packs'));
}

function checkedPackIds(registry, ids) {
  if (!Array.isArray(ids) || !ids.length) throw new Error('请指定至少一个能力包 ID');
  if (new Set(ids).size !== ids.length) throw new Error('请勿重复指定能力包 ID');
  const approved = new Set(registry.map(source => source.id));
  for (const id of ids) {
    if (!approved.has(id)) {
      throw new Error('未登记的能力包：' + id);
    }
  }
  return [...ids].sort();
}

function cacheScope(cache) {
  const directory = path.dirname(cache);
  if (path.basename(directory) !== scopesDirectory) return undefined;
  const root = path.dirname(directory);
  ordinaryPath(root, path.relative(root, cache));
  return { root, ids: path.basename(cache).split('+') };
}

function checkedSources(registry, sources, complete = false) {
  if (!Array.isArray(sources) || !sources.length || (complete && sources.length !== registry.length)) {
    throw new Error('能力包版本清单不完整，请运行 packs sync');
  }
  const approved = new Map(registry.map(source => [source.id, source]));
  return sources.map(source => {
    assertFields(source, ['id', 'url', 'branch', 'commit'], '能力包版本');
    const entry = approved.get(source.id);
    if (!entry || entry.url !== source.url || entry.branch !== source.branch ||
        typeof source.commit !== 'string' || !oid.test(source.commit)) {
      throw new Error('能力包版本与 Harness 登记不符：' + source.id);
    }
    approved.delete(source.id);
    return { ...entry, commit: source.commit };
  }).sort((a, b) => byCodeUnit(a.id, b.id));
}

export function currentSources(cache) {
  const file = ordinaryPath(cache, 'current.json');
  if (!fs.existsSync(file)) return undefined;
  const lock = readJson(file);
  assertFields(lock, ['schemaVersion', 'sources'], file);
  if (lock.schemaVersion !== 1) throw new Error('无法读取该版本的能力包清单，请运行 packs sync');
  if (!Array.isArray(lock.sources)) throw new Error('无法读取能力包提交，请运行 packs sync');
  return lock.sources;
}

const verifiedCheckouts = new Set();
const checkoutKey = (directory, source) => directory + '\0' + source.id + '\0' + source.commit;
const verifiedKnowledge = new Map();
const packDir = id => 'bifang-skills-for-' + id;
const snapshotDir = (cache, sources) => ordinaryPath(cacheScope(cache)?.root ?? cache, 'snapshots/' + digest(sources));

function verifyCheckout(directory, source) {
  const cwd = ordinaryPath(directory, packDir(source.id));
  const gitArgs = [...cacheGitConfig, '-C', cwd];
  const head = execFileSync('git', [...gitArgs, 'rev-parse', '--verify', 'HEAD'], { ...gitOptions, stdio: 'pipe' });
  // HEAD 不匹配时已可判定改动，无需再跑 status。
  if (head.trim() !== source.commit || execFileSync('git', [...gitArgs, 'status', '--porcelain=v1', '--untracked-files=all'],
    { ...gitOptions, stdio: 'pipe' }).trim()) {
    throw new Error('能力包缓存发生改动：' + cwd + '。可用 --cache-dir 在新目录同步');
  }
}

/** 先读取检出的 .git/HEAD 过滤候选快照，只对提交匹配的目录运行 git 校验。 */
function headMatches(directory, source) {
  const head = path.join(directory, packDir(source.id), '.git', 'HEAD');
  if (!fs.lstatSync(head, { throwIfNoEntry: false })?.isFile()) return false;
  return fs.readFileSync(head, 'utf8').trim() === source.commit;
}

function resolveSnapshot(cache, sources) {
  const exact = snapshotDir(cache, sources);
  if (fs.existsSync(exact)) {
    // 完整快照可以服务单端任务。每个实际依赖必须在读取清单前核对提交和工作树。
    return { directory: exact, verifySource: source => {
      // 同一进程按成员多次打开快照时，每个包只核对一次。
      const key = checkoutKey(exact, source);
      if (verifiedCheckouts.has(key)) return;
      verifyCheckout(exact, source);
      verifiedCheckouts.add(key);
    } };
  }
  const snapshotsRoot = ordinaryPath(cacheScope(cache)?.root ?? cache, 'snapshots');
  if (!fs.existsSync(snapshotsRoot)) return null;
  for (const entry of fs.readdirSync(snapshotsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const candidate = path.join(snapshotsRoot, entry.name);
    if (!sources.every(source => verifiedKnowledge.has(checkoutKey(candidate, source)) || headMatches(candidate, source))) continue;
    try {
      for (const source of sources) {
        if (!verifiedKnowledge.has(checkoutKey(candidate, source))) verifyCheckout(candidate, source);
      }
      return { directory: candidate };
    } catch { /* ignore mismatched snapshot */ }
  }
  return null;
}

export function openPackCatalog(cache, registry, pins, requestedPacks) {
  const scope = cacheScope(cache);
  const requested = pins ?? currentSources(cache);
  if (!requested) throw new Error('尚未同步远端能力包，请先运行 packs sync');
  const sources = checkedSources(registry, requested, pins === undefined && scope === undefined);
  if (pins === undefined && scope && !checkedPackIds(registry, scope.ids).every(id => sources.some(source => source.id === id))) {
    throw new Error('定向能力包版本清单不完整，请运行 packs sync');
  }
  const snapshot = resolveSnapshot(cache, sources);
  if (!snapshot) {
    throw new Error(pins ? '项目锁定的能力包版本未缓存，请运行 packs restore --root <项目根>'
      : '已登记的能力包缓存缺失，请运行 packs sync');
  }
  const catalog = readCatalog(snapshot.directory, sources, { requestedPacks, verifySource: snapshot.verifySource });
  if (pins === undefined && scope) {
    const missing = missingDependencies(catalog, new Map(registry.map(source => [source.id, source])));
    if (missing.length) throw new Error('定向能力包缺少依赖：' + missing.join('、') + '，请运行 packs sync');
  }
  return catalog;
}

function openCurrentPackCatalog(cache, registry, id) {
  const scoped = ordinaryPath(cacheScope(cache)?.root ?? cache, scopesDirectory + '/' + id);
  for (const candidate of fs.existsSync(path.join(scoped, 'current.json')) ? [scoped, cache] : [cache]) {
    if (currentSources(candidate)?.some(source => source.id === id)) return openPackCatalog(candidate, registry, undefined, [id]);
  }
}

export const openCurrentRustCatalog = (cache, registry) => openCurrentPackCatalog(cache, registry, 'rust');
export const openCurrentGitCatalog = (cache, registry) => openCurrentPackCatalog(cache, registry, 'git');
export const openCurrentQaCatalog = (cache, registry) => openCurrentPackCatalog(cache, registry, 'qa');

export async function packStatus(cache, registry, pins) {
  const scope = cacheScope(cache);
  const current = pins === undefined ? currentSources(cache) : undefined;
  const cached = current && fs.existsSync(snapshotDir(cache, current)) ? current : [];
  const installed = new Map((pins ?? cached).map(source => [source.id, source]));
  const tracked = pins
    ? new Set(pins.map(source => source.id))
    : scope ? new Set(current?.map(source => source.id) ?? checkedPackIds(registry, scope.ids)) : undefined;
  return checkPackStatus(tracked ? registry.filter(source => tracked.has(source.id)) : registry, installed);
}

const remoteHeads = new Map();

/** 同一进程内每个远端分支只查询一次，多成员 packs status 共用结果。 */
export function remoteHead(url, branch) {
  const key = url + '\n' + branch;
  if (!remoteHeads.has(key)) {
    remoteHeads.set(key, (async () => {
      const ref = 'refs/heads/' + branch;
      const { stdout } = await runGit('git', ['ls-remote', '--exit-code', '--refs', url, ref], gitOptions);
      const [commit, matched] = stdout.trim().split('\t');
      if (!oid.test(commit) || matched !== ref) throw new Error('Git 返回了无效的分支引用');
      return commit;
    })());
  }
  return remoteHeads.get(key);
}

async function checkPackStatus(sources, installed = new Map()) {
  return Promise.all(sources.map(async source => {
    const entry = installed.get(source.id);
    const local = entry?.url === source.url && entry.branch === source.branch && oid.test(entry.commit) ? entry.commit : null;
    try {
      const commit = await remoteHead(source.url, source.branch);
      return { ...source, installed: local, latest: commit,
        status: local === commit ? 'current' : local ? 'update-available' : 'missing' };
    } catch (error) {
      return { ...source, installed: local, latest: null, status: 'unreachable',
        error: error.stderr?.trim() || error.message };
    }
  }));
}

function findCachedCheckout(snapshotsRoot, source) {
  if (!fs.existsSync(snapshotsRoot)) return null;
  for (const entry of fs.readdirSync(snapshotsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const candidate = path.join(snapshotsRoot, entry.name);
    const cwd = path.join(candidate, packDir(source.id));
    if (!headMatches(candidate, source)) continue;
    try {
      verifyCheckout(candidate, source);
      return cwd;
    } catch { /* ignore mismatched or dirty snapshot */ }
  }
  return null;
}

async function fetchPack(stage, source, snapshotsRoot) {
  const directory = path.join(stage, packDir(source.id));
  const existing = snapshotsRoot && findCachedCheckout(snapshotsRoot, source);
  if (existing) {
    try {
      fs.cpSync(existing, directory, { recursive: true, verbatimSymlinks: true });
      verifyCheckout(stage, source);
      return;
    } catch {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
  try {
    await runGit('git', [...cacheGitConfig, 'init', '--quiet', directory], gitOptions);
    const args = [...cacheGitConfig, '-C', directory, '-c', 'core.hooksPath=' + path.join(directory, '.git', 'disabled-hooks')];
    await runGit('git', [...args, 'fetch', '--quiet', '--depth=1', '--no-tags', '--no-recurse-submodules',
      source.url, source.commit], gitOptions);
    await runGit('git', [...args, 'checkout', '--quiet', '--detach', source.commit], gitOptions);
    verifyCheckout(stage, source);
  } catch (error) {
    throw new Error(source.id + ' 检出失败：' + (error.stderr?.trim() || error.message), { cause: error });
  }
}

function validateSnapshot(directory, sources) {
  const catalog = readCatalog(directory, sources);
  validateCatalog(catalog);
  orderCapabilities(catalog, catalog.capabilities.keys());
}

async function fetchPacks(stage, sources, snapshotsRoot) {
  const results = await Promise.allSettled(sources.map(source => fetchPack(stage, source, snapshotsRoot)));
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
}

function incomingSnapshot(cache) {
  const directory = ordinaryPath(cacheScope(cache)?.root ?? cache, 'snapshots');
  fs.mkdirSync(directory, { recursive: true });
  // mkdtemp adds six characters. On Windows, check out at the same depth as the final SHA-256 directory.
  const prefix = process.platform === 'win32' ? '.incoming-'.padEnd(64 - 6, '0') : '.incoming-';
  return fs.mkdtempSync(path.join(directory, prefix));
}

function publishSnapshot(stage, directory, sources) {
  validateSnapshot(stage, sources);
  try {
    fs.renameSync(stage, directory);
  } catch (error) {
    if (!fs.existsSync(directory)) throw error;
    for (const source of sources) verifyCheckout(directory, source);
    validateSnapshot(directory, sources);
  }
}

async function cacheSnapshot(cache, sources) {
  const directory = snapshotDir(cache, sources);
  if (fs.existsSync(directory)) {
    for (const source of sources) verifyCheckout(directory, source);
    validateSnapshot(directory, sources);
    return;
  }
  const snapshotsRoot = ordinaryPath(cacheScope(cache)?.root ?? cache, 'snapshots');
  const stage = incomingSnapshot(cache);
  try {
    await fetchPacks(stage, sources, snapshotsRoot);
    publishSnapshot(stage, directory, sources);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

async function remoteSources(registry) {
  const checks = await checkPackStatus(registry);
  const failures = checks.filter(entry => entry.status === 'unreachable');
  if (failures.length) throw new Error(failures.map(entry => entry.id + '：' + entry.error).join('\n'));
  return checks.map(({ id, url, branch, latest }) => ({ id, url, branch, commit: latest }));
}

function activateSnapshot(cache, sources) {
  fs.mkdirSync(cache, { recursive: true });
  const stage = fs.mkdtempSync(path.join(cache, '.lock-'));
  try {
    const file = path.join(stage, 'current.json');
    fs.writeFileSync(file, jsonBytes({ schemaVersion: 1, sources }));
    fs.renameSync(file, ordinaryPath(cache, 'current.json'));
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  return { status: 'synced', sources };
}

function missingDependencies(catalog, registry) {
  const loaded = new Set(catalog.packs.map(pack => pack.id));
  const missing = new Set();
  for (const entry of catalog.capabilities.values()) {
    for (const pack of dependencyPacks(entry)) {
      if (!loaded.has(pack) && registry.has(pack)) missing.add(pack);
    }
  }
  return [...missing];
}

async function syncSelectedPacks(cache, registry, ids) {
  const registered = new Map(registry.map(source => [source.id, source]));
  let pending = checkedPackIds(registry, ids);
  let sources = [];
  const snapshotsRoot = ordinaryPath(cacheScope(cache)?.root ?? cache, 'snapshots');
  const stage = incomingSnapshot(cache);
  try {
    // Creation-form choices may mention other packs that the user can opt into later.
    while (pending.length) {
      const next = await remoteSources(pending.map(id => registered.get(id)));
      await fetchPacks(stage, next, snapshotsRoot);
      sources = checkedSources(registry, [...sources, ...next]);
      pending = missingDependencies(readCatalog(stage, sources), registered);
    }
    publishSnapshot(stage, snapshotDir(cache, sources), sources);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  return activateSnapshot(cache, sources);
}

// Compare a local projection directly to the pinned Git blobs, including ignored files and execute bits.
// Windows needs a real checkout for the index modes used by the installed Skill layer.
async function localTree(root, source) {
  const { stdout } = await runGit('git', ['-C', root, 'ls-tree', '-rz', source.commit],
    { ...gitOptions, maxBuffer: 32 * 1024 * 1024 });
  const files = new Map();
  for (const line of stdout.split('\0').slice(0, -1)) {
    const tab = line.indexOf('\t');
    const [mode, type, id] = line.slice(0, tab).split(' ');
    if (!['100644', '100755'].includes(mode) || type !== 'blob') throw new Error('能力包需要普通文件：' + source.id);
    files.set(line.slice(tab + 1), { id, executable: mode === '100755' });
  }
  return directory => {
    if (!fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return false;
    let count = 0;
    try {
      for (const [name, file] of walk(directory)) {
        const entry = files.get(name);
        if (!entry || entry.executable !== Boolean(fs.statSync(file).mode & 0o111)) return false;
        const bytes = fs.readFileSync(file);
        const id = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
        if (id !== entry.id) return false;
        count++;
      }
    } catch { return false; }
    return count === files.size;
  };
}

async function restoreLocalPack(root, source, target) {
  fs.mkdirSync(target);
  const parent = path.dirname(target);
  const env = { ...gitEnv, GIT_DIR: path.join(root, '.git'), GIT_WORK_TREE: target,
    GIT_INDEX_FILE: path.join(parent, '.' + source.id + '.index') };
  await runGit('git', [...cacheGitConfig, '-c', 'core.hooksPath=' + path.join(parent, '.disabled-hooks'),
    'restore', '--source=' + source.commit, '--worktree', '--', '.'], { ...gitOptions, env, cwd: target });
}

async function cleanKnowledgeCheckout(directory, source) {
  const cwd = ordinaryPath(directory, packDir(source.id));
  if (!fs.lstatSync(path.join(cwd, '.git'), { throwIfNoEntry: false })?.isDirectory() || !headMatches(directory, source)) return false;
  try {
    const { stdout } = await runGit('git', [...cacheGitConfig, '-C', cwd, '-c', 'core.fsmonitor=false',
      'status', '--porcelain=v1', '--untracked-files=all', '--ignored'], gitOptions);
    return !stdout.trim();
  } catch { return false; }
}

export async function verifyKnowledgePacks(cache, sources) {
  const directory = ordinaryPath(cache, 'snapshots/knowledge');
  const clean = await Promise.all(sources.map(source => verifiedKnowledge.get(checkoutKey(directory, source))?.()));
  const changed = clean.findIndex(value => !value);
  if (changed >= 0) throw new Error('验证期间能力包缓存发生变化：' + sources[changed].id);
}

function activateKnowledgeView(cache, sources) {
  const file = ordinaryPath(cache, 'current.json');
  const lock = jsonBytes({ schemaVersion: 1, sources });
  if (!fs.existsSync(file) || !fs.readFileSync(file).equals(lock)) activateSnapshot(cache, sources);
}

// The source hook holds its cross-repository lock throughout this private, single-generation cache.
// The normal sync/restore caches and cold regression continue to use immutable snapshot directories.
export async function prepareKnowledgePacks(cache, registry, pins, local = {}) {
  const sources = checkedSources(registry, pins, true);
  const root = ordinaryPath(path.dirname(cache), path.basename(cache));
  if (path.basename(root) !== 'packs' || path.basename(path.dirname(root)) !== 'knowledge-cache') {
    throw new Error('文档检查必须使用独立的能力包缓存');
  }
  const directory = ordinaryPath(root, 'snapshots/knowledge');
  fs.mkdirSync(directory, { recursive: true });
  const reused = [];
  const refreshed = [];
  verifiedKnowledge.clear();
  const results = await Promise.allSettled(sources.map(async source => {
    const target = ordinaryPath(directory, packDir(source.id));
    const localRoot = process.platform !== 'win32' && Object.hasOwn(local, source.id) && local[source.id];
    const matches = localRoot && await localTree(localRoot, source);
    const check = matches ? () => matches(target) : () => cleanKnowledgeCheckout(directory, source);
    if (await check()) reused.push(source.id);
    else {
      fs.rmSync(target, { force: true, recursive: true });
      if (localRoot) {
        await restoreLocalPack(localRoot, source, target);
        if (!check()) throw new Error('能力包检出不一致：' + source.id);
      } else await fetchPack(directory, source);
      refreshed.push(source.id);
    }
    verifiedKnowledge.set(checkoutKey(directory, source), check);
  }));
  const failure = results.find(r => r.status === 'rejected');
  if (failure) throw failure.reason;
  const catalog = openPackCatalog(cache, registry, sources);
  validateCatalog(catalog);
  orderCapabilities(catalog, catalog.capabilities.keys());
  activateKnowledgeView(cache, sources);
  return { catalog, reused: reused.sort(), refreshed: refreshed.sort() };
}

// Logical caches share only verified checkouts. Each lookup still resolves its own selection or lock.
export function knowledgeViews(cache, registry, pins) {
  const view = ids => ordinaryPath(cache, scopesDirectory + '/' + checkedPackIds(registry, ids).join('+'));
  const restored = view(pins.map(source => source.id));
  const scoped = view(['nsh']);
  const selected = openPackCatalog(cache, registry, undefined, ['nsh']).packSources;
  for (const source of pins) {
    if (!selected.some(item => item.id === source.id && item.commit === source.commit)) {
      throw new Error('定向缓存缺少锁定版本：' + source.id);
    }
  }
  openPackCatalog(restored, registry, pins);
  activateKnowledgeView(scoped, selected);
  return { restored, scoped };
}

export async function syncScopedPacks(cache, registry, packIds) {
  const ids = checkedPackIds(registry, packIds);
  const scoped = ordinaryPath(cacheScope(cache)?.root ?? cache, scopesDirectory + '/' + ids.join('+'));
  return { cache: scoped, ...await syncSelectedPacks(scoped, registry, ids) };
}

export async function syncPacks(cache, registry, pins) {
  const scope = cacheScope(cache);
  if (pins === undefined && scope) return syncSelectedPacks(cache, registry, scope.ids);
  const sources = pins === undefined
    ? checkedSources(registry, await remoteSources(registry), true)
    : checkedSources(registry, pins);
  await cacheSnapshot(cache, sources);
  return pins === undefined ? activateSnapshot(cache, sources) : { status: 'restored', sources };
}
