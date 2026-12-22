// Installed together with the local pack verifier by the Git Skill.
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';
import { MessageChannel, Worker } from 'node:worker_threads';
import { startLocalPacks } from './nsh-pack-files.mjs';
import { ordinaryPath } from './lifecycle-io.mjs';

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
  return /^scripts\/(?:agent-rules|catalog|git-capability|harness|knowledge-query|lifecycle-io|managed-layer|pack-dependencies|pack-sources|project-lifecycle|project-scan|script-policy|selection|shared-creation-fields|stage-runner|structure-gate|task-guides|workflow-forms|workspace-[\w-]+)\.mjs$/u.test(file)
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

// Only cache immutable objects for this invocation. --batch frames blobs by byte length, not by line.
const blobs = new Map();
async function readBlobs(root, ids, env) {
  const missing = [...new Set(ids)].filter(id => !blobs.has(id));
  if (!missing.length) return;
  const batch = run('git', ['cat-file', '--batch'], { cwd: root, env, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
  const [{ stdout: bytes }] = await Promise.all([batch, pipeline([missing.join('\n') + '\n'], batch.child.stdin)]);
  let offset = 0;
  for (const id of missing) {
    const start = bytes.indexOf(10, offset) + 1;
    const [oid, type, size] = bytes.toString('ascii', offset, start - 1).split(' ');
    const end = start + Number(size);
    if (!start || oid !== id || type !== 'blob' || bytes[end] !== 10) throw new Error('无法读取暂存内容 ' + id);
    blobs.set(id, bytes.toString('utf8', start, end));
    offset = end + 1;
  }
}

// Compare each captured index to its own HEAD, including both sides of a rename.
async function knowledgeChanges(sources, env) {
  const groups = await Promise.all(sources.filter(source => source.tree).map(async ({ root, tree, id }) => {
    const { stdout } = await run('git', ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--raw', '--no-abbrev',
      '-z', 'HEAD', tree, '--'], { cwd: root, env, maxBuffer: 32 * 1024 * 1024 });
    const diff = stdout.split('\0');
    const changes = [];
    const catalog = id === 'harness';
    const manifest = catalog ? 'scripts/catalog.json' : 'pack.json';
    for (let index = 0; index < diff.length - 1; index += 2) {
      const [before, after, oldBlob, newBlob, status] = diff[index].slice(1).split(' ');
      const file = diff[index + 1];
      if (![before, after].every(mode => mode === '100644' || mode === '000000')) return;
      if (!knowledgeFile(file) && (status !== 'M' || file !== manifest)) return;
      changes.push({ id, file, status, oldBlob, newBlob });
    }
    const entry = changes.find(c => c.file === manifest);
    if (entry) {
      await readBlobs(root, changes.filter(c => c.status === 'M').flatMap(c => [c.oldBlob, c.newBlob]), env);
      const fields = sha => runtimeFields(JSON.parse(blobs.get(sha)), catalog);
      if (!isDeepStrictEqual(fields(entry.oldBlob), fields(entry.newBlob))) return;
    }
    return changes;
  }));
  return groups.every(Boolean) ? groups.flat() : undefined;
}

// The same tree can have different parents. A later commit may narrow the diff, never enlarge it.
function covers(previous, changes) {
  return previous && changes && changes.every(change => previous.some(item => isDeepStrictEqual(item, change)));
}

async function triggered(id) {
  const args = ['diff', '--cached', '--no-renames', '--no-ext-diff', '--no-textconv'];
  // Renames include both the removed and added paths. Git supplies a separate index for commit --only.
  const { stdout } = await run('git', [...args, '--name-only', '-z'], { maxBuffer: 32 * 1024 * 1024 });
  const files = stdout.split('\0').filter(Boolean);
  if (files.some(file => relevant(id, file))) return true;
  if (!files.length) return false;
  const patch = git('.', [...args, '--unified=0', '--', '*.md', '*.json', '*.mjs']);
  return /^[+-](?![+-]).*(?:\bnshm?\b|nsh[_-]|native_module)/imu.test(patch) ||
    (id === 'nsh' && /^[+-](?![+-]).*\bTSX\b/imu.test(patch));
}

async function isolatedEnvironment() {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  const { stdout } = await run('git', ['rev-parse', '--local-env-vars']);
  for (const key of [...stdout.trim().split(/\r?\n/u), 'GIT_PREFIX',
    'NODE_TEST_CONTEXT', 'BIFANG_TEST_PACKS_DIR', 'BIFANG_PACKS_CACHE', 'BIFANG_NSH_REPORT']) delete env[key];
  return env;
}

// Only a simple local config is self-contained. Let Git resolve includes and shared repositories every time.
function simpleConfig(root) {
  if (!checkout(root)) return;
  const file = path.join(root, '.git/config');
  const bytes = fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() && fs.readFileSync(file);
  if (bytes && !/\[\s*(?:include|extensions)/iu.test(bytes) && !fs.existsSync(path.join(root, '.git/commondir'))) return digest(bytes);
}

// Only remember Git's own answer for an exact, self-contained config. Includes always go back to Git.
async function originUrl(root, env, origins) {
  if (!checkout(root)) {
    delete origins[root];
    return;
  }
  const hash = simpleConfig(root);
  if (hash && origins[root]?.hash === hash) return origins[root].url;
  delete origins[root];
  const result = await run('git', originArgs, { cwd: root, env }).catch(() => undefined);
  if (hash && result && simpleConfig(root) === hash) origins[root] = { hash, url: result.stdout.trim() };
  return result?.stdout.trim();
}

function pinnedFiles(pin, commit) {
  if (pin && pin.commit === commit && digest(commit + '\0' + pin.manifest) === pin.hash) return pin.manifest;
}

export async function packOrigins(packs, registry, state) {
  const origins = {};
  const env = await isolatedEnvironment();
  let previous;
  try {
    const file = ordinaryPath(path.dirname(state), 'bifang-nsh-check/sources.json');
    if (fs.existsSync(file)) previous = read(file).origins;
  } catch { /* Recreate incomplete installation metadata. */ }
  await Promise.all(registry.map(async ({ id, url, branch }) => {
    const root = path.join(packs, 'bifang-skills-for-' + id);
    if (previous?.[root]) origins[root] = previous[root];
    await originUrl(root, env, origins);
    if (origins[root] && !matchesUrl(origins[root].url, url)) delete origins[root];
    if (!origins[root] || ['nsh', 'rust'].includes(id) || process.platform === 'win32') return;
    // Pin the file list when installing the hook. Staged repositories always need a live manifest.
    try {
      const commit = await packHead(root, branch, origins[root], env);
      if (pinnedFiles(origins[root].files, commit)) return;
      const { stdout } = await run('git', ['ls-tree', '-rz', commit], { cwd: root, env, maxBuffer: 32 * 1024 * 1024 });
      origins[root].files = { commit, manifest: stdout, hash: digest(commit + '\0' + stdout) };
    } catch {
      delete origins[root].files;
      delete origins[root].commit;
    }
  }));
  return origins;
}

// Seed only a missing private cache. A simultaneous commit or installer keeps its own directory.
export async function seedKnowledgeCache(state, origins, harness, repository) {
  const cache = path.join(state, 'knowledge-cache');
  const peers = Object.entries(origins).filter(([, source]) => source.files);
  if (fs.existsSync(cache) || !peers.length || process.platform === 'win32') return;
  const stage = fs.mkdtempSync(path.join(state, '.prepare-'));
  let checks;
  try {
    const env = await isolatedEnvironment();
    const directory = path.join(stage, 'packs/snapshots/knowledge');
    fs.mkdirSync(directory, { recursive: true });
    const jobs = peers.map(([root, { commit, files }]) => ({
      root, commit, manifest: pinnedFiles(files, commit), target: path.join(directory, path.basename(root)),
      id: path.basename(root).slice('bifang-skills-for-'.length),
    }));
    checks = startLocalPacks(jobs, env);
    const tree = git(harness, ['rev-parse', '--verify', 'HEAD^{tree}'], env);
    await cachedOrigin({ ...repository, id: 'harness', root: harness, tree }, stage, env, { refreshed: [] });
    const { error } = await checks.ready;
    if (error) throw error;
    await checks.finish(false);
    if (!fs.existsSync(cache)) fs.renameSync(stage, cache);
  } catch (error) {
    log('无法预备本地缓存，提交时将重新校验：' + error.message);
  } finally {
    await checks?.finish(false);
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

async function packHead(root, branch, origin, env) {
  const ref = 'refs/heads/' + branch;
  // Reuse only Git's exact previous answer for a simple loose ref. Packed, symbolic and changed refs use Git.
  if (origin?.commit && /^(main|master)$/u.test(branch)) {
    const file = path.join(root, '.git', ref);
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() &&
        fs.readFileSync(file, 'utf8') === origin.commit + '\n') return origin.commit;
  }
  const { stdout } = await run('git', ['rev-parse', '--verify', ref + '^{commit}'], { cwd: root, env });
  if (origin) origin.commit = stdout.trim();
  return stdout.trim();
}

async function snapshot({ harness, packs, id, origins }, env) {
  const staged = async (root, name) => (await run('git', ['write-tree'], { cwd: root, env: name === id ? process.env : env })).stdout.trim();
  const stagedRoots = new Map();
  const readCatalog = async () => {
    const tree = await staged(harness, 'harness');
    const key = tree + ':scripts/catalog.json';
    if (!blobs.has(key)) {
      const { stdout } = await run('git', ['show', key], { cwd: harness, env, maxBuffer: 32 * 1024 * 1024 });
      blobs.set(key, stdout);
    }
    return { tree, catalog: JSON.parse(blobs.get(key)) };
  };
  const [{ tree, catalog }, harnessUrl] = await Promise.all([readCatalog(), originUrl(harness, env, origins),
    ...['nsh', 'rust'].map(async name => {
      const root = path.join(packs, 'bifang-skills-for-' + name);
      const installed = origins[root]?.url;
      if (installed && await originUrl(root, env, origins) === installed) stagedRoots.set(root, await staged(root, name));
    })]);
  const registry = { harness: catalog.harnessRepository, ...catalog.externalPacks };
  const sources = await Promise.all(Object.entries(registry).map(async ([name, { url, branch }]) => {
    if (!/^[a-z0-9-]+$/u.test(name) || !/^https:\/\/github\.com\/[\w-]+\/[\w.-]+$/u.test(url)) {
      throw new Error('无效的源码登记 ' + name);
    }
    const root = name === 'harness' ? harness : path.join(packs, 'bifang-skills-for-' + name);
    const source = { id: name, url, branch };
    const origin = name === 'harness' ? harnessUrl : await originUrl(root, env, origins);
    const local = origin && matchesUrl(origin, url);
    if (name === 'harness' && !local) throw new Error('Harness 仓库与源码登记不一致');
    if (name === id && (!local || fs.realpathSync(root) !== fs.realpathSync('.'))) throw new Error('当前仓库与源码登记不一致');
    if (local && ['harness', 'nsh', 'rust'].includes(name)) {
      return { ...source, root, tree: name === 'harness' ? tree : stagedRoots.get(root) ?? await staged(root, name) };
    }
    // Other packs contribute only their published branch or local main, never unstaged files.
    if (local) return { ...source, root, commit: await packHead(root, branch, origins[root], env) };
    const ref = 'refs/heads/' + branch;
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
async function stageOrigin(source, scratch, env, reuse = false) {
  const root = path.join(scratch, source.id);
  const command = async (...args) => (await run('git', args, { cwd: root, env })).stdout.trimEnd();
  if (!reuse) {
    const [, objects] = await Promise.all([
      run('git', ['init', '--quiet', '--template=', '--initial-branch=' + source.branch, root], { cwd: scratch, env }),
      run('git', ['rev-parse', '--path-format=absolute', '--git-path', 'objects'], { cwd: source.root, env }),
    ]);
    fs.writeFileSync(path.join(root, '.git/objects/info/alternates'), objects.stdout.trimEnd() + '\n');
  }
  const publish = async () => {
    source.commit = await command('-c', 'user.name=Harness', '-c', 'user.email=check@example.invalid',
      'commit-tree', source.tree, '-m', 'NSH staged snapshot');
    await command('update-ref', 'HEAD', source.commit);
  };
  const jobs = await Promise.allSettled([publish(), source.id === 'harness' && command('read-tree', '--reset', '-u', source.tree)]);
  for (const job of jobs) if (job.status === 'rejected') throw job.reason;
  return root;
}

// One private source per staged repository. The cross-repository lock guards replacement.
async function cachedOrigin(source, cache, env, stats) {
  const root = path.join(cache, source.id);
  const harness = source.id === 'harness';
  const identity = [source.url, source.branch, source.root];
  let reuse = false;
  const marker = path.join(root, '.git', 'snapshot.json');
  if (checkout(root) && fs.lstatSync(marker, { throwIfNoEntry: false })?.isFile()) {
    try {
      const entry = read(marker);
      const ref = 'refs/heads/' + source.branch;
      if (isDeepStrictEqual(entry.identity, identity)) {
        const options = { cwd: root, env };
        const [head, status] = await Promise.all([
          run('git', ['rev-parse', 'HEAD', ref, ref + '^{tree}'], options),
          harness && run('git', ['-c', 'core.fsmonitor=false', 'status', '--porcelain', '--untracked-files=all', '--ignored'], options),
        ]);
        reuse = head.stdout.trim().replaceAll('\r\n', '\n') === [entry.commit, entry.commit, entry.tree].join('\n') &&
          !(status && status.stdout);
      }
      if (reuse && entry.tree === source.tree) {
        source.commit = entry.commit;
        stats.reused.push(source.id);
        return root;
      }
    } catch { /* Incomplete or dirty projections are disposable. */ }
  }
  if (!reuse) fs.rmSync(root, { recursive: true, force: true });
  const date = '2000-01-01T00:00:00Z';
  await stageOrigin(source, cache, { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, reuse);
  fs.writeFileSync(marker, JSON.stringify({ identity, tree: source.tree, commit: source.commit }));
  stats.refreshed.push(source.id);
  return root;
}

async function regression(sources, state, env, mode, changes, origins, recheck) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-nsh-check-'));
  const output = path.join(scratch, 'report');
  const verification = path.join(output, 'verification');
  let checking;
  try {
    const child = { ...env, GIT_CONFIG_COUNT: String(sources.length) };
    const stats = { reused: [], refreshed: [] };
    const local = {};
    const cache = path.join(state, 'knowledge-cache');
    if (changes) {
      const entry = fs.lstatSync(cache, { throwIfNoEntry: false });
      if (entry && !entry.isDirectory()) throw new Error('无效的知识缓存目录');
      if (!entry) fs.mkdirSync(cache, { mode: 0o700 });
      // Local trees are already pinned. Check them while preparing the staged Harness and loading its runner.
      const directory = ordinaryPath(cache, 'packs/snapshots/knowledge');
      fs.mkdirSync(directory, { recursive: true });
      await Promise.all(sources.filter(s => s.tree).map(source => {
        const modified = changes.filter(c => c.id === source.id && c.status === 'M');
        return readBlobs(source.root, modified.flatMap(c => [c.oldBlob, c.newBlob]), env);
      }));
      const jobs = sources.filter(s => s.root && s.id !== 'harness' && process.platform !== 'win32').map(s => {
        const pin = origins[s.root]?.files;
        const manifest = pinnedFiles(pin, s.commit);
        const updates = new Map(changes.filter(c => c.id === s.id && c.status === 'M').map(c => [c.file, blobs.get(c.newBlob)]));
        const target = ordinaryPath(directory, 'bifang-skills-for-' + s.id);
        return { root: s.root, target, id: s.id, commit: s.tree ?? s.commit, manifest, updates };
      });
      checking = startLocalPacks(jobs, env);
    }
    const staging = sources.map(source => {
      if (!source.tree) return source.root;
      return changes ? cachedOrigin(source, cache, env, stats) : stageOrigin(source, scratch, env);
    });
    const staged = await Promise.allSettled(staging);
    const failure = staged.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    stats.refreshed.sort();
    stats.reused.sort();
    for (const [i, source] of sources.entries()) {
      const root = staged[i].value;
      if (root && source.id !== 'harness') local[source.id] = root;
      const url = source.url + (source.id === 'harness' ? '.git' : '');
      // Give every prefix its own rule (e.g. rust and rust-server).
      child['GIT_CONFIG_KEY_' + i] = 'url.' + (root ? pathToFileURL(root).href : url) + '.insteadOf';
      child['GIT_CONFIG_VALUE_' + i] = url;
    }
    if (changes) {
      const records = changes.map(({ id, file, status, oldBlob, newBlob }) => {
        if (status !== 'M') return { id, file, status };
        return { id, file, status, before: blobs.get(oldBlob), after: blobs.get(newBlob) };
      });
      const pins = sources.map(({ id, url, branch, commit }) => ({ id, url, branch, commit }));
      child.BIFANG_NSH_REPORT = output;
      child.BIFANG_PACKS_CACHE = path.join(cache, 'packs');
      // Isolate the staged runner's environment and exit code without starting another Node process.
      const { port1, port2 } = new MessageChannel();
      const worker = new Worker(path.join(cache, 'harness/test/nsh-regression.test.mjs'), {
        env: child, argv: ['--remote', '--knowledge'], transferList: [port2],
        workerData: { changes: records, sources: pins, origins: stats, local, prepared: port2 },
      });
      const harness = sources.find(s => s.id === 'harness');
      const head = run('git', ['rev-parse', 'HEAD'], { cwd: path.join(cache, 'harness'), env })
        .then(r => r.stdout.trim() === harness.commit, () => false);
      const inputs = Promise.all([checking.ready, head]).then(([message, matches]) => {
        if (!matches) message.error = new Error('Harness 缓存版本不一致');
        for (const job of message.results ?? []) {
          const pin = sources.find(s => s.id === job.id);
          if (job.commit !== (pin?.tree ?? pin?.commit)) message.error = new Error('本地能力包校验版本不一致');
          else job.commit = pin.commit;
        }
        port1.postMessage(message);
        port1.close();
        return message;
      });
      worker.once('message', message => { if (message === 'guides-checked') checking.finish(true); });
      const [code] = await once(worker, 'exit');
      const { error } = await inputs;
      if (error) throw error;
      if (code !== 0) throw new Error('检索和加载验证失败');
    } else {
      execFileSync(process.execPath, ['test/nsh-remote.mjs', '--output', output], {
        cwd: path.join(scratch, 'harness'), env: child, stdio: 'inherit',
      });
    }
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
    const [errors] = await Promise.all([checking?.finish(true), recheck()]);
    for (const error of errors ?? []) if (error) throw error;
  } finally {
    await checking?.finish(false);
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
  const scripts = ['nsh-precommit.mjs', 'nsh-pack-files.mjs', 'lifecycle-io.mjs']
    .map(file => digest(fs.readFileSync(path.join(import.meta.dirname, file))));
  return digest(JSON.stringify([scripts, process.platform, process.arch,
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
    await delay(Date.now() - start < 1000 ? 25 : 500);
  }
}

async function main() {
  const config = read(path.join(import.meta.dirname, 'sources.json'));
  config.origins ??= {};
  const [needed, env] = await Promise.all([triggered(config.id), isolatedEnvironment()]);
  if (!needed) return;
  const state = path.join(config.harness, '.git/bifang-nsh-check');
  const lock = path.join(state, 'running');
  const receipt = path.join(state, 'last.json');
  const report = path.join(state, 'verification/results.json');
  const waited = await acquire(lock);
  const start = performance.now();
  try {
    const sources = await snapshot(config, env);
    const changes = await knowledgeChanges(sources, env);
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
    try {
      await regression(sources, state, env, mode, changes, config.origins, async () => {
        const current = await snapshot(config, env);
        if (fingerprint(current) !== key || (mode === 'full' ? !isDeepStrictEqual(versions, toolVersions())
          : !covers(changes, await knowledgeChanges(current, env)))) throw new Error('回归期间源码或工具已变化，请重新提交');
      });
    } catch (error) {
      if (fs.existsSync(report) && read(report).passed) {
        fs.writeFileSync(report, JSON.stringify({ ...read(report), passed: false, error: error.message }, null, 2) + '\n');
      }
      throw error;
    }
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
