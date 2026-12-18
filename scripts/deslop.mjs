import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { monorepoProjects, ordinaryPath, projectStatePath } from './lifecycle-io.mjs';

export const deslopAllowFile = 'deslop-allow.txt';
export const rustQuality = 'rust.best-practices';
const cargoManifest = root => fs.lstatSync(path.join(root, 'Cargo.toml'), { throwIfNoEntry: false })?.isFile();
const posix = value => value.split(path.sep).join('/');

/** 提交前的 Rust 结构检查覆盖各个 Cargo 工作区根：优先用门禁根，否则用含 Cargo.toml 的成员根。 */
function cargoRoots(gateRoot, memberRoots) {
  if (cargoManifest(gateRoot)) return [gateRoot];
  return [...new Set(memberRoots.filter(cargoManifest))];
}

function deslopArguments(cwd) {
  const help = spawnSync('deslop-please', ['--help'], { cwd, encoding: 'utf8' });
  if (help.error?.code === 'ENOENT') {
    throw new Error('提交前需要用 deslop-please 检查 Rust 代码结构，请先运行 cargo install deslop-please');
  }
  if (help.error) throw new Error('无法运行 deslop-please：' + help.error.message);
  // 0.1.x 只检查 Rust，没有 --lang；新版本需要显式选择 Rust。
  return /--lang\b/u.test((help.stdout ?? '') + (help.stderr ?? '')) ? ['--lang', 'rust'] : [];
}

export function checkDeslop(gateRoot, memberRoots, run) {
  const results = [];
  for (const cwd of cargoRoots(gateRoot, memberRoots)) {
    const allow = fs.lstatSync(path.join(cwd, deslopAllowFile), { throwIfNoEntry: false })?.isFile() ?? false;
    const args = [...deslopArguments(cwd), ...(allow ? ['--allow', deslopAllowFile] : [])];
    const directory = posix(path.relative(gateRoot, cwd)) || '.';
    const result = run(cwd, directory, args);
    const command = ['deslop-please', ...args].join(' ');
    if (result.error) throw new Error('无法运行 ' + command + '：' + result.error.message);
    if (result.status !== 0) {
      const output = ((result.stdout ?? '') + (result.stderr ?? '')).trim().slice(-6000);
      throw new Error('Rust 代码结构检查未通过（' + directory + '，' + command + '）。按 AGENTS.md 的 Rust 代码结构检查规则修复新增问题后重新提交。' +
        (allow ? '' : '已有的存量问题可在该目录运行 deslop-please ' + [...args, '--update-allow', deslopAllowFile].join(' ') +
          ' 生成基线并一同提交，之后只拦截新增问题。') + '\n' + output);
    }
    results.push({ directory, command, allow, status: 'passed' });
  }
  return results;
}

/** branch sync 不加载成员计划。只识别已启用 Rust 结构检查的下游受管层。 */
export function managedRustMembers(root) {
  const projects = monorepoProjects(root);
  const members = projects.length ? projects.map(({ directory }) => ordinaryPath(root, directory)) : [root];
  return members.filter(member => {
    const file = projectStatePath(member, 'bifang/inventory.json');
    return fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() &&
      JSON.parse(fs.readFileSync(file, 'utf8')).active?.includes(rustQuality);
  });
}

async function checkIndex() {
  // Git 为 commit --only 等操作提供独立的 GIT_INDEX_FILE。保留该索引，避免读取未暂存的修改。
  const snapshot = fs.mkdtempSync(path.join(os.tmpdir(), 'bifang-deslop-'));
  try {
    execFileSync('git', ['checkout-index', '--all', '--ignore-skip-worktree-bits', '--prefix=' + posix(snapshot) + '/']);
    let members = managedRustMembers(snapshot);
    if (!members.length) {
      // 接入后首次仅提交源码时，受管清单可能尚未加入索引。
      members = managedRustMembers(process.cwd()).map(member => ordinaryPath(snapshot, path.relative(process.cwd(), member)));
    }
    if (!members.length) return;
    const { prepareCargoBuild } = await import('./cargo_device_config.mjs');
    const environment = { ...process.env, BIFANG_STAGE: 'test' };
    for (const key of execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' }).trim().split(/\r?\n/u)) {
      delete environment[key];
    }
    const results = checkDeslop(snapshot, members, (cwd, directory, args) => {
      const prepared = prepareCargoBuild({ projectRoot: snapshot, buildDirectory: directory,
        manifestPath: path.join(directory, 'Cargo.toml'), environment });
      return spawnSync('deslop-please', args, { cwd, env: prepared.environment, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    });
    if (!results.length) throw new Error('暂存的 Rust 项目缺少 Cargo.toml，无法执行 deslop-please');
    for (const result of results) console.error('[pre-commit] ' + result.command + ' (' + result.directory + ') 通过');
  } finally {
    fs.rmSync(snapshot, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  checkIndex().catch(error => {
    console.error('[pre-commit] ' + error.message);
    process.exitCode = 1;
  });
}
