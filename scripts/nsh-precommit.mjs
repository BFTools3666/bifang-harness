// Copied into the three source repositories by the Git Skill. Keep this file self-contained.
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';

const run = promisify(execFile);
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const digest = data => createHash('sha256').update(data).digest('hex');
const log = message => console.error('[pre-commit] NSH ' + message);
const git = (cwd, args, env) => execFileSync('git', args, {
  cwd, env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
}).trimEnd();

const originArgs = ['config', '--local', '--get', 'remote.origin.url'];
const checkout = root => fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory() &&
  fs.lstatSync(path.join(root, '.git'), { throwIfNoEntry: false })?.isDirectory();

function matchesUrl(origin, url) {
  return origin.trim().replace(/^(?:ssh:\/\/)?git@github\.com[:/]/iu, 'https://github.com/')
    .replace(/\.git\/?$/iu, '').toLowerCase() === url.toLowerCase();
}

export function sourceMatches(root, url, env) {
  if (!checkout(root)) return false;
  const origin = spawnSync('git', originArgs, { cwd: root, env, encoding: 'utf8' });
  return origin.status === 0 && matchesUrl(origin.stdout, url);
}

export function relevant(id, file) {
  if (/(?:^|[-_./])nshm?(?:[-_./]|$)/iu.test(file)) return true;
  if (/^(?:Cargo\.(?:toml|lock)|package(?:-lock)?\.json|pnpm-lock\.yaml|rust-toolchain\.toml)$/u.test(file)) return true;
  if (id === 'nsh') return knowledgeFile(file) || /^(?:pack\.json$|\.agents\/|test\/|scripts\/|templates?\/|assets\/|src\/)/u.test(file);
  if (id === 'rust') return /^(?:pack\.json$|\.agents\/skills\/bifang-rust-(?:core|core-review|dependency-review|best-practices|external-process|file-operations)\/|test\/(?:cargo-|framework-core|workspace|lock-policy))/u.test(file);
  if (file === 'scripts/catalog.json' || /^\.agents\/skills\/bifang-workflow-(?:forms|stages|workspace)\//u.test(file)) return true;
  return /^scripts\/(?:catalog|git-capability|harness|knowledge-query|lifecycle-io|managed-layer|pack-dependencies|pack-sources|project-lifecycle|project-scan|script-policy|selection|shared-creation-fields|stage-runner|structure-gate|task-guides|workflow-forms|workspace-[\w-]+)\.mjs$/u.test(file)
    || /^test\/(?:app-update|knowledge-search|local-cargo-dependency|logo-fixture|pack-sources|workspace)\./u.test(file);
}

// Only presentation fields at known schema locations are index changes. Keep nested hook,
// dependency, selection and source declarations intact for a structural comparison.
function runtimeFields(manifest, catalog) {
  function strip(entry) {
    delete entry.title;
    delete entry.keywords;
    delete entry.summary;
  }
  function pack(entry) {
    delete entry.title;
    for (const capability of entry.capabilities ?? []) strip(capability);
  }
  if (catalog) {
    for (const source of Object.values(manifest.externalPacks)) strip(source);
    for (const entry of manifest.builtInPacks ?? []) pack(entry);
    for (const role of manifest.roles ?? []) delete role.title;
  } else pack(manifest);
  return manifest;
}

function knowledgeFile(file) {
  if (/(?:^|\/)(?:assets|templates?|scripts?|fixtures?|tests?|vendor)\//iu.test(file)) return false;
  return /^(?:[^/]+\.md|docs\/.+\.md|\.agents\/skills\/[^/]+\/(?:SKILL\.md|references\/(?:[^/]+\.md|task-guides\.json)))$/u.test(file);
}

// Git objects are immutable; do not read the same manifest again for the runner and final check.
const blobs = new Map();
function blob(root, sha, env) {
  if (!blobs.has(sha)) blobs.set(sha, git(root, ['cat-file', 'blob', sha], env));
  return blobs.get(sha);
}

// Compare each captured index to its own HEAD, including both sides of a rename.
function knowledgeOnly({ root, tree, id }, env, changes) {
  if (!tree) return true;
  const diff = git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--raw', '--no-abbrev',
    '-z', 'HEAD', tree, '--'], env).split('\0');
  for (let index = 0; index < diff.length - 1; index += 2) {
    const [before, after, oldBlob, newBlob, status] = diff[index].slice(1).split(' ');
    const file = diff[index + 1];
    if (![before, after].every(mode => mode === '100644' || mode === '000000')) return false;
    changes.push({ id, file, status, oldBlob, newBlob });
    if (knowledgeFile(file)) continue;
    const catalog = id === 'harness';
    if (status !== 'M' || file !== (catalog ? 'scripts/catalog.json' : 'pack.json')) return false;
    const fields = sha => runtimeFields(JSON.parse(blob(root, sha, env)), catalog);
    if (!isDeepStrictEqual(fields(oldBlob), fields(newBlob))) return false;
  }
  return true;
}

