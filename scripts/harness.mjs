#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { inspectFrameworkPatches } from './package-build.mjs';
import { scanSourcePolicy } from './script-policy.mjs';
import { missingOfflineKeywords, prepareDiscovery, readCatalog, readJson, readPackRegistry, readSkill, renderMap, validateCatalog } from './catalog.mjs';
import { orderCapabilities, planSelection, qaVerifyId, readSelection } from './selection.mjs';
import { packOf, projectDefaults } from './pack-dependencies.mjs';
import { createProject, testProject, upgradeProject, verifyProject } from './project-lifecycle.mjs';
import { buildCommitProjects, buildProject, prepareRelease, pushProject, pushWorkspaceProjects, shipRelease } from './release-lifecycle.mjs';
import { commitBuildMembers, commitBuildSource, withCommitBuildSource } from './commit-build-source.mjs';
import { finalizeProject, finalizeWorkspace, verificationSnapshot, verificationWorkspaceSnapshot } from './finalize-project.mjs';
import { projectFromStateDirectory, projectRoot } from './lifecycle-io.mjs';
import { readLayer } from './managed-layer.mjs';
import { openCurrentGitCatalog, openCurrentQaCatalog, openCurrentRustCatalog, openPackCatalog, packCache, packStatus, syncPacks, syncScopedPacks } from './pack-sources.mjs';
import { readNextVersion, readProjectVersion, verifyReleaseVersion } from './project-version.mjs';
import { gitDriver, installNshChecks, manageDevelopmentBranch, nshSources, syncDevelopmentBranch } from './git-capability.mjs';
import { describeBatchForm, describeForm, describeProjectSelection, formStages, projectPackageForm, resolveFormPhase } from './workflow-forms.mjs';
import { addWorkspaceProject, createWorkspace, createWorkspaceProjects } from './workspace-lifecycle.mjs';
import { planWorkspaceMembers } from './workspace-creation-plan.mjs';
import { renderUpgradePlan } from './project-adoption.mjs';
import { expandCreationPath } from './project-creation-location.mjs';
import { cargoBuildResource, releaseStages } from './stage-runner.mjs';
import { monorepoMember, workspaceAt } from './workspace-layout.mjs';
import { resolveWorkspaceProjects } from './workspace-runner.mjs';
import { writeWorkspaceRecord } from './workspace-records.mjs';
import { inspectWorkspaceBackend, syncWorkspaceBackend } from './workspace-backend.mjs';
import { renderSelfUpdateReport, runSelfUpdate } from './self-update.mjs';
import { loadQaComponent } from './qa-capability.mjs';
import { prepareTaskGuides, validateTaskGuides } from './task-guides.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const string = { type: 'string' };
const multiple = { type: 'string', multiple: true };
const choice = { select: multiple, selection: string };
const workspaceMembers = { 'workspace-members': { type: 'boolean' } };
const project = { root: string };
const workspaceScope = { ...project, project: multiple };
const rolePlan = { ...choice, ...workspaceScope, focus: multiple, role: string };
const branchSource = { ...workspaceScope, remote: string, base: string };
const packageSource = { tag: string, stage: string, capability: string, target: string, e2e: { type: 'boolean' } };
const commands = {
  scope: workspaceScope,
  backend: { ...workspaceScope, stage: string, url: string, apply: { type: 'boolean' } },
  record: { ...workspaceScope, request: string, timestamp: string, apply: { type: 'boolean' } },
  map: { format: string, published: { type: 'boolean' } },
  discover: { ...workspaceScope, query: string, pack: string, phase: string },
  select: { select: multiple, out: string },
  plan: rolePlan,
  load: { ...rolePlan, task: string, summary: { type: 'boolean' } },
  form: { ...workspaceScope, ...choice, ...workspaceMembers, phase: string, commit: string, stage: string },
  version: { ...workspaceScope, expect: string, stage: string, next: { type: 'boolean' } },
  branch: { ...branchSource, type: string, summary: string, date: string, apply: string },
  validate: { 'check-map': { type: 'boolean' } },
  create: { ...project, ...choice, ...workspaceMembers, request: string, apply: { type: 'boolean' }, 'empty-workspace': { type: 'boolean' } },
  add: { ...project, ...choice, ...workspaceMembers, request: string, apply: { type: 'boolean' } },
  verify: { ...workspaceScope, snapshot: { type: 'boolean' } },
  patch: { ...project, project: string, capability: string, request: string, target: string, source: string },
  migration: { ...project, project: string, request: string },
  'app-update': { ...project, project: string, request: string },
  test: workspaceScope,
  push: { ...workspaceScope, remote: string, base: string, 'pr-title': string, 'pr-body': string,
    preview: { type: 'boolean' }, apply: string },
  finalize: { ...workspaceScope, evidence: string, 'fallback-username': string, apply: string },
  upgrade: { ...workspaceScope, ...choice, deselect: multiple, adopt: { type: 'boolean' }, apply: string, format: string,
    'framework-plan': string, 'adoption-bindings': string },
  'self-update': { root: multiple, project: multiple, format: string, apply: string, continue: { type: 'boolean' }, recheck: { type: 'boolean' } },
  release: { ...workspaceScope, request: string, apply: string },
  build: { ...workspaceScope, ...packageSource, local: string, commit: string, request: string, apply: string },
  ship: { ...workspaceScope, ...packageSource, apply: string },
};
const formHelp = `  node scripts/harness.mjs form workspace
  node scripts/harness.mjs form <create|add> --workspace-members [--phase <base|capabilities>]
  node scripts/harness.mjs form <create|add> --workspace-members [--phase <details|logo|review>] --select <id> ...
  # 独立项目用 form create，省略 --workspace-members。QA 随适配器加载，无需选择。
  node scripts/harness.mjs form <release|package> --root <Workspace或项目根> [--project <ID> ...]
  node scripts/harness.mjs form package --root <Workspace或项目根> --commit <SHA> --stage release [--project <ID> ...]
`;
const help = `用法
  node scripts/harness.mjs scope --root <Workspace> --project <ID> [--project <ID> ...]
  node scripts/harness.mjs backend --root <Workspace> [--stage <dev|test|beta|release> --url <URL>] [--project <ID> ...] [--apply]
  node scripts/harness.mjs record <plan|adr|changelog> --root <Workspace> --project <ID> [--project <ID> ...] --request <JSON> [--timestamp <YYYYMMDDHHmmss>] [--apply]
  node scripts/harness.mjs packs status [--root <项目根>] [--project <ID> ...]
  node scripts/harness.mjs packs sync [--pack <包 ID> ...] [--root <项目根>] [--project <ID> ...]
  node scripts/harness.mjs packs restore --root <项目根> [--project <ID>]
  node scripts/harness.mjs self-update [--root <Workspace或项目根> ...] [--project <ID> ...] [--format json|markdown] [--apply <摘要> | --recheck]
  node scripts/harness.mjs map [--format json|markdown] [--published]
  node scripts/harness.mjs discover [--query <检索词>] [--pack <包 ID>] [--phase <阶段>] [--root <项目根>]
  node scripts/harness.mjs select [--select <id> ...] [--out <新文件>]
  node scripts/harness.mjs plan [--role <角色 ID>] [--root <项目根> | --select <id> ... | --selection <文件>] [--focus <id> ...]
  node scripts/harness.mjs load [--role <角色 ID>] [--root <项目根> | --select <id> ... | --selection <文件>] [--focus <id> ...] [--task <业务、工程或设计任务>] [--summary]
${formHelp}  node scripts/harness.mjs version --root <项目根> [--stage test|beta|release] [--next] [--expect <x.y.z>]
  node scripts/harness.mjs branch start --root <项目根> [--project <ID>] --type <feature|fixed|reconstructor> [--summary <简述>] [--date YYYY-MM-DD] [--remote <远端名>] [--base <main|master>] [--apply <摘要>]
  node scripts/harness.mjs branch sync --root <项目根或 Workspace> [--project <ID> ...] [--remote <远端名>] [--base <main|master>]
  node scripts/harness.mjs branch clean --root <项目根> [--project <ID>] [--remote origin] [--apply <摘要>]
  node scripts/harness.mjs validate [--check-map]
  node scripts/harness.mjs <create|add> --workspace-members --root <Workspace> --request <项目 JSON> --select <能力 ID> ... [--apply]
  node scripts/harness.mjs create --empty-workspace --root <Workspace> [--request <Workspace JSON>] [--apply]
  node scripts/harness.mjs create --root <独立项目根> --request <项目 JSON> --select <能力 ID> ... [--apply]
  node scripts/harness.mjs verify --root <项目根> [--snapshot]
  node scripts/harness.mjs patch check --capability <打包能力> --target <目标> --request <补丁清单> [--source <框架源码根>] [--root <项目根> [--project <ID>]]
  node scripts/harness.mjs migration check --root <规则所在仓库根> [--project <ID>] --request <证据 JSON 文件>
  node scripts/harness.mjs app-update check --root <规则所在仓库根> [--project <ID>] --request <证据 JSON 文件>
  node scripts/harness.mjs finalize --root <项目根> [--evidence <文件>] [--apply <摘要>]
  node scripts/harness.mjs test --root <项目根>
  node scripts/harness.mjs push --root <项目根> [--remote <远端名>] [--base <基线分支>] [--pr-title <标题>] [--pr-body <正文>] [--preview | --apply <摘要>]  # 默认直接执行，无需 --apply
  node scripts/harness.mjs upgrade --root <下游项目根> [--select <能力 ID> ... | --selection <能力JSON>] [--deselect <能力 ID> ...] [--framework-plan <迁移JSON>] [--format json|markdown] [--apply <摘要>]
  node scripts/harness.mjs upgrade --root <既有项目根> --adopt [--selection <能力JSON> | --select <能力 ID> ...] [--adoption-bindings <Rust映射JSON>] [--framework-plan <迁移JSON>] [--format json|markdown] [--apply <摘要>]
  node scripts/harness.mjs release --root <项目根> --request <发布JSON> [--apply <摘要>]
  node scripts/harness.mjs build --root <项目根或 Workspace> [--project <ID>] [--tag <标签> --stage <渠道> --capability <能力 ID> --target <目标> [--e2e] | --local <能力 ID>] [--apply <摘要>]
  node scripts/harness.mjs build --root <项目根或 Workspace> --commit <SHA> --stage release [--project <ID> --local <打包能力 ID> --target <目标> | --request <批量 JSON>] [--e2e] [--apply <摘要>]
  node scripts/harness.mjs ship --root <项目根> [--tag <标签> --stage <渠道> --capability <能力 ID> --target <目标> [--e2e]] [--apply <摘要>]
从 Workspace 根运行发布和打包表单时，省略 --project 可查看成员多选题；已确定范围时为每个成员传入 --project <ID>。
plan、load、discover、test、verify、packs status/sync 和 Monorepo branch sync、finalize、push 可选择多个成员。
可用 --cache-dir <目录> 指定远端检出缓存，开发联调命令接受 --packs-dir <目录>。
`;

