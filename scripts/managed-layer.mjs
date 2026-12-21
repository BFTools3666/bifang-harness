import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pinSourceLinks, readJson, readSkill, sourceReference } from './catalog.mjs';
import { digest, fileRecords, jsonBytes, ordinaryPath, projectStatePath, readEntry, walk, writeTree } from './lifecycle-io.mjs';
import { stageRunnerName } from './stage-runner.mjs';

export const layerPath = '.harness/bifang';
const writeLock = '.bifang-write-lock';
const lockName = 'inventory.json';
const exclude = /(?:^|\/)(?:\.DS_Store|vendor)(?:\/|$)/u;
const contentDir = step => path.dirname(step.skill);
const skillName = step => path.basename(contentDir(step));

/** 同一次创建的多个成员共用目录遍历与原始文件读取；改写后的内容仍按成员各自的映射生成。 */
export function layerSourceCache() {
  const walks = new Map();
  const reads = new Map();
  return {
    walk: directory => walks.get(directory) ?? walks.set(directory, [...walk(directory)]).get(directory),
    read: file => reads.get(file) ?? reads.set(file, fs.readFileSync(file)).get(file),
  };
}

const uncached = { walk, read: file => fs.readFileSync(file) };

function sources(entries, cache) {
  const output = new Map();
  for (const step of entries) {
    const source = contentDir(step);
    const destination = 'skills/' + skillName(step);
    const { omitFromDownstream = [], downstreamSkill = step.skill } = step;
    if (output.has(destination + '/SKILL.md')) throw new Error('重复的下游 Skill：' + skillName(step));
    for (const [relative, file] of cache.walk(source)) {
      if (exclude.test(relative) || (!relative.startsWith('assets/') && /\.(?:test|fixture)\.[^/]+$/u.test(relative)) ||
          omitFromDownstream.some(name => relative === name || relative.startsWith(name + '/'))) continue;
      output.set(destination + '/' + relative, relative === 'SKILL.md' ? downstreamSkill : file);
    }
    if (!output.has(destination + '/SKILL.md')) throw new Error(step.id + ' 必须保留下游 Skill 入口');
  }
  return output;
}

function mappedPaths(files, entries) {
  const entryFiles = new Map(entries.map(step => ['skills/' + skillName(step) + '/SKILL.md', step.skill]));
  const map = new Map();
  for (const [relative, file] of files) {
    const source = entryFiles.get(relative) ?? file;
    map.set(file, relative);
    map.set(source, relative);
    let original = path.dirname(source);
    let destination = path.posix.dirname(relative);
    while (destination.startsWith('skills/')) {
      if (!map.has(original)) map.set(original, destination);
      original = path.dirname(original);
      destination = path.posix.dirname(destination);
    }
  }
  return map;
}

function mappedLink(file, relative, target, map, resolved) {
  const index = target.indexOf('#');
  const tail = index < 0 ? '' : target.slice(index);
  const source = resolved ?? path.resolve(path.dirname(file), decodeURIComponent(index < 0 ? target : target.slice(0, index)));
  const destination = map.get(source);
  if (!destination) return null;
  const route = path.posix.relative(path.posix.dirname(relative), destination);
  return (route.startsWith('.') ? route : './' + route) + tail;
}

