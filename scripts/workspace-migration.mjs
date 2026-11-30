import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { digest, fileRecords, jsonBytes, ordinaryPath, sha256, writeTree } from './lifecycle-io.mjs';
import { ensureFramework, workspaceFiles, workspaceLock, workspaceMemberId, workspaceRuntimeFiles, withFramework } from './workspace-layout.mjs';
import { frameworkDirectory } from './workspace-framework.mjs';
import { readWorkspace } from './workspace-runner.mjs';

function git(root, args) {
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX']) delete env[key];
  return spawnSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false',
    '-C', root, ...args], { env, encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, windowsHide: true });
}

function gitIdentity(root, moving) {
  const dotGit = path.join(root, '.git');
  const entry = fs.lstatSync(dotGit, { throwIfNoEntry: false });
  if (!entry) {
    if (moving && git(root, ['rev-parse', '--show-toplevel']).status === 0) {
      throw new Error('项目属于外层 Git 工作区，请选择独立项目的 Git 根');
    }
    return null;
  }
  if (!entry.isDirectory()) {
    if (moving) throw new Error('目录迁移需要本地 .git 目录，当前项目由外部 Git 工作区管理');
    return null;
  }
  const worktree = git(root, ['config', '--local', '--get', 'core.worktree']);
  if (moving && (worktree.status === 0 || ['commondir', 'worktrees', 'objects/info/alternates']
    .some(relative => fs.existsSync(path.join(dotGit, relative))))) {
    throw new Error('Git 项目声明了外部工作树或对象库，需先处理这些路径再迁移目录');
  }
  const head = git(root, ['rev-parse', '--verify', 'HEAD']);
  const branch = git(root, ['symbolic-ref', '--quiet', 'HEAD']);
  const status = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all']);
  if (status.status !== 0) throw new Error('无法读取项目 Git 状态：' + String(status.stderr || status.error?.message));
  const index = path.join(dotGit, 'index');
  return {
    head: head.status === 0 ? String(head.stdout).trim() : null,
    branch: branch.status === 0 ? String(branch.stdout).trim() : null,
    indexSha256: fs.existsSync(index) ? sha256(fs.readFileSync(index)) : null,
    statusSha256: sha256(status.stdout),
  };
}

function developmentEntries(scan) {
  const routes = [];
  const assigned = new Set();
  function append(name, cwd, command, args) {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '');
    const base = /^[a-z]/u.test(slug) ? slug : 'dev-' + slug;
    let id = base;
    for (let index = 2; assigned.has(id); index += 1) id = base + '-' + index;
    assigned.add(id);
    routes.push({ id, cwd, command, args });
  }
  for (const project of scan.projects) {
    const scripts = project.scripts.filter(script => script.command && /^dev(?:$|:)/u.test(script.name));
    if (!scripts.length) scripts.push(...project.scripts.filter(script => script.command && script.name === 'start'));
    if (!scripts.length) {
      const tauri = project.scripts.find(script => script.command && script.name === 'tauri');
      if (tauri) scripts.push({ ...tauri, args: [...tauri.args, 'dev'] });
    }
    for (const { name, command, args } of scripts) append(name, project.directory, command, args);
    if (project.goServer) append('server', project.directory, 'go', ['run', './cmd/server']);
  }
  return routes;
}

