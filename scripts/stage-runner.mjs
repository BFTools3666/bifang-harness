import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { projectFromStateDirectory, projectStateDirectory, projectStatePath } from './lifecycle-io.mjs';

export const releaseStages = ['test', 'beta', 'release'];
export const stages = ['dev', ...releaseStages];
export const stageConfigPath = '.harness/stages.json';
export const stageRunnerName = 'stage-runner.mjs';

export function defaultStageConfiguration(reports) {
  const unit = [];
  for (const { capability, frameworkCore, unit: offered } of reports) {
    if (!offered) throw new Error(capability + ' 的 check 未提供单元测试入口 unit');
    const route = frameworkCore && offered.command === 'cargo'
      ? { ...offered, cwd: '.', args: ['test', '--manifest-path', frameworkCore, '--lib'] } : offered;
    const { cwd, command, args, reporter } = route;
    unit.push({ capability, cwd, command, args, reporter });
  }
  return { schemaVersion: 1, dev: {}, test: { unit, e2e: [] }, beta: { e2e: [] }, release: { e2e: [] } };
}

export function stageEnvironment(stage, extra) {
  if (!stages.includes(stage)) throw new Error('无效的 Harness 阶段：' + stage);
  const env = { ...process.env, ...extra, BIFANG_STAGE: stage };
  // Each test command starts its own runner, including when called from a Node test.
  if (stage === 'test') delete env.NODE_TEST_CONTEXT;
  return env;
}

function ordinaryDirectory(root, relative) {
  if (relative === '.') return root;
  if (typeof relative !== 'string' || relative.split('/').some(part =>
    !part || part === '.' || part === '..' || /[\\:\u0000-\u001f]/u.test(part))) {
    throw new Error('阶段命令 cwd 应为项目内相对目录');
  }
  let directory = root;
  for (const part of relative.split('/')) {
    directory = path.join(directory, part);
    if (!fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('阶段命令目录不存在或不是普通目录：' + directory);
    }
  }
  return directory;
}

export function spawnStage(route, cwd, stage, extra, options = {}) {
  let { command, args } = route;
  const settings = { ...options, cwd, env: stageEnvironment(stage, extra) };
  if (process.platform === 'win32' && command === 'pnpm') {
    if (!args.every(arg => /^[a-z0-9_:@=./-]+$/iu.test(arg))) throw new Error('Windows pnpm 入口参数无效');
    command = ['pnpm', ...args].join(' ');
    args = [];
    settings.shell = true;
  }
  return spawnSync(command, args, settings);
}

const reporters = ['cargo', 'go-json', 'vitest-json', 'tap'];

function commands(input, stage, key) {
  const entries = input?.[stage]?.[key];
  if (!Array.isArray(entries)) throw new Error(stageConfigPath + ' 缺少 ' + stage + '.' + key + ' 命令数组');
  for (const route of entries) {
    if (typeof route?.command !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/iu.test(route.command) ||
        !Array.isArray(route.args) || route.args.some(arg => typeof arg !== 'string' || arg.includes('\0')) ||
        typeof route.cwd !== 'string' || (key === 'unit' &&
          (!reporters.includes(route.reporter) || typeof route.capability !== 'string' || !route.capability))) {
      throw new Error(stageConfigPath + ' 中的 ' + stage + '.' + key + ' 命令无效');
    }
  }
  return entries;
}

export function stageConfiguration(root, fallback) {
  const directory = projectStateDirectory(root);
  if (!fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) throw new Error('缺少普通 .harness 目录');
  const file = path.join(directory, 'stages.json');
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (entry && !entry.isFile()) throw new Error(stageConfigPath + ' 应为普通文件');
  const input = entry ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;
  if (input?.schemaVersion !== 1) throw new Error('需要版本 1 的 ' + stageConfigPath);
  return {
    unit: commands(input, 'test', 'unit'),
    test: Object.hasOwn(input.test, 'e2e') ? commands(input, 'test', 'e2e') : [],
    beta: commands(input, 'beta', 'e2e'),
    release: commands(input, 'release', 'e2e'),
  };
}

