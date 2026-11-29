import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bootstrapIdentity, checkInstallation, install, resolveRepository, runGit, validateCommitMessage } from '../../desktop-configure-git-commits/scripts/configure_git_commit.mjs';

export function git({ root, initialization = false, env = process.env }) {
  if (initialization) return initializationDriver(root, env);
  const repo = resolveRepository(root);
  const run = (args, options) => runGit(repo.root, args, { env, ...options });
  const oid = ref => {
    const result = run(['rev-parse', '--verify', '--quiet', ref], { check: false });
    return result.returncode === 0 ? result.stdout.trim() : null;
  };

  function inspectBranch(expected) {
    const ref = run(['symbolic-ref', '--quiet', 'HEAD'], { check: false }).stdout.trim();
    if (!ref.startsWith('refs/heads/')) throw new Error('需要切换到 Git 工作分支');
    const branch = ref.slice('refs/heads/'.length);
    if (expected !== undefined && branch !== expected) {
      throw new Error('请切换到本次已确认的分支 ' + expected);
    }
    for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
      if (oid(name)) throw new Error('仓库有未完成的 Git 操作：' + name);
    }
    if (run(['status', '--porcelain=v1', '--untracked-files=all']).stdout) throw new Error('推送或发布需要干净的工作区');
    const head = oid('HEAD');
    if (!head) throw new Error('推送或发布需要已提交源码');
    return { branch, head };
  }

  function inspect(branch, tag) {
    run(['check-ref-format', 'refs/heads/' + branch]);
    const { head } = inspectBranch(branch);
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

  function publishRefs(remote, targets) {
    remoteKnown(remote);
    const push = run(['push', '--no-follow-tags', '--', remote,
      ...targets.map(({ ref, expected }) => expected + ':' + ref)], { check: false });
    const queried = run(['ls-remote', '--refs', '--', remote, ...targets.map(({ ref }) => ref)]).stdout.trim();
    const actual = new Map(queried.split(/\r?\n/u).filter(Boolean).map(line => line.split(/\s+/u).reverse()));
    const report = targets.map(item => ({ ...item, actual: actual.get(item.ref) ?? null }));
    if (report.some(item => item.actual !== item.expected)) {
      throw new Error('远端引用未完全对齐：' + JSON.stringify(report) + (push.returncode ? '\n' + push.stderr.trim() : ''));
    }
    return report;
  }

  function publish(remote, branch, channel, tagName, head) {
    const ref = 'refs/tags/' + tagName;
    const tagOid = oid(ref);
    if (!tagOid || oid(ref + '^{commit}') !== head) throw new Error('标签与待推送源码提交不一致');
    return publishRefs(remote, [
      { ref: 'refs/heads/' + branch, expected: head }, { ref: 'refs/heads/' + channel, expected: head },
      { ref, expected: tagOid },
    ]);
  }

  function withLock(callback) {
    const directory = path.join(repo.commonDir, 'bifang-release.lock');
    fs.mkdirSync(directory);
    try { return callback(); }
    finally { fs.rmdirSync(directory); }
  }

  return { inspect, inspectBranch, commit, tag, remoteKnown, publish, withLock, oid,
    pushBranch: (remote, { branch, head }) => publishRefs(remote, [{ ref: 'refs/heads/' + branch, expected: head }]),
    versionTags: version => run(['tag', '--list', 'v' + version, 'v' + version + '-*']).stdout.trim().split(/\r?\n/u).filter(Boolean),
    unstage: paths => run(['restore', '--staged', '--', ...paths]),
    commitFiles: head => run(['diff-tree', '--no-commit-id', '--name-only', '-r', head]).stdout.trim().split(/\r?\n/u) };
}

function initializationDriver(root, env) {
  const location = path.join(root, '.git');
  const run = args => runGit(root, args, { env });
  function files() {
    if (fs.lstatSync(location, { throwIfNoEntry: false })) throw new Error('项目已存在 Git 仓库');
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'bifang-git-index-'));
    try {
      runGit(temporary, ['init', '--bare', '--template=']);
      const result = run(['--git-dir=' + temporary, '--work-tree=' + root,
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
      run(['init', '--initial-branch=main']);
      resolveRepository(root);
      bootstrapIdentity(root, { fallbackUsername });
      install(root, { replace: false });
      checkInstallation(root);
      const message = 'chore: 初始化项目';
      validateCommitMessage(message);
      run(['--literal-pathspecs', 'add', '--', ...paths]);
      run(['commit', '-m', message]);
      const head = run(['rev-parse', 'HEAD']).stdout.trim();
      if (run(['status', '--porcelain=v1', '--untracked-files=all']).stdout ||
          run(['rev-list', '--count', 'HEAD']).stdout.trim() !== '1' ||
          run(['remote']).stdout) throw new Error('Git 初始基线复核失败，HEAD 为 ' + head);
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
