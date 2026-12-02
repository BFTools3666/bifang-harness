import fs from 'node:fs';
import path from 'node:path';
import { assertFields, readJson } from './catalog.mjs';
import { ordinaryPath, projectStatePath, relativeInside, sha256 } from './lifecycle-io.mjs';
import { agentsPath, appendRustAgentInstructions, planRustAgentInstructions } from './rust-project-agents.mjs';
import { frameworkDirectory, librarySnapshot } from './workspace-framework.mjs';

function projectFile(root, relative) {
  if (typeof relative !== 'string' || relative.split('/').some(segment =>
    !segment || segment === '.' || segment === '..' || segment === '.git' ||
    /[\\:\u0000-\u001f]/u.test(segment)) ||
    /^\.harness\/(?:bifang(?:\/|$)|\.bifang|release-context\.json$)/u.test(relative)) {
    throw new Error('迁移文件应为项目内普通相对路径：' + relative);
  }
  return relative === '.harness/stages.json' ? projectStatePath(root, 'stages.json') : ordinaryPath(root, relative);
}

export function frameworkChanges(root, workspace, filename, defaults = {}) {
  const input = filename ? readJson(filename) : { schemaVersion: 1, moves: [], edits: [], tests: [] };
  assertFields(input, ['schemaVersion', 'moves', 'edits', 'tests'], 'framework Plan');
  const { moves = [], edits = [], tests = [] } = input;
  if (input.schemaVersion !== 1 || !Array.isArray(moves) || !Array.isArray(edits) ||
      !Array.isArray(tests) || tests.some(item => typeof item !== 'string' || !item.trim())) {
    throw new Error('framework Plan 需要 schemaVersion 1 及 moves、edits、tests 数组');
  }
  const libraries = [];
  for (const move of moves) {
    assertFields(move, ['from', 'name'], 'framework 库迁移');
    if (typeof move.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(move.name) ||
        libraries.some(item => item.name.toLowerCase() === move.name.toLowerCase())) {
      throw new Error('framework 库目录名无效或重复：' + move.name);
    }
    const source = projectFile(root, move.from);
    if (move.from === '.harness' || move.from.startsWith('.harness/') ||
        !fs.lstatSync(source, { throwIfNoEntry: false })?.isDirectory() ||
        fs.lstatSync(path.join(source, '.git'), { throwIfNoEntry: false }) ||
        libraries.some(item => relativeInside(path.join(root, item.from), source) ||
          relativeInside(source, path.join(root, item.from)))) {
      throw new Error('库源目录须独立且位于项目内：' + move.from);
    }
    const snapshot = librarySnapshot(source);
    if (!snapshot.manifests.length) throw new Error('库源缺少 package.json、Cargo.toml 或 go.mod：' + move.from);
    const to = frameworkDirectory + '/' + move.name;
    if (workspace && fs.lstatSync(ordinaryPath(workspace, to), { throwIfNoEntry: false })) {
      throw new Error('framework 库目录已存在：' + to);
    }
    libraries.push({ from: move.from, name: move.name, to, ...snapshot });
  }
  const files = new Map();
  const requested = [...edits, ...(defaults.edits ?? []).filter(item => !edits.some(entry => entry?.path === item.path))];
  for (const edit of requested) {
    assertFields(edit, ['path', 'content', 'afterMove'], 'framework 文件变更');
    const target = projectFile(root, edit.path);
    const afterMove = edit.afterMove === true;
    const key = afterMove ? 'after:' + edit.path : edit.path;
    if (files.has(key) || (typeof edit.content !== 'string' && edit.content !== null) ||
        (edit.afterMove !== undefined && typeof edit.afterMove !== 'boolean')) {
      throw new Error('文件变更内容无效或重复：' + edit.path);
    }
    if (afterMove && !libraries.some(library => relativeInside(path.join(root, library.from), target))) {
      throw new Error('afterMove 入口须位于已下移的原库路径：' + edit.path);
    }
    const stat = afterMove ? undefined : fs.lstatSync(target, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw new Error('只能修改普通文件：' + edit.path);
    const content = edit.path === agentsPath ? appendRustAgentInstructions(edit.content, defaults.rustInstructions) : edit.content;
    if (!stat && content === null) throw new Error('删除目标不存在：' + edit.path);
    const before = stat ? sha256(fs.readFileSync(target)) : null;
    const after = content === null ? null : sha256(Buffer.from(content));
    if (before === after) continue;
    files.set(key, { ...edit, content, before, after });
  }
  if (!requested.some(edit => edit.path === agentsPath)) {
    const agents = planRustAgentInstructions(root, defaults.rustInstructions);
    if (agents) files.set(agentsPath, { path: agentsPath, content: agents.after.toString('utf8'),
      before: agents.before ? sha256(agents.before) : null, after: sha256(agents.after) });
  }
  const ordered = [...files.values()].sort((left, right) => Number(left.afterMove === true) - Number(right.afterMove === true));
  const summary = { moves: libraries,
    files: ordered.map(({ path: file, before, after, afterMove }, index) =>
      ({ path: file, before, after, ...(afterMove ? { afterMove } : {}), ...(before ? { backup: 'file-' + index } : {}) })),
    tests };
  return { libraries, files: ordered, summary };
}

function undoDirectories(directory, root, undo) {
  if (directory === root || fs.existsSync(directory)) return;
  undoDirectories(path.dirname(directory), root, undo);
  fs.mkdirSync(directory);
  undo.push(() => {
    try { fs.rmdirSync(directory); }
    catch (error) { if (error.code !== 'ENOTEMPTY') throw error; }
  });
}

export function applyFrameworkChanges(root, workspace, changes, stage, undo) {
  for (const library of changes.libraries) {
    if (librarySnapshot(projectFile(root, library.from)).sourceSha256 !== library.sourceSha256 ||
        fs.lstatSync(ordinaryPath(workspace, library.to), { throwIfNoEntry: false })) {
      throw new Error('framework 库在预览后发生变化：' + library.from);
    }
  }
  function applyFiles(afterMove) {
    for (const [index, edit] of changes.files.entries()) {
      if ((edit.afterMove === true) !== afterMove) continue;
      const { path: relative, content, before, after } = edit;
      const file = projectFile(root, relative);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if ((stat?.isFile() ? sha256(fs.readFileSync(file)) : null) !== before || (stat && !stat.isFile())) {
        throw new Error('迁移文件在预览后发生变化：' + relative);
      }
      const backup = path.join(stage, 'file-' + index);
      const staged = content === null ? null : path.join(stage, 'next-file-' + index);
      if (staged) {
        fs.writeFileSync(staged, content, { flag: 'wx', mode: stat ? stat.mode & 0o777 : 0o644 });
        if (stat && process.platform !== 'win32') fs.chmodSync(staged, stat.mode & 0o777);
      }
      undoDirectories(path.dirname(file), root, undo);
      if (stat) fs.renameSync(file, backup);
      let installed;
      undo.push(() => {
        const current = fs.lstatSync(file, { throwIfNoEntry: false });
        if (installed) {
          if (!current?.isFile() || current.dev !== installed.dev || current.ino !== installed.ino ||
              sha256(fs.readFileSync(file)) !== after) {
            throw new Error('回退时发现迁移文件有其他改动：' + relative);
          }
          fs.unlinkSync(file);
        } else if (current) {
          throw new Error('回退时发现迁移文件有其他改动：' + relative);
        }
        if (stat) fs.linkSync(backup, file);
      });
      if (stat && sha256(fs.readFileSync(backup)) !== before) throw new Error('迁移文件在应用时发生变化：' + relative);
      if (staged) {
        const identity = fs.lstatSync(staged);
        fs.linkSync(staged, file);
        installed = identity;
      }
    }
  }
  applyFiles(false);
  for (const { from, to } of changes.libraries) {
    const source = projectFile(root, from);
    const destination = ordinaryPath(workspace, to);
    if (fs.lstatSync(destination, { throwIfNoEntry: false })) throw new Error('framework 库目录已存在：' + to);
    const identity = fs.lstatSync(source);
    fs.renameSync(source, destination);
    undo.push(() => {
      const current = fs.lstatSync(destination, { throwIfNoEntry: false });
      if (!current?.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino ||
          fs.lstatSync(source, { throwIfNoEntry: false })) {
        throw new Error('回退时发现 framework 库目录有其他改动：' + to);
      }
      fs.renameSync(destination, source);
    });
  }
  applyFiles(true);
}