export function planWorkspaceMigration(root, parent, scan) {
  if (parent?.manifest.repository === 'monorepo' && fs.lstatSync(path.join(root, '.git'), { throwIfNoEntry: false })) {
    throw new Error('Monorepo 成员中存在单独的 Git 仓库，须先明确其历史的迁移方式：' + root);
  }
  const source = fs.lstatSync(root);
  const directory = path.basename(root);
  const moving = !parent;
  const workspace = parent?.root ?? root;
  const projects = parent?.manifest.projects ?? [];
  const member = parent?.member ?? {
    id: workspaceMemberId(directory, projects),
    directory, name: directory, purpose: '既有项目',
    technologies: [...new Set(scan.projects.flatMap(project => project.technologies))],
    targetPlatforms: [...new Set(scan.projects.flatMap(project => project.targets))],
    development: developmentEntries(scan),
  };
  const manifest = withFramework({ schemaVersion: 1, name: directory, ...parent?.manifest,
    projects: parent?.member ? projects : [...projects, member] });
  const files = workspaceFiles(manifest);
  const entry = moving ? undefined : fs.lstatSync(ordinaryPath(workspace, frameworkDirectory), { throwIfNoEntry: false });
  if (entry && !entry.isDirectory()) throw new Error('framework 必须为 Workspace 下的普通目录');
  const nextManifest = jsonBytes(manifest);
  const manifestChanged = !parent || !nextManifest.equals(parent.bytes) &&
    (parent.manifest.framework !== manifest.framework || !parent.member);
  const workspaceEdits = [];
  if (parent) {
    for (const relative of workspaceRuntimeFiles) {
      const file = ordinaryPath(workspace, relative);
      const previous = fs.lstatSync(file, { throwIfNoEntry: false });
      if (previous && !previous.isFile()) throw new Error('Workspace 入口应为普通文件：' + relative);
      const before = previous ? fs.readFileSync(file) : null;
      const after = files.get(relative).bytes;
      if (!before?.equals(after)) workspaceEdits.push({ file, relative, before, after, mode: previous?.mode });
    }
  }
  const beforeGit = gitIdentity(root, moving);
  const projectRoot = path.join(workspace, member.directory);
  const summary = {
    action: moving ? 'wrap' : parent.member ? 'upgrade-member' : 'register',
    sourceRoot: root, workspaceRoot: workspace, projectRoot, member,
    framework: frameworkDirectory, createFramework: !entry,
    ...(moving ? { workspaceFiles: fileRecords(files) } : { updateWorkspaceManifest: manifestChanged,
      workspaceFiles: workspaceEdits.map(({ relative, before, after }) => ({
        path: relative, before: before ? sha256(before) : null, sha256: sha256(after),
      })) }),
    workspaceSha256: digest(manifest), git: beforeGit,
  };
  return { summary, parent, source, beforeGit, files, nextManifest, manifestChanged, workspaceEdits };
}

function sameEntry(left, right) {
  return left?.dev === right.dev && left?.ino === right.ino;
}

function move(source, target) {
  if (fs.lstatSync(target, { throwIfNoEntry: false })) throw new Error('目录目标已出现：' + target);
  fs.renameSync(source, target);
}

function assertOwnedWorkspace(root, member, files, expected) {
  const changed = relative => { throw new Error('回退时发现 Workspace 有其他改动：' + relative); };
  if (!sameEntry(fs.lstatSync(root, { throwIfNoEntry: false }), expected)) changed(root);
  const remaining = new Map(files);
  function check(directory, prefix = '') {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const relative = path.posix.join(prefix, entry.name);
      const file = path.join(directory, entry.name);
      if (relative === member.directory && entry.isDirectory()) continue;
      if (entry.isDirectory() && ['.harness', frameworkDirectory, workspaceLock].includes(relative)) {
        check(file, relative);
        continue;
      }
      const template = remaining.get(relative);
      if (!template || !entry.isFile() || !fs.readFileSync(file).equals(template.bytes)) changed(relative);
      remaining.delete(relative);
    }
  }
  check(root);
  if (remaining.size) changed(remaining.keys().next().value);
}

function replaceWorkspaceFile(lock, token, edit, undo) {
  const { file, before, after, mode } = edit;
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (entry ? !entry.isFile() || !before?.equals(fs.readFileSync(file)) : before !== null) {
    throw new Error('Workspace 文件在预览后发生变化：' + (edit.relative ?? file));
  }
  const next = path.join(lock, token);
  fs.writeFileSync(next, after, { flag: 'wx', mode: mode ? mode & 0o777 : 0o644 });
  const installed = fs.lstatSync(next);
  if (entry) fs.renameSync(next, file);
  else fs.linkSync(next, file);
  undo.push(() => {
    const current = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!current?.isFile() || !sameEntry(current, installed) || !fs.readFileSync(file).equals(after)) {
      throw new Error('回退时发现 Workspace 文件有其他改动：' + file);
    }
    if (before) {
      fs.writeFileSync(next, before, { flag: 'wx', mode: mode ? mode & 0o777 : 0o644 });
      fs.renameSync(next, file);
    } else fs.unlinkSync(file);
  });
}

