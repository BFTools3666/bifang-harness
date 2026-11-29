import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bootstrapIdentity, checkInstallation, install, resolveRepository, runGit, validateCommitMessage } from '../../desktop-configure-git-commits/scripts/configure_git_commit.mjs';

export function git({ root, initialization = false }) {
  if (initialization) return initializationDriver(root);
  const repo = resolveRepository(root);
  const run = (args, options) => runGit(repo.root, args, options);
  const oid = ref => {
    const result = run(['rev-parse', '--verify', '--quiet', ref], { check: false });
    return result.returncode === 0 ? result.stdout.trim() : null;
  };

  function inspect(branch, tag) {
    run(['check-ref-format', 'refs/heads/' + branch]);
    if (run(['symbolic-ref', '--quiet', '--short', 'HEAD']).stdout.trim() !== branch) {
      throw new Error('请切换到本次已确认的发布分支 ' + branch);
    }
    for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
      if (oid(name)) throw new Error('仓库有未完成的 Git 操作：' + name);
    }
    if (run(['status', '--porcelain=v1', '--untracked-files=all']).stdout) throw new Error('发布需要干净的工作区');
    const head = oid('HEAD');
    if (!head) throw new Error('发布需要已提交源码');
    return { head, parent: oid('HEAD^'), tagged: oid('refs/tags/' + tag + '^{commit}') };
  }

  function commit(paths, message) {
    validateCommitMessage(message);
    run(['add', '--', ...paths]);
    run(['commit', '-m', message, '--only', '--', ...paths]);
    return oid('HEAD');
  }

  function tag(ref, head) {
    const existing = oid('refs/tags/' + ref + '^{commit}');
    if (existing && existing !== head) throw new Error('同名标签指向其他提交：' + ref);
    if (!existing) run(['tag', ref, head]);
    if (oid('refs/tags/' + ref + '^{commit}') !== head) throw new Error('标签复读与本地提交不一致');
  }

  function remoteKnown(remote) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/u.test(remote) ||
        !run(['remote']).stdout.trim().split(/\r?\n/u).includes(remote)) {
      throw new Error('需要显式指定已配置的 Git 远端');
    }
  }

  function publish(remote, branch, channel, tagName, head) {
    remoteKnown(remote);
    const branchRef = 'refs/heads/' + branch;
    const channelRef = 'refs/heads/' + channel;
    const tagRef = 'refs/tags/' + tagName;
    const targets = [...new Set([branchRef, channelRef, tagRef])];
    const push = run(['push', '--', remote, ...targets.map(ref => tagRef + ':' + ref)], { check: false });
    const queried = run(['ls-remote', '--refs', remote, ...targets]).stdout.trim();
    const actual = new Map(queried.split(/\r?\n/u).filter(Boolean).map(line => line.split(/\s+/u).reverse()));
    const report = targets.map(ref => ({ ref, expected: head, actual: actual.get(ref) ?? null }));
    if (report.some(item => item.actual !== item.expected)) {
      throw new Error('远端引用未完全对齐：' + JSON.stringify(report) + (push.returncode ? '\n' + push.stderr.trim() : ''));
    }
    return report;
  }

  function withLock(callback) {
    const directory = path.join(repo.commonDir, 'bifang-release.lock');
    fs.mkdirSync(directory);
    try { return callback(); }
    finally { fs.rmdirSync(directory); }
  }

  return { inspect, commit, tag, remoteKnown, publish, withLock, oid,
    versionTags: version => run(['tag', '--list', 'v' + version, 'v' + version + '-*']).stdout.trim().split(/\r?\n/u).filter(Boolean),
    unstage: paths => run(['restore', '--staged', '--', ...paths]),
    commitFiles: head => run(['diff-tree', '--no-commit-id', '--name-only', '-r', head]).stdout.trim().split(/\r?\n/u) };
}

function initializationDriver(root) {
  const location = path.join(root, '.git');
  function files() {
    if (fs.lstatSync(location, { throwIfNoEntry: false })) throw new Error('项目已存在 Git 仓库');
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'bifang-git-index-'));
    try {
      runGit(temporary, ['init', '--bare', '--template=']);
      const result = runGit(root, ['--git-dir=' + temporary, '--work-tree=' + root,
        'ls-files', '--others', '--exclude-standard', '-z']);
      return result.stdout.split('\0').filter(Boolean).sort();
    } finally {
      fs.rmSync(temporary, { recursive: true, force: true });
    }
  }
  function baseline({ paths, fallbackUsername }) {
    fs.mkdirSync(location);
    const created = fs.lstatSync(location);
    try {
      runGit(root, ['init', '--initial-branch=main']);
      resolveRepository(root);
      bootstrapIdentity(root, { fallbackUsername });
      install(root, { replace: false });
      checkInstallation(root);
      const message = 'chore: 初始化项目';
      validateCommitMessage(message);
      runGit(root, ['--literal-pathspecs', 'add', '--', ...paths]);
      runGit(root, ['commit', '-m', message]);
      const head = runGit(root, ['rev-parse', 'HEAD']).stdout.trim();
      if (runGit(root, ['status', '--porcelain=v1', '--untracked-files=all']).stdout ||
          runGit(root, ['rev-list', '--count', 'HEAD']).stdout.trim() !== '1' ||
          runGit(root, ['remote']).stdout) throw new Error('Git 初始基线复核失败，HEAD 为 ' + head);
      return { branch: 'main', head };
    } catch (error) {
      if (runGit(root, ['rev-parse', '--verify', 'HEAD'], { check: false }).returncode === 0) throw error;
      const current = fs.lstatSync(location, { throwIfNoEntry: false });
      if (current?.dev === created.dev && current.ino === created.ino) fs.rmSync(location, { recursive: true, force: false });
      throw error;
    }
  }
  return { files, baseline };
}
