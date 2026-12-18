import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createLogoFixture } from './logo-fixture.mjs';
import { engineArgs, engineFile, temporaryDirectory } from './workspace.mjs';

function fixture(t) {
  const scratch = temporaryDirectory(t, 'bifang-commit-check-');
  const root = path.join(scratch, 'probe');
  const request = path.join(scratch, 'request.json');
  const trace = path.join(scratch, 'calls');
  const config = path.join(scratch, 'config');
  const preload = path.join(scratch, 'deslop.cjs');
  fs.writeFileSync(config, '[user]\n  name = Tester\n  email = test@example.invalid\n[init]\n  defaultBranch = main\n');
  fs.writeFileSync(request, JSON.stringify({ projectId: 'probe', nameZh: '验证', nameEn: 'Probe', owner: 'Tester',
    ...createLogoFixture(scratch), adapterPlatforms: { cli: ['macos'] } }));

  // 真实 Git 钩子与 Cargo 门禁，只替换 deslop 进程，以便在各平台读取它实际看到的暂存内容。
  fs.writeFileSync(preload, `
    const child = require('node:child_process'), fs = require('node:fs'), path = require('node:path');
    const spawn = child.spawnSync;
    child.spawnSync = (command, args, opts) => {
      if (command !== 'deslop-please') return spawn(command, args, opts);
      if (args[0] === '--help') return { status: 0, stdout: 'usage: deslop-please --lang rust' };
      const source = path.join(opts.cwd, 'partial.rs');
      const text = fs.existsSync(source) ? fs.readFileSync(source, 'utf8') : '';
      fs.appendFileSync(process.env.TRACE, JSON.stringify({ args, text, cwd: opts.cwd }) + '\\n');
      return text.includes('cycle') ? { status: 1, stderr: 'error[module-cycle]' } : { status: 0 };
    };
    require('node:module').syncBuiltinESMExports();
  `);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1', TRACE: trace,
    NODE_OPTIONS: '--require ' + JSON.stringify(preload) };
  const run = (cwd, cmd, args, ok = true) => {
    const result = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    if (ok) assert.equal(result.status, 0, result.stderr);
    else assert.notEqual(result.status, 0);
    return result;
  };
  const git = (...args) => run(root, 'git', args).stdout.trim();
  const cli = (...args) => JSON.parse(run(scratch, process.execPath, [engineFile, ...engineArgs([...args, '--root', root])]).stdout);
  const write = (file, content) => fs.writeFileSync(path.join(root, file), content);
  const calls = () => fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse) : [];
  return { scratch, root, request, git, cli, run, write, calls };
}

test('Rust pre-commit checks the index once, blocks a new diagnostic, and keeps partial changes', t => {
  const { root, request, git, cli, run, write, calls } = fixture(t);
  cli('create', '--workspace-members', '--request', request, '--select', 'cli.adapter', '--apply');
  assert.match(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), /pre-commit.*deslop-please/u);
  git('add', '.');
  git('commit', '-m', 'test: 初始化');
  assert.equal(calls().length, 1);
  write('partial.rs', '// cycle');
  git('add', 'partial.rs');
  write('partial.rs', '// fixed in worktree');
  const head = git('rev-parse', 'HEAD');
  const failed = run(root, 'git', ['commit', '-m', 'test: 暂存问题'], false);
  assert.match(failed.stderr, /module-cycle/u);
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('show', ':partial.rs'), '// cycle');
  assert.equal(fs.readFileSync(path.join(root, 'partial.rs'), 'utf8'), '// fixed in worktree');
  assert.equal(fs.existsSync(calls().at(-1).cwd), false);

  write('deslop-allow.txt', 'known base\n');
  git('add', 'partial.rs', 'deslop-allow.txt');
  write('partial.rs', '// cycle only in worktree');
  git('commit', '-m', 'fix: 暂存修复');
  assert.equal(calls().at(-1).text, '// fixed in worktree');
  assert.deepEqual(calls().at(-1).args, ['--lang', 'rust', '--allow', 'deslop-allow.txt']);
  write('notes.md', 'docs only');
  git('add', 'notes.md');
  write('Cargo.lock', '# lock only\n');
  git('add', '-f', 'Cargo.lock');
  git('commit', '-m', 'docs: 仅文档');
  assert.equal(calls().length, 3);

  const manifest = 'framework/probe_cli_domain/Cargo.toml';
  fs.appendFileSync(path.join(root, manifest), '\n# manifest only\n');
  git('commit', '-m', 'chore: 仅清单', '--only', '--', manifest);
  assert.equal(calls().length, 4);
  git('mv', 'partial.rs', 'partial.txt');
  git('commit', '-m', 'chore: 移除源码');
  assert.equal(calls().length, 5);
  write('partial.rs', '// cycle');
  git('add', 'partial.rs');
  assert.match(run(root, 'git', ['commit', '-m', 'test: 基线之外的新问题'], false).stderr,
    /--allow deslop-allow.txt[\s\S]*module-cycle/u);
});

test('branch sync installs the check on a fresh clone and does not duplicate it', t => {
  const { scratch, root, request, cli, git, write, calls } = fixture(t);
  cli('create', '--workspace-members', '--request', request, '--select', 'cli.adapter', '--apply');
  git('add', '.');
  git('commit', '-m', 'test: 初始化');
  const seed = path.join(scratch, 'origin');
  fs.renameSync(root, seed);
  fs.mkdirSync(root);
  git('clone', '--template=', seed, '.');
  cli('branch', 'sync');
  cli('branch', 'sync');
  write('partial.rs', '// fresh clone');
  git('add', 'partial.rs');
  git('commit', '-m', 'test: 同步补装');
  assert.equal(calls().length, 2);
  assert.equal(calls().at(-1).text, '// fresh clone');
});

test('adoption attaches the check to the existing Git repository inside its new workspace', t => {
  const { scratch, root, cli, git, run, write, calls } = fixture(t);
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  git('init', '--template=');
  write('Cargo.toml', '[package]\nname = "probe"\nversion = "0.1.0"\nedition = "2024"\n');
  write('src/lib.rs', '');
  git('add', '.');
  git('commit', '-m', 'test: 接入前');
  const preview = cli('upgrade', '--adopt');
  assert.equal(fs.existsSync(path.join(root, '.git', 'bifang-rust-check')), false);
  const member = cli('upgrade', '--adopt', '--apply', preview.sha256).root;
  assert.equal(member, path.join(scratch, 'probe', 'probe'));
  fs.writeFileSync(path.join(member, 'partial.rs'), '// cycle');
  run(member, 'git', ['add', 'partial.rs']);
  assert.match(run(member, 'git', ['commit', '-m', 'test: 接入后'], false).stderr, /module-cycle/u);
  assert.equal(calls().length, 1);
});
