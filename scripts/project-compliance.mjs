import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { projectStateDirectory, projectStatePath, sha256 } from './lifecycle-io.mjs';
import { findCargoTargetOverrides, findPythonUsage } from './script-policy.mjs';
import { stageRunnerName } from './stage-runner.mjs';
import { validateWorkspaceCargo, workspaceCargoIgnore } from './workspace-cargo.mjs';
import { checkProjectFramework } from './workspace-layout.mjs';
import { agentsPath } from './rust-project-agents.mjs';
import { isAgentRulePath, memberAgentRuleFiles } from './workspace-agent-rules.mjs';

const requiredGitAttributes = [
  '/*/.harness/bifang/** -text',
  '/.harness/projects/*/bifang/** -text',
  '/*/.harness/release-context.json -text',
  '/.harness/projects/*/release-context.json -text',
  '/*/release-notes.json -text',
  '/framework/** -text',
];

const localScriptToken = /(?:^|[\s"'`])((?:\.\.?\/|\.harness\/|\.agents\/|scripts\/)[^\s"'`;&|]+?\.(?:[cm]?[jt]s|tsx?|sh|bash|zsh|ps1|bat|cmd|pyw?))(?=$|[\s"'`;&|])/gu;

function toPosix(relative) {
  return relative.replace(/\\/gu, '/');
}

function readJsonSafe(file) {
  try {
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function isGitTracked(root, relativePath) {
  const result = spawnSync('git', ['-C', root, 'ls-files', '--error-unmatch', '--', relativePath], {
    stdio: 'ignore',
    windowsHide: true,
  });
  return result.status === 0;
}

function trackedFilesUnder(root, relativeDir) {
  const result = spawnSync('git', ['-C', root, 'ls-files', '--', relativeDir], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0 || !result.stdout) return [];
  return result.stdout.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
}

function managedPrefixesFor(target) {
  const prefixes = ['release', '.bifang-skill-sources'];
  const root = target.root;
  const addManaged = dir => {
    const relative = toPosix(path.relative(root, dir));
    if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) prefixes.push(relative);
  };
  for (const member of target.members ?? []) {
    try {
      addManaged(projectStatePath(member.root, 'bifang'));
    } catch {
      addManaged(path.join(member.root, '.harness', 'bifang'));
    }
  }
  return [...new Set(prefixes)];
}

function allowedRuntimeStageRunner(workspaceRoot, harnessRoot) {
  const allow = new Set();
  if (!harnessRoot) return allow;
  const expectedFile = path.join(harnessRoot, 'scripts', stageRunnerName);
  const installedFile = path.join(workspaceRoot, '.harness', stageRunnerName);
  if (fs.lstatSync(expectedFile, { throwIfNoEntry: false })?.isFile() &&
      fs.lstatSync(installedFile, { throwIfNoEntry: false })?.isFile() &&
      sha256(fs.readFileSync(expectedFile)) === sha256(fs.readFileSync(installedFile))) {
    allow.add('.harness/' + stageRunnerName);
  }
  return allow;
}

function checkScriptReferencesInPackageJson(root, baseDir, brokenReferences) {
  const manifestPath = path.join(baseDir, 'package.json');
  const manifest = readJsonSafe(manifestPath);
  if (!manifest?.scripts || typeof manifest.scripts !== 'object') return;
  const relativeManifest = toPosix(path.relative(root, manifestPath));
  for (const [scriptName, command] of Object.entries(manifest.scripts)) {
    if (typeof command !== 'string') continue;
    for (const match of command.matchAll(localScriptToken)) {
      const ref = match[1];
      const resolved = path.resolve(baseDir, ref);
      if (/\.pyw?$/iu.test(ref)) {
        brokenReferences.push({
          file: manifestPath,
          relative: relativeManifest,
          reference: ref,
          script: scriptName,
          category: 'non-compliant-reference',
          reason: `package.json 脚本 ${scriptName} 引用了不合规的 Python 脚本：${ref}`,
          recommendation: '清理该脚本或将其转换为 Node.js 标准库脚本后更新 package.json 引用',
        });
      }
      if (!fs.lstatSync(resolved, { throwIfNoEntry: false })?.isFile()) {
        brokenReferences.push({
          file: manifestPath,
          relative: relativeManifest,
          reference: ref,
          script: scriptName,
          category: 'broken-reference',
          reason: `package.json 脚本 ${scriptName} 引用的脚本文件不存在：${ref}`,
          recommendation: '重构文件位置并同步更新 package.json 中的脚本引用路径',
        });
      }
    }
  }
}

function checkRouteArrayReferences(root, configPath, routeBaseDir, routes, label, brokenReferences, cargoTargetOverrides) {
  if (!Array.isArray(routes)) return;
  const relativeConfig = toPosix(path.relative(root, configPath));
  for (const route of routes) {
    if (!route || typeof route !== 'object') continue;
    const routeCwd = typeof route.cwd === 'string' ? path.resolve(routeBaseDir, route.cwd) : routeBaseDir;
    if (typeof route.cwd === 'string' && !fs.lstatSync(routeCwd, { throwIfNoEntry: false })?.isDirectory()) {
      brokenReferences.push({
        file: configPath,
        relative: relativeConfig,
        reference: route.cwd,
        category: 'broken-reference',
        reason: `${label} 声明的目录不存在：${route.cwd}`,
        recommendation: '核对目录结构并更新对应配置中的 cwd',
      });
    }
    for (const arg of Array.isArray(route.args) ? route.args : []) {
      if (typeof arg !== 'string') continue;
      if (/^--target-dir(?:=|$)/u.test(arg) || /^--config(?:=|$).*build\.(?:target-dir|build-dir)/u.test(arg)) {
        cargoTargetOverrides.push({
          file: configPath,
          relative: relativeConfig,
          line: 1,
          category: 'cargo-target-override',
          reason: `${label} 禁止通过参数 ${arg} 私自修改 Rust 构建目录`,
          recommendation: '移除参数中的构建目录覆盖，严格沿用宿主全局 Cargo 配置',
        });
      }
      if (/^(?:\.\.?\/|\.harness\/|\.agents\/|scripts\/).+\.(?:[cm]?[jt]s|tsx?|sh|bash|zsh|ps1|bat|cmd|pyw?)$/u.test(arg)) {
        const resolved = path.resolve(routeCwd, arg);
        if (!fs.lstatSync(resolved, { throwIfNoEntry: false })?.isFile()) {
          brokenReferences.push({
            file: configPath,
            relative: relativeConfig,
            reference: arg,
            category: 'broken-reference',
            reason: `${label} 引用的脚本文件不存在：${arg}`,
            recommendation: '同步更新文件位置与阶段/开发入口中的脚本路径引用',
          });
        }
      }
    }
    if (route.cargo && typeof route.cargo === 'object') {
      if (typeof route.cargo.manifestPath === 'string') {
        const manifestFile = path.resolve(routeBaseDir, route.cargo.manifestPath);
        if (!fs.lstatSync(manifestFile, { throwIfNoEntry: false })?.isFile()) {
          brokenReferences.push({
            file: configPath,
            relative: relativeConfig,
            reference: route.cargo.manifestPath,
            category: 'broken-reference',
            reason: `${label} 的 cargo.manifestPath 指向的 Cargo.toml 不存在：${route.cargo.manifestPath}`,
            recommendation: '修正 cargo.manifestPath 为实际存在的相对 Cargo.toml 路径',
          });
        }
      }
      if (typeof route.cargo.buildDirectory === 'string') {
        const buildDir = path.resolve(routeBaseDir, route.cargo.buildDirectory);
        if (!fs.lstatSync(buildDir, { throwIfNoEntry: false })?.isDirectory()) {
          brokenReferences.push({
            file: configPath,
            relative: relativeConfig,
            reference: route.cargo.buildDirectory,
            category: 'broken-reference',
            reason: `${label} 的 cargo.buildDirectory 不存在：${route.cargo.buildDirectory}`,
            recommendation: '修正 cargo.buildDirectory 为实际存在的构建目录',
          });
        }
      }
    }
  }
}

export function auditTargetCompliance(target, { harnessRoot } = {}) {
  const root = target.root;
  const structureIssues = [];
  const brokenReferences = [];
  const agentWorkspace = target.kind === 'workspace' ? root : target.parent?.member ? target.parent.root : undefined;
  if (agentWorkspace && target.members?.length) {
    const rootRules = fs.readdirSync(agentWorkspace, { withFileTypes: true }).filter(entry => isAgentRulePath(entry.name));
    if (rootRules.length !== 1 || rootRules[0].name !== agentsPath || !rootRules[0].isFile()) {
      const file = path.join(agentWorkspace, agentsPath);
      structureIssues.push({ file, relative: toPosix(path.relative(root, file)), category: 'structure',
        reason: 'Workspace 根须有一份规范命名的 AGENTS.md',
        recommendation: '运行对应成员的 upgrade，在预览中核对合并后的根规则与清理范围' });
    }
  }
  const managedPrefixes = managedPrefixesFor(target);
  const allowRelativePaths = target.kind === 'workspace' ? allowedRuntimeStageRunner(root, harnessRoot) : new Set();

  const nonCompliantScripts = [...findPythonUsage(root, { excludeRelativePrefixes: managedPrefixes })].map(hit => ({
    file: hit.file,
    relative: toPosix(path.relative(root, hit.file)),
    ...(hit.line ? { line: hit.line } : {}),
    category: 'python-script',
    reason: '发现不合规的 Python 脚本、依赖清单或调用',
    recommendation: '清理不再使用的脚本与依赖，或将仍在使用的辅助脚本转换为 Node.js 标准库实现并同步更新调用入口',
  }));

  const cargoTargetOverrides = [...findCargoTargetOverrides(root, {
    excludeRelativePrefixes: managedPrefixes,
    allowRelativePaths,
  })].map(hit => ({
    file: hit.file,
    relative: hit.relative,
    line: hit.line,
    category: 'cargo-target-override',
    reason: hit.reason,
    recommendation: '移除私自修改 Rust 构建目录的代码或配置，严格沿用宿主全局 Cargo 配置与共用 Cargo 门禁',
  }));

  // 核对根目录 package.json 脚本引用。
  checkScriptReferencesInPackageJson(root, root, brokenReferences);

  // release/ 目录仅保存本地发布产物与验收证据，整个目录不应提交到 Git。
  const trackedRelease = trackedFilesUnder(root, 'release');
  if (trackedRelease.length) {
    structureIssues.push({
      file: path.join(root, 'release'),
      relative: 'release',
      category: 'structure',
      reason: `release/ 目录不应提交到 Git（发现 ${trackedRelease.length} 个已追踪文件，如 ${trackedRelease[0]}）`,
      recommendation: '从 Git 移除 release/ 目录并在根 .gitignore 中添加 /release/',
    });
  }

  if (target.kind === 'workspace') {
    const manifest = target.manifest;
    const workspaceFile = path.join(root, 'workspace.json');
    if (manifest.repository === 'monorepo') {
      const attrsFile = path.join(root, '.gitattributes');
      if (!fs.lstatSync(attrsFile, { throwIfNoEntry: false })?.isFile()) {
        structureIssues.push({
          file: attrsFile,
          relative: '.gitattributes',
          category: 'structure',
          reason: 'Monorepo Workspace 根缺少 .gitattributes 换行保护配置',
          recommendation: '补齐根 .gitattributes 对受管层、发布上下文与 framework 的 -text 规则',
        });
      } else {
        const attrsText = fs.readFileSync(attrsFile, 'utf8');
        const missing = requiredGitAttributes.filter(rule => !attrsText.includes(rule));
        if (missing.length) {
          structureIssues.push({
            file: attrsFile,
            relative: '.gitattributes',
            category: 'structure',
            reason: '根 .gitattributes 缺少受管层或共享库换行保护规则：' + missing.join('、'),
            recommendation: '将缺失的 -text 规则合并到根 .gitattributes',
          });
        }
      }

      const rootCargo = path.join(root, 'Cargo.toml');
      if (fs.lstatSync(rootCargo, { throwIfNoEntry: false })?.isFile()) {
        try {
          validateWorkspaceCargo(root);
        } catch (error) {
          structureIssues.push({
            file: rootCargo,
            relative: 'Cargo.toml',
            category: 'structure',
            reason: '统一 Cargo 工作区校验失败：' + error.message,
            recommendation: '按 rust.core 规范修复根 Cargo.toml 与成员清单依赖继承',
          });
        }
        const gitignoreFile = path.join(root, '.gitignore');
        if (fs.lstatSync(gitignoreFile, { throwIfNoEntry: false })?.isFile()) {
          const ignoreLines = new Set(fs.readFileSync(gitignoreFile, 'utf8').split(/\r?\n/u).map(line => line.trim()));
          const trackedLock = isGitTracked(root, 'Cargo.lock');
          const requiredIgnore = trackedLock
            ? workspaceCargoIgnore.filter(entry => entry !== '/Cargo.lock')
            : workspaceCargoIgnore;
          const missingIgnore = requiredIgnore.filter(entry => !ignoreLines.has(entry));
          if (missingIgnore.length) {
            structureIssues.push({
              file: gitignoreFile,
              relative: '.gitignore',
              category: 'structure',
              reason: 'Workspace 根 .gitignore 缺少 Cargo 忽略项：' + missingIgnore.join('、'),
              recommendation: trackedLock
                ? '在根 .gitignore 补齐 /target/（Cargo.lock 已由 Git 追踪，无需忽略）'
                : '在根 .gitignore 补齐 /target/ 与 /Cargo.lock',
            });
          }
        }
      }
    }

    for (const member of target.members ?? []) {
      if (Array.isArray(member.development)) {
        checkRouteArrayReferences(root, workspaceFile, member.root, member.development,
          `workspace.json 成员 ${member.id} 开发入口`, brokenReferences, cargoTargetOverrides);
      }
    }
  }

  for (const member of target.members ?? []) {
    if (agentWorkspace) {
      try {
        for (const rule of memberAgentRuleFiles(member.root)) {
          structureIssues.push({ file: rule.file, relative: toPosix(path.relative(root, rule.file)), category: 'structure',
            reason: '成员 Agent 规则尚未归入 Workspace 根 AGENTS.md',
            recommendation: '运行该成员的 upgrade 预览并应用规则合并' });
        }
      } catch (error) {
        structureIssues.push({ file: member.root, relative: toPosix(path.relative(root, member.root)) || '.',
          category: 'structure', reason: error.message, recommendation: '检查成员规则文件后重新运行升级预览' });
      }
    }
    if (member.root !== root) {
      checkScriptReferencesInPackageJson(root, member.root, brokenReferences);
    }
    if (target.kind === 'workspace' && target.manifest?.repository === 'monorepo') {
      if (fs.lstatSync(path.join(member.root, '.git'), { throwIfNoEntry: false })) {
        structureIssues.push({
          file: path.join(member.root, '.git'),
          relative: toPosix(path.relative(root, path.join(member.root, '.git'))),
          category: 'structure',
          reason: `Monorepo 成员 ${member.id} 内存在独立的 .git 目录`,
          recommendation: 'Monorepo 仅保留 Workspace 根 Git 仓库，清理嵌套 .git 后重新校验',
        });
      }
      if (typeof member.stateDirectory === 'string') {
        const legacyState = path.join(member.root, '.harness');
        if (fs.lstatSync(legacyState, { throwIfNoEntry: false })) {
          structureIssues.push({
            file: legacyState,
            relative: toPosix(path.relative(root, legacyState)),
            category: 'structure',
            reason: `成员 ${member.id} 已声明集中状态目录 ${member.stateDirectory}，但成员内仍残留旧 .harness 目录`,
            recommendation: '清理成员内重复的旧 .harness 目录并确保所有引用指向集中状态目录',
          });
        }
      }
    }

    // 检查旧版 NSH 成员内嵌脚本目录与新受管运行入口并存导致的路径分叉。
    const legacyNshScripts = path.join(member.root, '.agents', 'skills', 'desktop-add-nsh-adapter', 'scripts');
    let managedNshRuntime = false;
    try {
      managedNshRuntime = fs.lstatSync(
        projectStatePath(member.root, 'bifang/skills/desktop-add-nsh-adapter/assets/runtime'),
        { throwIfNoEntry: false },
      )?.isDirectory() === true;
    } catch { /* ignore */ }
    if (managedNshRuntime && fs.lstatSync(legacyNshScripts, { throwIfNoEntry: false })?.isDirectory()) {
      structureIssues.push({
        file: legacyNshScripts,
        relative: toPosix(path.relative(root, legacyNshScripts)),
        category: 'structure',
        reason: `成员 ${member.id} 已安装受管 NSH 运行入口，但仍保留旧位置脚本目录 .agents/skills/desktop-add-nsh-adapter/scripts`,
        recommendation: '将引用迁移至受管入口并清理旧目录',
      });
    }

    // 检查 framework 共享库相对路径约束。
    try {
      checkProjectFramework(member.root);
    } catch (error) {
      structureIssues.push({
        file: member.root,
        relative: toPosix(path.relative(root, member.root)) || '.',
        category: 'structure',
        reason: `成员 ${member.id} 共享库依赖不合规：${error.message}`,
        recommendation: '将本地依赖统一重构为 Workspace 根 framework/ 的相对路径并重新校验',
      });
    }

    // 检查成员 stages.json 中的命令与引用。
    let stagesFile;
    try {
      stagesFile = path.join(projectStateDirectory(member.root), 'stages.json');
    } catch {
      stagesFile = path.join(member.root, '.harness', 'stages.json');
    }
    const stages = readJsonSafe(stagesFile);
    if (stages) {
      checkRouteArrayReferences(root, stagesFile, member.root, stages.test?.unit,
        `成员 ${member.id} stages.json test.unit`, brokenReferences, cargoTargetOverrides);
      for (const stage of ['test', 'beta', 'release']) {
        checkRouteArrayReferences(root, stagesFile, member.root, stages[stage]?.e2e,
          `成员 ${member.id} stages.json ${stage}.e2e`, brokenReferences, cargoTargetOverrides);
      }
    }
  }

  const totalIssues = structureIssues.length + nonCompliantScripts.length +
    cargoTargetOverrides.length + brokenReferences.length;
  return {
    passed: totalIssues === 0,
    totalIssues,
    structureIssues,
    nonCompliantScripts,
    cargoTargetOverrides,
    brokenReferences,
  };
}
