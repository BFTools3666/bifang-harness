import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { assertFields, readCatalog, readJson, validateCatalog } from './catalog.mjs';
import { digest, jsonBytes, ordinaryPath } from './lifecycle-io.mjs';
import { orderCapabilities } from './selection.mjs';

const runGit = promisify(execFile);
const oid = /^[a-f0-9]{40}$/u;
const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
// Git commands here address cache repositories, even when Harness is invoked from another Git process.
for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX']) delete gitEnv[key];
const gitOptions = {
  encoding: 'utf8',
  timeout: 60_000,
  env: gitEnv,
};

export function packCache(override) {
  return path.resolve(override ?? process.env.BIFANG_PACKS_CACHE ??
    path.join(os.homedir(), '.cache', 'bifang-harness', 'packs'));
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
  }).sort((a, b) => a.id.localeCompare(b.id));
}

function currentSources(cache) {
  const file = ordinaryPath(cache, 'current.json');
  if (!fs.existsSync(file)) return undefined;
  const lock = readJson(file);
  assertFields(lock, ['schemaVersion', 'sources'], file);
  if (lock.schemaVersion !== 1) throw new Error('无法读取该版本的能力包清单，请运行 packs sync');
  if (!Array.isArray(lock.sources)) throw new Error('无法读取能力包提交，请运行 packs sync');
  return lock.sources;
}

const packDir = id => 'bifang-skills-for-' + id;
const snapshotDir = (cache, sources) => ordinaryPath(cache, 'snapshots/' + digest(sources));

function verifyCheckout(directory, source) {
  const cwd = ordinaryPath(directory, packDir(source.id));
  const gitArgs = ['-C', cwd, '-c', 'core.autocrlf=false'];
  const head = execFileSync('git', [...gitArgs, 'rev-parse', '--verify', 'HEAD'], { ...gitOptions, stdio: 'pipe' });
  const edits = execFileSync('git', [...gitArgs, 'status', '--porcelain=v1', '--untracked-files=all'],
    { ...gitOptions, stdio: 'pipe' });
  if (head.trim() !== source.commit || edits.trim()) {
    throw new Error('能力包缓存发生改动：' + cwd + '。可用 --cache-dir 在新目录同步');
  }
}

export function openPackCatalog(cache, registry, pins) {
  const requested = pins ?? currentSources(cache);
  if (!requested) throw new Error('尚未同步远端能力包，请先运行 packs sync');
  const sources = checkedSources(registry, requested, pins === undefined);
  const directory = snapshotDir(cache, sources);
  if (!fs.existsSync(directory)) {
    throw new Error(pins ? '项目锁定的能力包版本未缓存，请运行 packs restore --root <项目根>'
      : '已登记的能力包缓存缺失，请运行 packs sync');
  }
  for (const source of sources) verifyCheckout(directory, source);
  return readCatalog(directory, sources);
}

export async function packStatus(cache, registry, pins) {
  const current = pins === undefined ? currentSources(cache) : undefined;
  const cached = current && fs.existsSync(snapshotDir(cache, current)) ? current : [];
  const installed = new Map((pins ?? cached).map(source => [source.id, source]));
  return Promise.all(registry.map(async source => {
    const entry = installed.get(source.id);
    const local = entry?.url === source.url && entry.branch === source.branch && oid.test(entry.commit) ? entry.commit : null;
    try {
      const ref = 'refs/heads/' + source.branch;
      const { stdout } = await runGit('git', ['ls-remote', '--exit-code', '--refs', source.url, ref], gitOptions);
      const [commit, matched] = stdout.trim().split('\t');
      if (!oid.test(commit) || matched !== ref) throw new Error('Git 返回了无效的分支引用');
      return { ...source, installed: local, latest: commit,
        status: local === commit ? 'current' : local ? 'update-available' : 'missing' };
    } catch (error) {
      return { ...source, installed: local, latest: null, status: 'unreachable',
        error: error.stderr?.trim() || error.message };
    }
  }));
}

async function fetchPack(stage, source) {
  const directory = path.join(stage, packDir(source.id));
  try {
    await runGit('git', ['init', '--quiet', directory], gitOptions);
    const args = ['-C', directory, '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=' + path.join(directory, '.git', 'disabled-hooks')];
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

async function cacheSnapshot(cache, sources) {
  const directory = snapshotDir(cache, sources);
  if (fs.existsSync(directory)) {
    for (const source of sources) verifyCheckout(directory, source);
    validateSnapshot(directory, sources);
    return;
  }
  fs.mkdirSync(path.dirname(directory), { recursive: true });
  const stage = fs.mkdtempSync(path.join(path.dirname(directory), '.incoming-'));
  try {
    const results = await Promise.allSettled(sources.map(source => fetchPack(stage, source)));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    validateSnapshot(stage, sources);
    try {
      fs.renameSync(stage, directory);
    } catch (error) {
      if (!fs.existsSync(directory)) throw error;
      for (const source of sources) verifyCheckout(directory, source);
      validateSnapshot(directory, sources);
    }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

export async function syncPacks(cache, registry, pins) {
  let sources;
  if (pins !== undefined) {
    sources = checkedSources(registry, pins);
  } else {
    const checks = await packStatus(cache, registry);
    const failures = checks.filter(entry => entry.status === 'unreachable');
    if (failures.length) throw new Error(failures.map(entry => entry.id + '：' + entry.error).join('\n'));
    sources = checkedSources(registry, checks.map(({ id, url, branch, latest }) => ({ id, url, branch, commit: latest })), true);
  }
  await cacheSnapshot(cache, sources);
  if (pins !== undefined) return { status: 'restored', sources };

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
