import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ordinaryPath, projectRoot } from './lifecycle-io.mjs';
import { workspaceAt } from './workspace-layout.mjs';
import { resolveWorkspaceProjects } from './workspace-runner.mjs';

function git(root, args, extra = {}) {
  const output = execFileSync('git', ['--no-replace-objects', ...args], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...extra,
  });
  return Buffer.isBuffer(output) ? output : output.trim();
}

export function commitBuildSource(root, commit) {
  const live = projectRoot(root);
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(commit)) throw new Error('--commit 需要完整的 Git 提交 SHA');
  const sourceHead = commit.toLowerCase();
  const env = { ...process.env };
  for (const name of git(live, ['rev-parse', '--local-env-vars']).split(/\r?\n/u)) delete env[name];
  let repository;
  let gitDirectory;
  try {
    repository = projectRoot(git(live, ['rev-parse', '--show-toplevel'], { env }));
    gitDirectory = git(live, ['rev-parse', '--absolute-git-dir'], { env });
    if (git(live, ['cat-file', '-t', sourceHead], { env }) !== 'commit') throw new Error('需要提交对象');
  } catch (error) {
    throw new Error('无法从本地 Git 仓库读取提交 ' + sourceHead + '：' + (error.stderr?.trim() || error.message));
  }
  return { live, repository, gitDirectory, sourceHead, env };
}

export async function withCommitBuildSource(source, callback) {
  const { live, repository, gitDirectory, sourceHead } = source;
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-source-'));
  const snapshot = path.join(scratch, 'source', path.basename(repository));
  try {
    fs.mkdirSync(snapshot, { recursive: true });
    // A private index materializes the selected tree without touching the checkout's index or refs.
    const env = { ...source.env, GIT_INDEX_FILE: path.join(scratch, 'index'), GIT_ATTR_SOURCE: sourceHead };
    const run = (...args) => git(snapshot, ['--git-dir', gitDirectory, '--work-tree', snapshot,
      '-c', 'core.autocrlf=false', ...args], { env });
    run('read-tree', sourceHead);
    run('checkout-index', '--all', '--ignore-skip-worktree-bits');
    const scope = projectRoot(ordinaryPath(snapshot, path.relative(repository, live)));
    const readCommittedFile = file => {
      const relative = path.relative(snapshot, file).split(path.sep).join('/');
      return git(snapshot, ['--git-dir', gitDirectory, 'cat-file', 'blob', sourceHead + ':' + relative],
        { env, encoding: 'buffer', maxBuffer: Math.max(1024 * 1024, fs.statSync(file).size + 1024) });
    };
    return await callback({ snapshot, scope, readCommittedFile });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}

export function commitBuildMembers(scope, projects) {
  const workspace = workspaceAt(scope);
  if (projects) {
    if (workspace?.manifest.repository !== 'monorepo') {
      throw new Error('选定提交的目录需要已登记的 Monorepo workspace.json；独立 Git 成员请直接指定成员根目录');
    }
    return resolveWorkspaceProjects(scope, projects, workspace.manifest);
  }
  if (workspace) throw new Error('请为选定提交的 Workspace 指定构建成员，先用 form package --commit <SHA> --stage release 读取项目多选题');
  return [{ root: scope }];
}
