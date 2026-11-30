import fs from 'node:fs';
import path from 'node:path';
import { jsonBytes, ordinaryPath, sha256 } from './lifecycle-io.mjs';
import { readWorkspace, validateWorkspace, workspaceManifest } from './workspace-runner.mjs';
import { stageRunnerName } from './stage-runner.mjs';
import { frameworkDirectory, inspectFramework, requireFrameworkPaths } from './workspace-framework.mjs';

export const workspaceRunner = '.harness/run-workspace.mjs';
export const workspaceLock = '.harness/workspace-add.lock';
const runtimeSources = new Map([
  [workspaceRunner, 'workspace-runner.mjs'],
  ['.harness/' + stageRunnerName, stageRunnerName],
  ['.harness/workspace-framework.mjs', 'workspace-framework.mjs'],
  ['.harness/lifecycle-io.mjs', 'lifecycle-io.mjs'],
]);
export const workspaceRuntimeFiles = [...runtimeSources.keys()];

export function workspaceAt(root) {
  if (!fs.lstatSync(path.join(root, workspaceManifest), { throwIfNoEntry: false })?.isFile() ||
      !fs.lstatSync(ordinaryPath(root, workspaceRunner), { throwIfNoEntry: false })?.isFile()) return null;
  return { root, ...readWorkspace(root) };
}

export function parentWorkspace(project) {
  const workspace = workspaceAt(path.dirname(project));
  if (!workspace) return null;
  return { ...workspace, member: workspace.manifest.projects.find(item => item.directory === path.basename(project)) };
}

export function monorepoMember(project) {
  const workspace = parentWorkspace(project);
  if (workspace?.manifest.repository !== 'monorepo') return null;
  if (!workspace.member) throw new Error('请先在 Workspace 登记子项目：' + project);
  if (fs.lstatSync(path.join(project, '.git'), { throwIfNoEntry: false })) {
    throw new Error('Monorepo 成员中存在单独的 Git 仓库：' + project);
  }
  return workspace;
}

export function checkProjectFramework(project) {
  const workspace = parentWorkspace(project);
  const workspaceRoot = workspace?.member ? workspace.root : undefined;
  if (workspaceRoot && fs.lstatSync(ordinaryPath(workspaceRoot, workspaceLock), { throwIfNoEntry: false })) {
    throw new Error('Workspace 正在变更或保留恢复现场：' + path.join(workspaceRoot, workspaceLock));
  }
  const report = requireFrameworkPaths(inspectFramework(project, workspaceRoot, { snapshot: true }));
  return { workspaceRoot, report };
}

export function workspaceMemberId(directory, projects) {
  const slug = directory.toLowerCase().replace(/[^a-z0-9]+/gu, '_').replace(/^_+|_+$/gu, '');
  const base = (/^[a-z]/u.test(slug) ? slug : 'project_' + slug).slice(0, 39).replace(/_+$/gu, '');
  if (base !== frameworkDirectory && !projects.some(item => item.id === base)) return base;
  return base + '_' + sha256(directory).slice(0, 8);
}

export function withFramework(manifest) {
  return validateWorkspace({ ...manifest, framework: frameworkDirectory });
}

export function ensureFramework(root) {
  const directory = ordinaryPath(root, frameworkDirectory);
  const current = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (current && !current.isDirectory()) throw new Error('framework 必须为普通目录');
  if (!current) fs.mkdirSync(directory);
  return !current;
}

export function workspaceFiles(manifest) {
  const packageJson = {
    name: 'bifang-workspace',
    private: true,
    engines: { node: '>=20' },
    scripts: {
      projects: 'node ' + workspaceRunner + ' list',
      dev: 'node ' + workspaceRunner + ' dev',
      debug: 'node ' + workspaceRunner + ' debug',
      test: 'node ' + workspaceRunner + ' test',
    },
  };
  const monorepo = manifest.repository === 'monorepo';
  const agents = '# Workspace\n\n从 [项目目录清单](workspace.json) 找到子项目、用途和技术栈，再进入其目录读取项目入口。\n\n' +
    '用 Harness 的 `scope --root <Workspace> --project <ID>` 确认本轮成员，可重复 `--project`。' +
    '用 `load --role <角色> --root <Workspace> --project <ID>` 加载所选成员的能力。\n\n' +
    '从此目录运行 `pnpm run projects` 列出项目，运行 `pnpm run dev <项目 ID> [开发入口]` 启动，' +
    '运行 `pnpm run debug <项目 ID> [开发入口]` 启用调试输出。运行 `pnpm run test <项目 ID>` 执行单元测试。\n\n' +
    '业务库及其测试放在 [framework/](framework/)。应用从各自的依赖清单用相对路径引用同一 Workspace 的库。' +
    (monorepo ? 'Git 从 Workspace 根操作，版本、打包和发布选择对应子项目。' : '版本、Git 和发布入口归属对应子项目。') + '\n\n' +
    'Plan、ADR 和 ChangeLog 用 Harness `record` 记录，附上本轮项目 ID。\n\n' +
    '创建项目时先确认展示名，补译缺失的英文名并建议英文目录名，再由用户提供 Harness 源码工程之外的保存位置。' +
    '新项目的完整保存路径不能包含汉字。用 Harness 的 `add` 追加子项目时，' +
    '由用户指定已有下游 Workspace，通过 `--root` 传入。预览时向用户展示实际创建目录。' +
    '确认后将 `create` 预览的 `root` 或 `add` 预览的 `workspace` 绝对路径传给 `--root`，沿用其余参数并加 `--apply`。' +
    '步骤见 [Workspace 创建与追加](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#workspace-创建与追加)。\n';
  return new Map([
    ['package.json', { bytes: jsonBytes(packageJson) }],
    [workspaceManifest, { bytes: jsonBytes(manifest) }],
    ...(monorepo ? [['.gitignore', { bytes: Buffer.from('/.harness/workspace-add.lock/\n/.harness/.bifang-project-*/\n') }],
      ['framework/.gitkeep', { bytes: Buffer.alloc(0) }]] : []),
    ...[...runtimeSources].map(([target, source]) => [target, { bytes: fs.readFileSync(new URL('./' + source, import.meta.url)) }]),
    ['AGENTS.md', { bytes: Buffer.from(agents) }],
  ]);
}