function content(file, relative, map, catalog, cache) {
  const original = cache.read(file);
  if (file.includes(path.sep + 'vendor' + path.sep)) return original;
  if (relative.endsWith('.md')) {
    const markdown = pinSourceLinks(original.toString('utf8'), catalog.packSources);
    return Buffer.from(markdown.replace(/(?<!!)\[([^\]\n]+)\]\(([^()\s]+)\)/gu, (match, label, target) => {
      if (/^https:\/\//iu.test(target)) {
        const resolved = sourceReference(target, catalog);
        const installed = resolved && mappedLink(file, relative, target, map, resolved);
        return installed ? '[' + label + '](' + installed + ')' : match;
      }
      if (/^(?:#|\/|[a-z][a-z0-9+.-]*:)/iu.test(target)) return match;
      const installed = mappedLink(file, relative, target, map);
      return installed ? '[' + label + '](' + installed + ')' : label;
    }));
  }
  if (/\.(?:mjs|cjs)$/u.test(relative)) {
    return Buffer.from(original.toString('utf8').replace(/((?:from\s+|import\s*\(|new URL\()['"])(\.[^'"\n]+)(['"])/gu,
      (match, start, target, end) => {
        const installed = mappedLink(file, relative, target, map);
        return installed ? start + installed + end : match;
      }));
  }
  return original;
}

export function buildLayer(plan, catalog, harnessRoot, cache = uncached, installed) {
  const { roles, packSources } = catalog;
  const roleEntries = [...roles.values()];
  const entries = [...roleEntries, ...plan.steps];
  const sourceFiles = sources(entries, cache);
  const workflow = path.join(harnessRoot, 'WORKFLOWS.md');
  const map = mappedPaths(sourceFiles, entries);
  map.set(workflow, 'WORKFLOWS.md');
  map.set(path.join(harnessRoot, 'CAPABILITIES.md'), 'SKILLS.md');
  const files = new Map();
  // A Windows install preserves verified modes and lets Git assign 100644 to new paths.
  // When rendering from a locked source alone, reproduce the source checkout's index modes.
  const windows = process.platform === 'win32';
  const installedModes = windows && installed !== undefined ? new Map(installed?.files.map(file => [file.path, file.executable])) : undefined;
  const sourceIndexes = new Map();
  function sourceEntry(relative, file, bytes = fs.readFileSync(file)) {
    if (!windows) return readEntry(file, bytes);
    if (installedModes) return { bytes, executable: installedModes.get(relative) ?? false };
    const root = checkoutRoot(path.dirname(file));
    if (!root) return { bytes, executable: false };
    if (!sourceIndexes.has(root)) sourceIndexes.set(root, gitIndexModes(root));
    const name = path.relative(root, file).split(path.sep).join('/');
    return { bytes, executable: indexedExecutable(sourceIndexes.get(root), name) ?? false };
  }
  for (const [relative, file] of sourceFiles) files.set(relative, sourceEntry(relative, file, content(file, relative, map, catalog, cache)));

  function row(step) {
    const creation = step.creationForm ? ' · [创建表单](' + map.get(step.creationForm.file) + ')' : '';
    const packaging = step.packageForm ? ' · [表单](' + map.get(step.packageForm.file) + ')' : '';
    const upstream = step.source ? '[Git](' + step.source.url + ')' : '—';
    return '| \`' + step.id + '\` | [' + step.title + '](skills/' + skillName(step) + '/SKILL.md)' + creation + packaging + ' | ' + upstream + ' |';
  }
  const lines = ['# 项目能力地图', '', '[角色与工作流程](WORKFLOWS.md)', '',
    '## 角色', '', '| 角色 ID | 已安装 Skill | 来源 |', '| --- | --- | --- |', ...roleEntries.map(row), '',
    '## 项目能力', '', '由已确认的能力选择生成。接线和证据以本项目为准。', '',
    '| 能力 | 已安装 Skill | 来源 |', '| --- | --- | --- |', ...plan.steps.map(row)];
  files.set('SKILLS.md', { bytes: Buffer.from(lines.join('\n') + '\n') });
  files.set('WORKFLOWS.md', sourceEntry('WORKFLOWS.md', workflow, content(workflow, 'WORKFLOWS.md', map, catalog, cache)));
  for (const file of [stageRunnerName, 'lifecycle-io.mjs']) files.set(file, sourceEntry(file, path.join(harnessRoot, 'scripts', file)));
  const selection = { schemaVersion: 1, selected: plan.selected };
  files.set('capabilities.json', { bytes: jsonBytes(selection) });
  const usedPacks = new Set(plan.steps.map(step => step.pack));
  const lockedSources = packSources?.filter(source => usedPacks.has(source.id));
  const inventory = { schemaVersion: 1, selection, active: plan.steps.map(step => step.id),
    ...(lockedSources?.length ? { packSources: lockedSources } : {}), files: fileRecords(files) };
  const lock = { ...inventory, sha256: digest(inventory) };
  files.set(lockName, { bytes: jsonBytes(lock) });
  return { files, lock };
}

function checkoutRoot(directory) {
  for (let current = directory; ; current = path.dirname(current)) {
    if (fs.lstatSync(path.join(current, '.git'), { throwIfNoEntry: false })) return current;
    if (path.dirname(current) === current) return undefined;
  }
}

function gitIndexModes(directory) {
  const env = { ...process.env };
  // Read the index for this checkout, even when invoked from a Git hook in another checkout.
  for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX']) delete env[key];
  const result = spawnSync('git', ['--no-optional-locks', '-c', 'core.longpaths=true', '-c', 'core.fsmonitor=false',
    'ls-files', '--stage', '-z', '--', '.'], {
    cwd: directory, env, encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error('读取受管层 Git 索引失败：' + directory + '。' + (result.error?.message ?? result.stderr.trim()));
  }
  const modes = new Map();
  for (const entry of result.stdout.split('\0').slice(0, -1)) {
    const tab = entry.indexOf('\t');
    const [mode, , stage] = entry.slice(0, tab).split(' ');
    modes.set(entry.slice(tab + 1), stage === '0' && (mode === '100644' || mode === '100755') ? mode : null);
  }
  return modes;
}

function indexedExecutable(index, name) {
  const mode = index.get(name);
  if (mode === null) throw new Error('受管文件的 Git 索引条目必须是未冲突的普通文件：' + name);
  return mode === undefined ? undefined : mode === '100755';
}

function readLayerContents(project, checkWindowsIndex = true) {
  const directory = projectStatePath(project, 'bifang');
  const entry = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!entry) return null;
  if (!entry.isDirectory()) throw new Error('受管层应为项目内目录');
  const lock = readJson(ordinaryPath(directory, lockName));
  if (!lock || lock.schemaVersion !== 1 || !Array.isArray(lock.files)) throw new Error('受管清单格式不正确');
  const { sha256, ...body } = lock;
  if (sha256 !== digest(body)) throw new Error('受管清单已改动，请先审阅');
  const windows = process.platform === 'win32';
  const index = windows && checkWindowsIndex && checkoutRoot(directory) ? gitIndexModes(directory) : new Map();
  const expectedModes = windows && new Map(lock.files.map(file => [file.path, file.executable]));
  const files = new Map();
  for (const [name, file] of walk(directory)) {
    if (name === lockName) continue;
    if (!windows) {
      files.set(name, readEntry(file));
      continue;
    }
    // Untracked installations have no observable Windows execute bit. The verified inventory supplies it.
    const executable = indexedExecutable(index, name) ?? expectedModes.get(name);
    files.set(name, { bytes: fs.readFileSync(file), executable });
  }
  const actual = fileRecords(files);
  if (digest(actual) !== digest(lock.files)) {
    const damaged = diffFiles(lock.files, actual);
    throw new Error('受管层存在本地修改，保留并停止：' + damaged.map(item => item.path).join('、'));
  }
  return lock;
}

export function readLayer(project) {
  const lock = projectStatePath(project, writeLock);
  if (fs.lstatSync(lock, { throwIfNoEntry: false })) throw new Error('工程层正在安装或验证：' + lock);
  return readLayerContents(project);
}

export function diffFiles(before, after) {
  const current = new Map(before.map(item => [item.path, item]));
  const next = new Map(after.map(item => [item.path, item]));
  const changes = [];
  for (const name of [...new Set([...current.keys(), ...next.keys()])].sort()) {
    const left = current.get(name);
    const right = next.get(name);
    if (!left) changes.push({ action: 'add', path: name });
    else if (!right) changes.push({ action: 'remove', path: name });
    else if (left.sha256 !== right.sha256 || left.executable !== right.executable) changes.push({ action: 'update', path: name });
  }
  return changes;
}

export function checkInstalledSkills(project, layer, plan, roles, names) {
  const directory = projectStatePath(project, 'bifang');
  const selection = readJson(ordinaryPath(directory, 'capabilities.json'));
  const active = plan.steps.map(step => step.id);
  if (digest(selection) !== digest(layer.selection) ||
      digest(selection.selected) !== digest(plan.selected) || digest(layer.active) !== digest(active)) {
    throw new Error('已安装的能力选择与计划或受管清单不一致');
  }
  const rows = fs.readFileSync(ordinaryPath(directory, 'SKILLS.md'), 'utf8').split(/\r?\n/u);
  const files = new Set(layer.files.map(file => file.path));
  for (const step of [...roles.values(), ...plan.steps]) {
    if (names && !names.has(skillName(step))) continue;
    const entry = 'skills/' + skillName(step) + '/SKILL.md';
    const row = rows.find(line => line.startsWith('| `' + step.id + '` | '));
    const routes = [entry];
    for (const form of [step.creationForm, step.packageForm].filter(Boolean)) {
      const relative = path.relative(contentDir(step), form.file).split(path.sep).join('/');
      routes.push('skills/' + skillName(step) + '/' + relative);
    }
    for (const route of routes) {
      if (!files.has(route) || !row?.includes('](' + route + ')')) {
        throw new Error('受管能力地图缺少已选入口：' + step.id + ' → ' + route);
      }
    }
    readSkill({ ...step, skill: ordinaryPath(directory, entry) });
  }
  return active;
}

export async function installLayer(project, bundle, expected, verify, recheck) {
  const target = projectStatePath(project, 'bifang');
  const directory = fs.mkdirSync(path.dirname(target), { recursive: true });
  const lock = projectStatePath(project, writeLock);
  fs.mkdirSync(lock);
  const staged = path.join(lock, 'next');
  const backup = path.join(lock, 'prior');
  let keepBackup = false;
  const changed = expected !== bundle.lock.sha256;
  function installedLayer(checkWindowsIndex) {
    const layer = readLayerContents(project, checkWindowsIndex);
    if (layer?.sha256 !== bundle.lock.sha256) throw new Error('安装后的受管清单与预览摘要不一致');
    return layer;
  }
  async function verifyInstallation() {
    const result = await verify(installedLayer());
    installedLayer();
    return result;
  }
  try {
    if (changed) {
      fs.mkdirSync(staged);
      writeTree(staged, bundle.files);
    }
    if ((readLayerContents(project)?.sha256 ?? null) !== expected) throw new Error('受管层在规划后发生变化，请重做预览');
    recheck?.();
    if (!changed) return await verifyInstallation();
    if (expected) fs.renameSync(target, backup);
    let installed = false;
    try {
      fs.renameSync(staged, target);
      installed = true;
      return await verifyInstallation();
    } catch (error) {
      try {
        if (installed) {
          // An index error can cause the install to fail. Rollback still checks the installed bytes.
          installedLayer(false);
          fs.renameSync(target, staged);
        }
        if (expected) fs.renameSync(backup, target);
      } catch (rollback) {
        keepBackup = true;
        throw new AggregateError([error, rollback], '无法恢复原受管层，请查看 ' + lock);
      }
      if (installed) {
        const recovery = expected ? '已恢复原受管层' : '已撤回此次安装';
        throw new Error('安装后校验失败，' + recovery + '。' + error.message, { cause: error });
      }
      throw error;
    }
  } finally {
    if (!keepBackup) {
      fs.rmSync(lock, { recursive: true, force: true });
      if (directory && !fs.existsSync(target)) {
        try { fs.rmdirSync(directory); }
        catch (error) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; }
      }
    }
  }
}