function knowledgeChanges(sources, env) {
  const changes = [];
  return sources.every(source => knowledgeOnly(source, env, changes)) ? changes : undefined;
}

// The same tree can have different parents. A later commit may narrow the diff, never enlarge it.
function covers(previous, changes) {
  return previous && changes && changes.every(change => previous.some(item => isDeepStrictEqual(item, change)));
}

function triggered(id) {
  const args = ['diff', '--cached', '--no-renames', '--no-ext-diff', '--no-textconv'];
  // Renames include both the removed and added paths. Git supplies a separate index for commit --only.
  const files = git('.', [...args, '--name-only', '-z']).split('\0').filter(Boolean);
  if (files.some(file => relevant(id, file))) return true;
  if (!files.length) return false;
  const patch = git('.', [...args, '--unified=0', '--', '*.md', '*.json', '*.mjs']);
  return /^[+-](?![+-]).*(?:\bnshm?\b|nsh[_-]|native_module)/imu.test(patch) ||
    (id === 'nsh' && /^[+-](?![+-]).*\bTSX\b/imu.test(patch));
}

function isolatedEnvironment() {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  for (const key of [...git('.', ['rev-parse', '--local-env-vars']).split(/\r?\n/u), 'GIT_PREFIX',
    'NODE_TEST_CONTEXT', 'BIFANG_TEST_PACKS_DIR', 'BIFANG_PACKS_CACHE', 'BIFANG_NSH_REPORT']) delete env[key];
  return env;
}

async function snapshot({ harness, packs, id }, env) {
  const staged = (root, name) => git(root, ['write-tree'], name === id ? process.env : env);
  const tree = staged(harness, 'harness');
  const catalog = JSON.parse(git(harness, ['show', tree + ':scripts/catalog.json'], env));
  const registry = { harness: catalog.harnessRepository, ...catalog.externalPacks };
  const sources = await Promise.all(Object.entries(registry).map(async ([name, { url, branch }]) => {
    if (!/^[a-z0-9-]+$/u.test(name) || !/^https:\/\/github\.com\/[\w-]+\/[\w.-]+$/u.test(url)) {
      throw new Error('无效的源码登记 ' + name);
    }
    const root = name === 'harness' ? harness : path.join(packs, 'bifang-skills-for-' + name);
    const source = { id: name, url, branch };
    const origin = checkout(root) && await run('git', originArgs, { cwd: root, env }).catch(() => undefined);
    const local = origin && matchesUrl(origin.stdout, url);
    if (name === 'harness' && !local) throw new Error('Harness 仓库与源码登记不一致');
    if (name === id && (!local || fs.realpathSync(root) !== fs.realpathSync('.'))) throw new Error('当前仓库与源码登记不一致');
    if (local && ['harness', 'nsh', 'rust'].includes(name)) {
      return { ...source, root, tree: name === 'harness' ? tree : staged(root, name) };
    }
    // Other packs contribute only their published branch or local main, never unstaged files.
    const ref = 'refs/heads/' + branch;
    if (local) {
      const { stdout } = await run('git', ['rev-parse', '--verify', ref + '^{commit}'], { cwd: root, env });
      return { ...source, root, commit: stdout.trim() };
    }
    const { stdout } = await run('git', ['ls-remote', '--exit-code', '--refs', url, ref], { env, timeout: 60_000 });
    return { ...source, commit: stdout.split('\t')[0] };
  }));
  for (const required of ['harness', 'nsh', 'rust']) {
    if (!sources.some(s => s.id === required)) throw new Error('缺少源码登记 ' + required);
  }
  return sources;
}

// Give the existing cold-clone test immutable local branches for the three indexes.
// Synthetic commits and refs never enter the source repositories.
function stageOrigin(source, scratch, env) {
  const root = path.join(scratch, source.id);
  const command = (...args) => git(root, args, env);
  git(scratch, ['init', '--quiet', '--template=', '--initial-branch=' + source.branch, root], env);
  const objects = git(source.root, ['rev-parse', '--path-format=absolute', '--git-path', 'objects'], env);
  fs.writeFileSync(path.join(root, '.git/objects/info/alternates'), objects + '\n');
  source.commit = command('-c', 'user.name=Harness', '-c', 'user.email=check@example.invalid',
    'commit-tree', source.tree, '-m', 'NSH staged snapshot');
  command('update-ref', 'HEAD', source.commit);
  if (source.id === 'harness') command('read-tree', '--reset', '-u', 'HEAD');
  return root;
}

