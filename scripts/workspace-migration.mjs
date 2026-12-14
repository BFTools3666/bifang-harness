import fs from 'node:fs';
import path from 'node:path';
import { digest, fileRecords, jsonBytes, ordinaryPath, sha256, writeTree } from './lifecycle-io.mjs';
import { ensureFramework, workspaceFiles, workspaceLock, workspaceMemberId, workspaceRuntimeFiles, withFramework } from './workspace-layout.mjs';
import { frameworkDirectory } from './workspace-framework.mjs';
import { readWorkspace } from './workspace-runner.mjs';
import { agentsPath, planWorkspaceAgentRules, verifyMemberAgentRules, workspaceEditRecords } from './workspace-agent-rules.mjs';
import { assertWindowsCanReplaceDirectory } from './project-creation-location.mjs';

/** 本次适配器声明的环境变量合集，用于不由适配器报告的入口。 */
function declaredDevelopmentEnv(verified) {
  const declared = verified.map(report => report.developmentEnv).filter(Boolean);
  const env = Object.assign({}, ...declared.map(item => item.env));
  const debugEnv = Object.assign({}, ...declared.map(item => item.debug));
  return { env, ...(Object.keys(debugEnv).length ? { debugEnv } : {}) };
}

function developmentEntries(scan, verified) {
  const routes = [];
  const assigned = new Set();
  function append(name, route) {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '');
    const base = /^[a-z]/u.test(slug) ? slug : 'dev-' + slug;
    let id = base;
    for (let index = 2; assigned.has(id); index += 1) id = base + '-' + index;
    assigned.add(id);
    routes.push({ ...route, id });
  }
  // 适配器 check 报告的开发入口优先；未被适配器覆盖的目录沿用其 dev 或 start 脚本。
  const covered = new Set();
  for (const report of verified) {
    for (const route of report.workspace?.development ?? []) {
      append(route.id, route);
      covered.add(route.cwd);
    }
  }
  // 适配器未覆盖的脚本入口沿用本次适配器声明的开发环境变量。
  const declaredEnv = declaredDevelopmentEnv(verified);
  for (const project of scan.projects) {
    if (covered.has(project.directory)) continue;
    const scripts = project.scripts.filter(script => script.command && /^dev(?:$|:)/u.test(script.name));
    if (!scripts.length) scripts.push(...project.scripts.filter(script => script.command && script.name === 'start'));
    for (const { name, command, args } of scripts) append(name, { cwd: project.directory, command, args, ...declaredEnv });
  }
  if (routes.filter(route => route.default).length > 1) {
    for (const route of routes) delete route.default;
  }
  return routes;
}

/** 旧版登记的入口按适配器报告补上能力包声明的环境变量，入口已有的设置保持不变。 */
function backfillDevelopmentEnv(member, verified) {
  if (!verified.length) return member;
  const reported = new Map(verified.flatMap(report => report.workspace?.development ?? []).map(route => [route.id, route]));
  const fallback = declaredDevelopmentEnv(verified);
  const development = member.development.map(entry => {
    if (entry.env) return entry;
    const match = reported.get(entry.id);
    const route = match && match.cwd === entry.cwd && match.command === entry.command ? match : fallback;
    return { ...entry, env: route.env ?? {}, ...(route.debugEnv && !entry.debugEnv ? { debugEnv: route.debugEnv } : {}) };
  });
  return { ...member, development };
}

function refreshDevelopment(member, verified) {
  member = backfillDevelopmentEnv(member, verified);
  const reports = verified.filter(report => report.adoptsCargoBinary);
  if (!reports.length) return member;
  const offered = developmentEntries({ projects: [] }, reports);
  const existing = new Set(member.development.map(entry => entry.id));
  const nextDefault = !member.development.some(entry => entry.default) && member.development.length <= 1
    ? offered.find(entry => entry.default && (!member.development.length || existing.has(entry.id))) : undefined;
  const development = member.development.map(entry => entry.id === nextDefault?.id ? { ...entry, default: true } : entry);
  for (const entry of offered) {
    if (!existing.has(entry.id)) development.push(entry.default && entry !== nextDefault ? { ...entry, default: false } : entry);
  }
  const technologies = [...new Set([...member.technologies, ...reports.flatMap(report => report.workspace.technologies)])];
  return { ...member, technologies, development };
}