function json(value) {
  return JSON.stringify(value, null, 2) + '\n';
}

/** 先完成写入再原子建立目标，重复运行不会覆盖已确认的选择。 */
function createSelection(file, contents) {
  file = path.resolve(file);
  const temporary = fs.mkdtempSync(path.join(path.dirname(file), '.bifang-selection-'));
  try {
    const staged = path.join(temporary, 'selection.json');
    fs.writeFileSync(staged, contents, { mode: 0o644 });
    fs.linkSync(staged, file);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`选择文件已存在，请审阅后编辑：${file}`);
    throw error;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

function resolvePackTargets(values, action) {
  if (values.root === undefined) {
    if (values.project) throw new Error('--project 需要搭配 --root <Workspace>');
    return null;
  }
  const root = projectRoot(values.root);
  if (values.project) {
    if (!workspaceAt(root)) throw new Error('--root 必须为 Harness Workspace 根');
    const targets = resolveWorkspaceProjects(root, values.project);
    if (action === 'restore' && targets.length > 1) throw new Error('packs restore 每次只接受一个 --project');
    return { workspace: root, targets };
  }
  if (workspaceAt(root)) throw new Error('请用 --project 指定本轮 Workspace 成员');
  return { targets: [{ root }] };
}

async function packsCommand([action, ...args]) {
  if (!['status', 'sync', 'restore'].includes(action)) throw new Error('packs 请选择 status、sync 或 restore');
  const { values } = parseArgs({ args, allowPositionals: false,
    options: { 'cache-dir': string, ...workspaceScope, ...(action === 'sync' ? { pack: multiple } : {}) } });
  const registry = readPackRegistry();
  const cache = packCache(values['cache-dir']);
  if (action === 'restore' && values.root === undefined) throw new Error('需要 --root <项目根>');
  const resolved = resolvePackTargets(values, action);
  const readPins = directory => {
    const pins = readLayer(directory)?.packSources;
    if (!pins) throw new Error('此项目的受管清单尚未记录能力包版本');
    return pins;
  };
  if (action === 'status') {
    if (resolved?.targets.length > 1) {
      const projects = await Promise.all(resolved.targets.map(async target =>
        ({ id: target.id, root: target.root, packs: await packStatus(cache, registry, readPins(target.root)) })));
      if (projects.some(project => project.packs.some(entry => entry.status === 'unreachable'))) process.exitCode = 1;
      return json({ cache, workspace: resolved.workspace, projects });
    }
    const pins = resolved ? readPins(resolved.targets[0].root) : undefined;
    const packs = await packStatus(cache, registry, pins);
    if (packs.some(entry => entry.status === 'unreachable')) process.exitCode = 1;
    return json({ cache, packs });
  }
  if (action === 'sync' && (values.pack || resolved)) {
    const pinnedIds = resolved ? resolved.targets.flatMap(target => readPins(target.root).map(source => source.id)) : [];
    const requested = [...new Set([...pinnedIds, ...(resolved ? ['qa'] : []), ...(values.pack ?? [])])];
    return json(await syncScopedPacks(cache, registry, requested));
  }
  const pins = action === 'restore' ? readPins(resolved.targets[0].root) : undefined;
  return json({ cache, ...await syncPacks(cache, registry, pins) });
}

function managedSelectionRoot(file) {
  if (file === undefined) return undefined;
  const selection = path.resolve(file);
  const managed = path.dirname(selection);
  if (path.basename(selection) !== 'capabilities.json' || path.basename(managed) !== 'bifang') return undefined;
  return projectFromStateDirectory(path.dirname(managed));
}

function installedLayer(command, values, batch) {
  if (batch && values.root === batch.root) return batch.layer;
  if (['create', 'add'].includes(command)) return undefined;
  if (values.root !== undefined) return readLayer(projectRoot(values.root));
  const project = managedSelectionRoot(values.selection);
  return project && readLayer(project);
}

let builtInRoles;
// 按能力选择决定读取哪些能力包的命令。
const selectionCommands = ['plan', 'load', 'select'];

/** 所选能力、--focus 与角色能力对应的能力包。 */
function selectedPacks(values, capabilities) {
  const role = values.role && (builtInRoles ??= readCatalog().roles).get(values.role);
  return [...capabilities, ...(values.focus ?? []), ...(role?.capabilities ?? [])].map(packOf);
}

function standaloneCatalog(command, values, chosen, stage) {
  if (values.root !== undefined) return undefined;
  if (values.selection !== undefined && managedSelectionRoot(values.selection)) return undefined;
  const searchPack = command === 'discover' ? values.pack : undefined;
  if (searchPack === undefined && ![...selectionCommands, 'form'].includes(command)) return undefined;
  if (command === 'form' && ['release', 'package'].includes(stage) && !chosen?.length) return undefined;
  const catalog = readCatalog();
  const builtIn = new Set(catalog.packs.map(pack => pack.id));
  const requested = searchPack === undefined ? selectedPacks(values, chosen ?? []) : [searchPack];
  if (requested.includes('qa') && requested.every(id => builtIn.has(id) || id === 'qa')) {
    const qa = openCurrentQaCatalog(packCache(values['cache-dir']), readPackRegistry());
    if (qa || command === 'discover') return qa;
    return catalog;
  }
  return requested.every(id => builtIn.has(id)) ? catalog : undefined;
}

const openedCatalogs = new Map();

function requestedPackIds(command, values, installed, chosen) {
  if (command === 'upgrade') {
    // 升级读取新版能力包，但仅检查原有和本次新增的技术栈。自动接入尚无选择。
    if (!installed && !chosen?.length) return undefined;
    chosen = [...(installed?.selection.selected ?? []), ...(chosen ?? []), ...projectDefaults];
  }
  if (!chosen && !installed) {
    if (command === 'discover' && values.pack) return [values.pack];
    if (!selectionCommands.includes(command)) return undefined;
  }
  return [...new Set(selectedPacks(values, chosen ?? installed?.selection.selected ?? []))].sort();
}

/**
 * 同一进程内按能力包来源复用已校验的 catalog，多成员命令不再重复检出校验。
 * packs 直接指定要读取的能力包；省略时按能力选择和角色推导。
 */
function commandCatalog(command, values, { installed, chosen, stage, packs } = {}) {
  const localPacks = values['packs-dir'];
  const requestedPacks = () => packs ?? requestedPackIds(command, values, installed, chosen);
  if (localPacks !== undefined) {
    const requested = requestedPacks();
    const key = JSON.stringify(['dir', path.resolve(localPacks), requested]);
    if (!openedCatalogs.has(key)) openedCatalogs.set(key, readCatalog(localPacks, undefined, { requestedPacks: requested }));
    return openedCatalogs.get(key);
  }
  const standalone = standaloneCatalog(command, values, chosen, stage);
  if (standalone) return standalone;
  const cache = packCache(values['cache-dir']);
  const requested = requestedPacks();
  const pins = command === 'upgrade' ? undefined : installed?.packSources;
  const key = JSON.stringify(['cache', cache, pins, requested]);
  if (!openedCatalogs.has(key)) openedCatalogs.set(key, openPackCatalog(cache, readPackRegistry(), pins, requested));
  return openedCatalogs.get(key);
}

/** 读取 Workspace 成员锁定版本对应的 catalog。 */
function memberCatalogFor(values) {
  return (directory, installed = readLayer(directory)) =>
    commandCatalog('verify', { ...values, root: directory, project: undefined }, { installed, chosen: installed?.selection.selected });
}

function currentCargoGate(values) {
  let catalog;
  return (id = 'rust.core', relative = cargoBuildResource) => {
    // The host gate may use the current Rust pack while the release keeps its tagged capability pins.
    catalog ??= (values['packs-dir'] !== undefined
      ? commandCatalog('test', values, { packs: ['rust'] })
      : openCurrentRustCatalog(packCache(values['cache-dir']), readPackRegistry())) ?? null;
    const rust = catalog?.capabilities.get(id);
    return rust && path.join(path.dirname(rust.skill), relative);
  };
}

function currentGitCatalog(values) {
  return values['packs-dir'] !== undefined ? commandCatalog('branch', values, { packs: ['git'] })
    : openCurrentGitCatalog(packCache(values['cache-dir']), readPackRegistry());
}

function developmentGitRoot(values) {
  const directory = projectRoot(values.root);
  const workspace = workspaceAt(directory);
  if (!workspace) {
    if (values.project) throw new Error('--root 必须为 Harness Workspace 根');
    return monorepoMember(directory)?.root ?? directory;
  }
  if (workspace.manifest.repository === 'monorepo') {
    if (values.project) {
      for (const member of resolveWorkspaceProjects(directory, values.project, workspace.manifest)) monorepoMember(member.root);
    }
    return directory;
  }
  if (values.project?.length !== 1) throw new Error('分仓 Workspace 的 branch sync 需要指定一个 --project');
  return resolveWorkspaceProjects(directory, values.project, workspace.manifest)[0].root;
}

async function run([command, ...args], batch) {
  if (!command || command === '--help') return help;
  if (command === 'packs') return packsCommand(args);
  if (!Object.hasOwn(commands, command)) throw new Error(`未知命令 ${command}\n${help}`);
  const stage = ['form', 'record', 'branch', 'patch', 'migration', 'app-update'].includes(command) ? args.shift() : undefined;
  if (command === 'branch' && !['start', 'sync', 'clean'].includes(stage)) throw new Error('branch 请选择 start、sync 或 clean');
  if (command === 'form') {
    if (stage === '--help' || (formStages.includes(stage) && args[0] === '--help')) return formHelp;
    if (!formStages.includes(stage)) throw new Error('form 请选择 ' + formStages.join('、'));
  }
  if (command === 'migration' && stage !== 'check') throw new Error('migration 使用只读入口 migration check');
  if (command === 'app-update' && stage !== 'check') throw new Error('app-update 使用只读入口 app-update check');
  const branchOptions = { sync: branchSource, clean: { ...workspaceScope, remote: string, apply: string } };
  const { values } = parseArgs({
    args,
    options: { ...(command === 'branch' ? branchOptions[stage] ?? commands.branch : commands[command]),
      'packs-dir': string, 'cache-dir': string },
    allowPositionals: false,
  });
  if (values['packs-dir'] !== undefined && values['cache-dir'] !== undefined) {
    throw new Error('--packs-dir 与 --cache-dir 请选择一种');
  }
  if (command === 'patch') {
    if (stage !== 'check' || !values.capability || !values.request || !values.target) {
      throw new Error('patch check 需要 --capability、--request 和 --target');
    }
    if (values.project && !values.root) throw new Error('--project 需要 --root');
    const directory = values.root && projectRoot(values.root);
    const member = values.project ? resolveWorkspaceProjects(directory, [values.project])[0].root : directory;
    const installed = member && readLayer(member);
    if (member && !installed) throw new Error('指定项目缺少受管选择');
    const chosen = installed?.selection.selected ?? [values.capability];
    const catalog = commandCatalog(command, values, { installed, chosen });
    const plan = planSelection(catalog, chosen);
    const step = plan.steps.find(item => item.id === values.capability);
    if (!step?.packageForm) throw new Error('该项目未启用打包能力：' + values.capability);
    if (member) {
      const form = await projectPackageForm(step, plan, member);
      if (!form.targets.some(target => target.value === values.target)) {
        throw new Error('项目未启用该补丁目标：' + values.target);
      }
    }
    return json(await inspectFrameworkPatches(catalog, values));
  }
  if (command === 'migration' || command === 'app-update') {
    const directory = projectRoot(values.root);
    if (!values.request?.trim()) throw new Error(command + ' check 需要 --request <证据 JSON 文件>');
    // The rules may live at the repository root while the member pins its QA version.
    const member = values.project === undefined ? directory : resolveWorkspaceProjects(directory, [values.project])[0].root;
    const installed = readLayer(member);
    if (values.project !== undefined && !installed) throw new Error('成员缺少受管层：' + values.project);
    const catalog = installed || values['packs-dir'] !== undefined ? commandCatalog(command, values, { installed, packs: [packOf(qaVerifyId)] })
      : openCurrentQaCatalog(packCache(values['cache-dir']), readPackRegistry());
    const qa = await loadQaComponent([catalog?.capabilities.get(qaVerifyId)], command === 'migration' ? 'database-migration' : command);
    const inspect = command === 'migration' ? qa.inspectDatabaseMigration : qa.inspectAppUpdate;
    return json(inspect(directory, readJson(values.request)));
  }
  if (command === 'form' && (values.commit !== undefined || values.stage !== undefined)) {
    if (stage !== 'package' || values.commit === undefined || values.stage !== 'release' ||
        values.phase || values.select || values.selection || values['workspace-members']) {
      throw new Error('提交打包表单使用 form package --root <目录> --commit <SHA> --stage release [--project <ID> ...]');
    }
    return json(await commitPackageForm(values));
  }
  if (command === 'build' && values.commit !== undefined) {
    return json(await buildCommitProjects({ values, catalogFor: memberCatalogFor(values), cargoConfigFile: currentCargoGate(values) }));
  }
  if (command === 'create') {
    const hasSelection = values.select !== undefined || values.selection !== undefined;
    if (values['empty-workspace'] && hasSelection) throw new Error('--empty-workspace 不能与 --select 或 --selection 同时使用');
    if (values['empty-workspace'] && values['workspace-members']) throw new Error('--empty-workspace 与 --workspace-members 请选择一种');
    if (!values['empty-workspace'] && !hasSelection) {
      throw new Error('创建项目需要选择开发能力。用 form create --workspace-members 继续填写表单，基础信息收齐后读取 --phase capabilities。创建空 Workspace 请使用 --empty-workspace。');
    }
  }
  if (command === 'form' && values['workspace-members'] && (!['create', 'add'].includes(stage) || values.project)) {
    throw new Error('--workspace-members 仅用于创建或追加项目的表单，请直接指定 Workspace 目录');
  }
  if (command === 'add' || (command === 'form' && stage === 'add')) {
    if (!values['workspace-members']) throw new Error('向已有 Workspace 追加项目请使用 --workspace-members');
  }
  if (command === 'add' && values.select === undefined && values.selection === undefined) {
    throw new Error('创建项目需要选择开发能力，请继续填写 form add --workspace-members');
  }
  if ((command === 'create' || command === 'add') && !values.root?.trim()) {
    throw new Error('需要 --root <用户提供的保存目录>');
  }
  if (command === 'branch' && stage === 'sync') {
    const target = developmentGitRoot(values);
    const sources = nshSources(root, values['packs-dir'], target);
    let git = currentGitCatalog(values);
    if (sources && !values['packs-dir']) {
      const driver = git && await gitDriver({ steps: [git.capabilities.get('git.release')] }, { root: target });
      if (!driver?.nshHookFiles?.includes('nsh-pack-files.mjs')) {
        await syncScopedPacks(packCache(values['cache-dir']), readPackRegistry(), ['git']);
        git = currentGitCatalog(values);
      }
    }
    const result = await syncDevelopmentBranch({ root: target, catalog: git, remote: values.remote,
      base: values.base, cargoConfigFile: currentCargoGate(values) });
    if (sources) await installNshChecks(sources, git);
    return json(result);
  }
  if (values.selection !== undefined && values.select !== undefined) {
    throw new Error('--selection 与 --select 请选择一种');
  }
  if (command === 'backend') {
    return json(await syncWorkspaceBackend({ root: values.root, stage: values.stage, url: values.url, projects: values.project,
      apply: values.apply, catalogFor: memberCatalogFor(values) }));
  }
  if (command === 'self-update') {
    const format = values.format ?? 'json';
    if (!['json', 'markdown'].includes(format)) throw new Error('--format 请选择 json 或 markdown');
    const result = await runSelfUpdate({ harnessRoot: root, values });
    return format === 'markdown' ? renderSelfUpdateReport(result) : json(result);
  }
  if (command === 'scope' || command === 'record' || values.project) {
    const workspace = projectRoot(values.root);
    if (command === 'record') return json(writeWorkspaceRecord({ root: workspace, kind: stage,
      projects: values.project, request: values.request, timestamp: values.timestamp, apply: values.apply }));
    const { manifest } = workspaceAt(workspace) ?? {};
    if (command !== 'scope' && !manifest) throw new Error('--root 必须为 Harness Workspace 根');
    const targets = resolveWorkspaceProjects(workspace, values.project, manifest);
    if (command === 'scope') return json({ workspace, projects: targets });
    if (command === 'form' && !['create', 'release', 'package'].includes(stage)) {
      throw new Error('此表单从 Workspace 根直接读取，无需 --project');
    }
    if (command !== 'upgrade' && (values.selection || values.select)) {
      throw new Error('--project 读取已登记成员的能力，请通过 upgrade 调整成员选择');
    }
    if (manifest.repository === 'monorepo' && isMonorepoOperation(command, values)) {
      return runMonorepoOperation(command, workspace, targets, values);
    }
    // Each member of a Monorepo works on the same checkout.
    if (command === 'branch' && manifest.repository === 'monorepo') {
      return runSingle(command, { ...values, project: undefined, root: targets[0].root }, stage);
    }
    const memberValues = target => ({ ...values, project: undefined, root: target.root });
    if (targets.length === 1) return runSingle(command, memberValues(targets[0]), stage);
    const batchForm = command === 'form' && ['release', 'package'].includes(stage);
    if (!batchForm && !['plan', 'load', 'discover', 'test', 'verify'].includes(command)) throw new Error(command + ' 每次只接受一个 --project');
    const backend = batchForm ? await inspectWorkspaceBackend(workspace, memberCatalogFor(values), values.project) : undefined;
    const projects = [];
    for (const target of targets) {
      const result = JSON.parse(await runSingle(command, memberValues(target), stage, backend));
      projects.push({ id: target.id, root: target.root, result });
    }
    return json(batchForm ? describeBatchForm(stage, workspace, projects) : { workspace, projects });
  }
  if (isMonorepoOperation(command, values)) {
    const directory = projectRoot(values.root);
    const workspace = monorepoMember(directory);
    if (workspace) {
      return runMonorepoOperation(command, workspace.root, [{ ...workspace.member, root: directory }], values);
    }
  }
  return runSingle(command, values, stage, undefined, batch);
}

function isMonorepoOperation(command, values) {
  return command === 'finalize' || command === 'push' || command === 'verify' && values.snapshot;
}

async function commitPackageForm(values) {
  const source = commitBuildSource(values.root, values.commit);
  const buildSource = { source: 'commit', sourceHead: source.sourceHead, stage: values.stage };
  const catalogFor = memberCatalogFor(values);
  return withCommitBuildSource(source, async ({ scope }) => {
    const workspace = workspaceAt(scope);
    if (workspace && !values.project) {
      const selection = describeProjectSelection('package', source.live, workspace.manifest.projects);
      return { ...selection, buildSource };
    }
    const projects = [];
    for (const member of commitBuildMembers(scope, values.project)) {
      const installed = readLayer(member.root);
      if (!installed) throw new Error('该项目缺少受管选择');
      const catalog = catalogFor(member.root, installed);
      const plan = planSelection(catalog, installed.selection.selected);
      const result = await describeForm('package', plan, { root: member.root, catalogFor, buildSource });
      projects.push({ id: member.id, root: member.directory ? path.join(source.live, member.directory) : source.live, result });
    }
    if (projects.length === 1) return { ...projects[0].result, project: projects[0].id };
    return { ...describeBatchForm('package', source.live, projects), buildSource };
  });
}

async function runMonorepoOperation(command, workspace, targets, values) {
  const input = { root: workspace, targets, catalogFor: memberCatalogFor(values), values, cargoConfigFile: currentCargoGate(values) };
  if (command === 'push') return json(await pushWorkspaceProjects(input));
  if (command === 'finalize') return json(await finalizeWorkspace(input));
  return json(await verificationWorkspaceSnapshot(input));
}

async function runSingle(command, values, stage, backend, batch) {
  // A batch is scoped to one checked layer. Keep every cache, filter and role independent.
  if (batch && command === 'load' && (values.root !== batch.root || !values.task?.trim())) {
    throw new Error('批量加载需要同一个项目根和非空任务');
  }
  const key = batch && json([command, { ...values, query: undefined, task: undefined }]);
  if (batch?.queries.has(key)) return batch.queries.get(key)(values.query ?? values.task);
  const members = values['workspace-members'];
  if (command === 'create' && values['empty-workspace']) {
    const catalog = values.apply ? commandCatalog(command, values, { stage, packs: ['git'] }) : undefined;
    return json(await createWorkspace({ values, harnessRoot: root, catalog }));
  }
  if (command === 'form' && ['create', 'add'].includes(stage) && values.root !== undefined) {
    const expanded = expandCreationPath(values.root);
    if (typeof expanded === 'string' && expanded.trim() && /\p{Script=Han}/u.test(path.resolve(expanded))) {
      throw new Error('保存路径不能包含汉字，请提供不含汉字的保存位置：' + path.resolve(expanded));
    }
  }
  if (command === 'form' && (stage === 'workspace' || ['base', 'capabilities'].includes(values.phase))) {
    if (['base', 'capabilities'].includes(values.phase) && (values.select !== undefined || values.selection !== undefined)) {
      throw new Error('--phase ' + values.phase + ' 不接受 --select 或 --selection');
    }
    const phase = resolveFormPhase(stage, values);
    const catalog = phase === 'capabilities' && values['packs-dir'] !== undefined ? commandCatalog(command, values) : undefined;
    return json(await describeForm(stage, { selected: [], steps: [] }, { phase, members, catalog }));
  }
  if (values.focus && !values.selection && !values.root) throw new Error('--focus 需要 --selection 或 --root');
  if (command === 'version' && !values.root) throw new Error('需要 --root <项目根>');
  const projectForm = command === 'form' && values.root !== undefined && ['release', 'package'].includes(stage);
  if (values.root !== undefined && (projectForm ||
      ['plan', 'load', 'discover', 'version', 'branch', 'verify', 'test', 'push', 'finalize', 'release', 'build', 'ship'].includes(command))) {
    const workspace = workspaceAt(projectRoot(values.root));
    if (workspace) {
      if (['release', 'build', 'ship'].includes(command)) {
        const formStage = command === 'release' ? 'release' : 'package';
        throw new Error('请用 --project 指定本轮 Workspace 成员。范围未定时用 form ' + formStage + ' --root <Workspace> 多选项目');
      }
      if (!projectForm) throw new Error('请用 --project 指定本轮 Workspace 成员');
      resolveFormPhase(stage, values);
      if (values.selection !== undefined || values.select !== undefined) throw new Error('请用 --project 指定成员，成员能力从受管选择读取');
      return json(describeProjectSelection(stage, workspace.root, workspace.manifest.projects));
    }
  }
  const creationFormRoot = command === 'form' && ['create', 'add'].includes(stage) && values.root !== undefined
    ? projectRoot(expandCreationPath(values.root), stage === 'create') : undefined;
  const installed = creationFormRoot === undefined ? installedLayer(command, values, batch)
    : stage === 'create' ? readLayer(creationFormRoot) : undefined;
  if (command === 'load' && values.task !== undefined && installed && values.root !== undefined &&
      (values.select !== undefined || values.selection !== undefined)) {
    throw new Error('--task 根据已登记成员的能力读取知识，请沿用该成员的受管选择');
  }
  if ((command === 'version' || command === 'branch' || projectForm) && !installed) {
    throw new Error('该项目缺少受管选择');
  }
  if (['plan', 'load'].includes(command) && values.root !== undefined && !installed && !values.selection && !values.select) {
    throw new Error('该项目缺少受管选择，请指定 --selection 或 --select');
  }
  const chosen = values.selection !== undefined ? readSelection(values.selection)
    : values.select ?? (command === 'upgrade' ? undefined : installed?.selection.selected);
  const phase = command === 'form' ? resolveFormPhase(stage, values, chosen) : undefined;
  if (phase === 'base') {
    return json(await describeForm(stage, { selected: [], steps: [] }, { phase, members }));
  }
  if (command === 'discover') {
    let catalog;
    let includeUnsynced = false;
    try {
      catalog = commandCatalog(command, values, { installed, chosen, stage });
    } catch (error) {
      if (values['packs-dir'] === undefined && values.root === undefined && /尚未同步远端能力包|能力包版本清单不完整/u.test(error.message)) {
        catalog = readCatalog();
        includeUnsynced = true;
      } else {
        throw error;
      }
    }
    const search = prepareDiscovery(catalog, { ...values, includeUnsynced });
    const lookup = query => ({ matches: search(query) });
    if (batch) batch.queries.set(key, lookup);
    return batch ? lookup(values.query) : json(lookup(values.query));
  }
  const catalog = commandCatalog(command, values, { installed, chosen, stage });
  if (command === 'map') {
    if (!values.format || values.format === 'markdown') return renderMap(catalog, root, { published: values.published });
    if (values.format !== 'json') throw new Error('--format 请选择 json 或 markdown');
    if (values.published) throw new Error('--published 仅用于 Markdown 能力地图');
    return json({ roles: [...catalog.roles.values()], packs: catalog.packs, capabilities: [...catalog.capabilities.values()] });
  }
  if (command === 'validate') {
    validateCatalog(catalog);
    validateTaskGuides(catalog);
    orderCapabilities(catalog, catalog.capabilities.keys());
    if (values['check-map']) {
      const currentMap = fs.readFileSync(path.join(root, 'CAPABILITIES.md'), 'utf8').replaceAll('\r\n', '\n');
      if (currentMap !== renderMap(catalog, root, { published: true })) {
        throw new Error('CAPABILITIES.md 已过期，请重新生成能力地图');
      }
      const missing = missingOfflineKeywords(catalog);
      if (missing.size) {
        throw new Error(['scripts/catalog.json 缺少能力包声明的检索词，请补入对应包的 keywords：',
          ...[...missing].map(([pack, words]) => '  ' + pack + '：' + words.map(word => JSON.stringify(word)).join(', '))].join('\n'));
      }
    }
    const { cargoOverrides, pythonUsage } = scanSourcePolicy([root, ...catalog.packs.map(pack => pack.root)]);
    if (cargoOverrides.length > 0) {
      const locations = cargoOverrides.map(({ file, line, reason }) => `  ${file}:${line} (${reason})`);
      throw new Error([
        '发现私自修改 Rust 构建目录的辅助脚本或配置，禁止覆盖宿主 Cargo 全局构建目录：',
        ...locations,
      ].join('\n'));
    }
    if (pythonUsage.length > 0) {
      const locations = pythonUsage.map(({ file, line }) => '  ' + (line ? `${file}:${line}` : file));
      process.stderr.write([
        'bifang-harness [警告] 发现 Python 脚本、依赖清单或调用',
        ...locations,
        '建议清理不再使用的脚本和依赖。仍在使用的辅助脚本可迁移到 Node.js 标准库，并同步更新调用、安装配置和文档。',
      ].join('\n') + '\n');
    }
    if (values['packs-dir']) {
      const sources = nshSources(root, values['packs-dir'], root);
      if (sources && (sources.roots.nsh || sources.roots.rust)) await installNshChecks(sources, catalog);
    }
    return json({ roles: catalog.roles.size, packs: catalog.packs.length, capabilities: catalog.capabilities.size, valid: true });
  }
  const lifecycle = { catalog, chosen, values, installed, harnessRoot: root, catalogFor: memberCatalogFor(values),
    cargoConfigFile: currentCargoGate(values) };
  if (command === 'create') return json(await (members ? createWorkspaceProjects : createProject)({ ...lifecycle, chosen: chosen ?? [] }));
  if (command === 'add') return json(await addWorkspaceProject({ ...lifecycle, chosen: chosen ?? [] }));
  if (command === 'verify') return json(await (values.snapshot ? verificationSnapshot(lifecycle) : verifyProject(lifecycle)));
  if (command === 'test') return json(await testProject(lifecycle));
  if (command === 'push') return json(await pushProject(lifecycle));
  if (command === 'finalize') return json(await finalizeProject(lifecycle));
  if (command === 'upgrade') {
    const format = values.format ?? 'json';
    if (!['json', 'markdown'].includes(format)) throw new Error('--format 请选择 json 或 markdown');
    // Adapter checks may query Cargo metadata with the project's existing toolchain.
    process.env.RUSTUP_AUTO_INSTALL = '0';
    const result = await upgradeProject(lifecycle);
    return format === 'markdown' ? renderUpgradePlan(result) : json(result);
  }
  if (command === 'release') {
    const result = await prepareRelease(lifecycle);
    if (result.status === 'needs-fix') process.exitCode = 1;
    return json(result);
  }
  if (command === 'build') return json(await buildProject(lifecycle));
  if (command === 'ship') return json(await shipRelease(lifecycle));
  const role = catalog.roles.get(values.role);
  if (values.role !== undefined && !role) throw new Error(`未知角色 ${values.role}，请查看能力地图`);
  const plan = members ? planWorkspaceMembers(catalog, chosen ?? []) : planSelection(catalog, chosen ?? [], values.focus, role?.capabilities);
  if (command === 'branch') {
    const directory = projectRoot(values.root);
    return json(await manageDevelopmentBranch({ root: monorepoMember(directory)?.root ?? directory, plan, action: stage, values,
      cargoConfigFile: currentCargoGate(values), currentGit: () => currentGitCatalog(values) }));
  }
  if (command === 'form') {
    const formRoot = installed && (creationFormRoot ??
      (values.root === undefined ? managedSelectionRoot(values.selection) : projectRoot(values.root)));
    const workspaceRoot = stage === 'add' && creationFormRoot && workspaceAt(creationFormRoot) ? creationFormRoot : undefined;
    return json(await describeForm(stage, plan, { phase, root: formRoot, workspaceRoot, members, catalog, backend,
      catalogFor: memberCatalogFor(values) }));
  }
  if (command === 'version') {
    const expected = values.expect === undefined ? undefined : await verifyReleaseVersion(values.expect, plan);
    const projectDirectory = projectRoot(values.root);
    const stage = values.stage ?? 'release';
    if (!releaseStages.includes(stage)) throw new Error('version --stage 请选择 test、beta 或 release');
    const report = values.next ? await readNextVersion(projectDirectory, plan, stage) : await readProjectVersion(projectDirectory, plan, stage);
    const version = values.next ? report.expectedVersion : report.version;
    if (expected !== undefined && version !== expected) {
      throw new Error('项目版本为 ' + version + '，与目标版本 ' + expected + ' 不一致');
    }
    return json({ root: projectDirectory, stage, ...report });
  }
  // A validated catalog can serve several roles without rereading their common Skill files.
  const loadSkill = entry => {
    if (!batch) return { ...entry, ...readSkill(entry, catalog) };
    if (!batch.skills.has(catalog)) batch.skills.set(catalog, new Map());
    const skills = batch.skills.get(catalog);
    if (!skills.has(entry.skill)) skills.set(entry.skill, readSkill(entry, catalog));
    return { ...entry, ...skills.get(entry.skill) };
  };
  if (role) plan.role = command === 'load' ? loadSkill(role) : role;
  if (command === 'select') {
    const contents = json({ schemaVersion: plan.schemaVersion, selected: plan.selected });
    if (values.out !== undefined) createSelection(values.out, contents);
    return contents;
  }
  if (command === 'load') {
    plan.steps = plan.steps.map(loadSkill);
    if (values.task !== undefined) {
      if (!values.task.trim() || !plan.steps.length) throw new Error('--task 需要业务描述及已选项目能力，可描述工程或设计问题');
      const project = values.root === undefined ? managedSelectionRoot(values.selection) : projectRoot(values.root);
      const guides = prepareTaskGuides(catalog, plan, project, installed, batch);
      if (batch) {
        const lookup = task => ({ ...plan, taskGuides: guides(task) });
        batch.queries.set(key, lookup);
        return lookup(values.task);
      }
      plan.taskGuides = guides(values.task);
    }
    if (values.summary) return json(loadSummary(plan));
  }
  return json(plan);
}

/** 供先浏览再按需读取：保留每份 Skill 和指南的用途与路径，省略正文及登记信息。 */
function loadSummary({ role, steps, taskGuides }) {
  const entry = ({ id, title, description, skill }) => ({ id, title, description, skill });
  return { ...(role ? { role: entry(role) } : {}), steps: steps.map(entry),
    ...(taskGuides ? { taskGuides: taskGuides.map(({ capability, matched, file }) => ({ capability, matched, file })) } : {}) };
}

// A read-only batch on fixed snapshots can share this process's validated catalogs.
export async function queryKnowledge(command, ...args) {
  if (command !== 'discover' && command !== 'load') throw new Error('批量检索仅支持 discover 和 load');
  return JSON.parse(await run([command, ...args]));
}

export async function withKnowledgeBatch(root, verify) {
  const layer = readLayer(root);
  if (!layer) throw new Error('该项目缺少受管选择');
  const batch = { root, layer, queries: new Map(), skills: new Map(), indexes: new Map(), contents: new Map() };
  const result = await verify(async (command, ...args) => {
    if (command !== 'discover' && command !== 'load') throw new Error('批量检索仅支持 discover 和 load');
    return run([command, ...args], batch);
  }, layer);
  if (readLayer(root)?.sha256 !== layer.sha256) throw new Error('批量检索期间受管层发生变化');
  return result;
}

if (import.meta.main) {
  try {
    process.stdout.write(await run(process.argv.slice(2)));
  } catch (error) {
    process.stderr.write(`bifang-harness: ${error.message}\n`);
    process.exitCode = 1;
  }
}
