import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { monorepoProjectWorkspace, projectFromStateDirectory, projectStateDirectory, projectStatePath } from './lifecycle-io.mjs';

export const releaseStages = ['test', 'beta', 'release'];
export const stages = ['dev', ...releaseStages];
export const stageConfigPath = '.harness/stages.json';
export const stageRunnerName = 'stage-runner.mjs';

export function defaultStageConfiguration(reports) {
  const unit = [];
  for (const { capability, frameworkCore, unit: offered } of reports) {
    if (!offered) throw new Error(capability + ' 的 check 未提供单元测试入口 unit');
    const { cwd, command, args, reporter, cargo, includeFrameworkCore } = offered;
    const entry = { capability, cwd, command, args, reporter, ...(cargo === undefined ? {} : { cargo }) };
    if (frameworkCore && command === 'cargo') {
      const core = { capability, cwd: '.', command, args: ['test', '--manifest-path', frameworkCore], reporter };
      if (includeFrameworkCore) unit.push(entry);
      else core.args.push('--lib');
      unit.push(core);
    } else {
      unit.push(entry);
    }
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

const require = createRequire(import.meta.url);
export const cargoBuildResource = 'scripts/cargo_device_config.mjs';

function cargoArguments(args, passthrough) {
  const separator = args.indexOf('--');
  if (passthrough) return separator < 0 ? [] : args.slice(separator + 1);
  return separator < 0 ? args : args.slice(0, separator);
}

function packageManagerName(command) {
  return /^(npm|npx|pnpm)(?:\.(?:com|exe|bat|cmd))?$/iu.exec(command)?.[1].toLowerCase();
}

const packageDirectoryOptions = new Set(['--dir', '-C', '--prefix', '--workspace', '-w', '--filter', '-F']);
const packageValueOptions = new Set([...packageDirectoryOptions, '--package', '-p', '--config', '--userconfig', '--registry']);
const packageScopeOptions = new Set([...packageDirectoryOptions, '--workspace-root', '--workspaces', '--recursive', '-r', '--global', '-g']);

function packageOperand(args, start) {
  let index = start;
  while (index < args.length && args[index].startsWith('-')) {
    if (args[index] === '--') return index + 1;
    index += packageValueOptions.has(args[index]) ? 2 : 1;
  }
  return index;
}

function nshPackageDirectory(root) {
  const candidates = [root, ...fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules')
    .map(entry => path.join(root, entry.name))].filter(directory =>
    fs.lstatSync(path.join(directory, 'nsh.json'), { throwIfNoEntry: false })?.isFile() &&
    fs.lstatSync(path.join(directory, 'Cargo.toml'), { throwIfNoEntry: false })?.isFile());
  if (candidates.length !== 1) throw new Error('NSH 打包需要定位唯一的应用 Cargo.toml：' + root);
  return candidates[0];
}

function cargoRouteConfiguration(route) {
  if (!Object.hasOwn(route, 'cargo')) return;
  const { cargo } = route;
  const relative = value => typeof value === 'string' && value.trim().length > 0 &&
    !path.posix.isAbsolute(value) && !/[\\:\u0000-\u001f]/u.test(value);
  if (!cargo || typeof cargo !== 'object' || Array.isArray(cargo) ||
      Object.keys(cargo).some(key => key !== 'manifestPath' && key !== 'buildDirectory') ||
      !relative(cargo.manifestPath) || path.posix.basename(cargo.manifestPath) !== 'Cargo.toml' ||
      (Object.hasOwn(cargo, 'buildDirectory') && !relative(cargo.buildDirectory))) {
    throw new Error('Rust 构建入口的 cargo 需要相对于项目根的 manifestPath 和可选的 buildDirectory');
  }
  return cargo;
}

function cargoBuildRoute(route, cwd, projectRoot) {
  const cargo = cargoRouteConfiguration(route);
  const direct = /^cargo(?:\.exe)?$/iu.test(path.basename(route.command));
  const manager = packageManagerName(route.command);
  const actionIndex = manager ? packageOperand(route.args, 0) : 0;
  const action = route.args[actionIndex];
  const wrapped = manager && manager !== 'npx' && ['run', 'run-script', 'exec', 'dlx'].includes(action);
  const tool = wrapped ? packageOperand(route.args, actionIndex + 1) : actionIndex;
  const script = route.args[tool];
  const packageTool = wrapped || manager === 'npx' || manager === 'pnpm';
  const invokesTauri = packageTool &&
    /^(?:tauri|@tauri-apps\/cli(?:@[^\s]+)?)$/u.test(script);
  const tauri = route.capability === 'tauri.package' || route.id === 'tauri' ||
    /^tauri(?:\.exe)?$/iu.test(route.command) || invokesTauri;
  const nshPackage = route.capability === 'nsh.package';
  const nshExecutable = /^nsh(?:\.exe)?$/iu;
  const invokesNsh = packageTool && nshExecutable.test(script);
  const nsh = invokesNsh || nshExecutable.test(path.basename(route.command)) ||
    route.capability === 'nsh.adapter' || route.id === 'nsh' || route.id?.startsWith('nsh-');
  const nshChecker = route.args.some(arg => /(?:^|[/\\])(?:check_nsh_toolchain|run_scoped_tests)\.mjs$/u.test(arg));
  if (!(direct || tauri || nshPackage || nsh || nshChecker || route.reporter === 'cargo' || cargo)) return;

  if (!cargo && manager && (invokesTauri || invokesNsh || nshPackage) && route.args.slice(0, tool).some(arg =>
    packageScopeOptions.has(arg.split('=', 1)[0]) || /^-[CFw]./u.test(arg))) {
    throw new Error('改变包管理器工作范围的 Rust 命令需要声明 cargo.manifestPath 和实际构建目录');
  }
  const separatesNpmScript = manager === 'npm' && (action === 'run' || action === 'run-script') && route.args[tool + 1] === '--';
  const toolArgs = invokesTauri ? route.args.slice(separatesNpmScript ? tool + 2 : tool + 1) : route.args;
  const args = direct ? cargoArguments(route.args, false) : tauri ? cargoArguments(toolArgs, true) : [];
  // NSH can otherwise choose its own target directory when Cargo's setting comes from config.toml alone.
  const forwardTarget = !direct && (nshPackage || nsh || nshChecker);
  if (cargo) {
    const { manifestPath, buildDirectory } = cargo;
    return { manifestPath: path.resolve(projectRoot, manifestPath), args, forwardTarget,
      buildDirectory: path.resolve(projectRoot, buildDirectory ?? path.dirname(manifestPath)) };
  }
  if (!direct) {
    let native;
    if (tauri) native = path.join(cwd, 'src-tauri');
    else if (nshPackage || (nshChecker && route.args.includes('package'))) native = nshPackageDirectory(projectRoot);
    if (native) {
      const customNshPackage = nshPackage && manager === 'pnpm' && action === 'run' && script?.startsWith('package:');
      return { manifestPath: path.join(native, 'Cargo.toml'), buildDirectory: customNshPackage ? cwd : native, args, forwardTarget };
    }
  }
  return { buildDirectory: cwd, args, forwardTarget };
}

function loadCargoBuildGate(file) {
  if (!file || !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
  const { prepareCargoBuild } = require(file);
  if (typeof prepareCargoBuild === 'function') return prepareCargoBuild;
}

function stageCargoEnvironment(route, cwd, projectRoot, cargoConfigFile, cargoConfigCandidate, environment) {
  const cargo = cargoBuildRoute(route, cwd, projectRoot);
  if (!cargo) return environment;

  const managed = projectStatePath(projectRoot, 'bifang/skills/bifang-rust-core/' + cargoBuildResource);
  const prepareCargoBuild = loadCargoBuildGate(managed) ?? loadCargoBuildGate(cargoConfigCandidate) ??
    loadCargoBuildGate(typeof cargoConfigFile === 'function' ? cargoConfigFile() : cargoConfigFile);
  if (!prepareCargoBuild) {
    throw new Error('Rust 构建需要支持全局 Cargo 配置门禁的 rust.core，请运行 packs sync --pack rust 或更新项目受管层');
  }

  const root = monorepoProjectWorkspace(projectRoot) ?? projectRoot;
  const { forwardTarget, ...build } = cargo;
  const prepared = prepareCargoBuild({ ...build, projectRoot: root, environment });
  return forwardTarget ? { ...prepared.environment, CARGO_TARGET_DIR: prepared.targetDirectory } : prepared.environment;
}

function windowsEnvironmentValue(env, name) {
  const key = Object.keys(env).sort().find(key => key.toUpperCase() === name);
  return env[key];
}

function windowsPackageCommand(command, cwd, env) {
  const extensions = (windowsEnvironmentValue(env, 'PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';');
  const names = path.extname(command) ? [command]
    : extensions.filter(ext => /^\.(?:com|exe|bat|cmd)$/iu.test(ext)).map(ext => command + ext);
  const directories = (windowsEnvironmentValue(env, 'PATH') ?? '').split(path.delimiter).filter(Boolean);
  if (windowsEnvironmentValue(env, 'NODEFAULTCURRENTDIRECTORYINEXEPATH') === undefined) directories.unshift(cwd);
  for (const directory of directories) {
    for (const name of names) {
      const file = path.resolve(cwd, directory.replace(/^"(.*)"$/u, '$1'), name);
      if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
    }
  }
}

export function spawnStage(route, cwd, stage, extra, { projectRoot = cwd, cargoConfigFile, cargoConfigCandidate, ...options } = {}) {
  const { command, args } = route;
  const env = stageCargoEnvironment(route, cwd, projectRoot, cargoConfigFile, cargoConfigCandidate, stageEnvironment(stage, extra));
  const settings = { ...options, cwd, env };
  if (process.platform !== 'win32' || !packageManagerName(command)) {
    return spawnSync(command, args, settings);
  }
  const executable = windowsPackageCommand(command, cwd, env);
  if (!executable) {
    return { status: null, error: Object.assign(new Error('找不到 Windows 命令：' + command), { code: 'ENOENT' }) };
  }
  if (!/\.(?:bat|cmd)$/iu.test(executable)) return spawnSync(executable, args, settings);
  const words = [executable, ...args];
  // Keep arguments literal across cmd.exe's batch parsing and the shim's argv forwarding.
  if (words.some(word => /["%!\u0000-\u001f]/u.test(word))) throw new Error('Windows ' + command + ' 入口参数无效');
  const invocation = '"' + words.map(word => '"' + word.replace(/(\\+)$/u, '$1$1') + '"').join(' ') + '"';
  return spawnSync(windowsEnvironmentValue(env, 'COMSPEC') || 'cmd.exe', ['/d', '/s', '/v:off', '/c', invocation], {
    ...settings, shell: false, windowsVerbatimArguments: true,
  });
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
    // Node can report a test file without declared cases as one passing item, including in auto-discovery or glob runs.
    const cwd = path.resolve(root, route.cwd);
    const inputFiles = new Set(route.args.filter(arg => !arg.startsWith('-')).map(arg => path.resolve(cwd, arg)));
    const fileOnly = [...output.matchAll(/^ok \d+ - (.+)$/gmu)].filter(([, name]) => {
      const candidate = path.resolve(cwd, name.trim());
      return inputFiles.has(candidate) || Boolean(fs.lstatSync(candidate, { throwIfNoEntry: false })?.isFile());
    });
    return count - fileOnly.length;
  }
  const report = JSON.parse(output);
  return report.success === true ? report.numPassedTests : 0;
}

function execute(root, route, stage, extra, options) {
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
      ...options, projectRoot: root,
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

export function runUnitTests(root, configuration, required = [], { cargoConfigFile } = {}) {
  const routes = configuration.unit;
  if (!routes.length) throw new Error('test 阶段需要已登记的单元测试命令');
  for (const capability of required) {
    if (!routes.some(route => route.capability === capability)) throw new Error('缺少单元测试命令：' + capability);
  }
  const results = routes.map(route => {
    const passed = passedTests(route, execute(root, route, 'test', undefined, { cargoConfigFile }), root);
    if (!Number.isInteger(passed) || passed < 1) throw new Error('单元测试未报告非空通过结果：' + route.capability);
    return { capability: route.capability, passed };
  });
  return { stage: 'test', results };
}

export function runE2E(root, configuration, stage, artifacts = [], { cargoConfigFile } = {}) {
  const routes = configuration[stage];
  if (!routes?.length) throw new Error('已选择 E2E，需要在 ' + stageConfigPath + ' 登记 ' + stage + '.e2e 命令');
  for (const route of routes) execute(root, route, stage, { BIFANG_ARTIFACTS: JSON.stringify(artifacts) }, { cargoConfigFile });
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
