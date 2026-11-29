import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jsonBytes, ordinaryPath, projectRoot, writeTree } from './lifecycle-io.mjs';
import { assertCreationLocation, emptyTarget, prepareProject, scaffoldProject } from './project-lifecycle.mjs';
import { describeWorkspaceProject } from './workspace-project.mjs';
import { readWorkspace, validateWorkspace, workspaceManifest } from './workspace-runner.mjs';
import { readWorkspaceRequest } from './workflow-forms.mjs';
import { stageRunnerName } from './stage-runner.mjs';

const runner = '.harness/run-workspace.mjs';
const runnerSource = fileURLToPath(new URL('./workspace-runner.mjs', import.meta.url));

function workspaceFiles(manifest) {
  const packageJson = {
    name: 'bifang-workspace',
    private: true,
    engines: { node: '>=20' },
    scripts: {
      projects: 'node ' + runner + ' list',
      dev: 'node ' + runner + ' dev',
      debug: 'node ' + runner + ' debug',
      test: 'node ' + runner + ' test',
    },
  };
  const agents = '# Workspace\n\n从 [项目目录清单](workspace.json) 找到子项目、用途和技术栈，再进入其目录读取项目入口。\n\n' +
    '从此目录运行 `pnpm run projects` 列出项目，运行 `pnpm run dev <项目 ID> [开发入口]` 启动，' +
    '运行 `pnpm run debug <项目 ID> [开发入口]` 启用调试输出。运行 `pnpm run test <项目 ID>` 执行单元测试。' +
    '开发依赖与发布通过各子项目声明的入口管理。\n\n' +
    '使用 Harness 的 `add` 命令追加子项目。' +
    '步骤见 [Workspace 创建与追加](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#workspace-创建与追加)。\n';
  return new Map([
    ['package.json', { bytes: jsonBytes(packageJson) }],
    [workspaceManifest, { bytes: jsonBytes(manifest) }],
    [runner, { bytes: fs.readFileSync(runnerSource) }],
    ['.harness/' + stageRunnerName, { bytes: fs.readFileSync(new URL('./' + stageRunnerName, import.meta.url)) }],
    ['AGENTS.md', { bytes: Buffer.from(agents) }],
  ]);
}

export function createWorkspace({ values, harnessRoot }) {
  const root = projectRoot(values.root, true);
  assertCreationLocation(root, { packs: [] }, harnessRoot);
  emptyTarget(root);
  const { name } = readWorkspaceRequest(values.request, path.basename(root));
  const manifest = { schemaVersion: 1, name, projects: [] };
  const result = { root, name, projects: [], manifest: workspaceManifest,
    scripts: ['projects', 'dev', 'debug', 'test'] };
  if (!values.apply) return { status: 'preview', ...result };

  const stage = fs.mkdtempSync(path.join(path.dirname(root), '.bifang-workspace-'));
  try {
    const stagedRoot = path.join(stage, 'workspace');
    fs.mkdirSync(stagedRoot);
    writeTree(stagedRoot, workspaceFiles(manifest));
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
  if (manifest.projects.some(project => project.id === id) || fs.lstatSync(target, { throwIfNoEntry: false })) {
    throw new Error('子项目 ID 或目录已存在：' + id);
  }
}

function publishProject(target, staged, current, stagedManifest) {
  const source = fs.lstatSync(staged);
  fs.renameSync(staged, target);
  try {
    if (!fs.readFileSync(current.file).equals(current.bytes)) throw new Error('Workspace 清单已改变，请重新预览');
    fs.renameSync(stagedManifest, current.file);
  } catch (error) {
    const installed = fs.lstatSync(target, { throwIfNoEntry: false });
    if (installed?.dev === source.dev && installed.ino === source.ino) fs.renameSync(target, staged);
    throw error;
  }
}

export async function addWorkspaceProject(input) {
  const { values, harnessRoot } = input;
  const workspace = projectRoot(values.root);
  const original = readWorkspace(workspace);
  const prepared = prepareProject(input, workspace);
  const { root, identity: { projectId }, purpose } = prepared;
  vacant(root, original.manifest, projectId);
  const preview = { workspace, ...prepared.preview, purpose };
  if (!values.apply) return { status: 'preview', ...preview };

  const directory = ordinaryPath(workspace, '.harness');
  const lock = path.join(directory, 'workspace-add.lock');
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
    try {
      const staged = path.join(stage, projectId);
      const record = await scaffoldProject(prepared, staged, harnessRoot);
      const member = describeWorkspaceProject(staged, record);
      const next = validateWorkspace({ ...current.manifest, projects: [...current.manifest.projects, member] });
      for (const entry of member.development) {
        const cwd = ordinaryPath(staged, entry.cwd);
        if (!fs.lstatSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
          throw new Error(member.id + ' 的开发目录缺失：' + entry.cwd);
        }
      }
      const stagedManifest = path.join(stage, workspaceManifest);
      fs.writeFileSync(stagedManifest, jsonBytes(next));
      vacant(root, current.manifest, projectId);
      publishProject(root, staged, current, stagedManifest);
      return { status: 'added', workspace, root, member, ...record };
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  } finally {
    fs.rmdirSync(lock);
  }
}