/** repositoryIdentity 由 Git 能力包提供，用于在预览与应用之间复核仓库状态。 */
export function planWorkspaceMigration(root, parent, scan, repositoryIdentity, verified = [],
  { rustInstructions, memberFiles = [], moves = [] } = {}) {
  if (parent?.manifest.repository === 'monorepo' && fs.lstatSync(path.join(root, '.git'), { throwIfNoEntry: false })) {
    throw new Error('Monorepo 成员中存在单独的 Git 仓库，须先明确其历史的迁移方式：' + root);
  }
  const source = fs.lstatSync(root);
  const directory = path.basename(root);
  const moving = !parent;
  const workspace = parent?.root ?? root;
  const projects = parent?.manifest.projects ?? [];
  const member = parent?.member ? refreshDevelopment(parent.member, verified) : {
    id: workspaceMemberId(directory, projects),
    directory, name: directory, purpose: '既有项目',
    technologies: [...new Set(scan.projects.flatMap(project => project.technologies))],
    targetPlatforms: [...new Set(scan.projects.flatMap(project => project.targets))],
    development: developmentEntries(scan, verified),
  };
  const manifest = withFramework({ schemaVersion: 1, name: directory, ...parent?.manifest,
    projects: parent?.member ? projects.map(project => project === parent.member ? member : project) : [...projects, member] });
  const files = workspaceFiles(manifest);
  const agents = planWorkspaceAgentRules(workspace, { initial: files.get(agentsPath).bytes,
    moving, directory: member.directory, memberFiles, moves, rustInstructions });
  if (moving) files.set(agentsPath, { bytes: agents.after });
  const entry = moving ? undefined : fs.lstatSync(ordinaryPath(workspace, frameworkDirectory), { throwIfNoEntry: false });
  if (entry && !entry.isDirectory()) throw new Error('framework 必须为 Workspace 下的普通目录');
  const nextManifest = jsonBytes(manifest);
  const manifestChanged = !parent || !nextManifest.equals(parent.bytes) &&
    (parent.manifest.framework !== manifest.framework || !parent.member || JSON.stringify(member) !== JSON.stringify(parent.member));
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
    workspaceEdits.push(...agents.edits);
  }
  const beforeGit = repositoryIdentity(root, moving);
  const projectRoot = path.join(workspace, member.directory);
  // runner 只读取入口登记的环境变量。其他成员的旧入口在各自升级时才按其能力包声明补上。
  const runnerChanged = workspaceEdits.some(edit => workspaceRuntimeFiles.includes(edit.relative));
  const pendingDevelopmentEnv = runnerChanged ? manifest.projects.filter(project => project.id !== member.id &&
    project.development.some(route => route.env === undefined)).map(project => project.id) : [];
  const summary = {
    action: moving ? 'wrap' : parent.member ? 'upgrade-member' : 'register',
    sourceRoot: root, workspaceRoot: workspace, projectRoot, member,
    framework: frameworkDirectory, createFramework: !entry,
    ...(moving ? { workspaceFiles: fileRecords(files) } : { updateWorkspaceManifest: manifestChanged,
      workspaceFiles: workspaceEditRecords(workspaceEdits) }),
    agentRules: { path: agentsPath, sha256: sha256(agents.after), sources: memberFiles.map(rule => rule.relative) },
    ...(pendingDevelopmentEnv.length ? { pendingDevelopmentEnv: { members: pendingDevelopmentEnv,
      message: '这些成员的开发入口由旧版登记，请用 self-update 或逐个 upgrade 一并升级以补上能力包声明的环境变量' } } : {}),
    workspaceSha256: digest(manifest), git: beforeGit,
  };
  return { summary, parent, source, beforeGit, repositoryIdentity, files, nextManifest, manifestChanged, workspaceEdits, memberFiles };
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

export function replaceWorkspaceFile(lock, token, edit, undo) {
  const { file, before, after, mode } = edit;
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (entry ? !entry.isFile() || !before?.equals(fs.readFileSync(file)) : before !== null) {
    throw new Error('Workspace 文件在预览后发生变化：' + (edit.relative ?? file));
  }
  const next = path.join(lock, token);
  if (after === null) {
    fs.renameSync(file, next);
    undo.push(() => {
      if (fs.lstatSync(file, { throwIfNoEntry: false })) throw new Error('回退时发现 Workspace 文件有其他改动：' + file);
      fs.linkSync(next, file);
    });
    if (!fs.readFileSync(next).equals(before)) throw new Error('Workspace 文件在应用时发生变化：' + file);
    return;
  }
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
  if (moving) assertWindowsCanReplaceDirectory(sourceRoot);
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
        digest(migration.repositoryIdentity(sourceRoot, moving)) !== digest(beforeGit)) {
      throw new Error('项目目录或 Git 状态在预览后发生变化，请重新预览');
    }
    if (parent && !readWorkspace(workspaceRoot).bytes.equals(parent.bytes)) {
      throw new Error('Workspace 清单在预览后发生变化，请重新预览');
    }
    verifyMemberAgentRules(sourceRoot, migration.memberFiles);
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
          digest(migration.repositoryIdentity(projectRoot, true)) !== digest(beforeGit)) {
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
    const ruleFile = ordinaryPath(workspaceRoot, summary.agentRules.path);
    if (!fs.lstatSync(ruleFile, { throwIfNoEntry: false })?.isFile() ||
        sha256(fs.readFileSync(ruleFile)) !== summary.agentRules.sha256) {
      throw new Error('Workspace AGENTS.md 已变化，请重新预览');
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