export async function applyWorkspaceMigration(migration, framework, validate, apply) {
  const { summary, parent, source, beforeGit, files, nextManifest } = migration;
  const { sourceRoot, workspaceRoot, projectRoot, member } = summary;
  const moving = summary.action === 'wrap';
  const lock = moving ? path.join(path.dirname(sourceRoot), '.bifang-migrate-' + digest(sourceRoot).slice(0, 12))
    : ordinaryPath(workspaceRoot, workspaceLock);
  try { fs.mkdirSync(lock); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('Workspace 正在变更或保留恢复现场：' + lock);
    throw error;
  }
  const undo = [];
  let recovery = false;
  let completed = false;
  try {
    if (!sameEntry(fs.lstatSync(sourceRoot, { throwIfNoEntry: false }), source) ||
        digest(gitIdentity(sourceRoot, moving)) !== digest(beforeGit)) {
      throw new Error('项目目录或 Git 状态在预览后发生变化，请重新预览');
    }
    if (parent && !readWorkspace(workspaceRoot).bytes.equals(parent.bytes)) {
      throw new Error('Workspace 清单在预览后发生变化，请重新预览');
    }
    validate();
    fs.writeFileSync(path.join(lock, 'recovery.json'), jsonBytes({ ...summary, frameworkPlan: framework }), { flag: 'wx' });
    if (moving) {
      const staged = path.join(lock, 'workspace');
      const nested = path.join(staged, member.directory);
      fs.mkdirSync(staged, { mode: source.mode & 0o777 });
      writeTree(staged, files);
      ensureFramework(staged);
      fs.mkdirSync(path.join(staged, workspaceLock));
      const wrapper = fs.lstatSync(staged);
      move(sourceRoot, nested);
      undo.push(() => {
        if (!sameEntry(fs.lstatSync(nested, { throwIfNoEntry: false }), source)) {
          throw new Error('回退时项目目录已经被替换：' + nested);
        }
        move(nested, sourceRoot);
      });
      move(staged, workspaceRoot);
      undo.push(() => {
        assertOwnedWorkspace(workspaceRoot, member, files, wrapper);
        move(workspaceRoot, staged);
      });
      if (!sameEntry(fs.lstatSync(projectRoot), source) ||
          digest(gitIdentity(projectRoot, true)) !== digest(beforeGit)) {
        throw new Error('项目下移后的目录或 Git 状态复核失败');
      }
    } else {
      if (ensureFramework(workspaceRoot)) undo.push(() => fs.rmdirSync(path.join(workspaceRoot, frameworkDirectory)));
      for (const [index, edit] of migration.workspaceEdits.entries()) replaceWorkspaceFile(lock, 'runner-' + index, edit, undo);
      if (migration.manifestChanged) {
        replaceWorkspaceFile(lock, 'workspace.json', { file: parent.file, before: parent.bytes, after: nextManifest }, undo);
      }
    }
    const registered = readWorkspace(workspaceRoot).manifest.projects.find(item => item.id === member.id);
    if (registered?.directory !== member.directory) throw new Error('下移后的 Workspace 成员登记未通过核对');
    for (const { cwd } of registered.development) {
      if (!fs.lstatSync(ordinaryPath(projectRoot, cwd), { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error('开发目录未通过核对：' + cwd);
      }
    }
    const result = await apply(projectRoot, workspaceRoot, lock, undo);
    completed = true;
    return result;
  } catch (error) {
    try {
      for (const restore of undo.reverse()) restore();
    } catch (rollback) {
      recovery = true;
      throw new AggregateError([error, rollback], '目录变更未能完整回退，请保留恢复目录 ' + lock);
    }
    throw error;
  } finally {
    if (!recovery) {
      if (moving && completed) fs.rmdirSync(path.join(workspaceRoot, workspaceLock));
      fs.rmSync(lock, { recursive: true, force: true });
    }
  }
}
