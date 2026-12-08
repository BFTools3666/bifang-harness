import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { spawnStage } from './stage-runner.mjs';

export const deslopAllowFile = 'deslop-allow.txt';
const rustQuality = 'rust.best-practices';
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

/**
 * 推送前对选择了 rust.best-practices 的成员运行 deslop-please。
 * 存在 deslop-allow.txt 时只拦截新增的结构问题。
 */
export function checkRustStructure({ gateRoot, members, cargoConfigFile }) {
  const rustMembers = members.filter(({ plan }) => plan.steps.some(step => step.id === rustQuality));
  if (!rustMembers.length) return [];
  const results = [];
  for (const cwd of cargoRoots(gateRoot, rustMembers.map(member => member.root))) {
    const allow = fs.lstatSync(path.join(cwd, deslopAllowFile), { throwIfNoEntry: false })?.isFile() ?? false;
    const args = [...deslopArguments(cwd), ...(allow ? ['--allow', deslopAllowFile] : [])];
    const directory = posix(path.relative(gateRoot, cwd)) || '.';
    const route = { command: 'deslop-please', args,
      cargo: { manifestPath: posix(path.join(directory, 'Cargo.toml')), buildDirectory: directory } };
    const result = spawnStage(route, cwd, 'test', undefined,
      { projectRoot: gateRoot, cargoConfigFile, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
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