function passedTests(route, output, root) {
  const { reporter } = route;
  if (reporter === 'cargo') {
    return [...output.matchAll(/^test result: ok\.\s+(\d+) passed/gmu)].reduce((sum, item) => sum + Number(item[1]), 0);
  }
  if (reporter === 'go-json') {
    return output.split('\n').filter(line => {
      if (!line.startsWith('{')) return false;
      const event = JSON.parse(line);
      return event.Action === 'pass' && typeof event.Test === 'string' && event.Test.length > 0;
    }).length;
  }
  if (reporter === 'tap') {
    const count = Number(/^# pass\s+(\d+)\s*$/mu.exec(output)?.[1] ?? 0);
    if (route.command !== 'node' || !route.args.includes('--test')) return count;
    // Node can report a test file without declared cases as one passing item.
    const cwd = path.resolve(root, route.cwd);
    const inputFiles = new Set(route.args.filter(arg => !arg.startsWith('-')).map(arg => path.resolve(cwd, arg)));
    const fileOnly = [...output.matchAll(/^ok \d+ - (.+)$/gmu)].filter(([, name]) =>
      inputFiles.has(path.resolve(cwd, name)));
    return count - fileOnly.length;
  }
  const report = JSON.parse(output);
  return report.success === true ? report.numPassedTests : 0;
}

function execute(root, route, stage, extra) {
  const cwd = ordinaryDirectory(root, route.cwd);
  // A relative report path also works through pnpm's Windows command shim.
  const temporary = route.reporter === 'vitest-json' && stage === 'test'
    ? fs.mkdtempSync(path.join(cwd, '.bifang-vitest-')) : null;
  const report = temporary && path.join(temporary, 'results.json');
  const entry = report
    ? { ...route, args: [...route.args, '--outputFile=./' + path.basename(temporary) + '/results.json'] }
    : route;
  try {
    const env = route.command === 'go' && stage === 'test' ? { ...extra, APP_ENV: 'test' } : extra;
    const result = spawnStage(entry, cwd, stage, env, {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30 * 60_000, maxBuffer: 32 * 1024 * 1024,
    });
    if (result.status !== 0) {
      const detail = result.error?.message ?? (result.stderr + result.stdout).trim().slice(-5000);
      const failure = new Error(stage + ' 阶段命令失败：' + route.command + ' ' + route.args.join(' ') + '\n' + detail);
      if (!result.error && result.status !== null && ![126, 127].includes(result.status)) {
        failure.code = 'BIFANG_STAGE_CHECK_FAILED';
      }
      throw failure;
    }
    return report ? fs.readFileSync(report, 'utf8') : result.stdout;
  } finally {
    if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
  }
}

export function runUnitTests(root, configuration, required = []) {
  const routes = configuration.unit;
  if (!routes.length) throw new Error('test 阶段需要已登记的单元测试命令');
  for (const capability of required) {
    if (!routes.some(route => route.capability === capability)) throw new Error('缺少单元测试命令：' + capability);
  }
  const results = routes.map(route => {
    const passed = passedTests(route, execute(root, route, 'test'), root);
    if (!Number.isInteger(passed) || passed < 1) throw new Error('单元测试未报告非空通过结果：' + route.capability);
    return { capability: route.capability, passed };
  });
  return { stage: 'test', results };
}

export function runE2E(root, configuration, stage, artifacts = []) {
  const routes = configuration[stage];
  if (!routes?.length) throw new Error('已选择 E2E，需要在 ' + stageConfigPath + ' 登记 ' + stage + '.e2e 命令');
  for (const route of routes) execute(root, route, stage, { BIFANG_ARTIFACTS: JSON.stringify(artifacts) });
  return { status: 'passed', commands: routes.length };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const root = process.argv[2] ? path.resolve(process.argv[2]) : projectFromStateDirectory(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
    if (!root) throw new Error('无法定位受管阶段脚本的成员');
    const created = projectStatePath(root, 'creation.json');
    const reports = fs.lstatSync(created, { throwIfNoEntry: false })?.isFile()
      ? JSON.parse(fs.readFileSync(created, 'utf8')).verified : [];
    const configuration = stageConfiguration(root, defaultStageConfiguration(reports));
    const required = reports.length
      ? reports.map(item => item.capability)
      : [...new Set(configuration.unit.map(route => route.capability))];
    process.stdout.write(JSON.stringify(runUnitTests(root, configuration, required), null, 2) + '\n');
  } catch (error) {
    process.stderr.write('bifang-test: ' + error.message + '\n');
    process.exitCode = 1;
  }
}
