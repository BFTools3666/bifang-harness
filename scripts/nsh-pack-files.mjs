// A batch owns the private pack directories until all readers and the final byte checks have finished.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Worker, parentPort, workerData } from 'node:worker_threads';
import { walk } from './lifecycle-io.mjs';

const git = promisify(execFile);
const options = { maxBuffer: 32 * 1024 * 1024, timeout: 60_000 };

function matchesFile(file, entry) {
  if (entry.executable !== Boolean(fs.statSync(file).mode & 0o111)) return false;
  const bytes = fs.readFileSync(file);
  return createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex') === entry.id;
}

function checkFiles(target, files, updates) {
  if (!fs.lstatSync(target, { throwIfNoEntry: false })?.isDirectory()) return;
  let count = 0;
  let reused = true;
  try {
    for (const [name, file] of walk(target)) {
      const entry = files.get(name);
      if (!entry) return;
      if (!matchesFile(file, entry)) {
        // Only the first pass can replace a known edit. Reopen it and verify the actual Git blob.
        if (entry.executable || !updates?.has(name)) return;
        fs.unlinkSync(file);
        fs.writeFileSync(file, updates.get(name), { flag: 'wx' });
        if (!matchesFile(file, entry)) return;
        reused = false;
      }
      count++;
    }
  } catch { return; }
  if (count === files.size) return { reused };
}

export async function prepareLocalPack({ root, target, id, commit, manifest, updates }, env) {
  manifest ??= (await git('git', ['-C', root, 'ls-tree', '-rz', commit], { ...options, env })).stdout;
  const files = new Map();
  for (const line of manifest.split('\0').slice(0, -1)) {
    const tab = line.indexOf('\t');
    const [mode, type, oid] = line.slice(0, tab).split(' ');
    if (!['100644', '100755'].includes(mode) || type !== 'blob') throw new Error('能力包需要普通文件：' + id);
    files.set(line.slice(tab + 1), { id: oid, executable: mode === '100755' });
  }
  const checked = checkFiles(target, files, updates);
  const verify = () => Boolean(checkFiles(target, files));
  if (!checked) {
    fs.rmSync(target, { force: true, recursive: true });
    fs.mkdirSync(target);
    const parent = path.dirname(target);
    const isolated = { ...env, GIT_DIR: path.join(root, '.git'), GIT_WORK_TREE: target,
      GIT_INDEX_FILE: path.join(parent, '.' + id + '.index') };
    await git('git', ['-c', 'core.autocrlf=false', '-c', 'core.hooksPath=' + path.join(parent, '.disabled-hooks'),
      'restore', '--source=' + commit, '--worktree', '--', '.'], { ...options, env: isolated, cwd: target });
    if (!verify()) throw new Error('能力包检出不一致：' + id);
  }
  return { id, target, commit, reused: checked?.reused ?? false, verify };
}

if (import.meta.main && parentPort) {
  const packs = [];
  for (const job of workerData) packs.push(await prepareLocalPack(job, process.env));
  parentPort.postMessage(packs.map(({ id, target, commit, reused }) => ({ id, target, commit, reused })));
  const [verify] = await once(parentPort, 'message');
  if (verify) {
    for (const pack of packs) if (!pack.verify()) throw new Error('验证期间能力包缓存发生变化：' + pack.id);
    parentPort.postMessage(true);
  }
}

// Keep the original Git manifests in their workers for the second pass. Drain even a partially failed batch.
export function startLocalPacks(jobs, env) {
  const groups = Array.from({ length: Math.min(jobs.length, os.availableParallelism(), 4) }, () => []);
  // Balance known manifests by byte count. Give live trees the average weight.
  const average = jobs.reduce((sum, job) => sum + (job.manifest?.length ?? 0), 0) / jobs.length || 1;
  const size = job => job.manifest?.length || average;
  const sizes = groups.map(() => 0);
  for (const job of jobs.toSorted((a, b) => size(b) - size(a))) {
    const index = sizes.indexOf(Math.min(...sizes));
    groups[index].push(job);
    sizes[index] += size(job);
  }
  const checks = groups.map(group => {
    let worker;
    try { worker = new Worker(new URL(import.meta.url), { workerData: group, env }); }
    catch (error) { return { ready: Promise.reject(error), finished: Promise.resolve(error) }; }
    const ready = Promise.withResolvers();
    let verified = false;
    let error;
    worker.on('message', message => {
      if (message === true) verified = true;
      else if (Array.isArray(message) && message.length === group.length) ready.resolve(message);
      else ready.reject(new Error('能力包校验结果不完整'));
    });
    worker.on('error', cause => { error = cause; });
    const finished = new Promise(resolve => worker.on('exit', code => {
      ready.reject(error ?? new Error('缺少能力包校验结果'));
      resolve(error ?? (code || !verified ? new Error('能力包复核未完成') : undefined));
    }));
    return { worker, ready: ready.promise, finished };
  });
  const ready = Promise.all(checks.map(c => c.ready)).then(parts => ({ results: parts.flat() }), error => ({ error }));
  let finishing;
  function finish(verify) {
    if (!finishing) {
      for (const check of checks) check.worker?.postMessage(verify);
      finishing = Promise.all(checks.map(c => c.finished));
    }
    return finishing;
  }
  return { ready, finish };
}
