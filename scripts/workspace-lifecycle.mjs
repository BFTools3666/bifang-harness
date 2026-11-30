import fs from 'node:fs';
import path from 'node:path';
import { jsonBytes, ordinaryPath, writeTree } from './lifecycle-io.mjs';
import { assertDownstreamLocation, emptyTarget, prepareProject, scaffoldProject } from './project-lifecycle.mjs';
import { assertOutsideProject, creationRoot } from './project-creation-location.mjs';
import { describeWorkspaceProject } from './workspace-project.mjs';
import { readWorkspace, workspaceManifest } from './workspace-runner.mjs';
import { readWorkspaceRequest } from './workflow-forms.mjs';
import { ensureFramework, withFramework, workspaceFiles, workspaceLock } from './workspace-layout.mjs';
import { frameworkDirectory, inspectFramework, requireFrameworkPaths } from './workspace-framework.mjs';
import { initializeWorkspaceRepository } from '../.agents/skills/bifang-git-release/scripts/repository.mjs';

export function createWorkspace({ values, harnessRoot }) {
  const root = creationRoot(values.root);
  assertOutsideProject(root);
  assertDownstreamLocation(root, { packs: [] }, harnessRoot);
  emptyTarget(root);
  const names = readWorkspaceRequest(values.request, path.basename(root));
  const manifest = withFramework({ schemaVersion: 1, ...names, repository: 'monorepo', projects: [] });
  const result = { root, ...names, projects: [], manifest: workspaceManifest,
    repository: manifest.repository, framework: frameworkDirectory, scripts: ['projects', 'dev', 'debug', 'test'] };
  if (!values.apply) return { status: 'preview', ...result };

  const stage = fs.mkdtempSync(path.join(path.dirname(root), '.bifang-workspace-'));
  try {
    const stagedRoot = path.join(stage, 'workspace');
    fs.mkdirSync(stagedRoot);
    writeTree(stagedRoot, workspaceFiles(manifest));
    ensureFramework(stagedRoot);
    initializeWorkspaceRepository(stagedRoot);
    creationRoot(values.root, { expected: root });
    assertOutsideProject(root);
    emptyTarget(root);
    const previous = path.join(stage, 'empty-root');
    const existing = fs.lstatSync(root, { throwIfNoEntry: false });
    if (existing && process.platform !== 'win32') fs.chmodSync(stagedRoot, existing.mode & 0o777);
    if (existing) fs.renameSync(root, previous);
    try {
      fs.renameSync(stagedRoot, root);
    } catch (error) {
      if (existing && !fs.existsSync(root)) fs.renameSync(previous, root);
      throw error;
    }
    return { status: 'created', ...result };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function vacant(target, manifest, id) {
  if (id === frameworkDirectory || (manifest.repository === 'monorepo' && id === 'docs') ||
      manifest.projects.some(project => project.id === id ||
      project.directory.toLowerCase() === id.toLowerCase()) || fs.lstatSync(target, { throwIfNoEntry: false })) {
    throw new Error('子项目 ID 或目录已存在：' + id);
  }
}

function publishProject(target, staged, current, stagedManifest, verify) {
  const source = fs.lstatSync(staged);
  fs.renameSync(staged, target);
  try {
    if (!fs.readFileSync(current.file).equals(current.bytes)) throw new Error('Workspace 清单已改变，请重新预览');
    verify();
    fs.renameSync(stagedManifest, current.file);
  } catch (error) {
    const installed = fs.lstatSync(target, { throwIfNoEntry: false });
    if (installed?.dev === source.dev && installed.ino === source.ino) fs.renameSync(target, staged);
    throw error;
  }
}

export async function addWorkspaceProject(input) {
  const { values, harnessRoot, catalog } = input;
  const workspace = creationRoot(values.root, { existing: true });
  assertDownstreamLocation(workspace, catalog, harnessRoot, { allowAncestor: true });
  const original = readWorkspace(workspace);
  const prepared = prepareProject(input, workspace);
  const { root, identity: { projectId }, purpose } = prepared;
  vacant(root, original.manifest, projectId);
  const preview = { workspace, ...prepared.preview, purpose, framework: frameworkDirectory };
  if (!values.apply) return { status: 'preview', ...preview };

  const directory = ordinaryPath(workspace, '.harness');
  const lock = ordinaryPath(workspace, workspaceLock);
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Workspace 有另一次添加正在进行');
    throw error;
  }
  try {
    const current = readWorkspace(workspace);
    vacant(root, current.manifest, projectId);
    const stage = fs.mkdtempSync(path.join(directory, '.bifang-project-'));
    let preserveStage = false;
    try {
      const staged = path.join(stage, projectId);
      ensureFramework(stage);
      const record = await scaffoldProject(prepared, staged, harnessRoot, stage);
      if (current.manifest.repository === 'monorepo' && fs.lstatSync(path.join(staged, '.git'), { throwIfNoEntry: false })) {
        throw new Error('适配器不应在 Monorepo 成员内建立 Git 仓库：' + projectId);
      }
      const member = describeWorkspaceProject(staged, record);
      const next = withFramework({ ...current.manifest, projects: [...current.manifest.projects, member] });
      for (const entry of member.development) {
        const cwd = ordinaryPath(staged, entry.cwd);
        if (!fs.lstatSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
          throw new Error(member.id + ' 的开发目录缺失：' + entry.cwd);
        }
      }
      const stagedManifest = path.join(stage, workspaceManifest);
      fs.writeFileSync(stagedManifest, jsonBytes(next));
      creationRoot(values.root, { existing: true, expected: workspace });
      vacant(root, current.manifest, projectId);
      const frameworkCreated = ensureFramework(workspace);
      const installed = [];
      try {
        for (const name of fs.readdirSync(path.join(stage, frameworkDirectory))) {
          const relative = frameworkDirectory + '/' + name;
          const target = ordinaryPath(workspace, relative);
          const source = ordinaryPath(stage, relative);
          if (fs.lstatSync(target, { throwIfNoEntry: false })) throw new Error('framework 库目录已存在：' + relative);
          fs.renameSync(source, target);
          installed.push({ source, target });
        }
        publishProject(root, staged, current, stagedManifest, () => requireFrameworkPaths(inspectFramework(root, workspace)));
      } catch (error) {
        try {
          for (const { source, target } of installed.reverse()) fs.renameSync(target, source);
          if (frameworkCreated) fs.rmdirSync(path.join(workspace, frameworkDirectory));
        } catch (rollback) {
          preserveStage = true;
          throw new AggregateError([error, rollback], '子项目或 framework 未能完整回退：' + stage);
        }
        throw error;
      }
      return { status: 'added', workspace, root, member, ...record };
    } finally {
      if (!preserveStage) fs.rmSync(stage, { recursive: true, force: true });
    }
  } finally {
    fs.rmdirSync(lock);
  }
}
