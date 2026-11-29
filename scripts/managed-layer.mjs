import fs from 'node:fs';
import path from 'node:path';
import { readJson } from './catalog.mjs';
import { digest, fileRecords, jsonBytes, ordinaryPath, readEntry, walk, writeTree } from './lifecycle-io.mjs';

export const layerPath = '.harness/bifang';
const lockName = 'inventory.json';
const exclude = /(?:^|\/)(?:\.DS_Store|vendor)(?:\/|$)/u;
const contentDir = step => path.dirname(step.skill);
const skillName = step => path.basename(contentDir(step));

function sources(entries) {
  const output = new Map();
  for (const step of entries) {
    const source = contentDir(step);
    const destination = 'skills/' + skillName(step);
    const { omitFromDownstream = [], downstreamSkill = step.skill } = step;
    if (output.has(destination + '/SKILL.md')) throw new Error('重复的下游 Skill：' + skillName(step));
    for (const [relative, file] of walk(source)) {
      if (exclude.test(relative) || (!relative.startsWith('assets/') && /\.(?:test|fixture)\.[^/]+$/u.test(relative)) ||
          omitFromDownstream.some(name => relative === name || relative.startsWith(name + '/'))) continue;
      output.set(destination + '/' + relative, relative === 'SKILL.md' ? downstreamSkill : file);
    }
    if (!output.has(destination + '/SKILL.md')) throw new Error(step.id + ' 必须保留下游 Skill 入口');
  }
  return output;
}

function mappedPaths(files, entries) {
  const map = new Map();
  for (const step of entries) map.set(step.skill, 'skills/' + skillName(step) + '/SKILL.md');
  for (const [relative, file] of files) {
    map.set(file, relative);
    let original = path.dirname(file);
    let destination = path.posix.dirname(relative);
    while (destination.startsWith('skills/')) {
      if (!map.has(original)) map.set(original, destination);
      original = path.dirname(original);
      destination = path.posix.dirname(destination);
    }
  }
  return map;
}

function mappedLink(file, relative, target, map) {
  const index = target.indexOf('#');
  const tail = index < 0 ? '' : target.slice(index);
  const source = path.resolve(path.dirname(file), decodeURIComponent(index < 0 ? target : target.slice(0, index)));
  const destination = map.get(source);
  if (!destination) return null;
  const route = path.posix.relative(path.posix.dirname(relative), destination);
  return (route.startsWith('.') ? route : './' + route) + tail;
}

function content(file, relative, map) {
  const original = fs.readFileSync(file);
  if (file.includes(path.sep + 'vendor' + path.sep)) return original;
  if (relative.endsWith('.md')) {
    return Buffer.from(original.toString('utf8').replace(/\[([^\]\n]+)\]\(([^()\s]+)\)/gu, (match, label, target) => {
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

export function buildLayer(plan, roles, harnessRoot) {
  const roleEntries = [...roles.values()];
  const entries = [...roleEntries, ...plan.steps];
  const sourceFiles = sources(entries);
  const workflow = path.join(harnessRoot, 'WORKFLOWS.md');
  const map = mappedPaths(sourceFiles, entries);
  map.set(workflow, 'WORKFLOWS.md');
  map.set(path.join(harnessRoot, 'CAPABILITIES.md'), 'SKILLS.md');
  const files = new Map();
  for (const [relative, file] of sourceFiles) files.set(relative, readEntry(file, content(file, relative, map)));

  function row(step) {
    const form = step.packageForm ? ' · [表单](' + map.get(step.packageForm.file) + ')' : '';
    return '| \`' + step.id + '\` | [' + step.title + '](skills/' + skillName(step) + '/SKILL.md)' + form + ' |';
  }
  const lines = ['# 项目能力地图', '', '[角色与工作流程](WORKFLOWS.md)', '',
    '## 角色', '', '| 角色 ID | 本地 Skill |', '| --- | --- |', ...roleEntries.map(row), '',
    '## 项目能力', '', '由已确认的能力选择生成。接线和证据以本项目为准。', '',
    '| 能力 | 本地 Skill |', '| --- | --- |', ...plan.steps.map(row)];
  files.set('SKILLS.md', { bytes: Buffer.from(lines.join('\n') + '\n') });
  files.set('WORKFLOWS.md', readEntry(workflow, content(workflow, 'WORKFLOWS.md', map)));
  const selection = { schemaVersion: 1, selected: plan.selected };
  files.set('capabilities.json', { bytes: jsonBytes(selection) });
  const inventory = { schemaVersion: 1, selection, active: plan.steps.map(step => step.id), files: fileRecords(files) };
  const lock = { ...inventory, sha256: digest(inventory) };
  files.set(lockName, { bytes: jsonBytes(lock) });
  return { files, lock };
}

export function readLayer(project) {
  const directory = ordinaryPath(project, layerPath);
  const entry = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!entry) return null;
  if (!entry.isDirectory()) throw new Error('受管层应为项目内目录');
  const lock = readJson(ordinaryPath(directory, lockName));
  if (!lock || lock.schemaVersion !== 1 || !Array.isArray(lock.files)) throw new Error('受管清单格式不正确');
  const { sha256, ...body } = lock;
  if (sha256 !== digest(body)) throw new Error('受管清单已改动，请先审阅');
  const files = new Map([...walk(directory)].filter(([name]) => name !== lockName).map(([name, file]) => [name, readEntry(file)]));
  const actual = fileRecords(files);
  if (digest(actual) !== digest(lock.files)) {
    const damaged = diffFiles(lock.files, actual);
    throw new Error('受管层存在本地修改，保留并停止：' + damaged.map(item => item.path).join('、'));
  }
  return lock;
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

export function installLayer(project, bundle, expected) {
  const target = ordinaryPath(project, layerPath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const lock = path.join(path.dirname(target), '.bifang-write-lock');
  fs.mkdirSync(lock);
  const staged = path.join(lock, 'next');
  const backup = path.join(lock, 'prior');
  let keepBackup = false;
  try {
    fs.mkdirSync(staged);
    writeTree(staged, bundle.files);
    if ((readLayer(project)?.sha256 ?? null) !== expected) throw new Error('受管层在规划后发生变化，请重做预览');
    if (expected) fs.renameSync(target, backup);
    try { fs.renameSync(staged, target); }
    catch (error) {
      if (expected) {
        try { fs.renameSync(backup, target); }
        catch (rollback) {
          keepBackup = true;
          throw new AggregateError([error, rollback], '无法恢复原受管层，请查看 ' + backup);
        }
      }
      throw error;
    }
  } finally {
    if (!keepBackup) fs.rmSync(lock, { recursive: true, force: true });
  }
}