// One private source per staged repository. The cross-repository lock guards replacement.
function cachedOrigin(source, cache, env, stats) {
  const root = path.join(cache, source.id);
  const harness = source.id === 'harness';
  const identity = [source.url, source.branch, source.root, source.tree];
  const marker = path.join(root, '.git', 'snapshot.json');
  if (fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory() &&
      fs.lstatSync(path.join(root, '.git'), { throwIfNoEntry: false })?.isDirectory()) {
    try {
      const entry = read(marker);
      const ref = 'refs/heads/' + source.branch;
      if (isDeepStrictEqual(entry.identity, identity) &&
          git(root, ['rev-parse', 'HEAD', ref, ref + '^{tree}'], env) === [entry.commit, entry.commit, source.tree].join('\n') &&
          (!harness || !git(root, ['-c', 'core.fsmonitor=false', 'status', '--porcelain', '--untracked-files=all', '--ignored'], env))) {
        source.commit = entry.commit;
        stats.reused.push(source.id);
        return root;
      }
    } catch { /* Incomplete or dirty projections are disposable. */ }
  }
  fs.rmSync(root, { recursive: true, force: true });
  stageOrigin(source, cache, { ...env, GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z' });
  fs.writeFileSync(marker, JSON.stringify({ identity, commit: source.commit }));
  stats.refreshed.push(source.id);
  return root;
}

function regression(sources, state, env, mode, changes) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-nsh-check-'));
  const output = path.join(scratch, 'report');
  const verification = path.join(output, 'verification');
  try {
    const child = { ...env, GIT_CONFIG_COUNT: String(sources.length) };
    const stats = { reused: [], refreshed: [] };
    const cache = path.join(state, 'knowledge-cache');
    if (changes) {
      const entry = fs.lstatSync(cache, { throwIfNoEntry: false });
      if (entry && !entry.isDirectory()) throw new Error('无效的知识缓存目录');
      if (!entry) fs.mkdirSync(cache, { mode: 0o700 });
    }
    for (const [i, source] of sources.entries()) {
      let root = source.root;
      if (source.tree) root = changes ? cachedOrigin(source, cache, env, stats) : stageOrigin(source, scratch, env);
      const url = source.url + (source.id === 'harness' ? '.git' : '');
      // Give every prefix its own rule (e.g. rust and rust-server).
      child['GIT_CONFIG_KEY_' + i] = 'url.' + (root ? pathToFileURL(root).href : url) + '.insteadOf';
      child['GIT_CONFIG_VALUE_' + i] = url;
    }
    let args = ['test/nsh-remote.mjs', '--output', output];
    if (changes) {
      const input = path.join(scratch, 'changes.json');
      const records = changes.map(({ id, file, status, oldBlob, newBlob }) => {
        if (status !== 'M') return { id, file, status };
        const root = sources.find(source => source.id === id).root;
        return { id, file, status, before: blob(root, oldBlob, env), after: blob(root, newBlob, env) };
      });
      const pins = sources.map(({ id, url, branch, commit }) => ({ id, url, branch, commit }));
      fs.writeFileSync(input, JSON.stringify({ changes: records, sources: pins, origins: stats }));
      child.BIFANG_NSH_REPORT = output;
      child.BIFANG_PACKS_CACHE = path.join(cache, 'packs');
      args = ['test/nsh-regression.test.mjs', '--remote', '--knowledge', '--changes', input];
    }
    execFileSync(process.execPath, args, {
      cwd: path.join(changes ? cache : scratch, 'harness'), env: child, stdio: 'inherit',
    });
    const result = read(path.join(verification, 'results.json'));
    if (result.passed !== true || result.mode !== mode || result.sources?.length !== sources.length ||
        !sources.every(s => result.sources.some(r => r.id === s.id && r.commit === s.commit))) {
      throw new Error('回归未通过或源码版本与暂存区不符');
    }
    if (changes) {
      const counts = [result.discovery, result.loads];
      if (!['affected', 'all'].includes(result.scope) || !counts.every(n => Number.isSafeInteger(n) && n >= 0) ||
          !counts.some(n => n > 0) || !isDeepStrictEqual(result.files, changes.map(c => c.id + '/' + c.file))) {
        throw new Error('缺少检索与加载验证范围或结果');
      }
      const range = result.scope === 'affected' ? '按影响范围' : '完整检索与加载';
      log(range + '，检索 ' + result.discovery + ' 项，加载 ' + result.loads + ' 项');
      const packs = result.cache?.packs;
      if (packs) log('已复用源码 ' + stats.reused.length + ' 个，能力包 ' + packs.reused.length + ' 个');
    }
  } finally {
    try {
      if (fs.existsSync(verification)) fs.cpSync(verification, path.join(state, 'verification'), { recursive: true });
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }
}

function toolVersions() {
  return ['nsh', 'rustc', 'cargo'].map(tool => execFileSync(tool, ['--version'], { encoding: 'utf8' }).trim());
}

function fingerprint(sources) {
  return digest(JSON.stringify([digest(fs.readFileSync(import.meta.filename)), process.platform, process.arch,
    process.version, sources.map(s => [s.id, s.url, s.branch, s.tree ?? s.commit])]));
}

async function acquire(lock) {
  const start = Date.now();
  let waiting = false;
  for (;;) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
      return waiting;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    if (Date.now() - start > 60 * 60 * 1000) throw new Error('等待并行提交超时');
    if (!waiting) log('正在核对并行提交的结果');
    waiting = true;
    try {
      const owner = Number(fs.readFileSync(lock, 'utf8'));
      if (Number.isSafeInteger(owner) && owner > 0) process.kill(owner, 0);
      else if (Date.now() - start > 5000) fs.rmSync(lock, { force: true });
    } catch (error) {
      if (error.code === 'ESRCH') fs.rmSync(lock, { force: true });
      else if (error.code !== 'ENOENT') throw error;
    }
    await delay(500);
  }
}

async function main() {
  const config = read(path.join(import.meta.dirname, 'sources.json'));
  if (!triggered(config.id)) return;
  const env = isolatedEnvironment();
  const state = path.join(config.harness, '.git/bifang-nsh-check');
  const lock = path.join(state, 'running');
  const receipt = path.join(state, 'last.json');
  const report = path.join(state, 'verification/results.json');
  const waited = await acquire(lock);
  const start = performance.now();
  try {
    const sources = await snapshot(config, env);
    const changes = knowledgeChanges(sources, env);
    const mode = changes ? 'knowledge' : 'full';
    const versions = mode === 'full' ? toolVersions() : undefined;
    const name = mode === 'full' ? '从零回归' : '检索和加载验证';
    const key = fingerprint(sources);
    const label = key.slice(0, 12);
    const previous = fs.existsSync(receipt) && read(receipt);
    // A full run also verifies the guides. A knowledge-only result can never authorize a build change.
    const reusable = mode === 'full' ? previous.mode === 'full' && isDeepStrictEqual(previous.versions, versions)
      : previous.mode === 'full' || (previous.mode === 'knowledge' && covers(previous.changes, changes));
    if (previous.key === key && reusable) {
      if (previous.passed === true && fs.existsSync(report) && digest(fs.readFileSync(report)) === previous.reportSha256) {
        return log('复用已通过的' + (previous.mode === 'full' ? '从零回归' : name) + ' ' + label);
      }
      if (waited) throw new Error('并行提交的' + name + '失败 ' + label);
    }
    const save = passed => {
      const reportSha256 = passed ? digest(fs.readFileSync(report)) : undefined;
      fs.writeFileSync(receipt + '.tmp', JSON.stringify({ key, mode, changes, versions, passed, reportSha256, sources, time: new Date().toISOString() }, null, 2) + '\n');
      fs.renameSync(receipt + '.tmp', receipt);
    };
    save(false);
    fs.rmSync(path.join(state, 'verification'), { recursive: true, force: true });
    log('开始本地' + name + ' ' + label);
    regression(sources, state, env, mode, changes);
    const current = await snapshot(config, env);
    if (fingerprint(current) !== key || (mode === 'full' ? !isDeepStrictEqual(versions, toolVersions())
      : !covers(changes, knowledgeChanges(current, env)))) throw new Error('回归期间源码或工具已变化，请重新提交');
    save(true);
    log(name + '通过 ' + label + '，耗时 ' + ((performance.now() - start) / 1000).toFixed(1) + ' 秒');
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

if (import.meta.main) main().catch(error => {
  log('提交已拦截，' + error.message);
  process.exitCode = 1;
});
