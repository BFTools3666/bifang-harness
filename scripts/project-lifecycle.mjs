import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { installRustCommitCheck } from './git-capability.mjs';
import { assertIds, readJson } from './catalog.mjs';
import { orderCapabilities, planSelection, qaVerifyId } from './selection.mjs';
import { buildLayer, checkInstalledSkills, diffFiles, installLayer, readLayer } from './managed-layer.mjs';
import { appendBlock, digest, hook, importCapabilityScript, jsonBytes, ordinaryPath, projectRoot, projectStatePath, relativeInside, sha256, skillResourceFor,
  writeTree } from './lifecycle-io.mjs';
import { prepareLogoSelection } from '../.agents/skills/bifang-ui-identity/scripts/icons.mjs';
import { projectCreationTitle, readCreateRequest } from './workflow-forms.mjs';
import { acceptsWorkspaceBackend, isBackendAdapter, workspaceBackendClients } from './shared-creation-fields.mjs';
import { normalizeBackendOptions, splitBackendOptions } from './workspace-backend.mjs';
import { assertOutsideProject, assertWindowsCanReplaceDirectory, assertWindowsCreationPath, creationRoot } from './project-creation-location.mjs';
import { loadAcceptance, loadQaComponent } from './qa-capability.mjs';
import { stageConfigPath } from './stage-runner.mjs';
import { adoptionScopeIssues, describeUpgrade, recommendAdoption, workspaceWorkflow } from './project-adoption.mjs';
import { loadProjectDetectors, scanProbesFor, scanProject } from './project-scan.mjs';
import { inspectRustAdoption, rustAdapterBindingEdit } from './rust-adoption.mjs';
import { checkProjectFramework, parentWorkspace, workspaceAt } from './workspace-layout.mjs';
import { applyWorkspaceMigration, planWorkspaceMigration, replaceWorkspaceFile } from './workspace-migration.mjs';
import { applyFrameworkChanges, frameworkChanges } from './framework-migration.mjs';
import { dependencyReferences, frameworkDirectory, inspectFramework, librarySnapshot, localReference, requireFrameworkPaths } from './workspace-framework.mjs';
import { frameworkCoreReports } from './workspace-rust-core.mjs';
import { appendRustAgentInstructions, rustAgentInstructions } from './rust-project-agents.mjs';
import { agentRulesReceipt, agentRulesReceiptName, memberAgentRuleFiles, memberAgentRulePaths,
  parseAgentRulesReceipt, workspaceAgentEntry } from './workspace-agent-rules.mjs';

const creationPath = '.harness/creation.json';

function projectEntries(plan, operation, allowWorkflow = false) {
  const entries = plan.steps.filter(step => step.projectEntry);
  if (!entries.length && !(allowWorkflow && plan.steps.some(step => step.id === workspaceWorkflow))) {
    throw new Error('请选择一个有项目接线入口的适配器');
  }
  for (const entry of entries) {
    if (!entry.hooks[operation]) throw new Error(entry.id + ' 尚无自动 ' + operation + ' 入口');
  }
  return entries;
}

async function checkProjectEntry(root, plan, step, rustAdoptionBindings) {
  if (!step?.hooks.check) throw new Error('所选能力缺少项目接线检查入口');
  const report = { capability: step.id, ...(step.cargoBinary ? { adoptsCargoBinary: true } : {}),
    ...(await (await hook(step, 'check'))({ root, plan, rustAdoptionBindings })) };
  return withDevelopmentEnv(report, step.developmentEnv);
}

/**
 * 把能力包声明的开发环境变量写入该适配器报告的开发入口，入口自带的设置优先。
 * 新登记的入口总带 env（未声明时为空对象），没有 env 的入口即旧版登记、尚待升级补齐。
 */
function withDevelopmentEnv(report, declared = {}) {
  const development = report.workspace?.development;
  const withDeclared = { ...report, developmentEnv: declared };
  if (!Array.isArray(development)) return withDeclared;
  const merged = development.map(route => ({
    ...route,
    env: { ...declared.env, ...route.env },
    ...(declared.debug || route.debugEnv ? { debugEnv: { ...declared.debug, ...route.debugEnv } } : {}),
  }));
  return { ...withDeclared, workspace: { ...report.workspace, development: merged } };
}

export async function checkProject(root, plan, allowWorkflow = false, rustAdoptionBindings) {
  const reports = [];
  for (const step of projectEntries(plan, 'check', allowWorkflow)) {
    reports.push(await checkProjectEntry(root, plan, step, rustAdoptionBindings));
  }
  return reports;
}

// Generated projects can call managed scripts directly from their package.json.
function checkManagedProjectScripts(root, reports) {
  const manifests = new Set(['package.json']);
  for (const { member } of reports) {
    if (typeof member === 'string' && member) manifests.add(path.join(member, 'package.json'));
  }
  const managed = projectStatePath(root, 'bifang');
  const verified = [];
  for (const relative of manifests) {
    const manifest = ordinaryPath(root, relative);
    if (!fs.lstatSync(manifest, { throwIfNoEntry: false })?.isFile()) continue;
    const { scripts = {} } = readJson(manifest);
    for (const [name, command] of Object.entries(scripts ?? {})) {
      if (typeof command !== 'string') continue;
      const match = /^\s*node\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/u.exec(command);
      if (!match) continue;
      const entry = path.resolve(path.dirname(manifest), match[1] ?? match[2] ?? match[3]);
      if (!relativeInside(managed, entry)) continue;
      const file = ordinaryPath(managed, path.relative(managed, entry));
      if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
        throw new Error(relative + ' 的 ' + name + ' 指向缺失的受管脚本：' + path.relative(root, file));
      }
      verified.push({ manifest: relative, script: name, entry: path.relative(root, file) });
    }
  }
  return verified;
}

async function verifyInstallation(root, layer, plan, roles, allowWorkflow = false) {
  const skills = checkInstalledSkills(root, layer, plan, roles);
  const adapters = await checkProject(root, plan, allowWorkflow);
  const managedScripts = checkManagedProjectScripts(root, adapters);
  return { inventorySha256: layer.sha256, skills, adapters, managedScripts };
}

function scaffoldFiles(identity, record, workspace, { creationCommand = workspace ? 'add' : 'create', rustInstructions, stages }) {
  const files = new Map();
  const put = (file, content) => files.set(file, { bytes: Buffer.from(content) });
  put('README.md', '# ' + identity.nameZh + '\n\n' + identity.nameEn + '\n\n' +
    (record.purpose ? record.purpose + '\n\n' : '') +
    '项目负责人 ' + identity.owner + '\n\n开发入口见 ' +
    (workspace ? workspaceAgentEntry : '[Agent 运行策略](docs/AGENT_POLICY.md)') + '。\n');
  put('docs/AGENT_POLICY.md', appendRustAgentInstructions('---\nschema_version: 5\ndecision_mode: reuse_then_infer_then_ask\n' +
    'confirmed_by: "bifang-harness ' + creationCommand + ' --apply"\nconfirmed_at: ' + record.createdAt + '\n' +
    'user_owned_tasks: disabled\nstage_config: .harness/stages.json\n---\n\n' +
    '# Agent 运行策略\n\n' +
    (workspace ? '先从 [Workspace 入口](../../AGENTS.md) 确定本轮成员范围。\n\n' :
      '每轮改动源码前，用 Harness `branch sync --root <项目根>` 获取远端最新主线并合入当前分支。接续已有分支时也须执行。\n\n') +
    '先读项目事实和 [角色与工作流程](../.harness/bifang/WORKFLOWS.md)，从当前阶段继续。' +
    '按 [能力地图](../.harness/bifang/SKILLS.md) 读取角色和适用能力。' +
    '项目的四阶段入口见 [阶段配置](../.harness/stages.json)，流程见 [阶段 Skill](../.harness/bifang/skills/bifang-workflow-stages/SKILL.md)。\n\n' +
    '项目能力来自已确认的选择，QA（`qa.verify`）随适配器默认加载。发布时确认目标渠道和适用的源码门禁，完成 Git 同步后结束。' +
    '创建新需求、修复或重构分支用 `branch start`，同时将本地主分支与远端对齐。' +
    '用户明确要求打包时，单独按标签执行构建。用户说「提交」时，提交本轮变更或沿用已有提交，再直接用 `push` 同步主分支、执行检查、推送工作分支、创建或更新 PR 并尝试自动合并。' +
    '提交仅通过 Harness `push` 创建或更新可供评审的 PR。禁止用 Agent 工具或包装器绕过门禁创建草稿。遇到已有草稿 PR 或无法确认状态时，停止推送，保留原 PR 和工作分支。创建或更新后复核状态，通过后才继续合并与清理。' +
    'PR 的创建与合并不经过 GitHub Actions 或其他 CI/CD。检查全部由 `push` 在本机执行，通过后立即直接合并。「自动合并」指由 `push` 发起的这次直接合并。不为 PR 新增工作流，不触发或等待远端检查，禁止使用 `gh pr merge --auto`。仓库规则强制要求远端检查时，禁止用 `--admin` 绕过，保留 PR 并报告实际状态，由仓库管理员调整规则后再重跑合并。' +
    '`push` 无需 `--apply`，发现远端主分支前进时自动重新同步并运行门禁。' +
    '遇到文件合并冲突时，通过 `git status --short` 和 `git diff --cc` 定位，核对共同版本和双方改动。按明确的业务意图解决后，用 `git add -- <已解决路径>` 和 `git merge --continue` 完成合并，再直接重跑同一个 `push`，沿用原分支和已有 PR。只有无法确定业务取舍时才保留现场并请求确认。' +
    '`refs-verified` 仅确认推送的引用，交付时核对 `pullRequest`、`merge` 和 `cleanup`。只有 `merge.status` 为 `merged` 才能报告已合并。非空远端跳过创建 PR 时保留本地和远端工作分支。PR 已建且等待合并或受仓库规则限制时保留远端工作分支。' +
    '明确要求「仅本地提交」时，完成本地提交后结束。\n\n' +
    '接口数据（请求与响应体、查询参数、事件与消息载荷等跨端或对外数据）中的键名（对象字段名与查询参数名）统一使用 camelCase，禁止使用下划线（snake_case）形式，值保持原样不做转换；错误码统一用 `.` 分隔层级（如 `auth.token.expired`），不使用下划线；数据库列名等内部命名不同时在序列化层映射。\n\n' +
    '涉及 [业务页面设计与验收](../.harness/bifang/WORKFLOWS.md#业务页面设计与验收)、' +
    '[应用更新与整包升级](../.harness/bifang/WORKFLOWS.md#应用更新与整包升级) 或 ' +
    '[数据库迁移](../.harness/bifang/WORKFLOWS.md#数据库迁移) 时，' +
    '用 `load --root <项目根> --role <角色> --task <业务描述>` 读取当前成员的现场指南，沿用本次已授权范围。\n', rustInstructions));
  put(creationPath, jsonBytes(record));
  put(stageConfigPath, jsonBytes(stages));
  if (!workspace) {
    put('.gitattributes', [
      '/.harness/bifang/** -text',
      '/.harness/release-context.json -text',
      '/release-notes.json -text',
      '/docs/releases/*.md -text',
    ].join('\n') + '\n');
  }
  return files;
}

function prepareIdentityResources(request, plan, logo, brandSupportRoot) {
  const relativeTo = path.dirname(path.resolve(request));
  const resources = { icons: logo.icons };
  const receipt = { logo: logo.receipt };
  if (brandSupportRoot !== undefined) {
    const preset = brandSupportRoot === 'bifang';
    const skill = plan.steps.find(step => step.id === 'ui.brand-support');
    if (!skill) throw new Error('请先选择 ui.brand-support 或使用支持品牌资料的能力');
    const directory = preset ? path.join(path.dirname(skill.skill), 'assets/brand-support') : path.resolve(relativeTo, brandSupportRoot);
    const profile = ordinaryPath(directory, 'brand-support-profile.json');
    if (!fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() ||
        !fs.lstatSync(profile, { throwIfNoEntry: false })?.isFile()) {
      throw new Error('brandSupportRoot 应指向含 brand-support-profile.json 的已确认目录');
    }
    resources.brandSupportRoot = directory;
    receipt.brandSupport = { source: preset ? 'bifang' : 'approved-bundle', profileSha256: sha256(fs.readFileSync(profile)) };
  }
  return { ...resources, receipt };
}

export function emptyTarget(root) {
  const entry = fs.lstatSync(root, { throwIfNoEntry: false });
  if (entry && (!entry.isDirectory() || fs.readdirSync(root).length)) throw new Error('创建目标必须为空：' + root);
}

export function assertDownstreamLocation(root, catalog, harnessRoot, { allowAncestor = false } = {}) {
  const sources = [harnessRoot, ...catalog.packs.map(pack => pack.root)];
  if (sources.some(source => {
    const directory = fs.realpathSync.native(source);
    return relativeInside(directory, root) || (!allowAncestor && relativeInside(root, directory));
  })) {
    throw new Error('下游根须位于 Harness 与能力包目录之外');
  }
}

function initializerContext(step, { identity, platformScopes, plan }, layout) {
  const accepts = acceptsWorkspaceBackend(step);
  const { own, backend } = splitBackendOptions(identity.adapterOptions[step.pack]);
  if (Object.keys(backend).length && !plan.steps.some(item => item.pack === step.pack && acceptsWorkspaceBackend(item))) {
    throw new Error(step.pack + ' 不接受后端参数：' + Object.keys(backend).join('、'));
  }
  const backendAdapterId = layout ? layout.backendAdapterId : plan.steps.find(isBackendAdapter)?.id;
  const hasServer = layout ? layout.hasServer : Boolean(backendAdapterId);
  return {
    identity: { ...identity, targetPlatforms: platformScopes.get(step.pack) ?? identity.targetPlatforms,
      projectId: layout?.projectId ?? identity.projectId },
    options: own,
    ...(accepts ? { backend: normalizeBackendOptions(step, backend, hasServer, backendAdapterId) } : {}),
    plan,
  };
}

export async function prepareProject({ catalog, chosen, values, harnessRoot }, workspaceRoot, model, layout) {
  let root = workspaceRoot === undefined ? creationRoot(values.root) : undefined;
  if (root) {
    assertOutsideProject(root);
    assertDownstreamLocation(root, catalog, harnessRoot);
    emptyTarget(root);
  }
  const plan = planSelection(catalog, workspaceRoot === undefined ? chosen : [...new Set([...chosen, 'workflow.records'])]);
  projectEntries(plan, 'initialize');
  projectEntries(plan, 'check');
  const { identity, platformScopes, adapters, purpose, requirements, logoCandidates, logoMaster, brandSupportRoot } =
    readCreateRequest(values.request, plan, workspaceRoot !== undefined, model);
  const logo = layout?.logo ?? prepareLogoSelection(values.request, logoCandidates, logoMaster);
  const resources = prepareIdentityResources(values.request, plan, logo, brandSupportRoot);
  if (workspaceRoot !== undefined) {
    root = path.join(workspaceRoot, identity.projectId);
    assertWindowsCreationPath(root);
    assertDownstreamLocation(root, catalog, harnessRoot);
  }
  if (path.basename(root) !== identity.projectId) throw new Error('--root 的末段应与项目 ID 一致：' + identity.projectId);
  const initializers = plan.steps.filter(step => step.hooks.initialize);
  for (const step of initializers) {
    const context = initializerContext(step, { identity, platformScopes, plan }, layout);
    const { validateOptions } = await import(pathToFileURL(step.hooks.initialize).href);
    if (validateOptions) await validateOptions({ ...context, skillResource: skillResourceFor(step, context.plan) });
  }
  const bundle = buildLayer(plan, catalog, harnessRoot, layout?.layerCache, null);
  const preview = { title: projectCreationTitle, root, identity, adapters, ...(requirements === undefined ? {} : { requirements }),
    identityResources: resources.receipt,
    selection: plan.selected, initializers: initializers.map(step => step.id),
    retainedRoles: [...catalog.roles.keys()], retainedSkills: bundle.lock.active, inventorySha256: bundle.lock.sha256,
    ...(bundle.lock.packSources ? { packSources: bundle.lock.packSources } : {}) };
  return { root, plan, identity, platformScopes, purpose, requirements, resources, initializers, bundle, roles: catalog.roles, preview };
}

// rust.core owns the Cargo rewrite; Harness supplies the same path, hash and library evidence as the framework migration.
// The move is opportunistic: a rust.core without the script keeps the Core in the member, as an edited Core does.
async function generatedRustCore(root, plan, id) {
  const selected = plan.steps.find(step => step.id === 'rust.core');
  if (!selected || !id || !fs.lstatSync(path.join(root, 'Cargo.toml'), { throwIfNoEntry: false })?.isFile()) return null;
  if (!fs.lstatSync(path.join(path.dirname(selected.skill), 'scripts/framework-core.mjs'), { throwIfNoEntry: false })?.isFile()) {
    return null;
  }
  const { planFrameworkCore, applyFrameworkCore } = await importCapabilityScript(plan.steps, 'rust.core',
    'scripts/framework-core.mjs', '缺少 rust.core 能力');
  const host = { ordinaryPath, sha256, librarySnapshot, frameworkDirectory };
  const core = planFrameworkCore({ root, projectId: id, ...host });
  if (!core) return null;
  return Object.defineProperty(core, 'apply', {
    value: (project, workspace, undo, staging) => applyFrameworkCore({ root: project, workspace, core, undo, staging, ...host }),
  });
}

function promoteAdapterFiles(directory, member) {
  const source = ordinaryPath(directory, member);
  const entries = fs.readdirSync(source);
  for (const name of entries) {
    if (fs.lstatSync(ordinaryPath(directory, name), { throwIfNoEntry: false })) {
      throw new Error('适配器生成的文件与项目根冲突：' + name);
    }
    fs.renameSync(path.join(source, name), path.join(directory, name));
  }
  fs.rmdirSync(source);
}

export async function scaffoldProject(prepared, directory, harnessRoot, workspace, adapterLayout) {
  const { identity, platformScopes, purpose, requirements, resources, plan, initializers, bundle, roles } = prepared;
  fs.mkdirSync(directory);
  const initialized = [];
  for (const step of initializers) {
    const logo = resources.icons.get('logo.png');
    const backendClients = isBackendAdapter(step) ? adapterLayout?.backendClients ??
      workspaceBackendClients(plan.steps, client => identity.adapterOptions[client.pack], true)
        .map(client => ({ id: client.id, targetPlatforms: platformScopes.get(client.pack) ?? identity.targetPlatforms })) : undefined;
    const result = await (await hook(step, 'initialize'))({ root: directory, ...initializerContext(step, prepared, adapterLayout),
        ...(backendClients ? { backendClients } : {}),
        identityResources: { logo: Buffer.from(logo),
          ...(resources.brandSupportRoot ? { brandSupportRoot: resources.brandSupportRoot } : {}) },
        scaffoldIcon(name) {
          const approved = resources.icons.get(name);
          if (!approved) throw new Error(step.id + ' 请求了未登记的 Logo 图标：' + name);
          return Buffer.from(approved);
        } });
    if (step.id === adapterLayout?.flatAdapter && result.member !== '.') {
      if (result.member !== identity.projectId) throw new Error(step.id + ' 返回了无法登记的成员目录');
      promoteAdapterFiles(directory, result.member);
      result.member = '.';
    }
    initialized.push({ capability: step.id, ...result });
  }
  const core = workspace && await generatedRustCore(directory, plan, adapterLayout?.projectId ?? identity.projectId);
  if (core) core.apply(directory, workspace, []);
  const { adapters: verified } = await installLayer(directory, bundle, null,
    layer => verifyInstallation(directory, layer, plan, roles));
  const projectChecks = workspace
    ? frameworkCoreReports(verified, requireFrameworkPaths(inspectFramework(directory, workspace)))
    : verified;
  const { adapterOptions, ...project } = identity;
  const record = { schemaVersion: 1, createdAt: new Date().toISOString(), project, inventorySha256: bundle.lock.sha256,
    ...(purpose ? { purpose } : {}), ...(requirements === undefined ? {} : { requirements }),
    identityResources: resources.receipt,
    initialized, verified: projectChecks, stage: 'dev', nativeVerification: 'pending' };
  const { defaultStageConfiguration } = await loadQaComponent(plan.steps, 'acceptance');
  const files = scaffoldFiles(identity, record, workspace, { creationCommand: adapterLayout?.command, stages: defaultStageConfiguration(projectChecks),
    rustInstructions: workspace ? undefined : rustAgentInstructions(bundle) });
  const readme = path.join(directory, 'README.md');
  if (adapterLayout?.flatAdapter && fs.lstatSync(readme, { throwIfNoEntry: false })?.isFile()) {
    const text = fs.readFileSync(readme, 'utf8');
    if (!text.includes('](../AGENTS.md)')) fs.writeFileSync(readme, appendBlock(text, '开发入口见 ' + workspaceAgentEntry + '。'));
    files.delete('README.md');
  }
  files.set(resources.receipt.logo.master, { bytes: resources.icons.get('logo-master.png') });
  writeTree(directory, files);
  return record;
}

function stageEdits(root, scan, checks, core, framework, defaultStageConfiguration) {
  const resolved = core ? checks.map(report => ({ ...report, frameworkCore: '../' + core.to + '/Cargo.toml' }))
    : frameworkCoreReports(checks, framework);
  const afterCore = defaultStageConfiguration(resolved);
  const file = projectStatePath(root, 'stages.json');
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
    const rustAdapters = resolved.filter(report => report.adoptsCargoBinary);
    const supplemental = resolved.filter(report => report.frameworkCore && report.unit.includeFrameworkCore);
    if (!core && !rustAdapters.length) return [];
    const config = readJson(file);
    const old = defaultStageConfiguration(checks).test.unit;
    let changed = false;
    if (!Array.isArray(config.test?.unit)) return [];
    config.test.unit = config.test.unit.map(route => {
      const previous = old.find(item => item.capability === route.capability);
      const next = afterCore.test.unit.find(item => item.capability === route.capability);
      if (!core || !previous || next?.command !== 'cargo' || digest(route) !== digest(previous) ||
          digest(route) === digest(next)) return route;
      changed = true;
      return next;
    });
    for (const { capability } of rustAdapters) {
      if (config.test.unit.some(item => item.capability === capability)) continue;
      config.test.unit.push(afterCore.test.unit.find(item => item.capability === capability));
      changed = true;
    }
    for (const { capability, frameworkCore } of supplemental) {
      const route = afterCore.test.unit.find(item => item.capability === capability && item.args.includes(frameworkCore));
      if (!config.test.unit.some(item => item.capability === capability && item.command === 'cargo' &&
          item.args?.includes(frameworkCore))) {
        config.test.unit.push(route);
        changed = true;
      }
    }
    return changed ? [{ path: stageConfigPath, content: jsonBytes(config).toString() }] : [];
  }
  if (scan.stages) return [];
  afterCore.test.unit = afterCore.test.unit.filter(route => {
    if (route.command !== 'pnpm') return true;
    return scan.projects.some(project => project.directory === route.cwd && project.packageManager === 'pnpm' &&
      project.scripts.some(script => script.name === 'test' && script.reporter === 'vitest-json'));
  });
  return afterCore.test.unit.length ? [{ path: stageConfigPath, content: jsonBytes(afterCore).toString() }] : [];
}

function summarizeCandidates(scan, core, changes) {
  const planned = new Set([...changes.libraries.map(library => library.from), core?.from]);
  const candidates = scan.projects.filter(project => project.directory !== '.' &&
    !planned.has(project.directory) && !project.candidates.length && !project.scripts.some(script => /^dev(?:$|:)/u.test(script.name)))
    .filter(project => project.evidence.some(file => /(?:Cargo\.toml|package\.json|go\.mod)$/u.test(file)));
  return candidates.map(project => ({
    directory: project.directory,
    suggested: 'framework/' + path.basename(project.directory),
    technologies: project.technologies,
  }));
}

export async function createProject(input) {
  const { values, harnessRoot } = input;
  const prepared = await prepareProject(input);
  const { root, identity, preview } = prepared;
  if (!values.apply) return { status: 'preview', ...preview };

  assertWindowsCanReplaceDirectory(root);
  const stage = fs.mkdtempSync(path.join(path.dirname(root), '.bifang-create-'));
  try {
    const workspace = path.join(stage, identity.projectId);
    const record = await scaffoldProject(prepared, workspace, harnessRoot);
    creationRoot(values.root, { expected: root });
    assertOutsideProject(root);
    emptyTarget(root);
    const existing = fs.lstatSync(root, { throwIfNoEntry: false });
    const mode = existing?.mode & 0o777;
    if (existing && process.platform !== 'win32') fs.chmodSync(workspace, mode);
    if (existing) fs.rmdirSync(root);
    try {
      fs.renameSync(workspace, root);
    } catch (error) {
      if (existing && !fs.lstatSync(root, { throwIfNoEntry: false })) {
        fs.mkdirSync(root);
        if (process.platform !== 'win32') fs.chmodSync(root, mode);
      }
      throw error;
    }
    return { status: 'created', title: preview.title, root, ...record };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

export async function upgradeProject({ catalog, chosen, values, harnessRoot, installed }) {
  const root = projectRoot(values.root);
  assertDownstreamLocation(root, catalog, harnessRoot);
  const workspace = workspaceAt(root);
  if (workspace) {
    const issue = '请选择实际下游子项目作为 --root。' + workspace.manifest.projects.map(project => project.directory).join('、');
    if (values.apply !== undefined) throw new Error(issue);
    return { status: 'needs-review', workflow: 'upgrade', action: 'upgrade', root, scan: scanProject(root), issues: [issue] };
  }
  const parent = parentWorkspace(root);
  const current = installed ?? readLayer(root);
  if (!current && !values.adopt) {
    throw new Error('目标缺少受管清单。已有项目接入使用 upgrade --adopt 查看 Plan');
  }
  if (current && values.adopt) throw new Error('该项目已有受管层，请使用 upgrade');
  if (chosen) assertIds(chosen, '新增能力选择');
  const deselected = values.deselect ?? [];
  if (deselected.length) {
    if (!current) throw new Error('--deselect 仅适用于已接入受管层的项目升级');
    assertIds(deselected, '移除能力选择');
  }
  // 自更新也会传入完整目录。先按成员限定检测器，再导入 hook。
  const automatic = !current && chosen === undefined;
  const activeIds = automatic ? undefined : new Set([
    ...(current?.active ?? []), ...orderCapabilities(catalog, chosen ?? []).map(step => step.id),
  ]);
  const detectors = await loadProjectDetectors(catalog, activeIds);
  const probes = scanProbesFor(catalog, activeIds);
  const scanAt = target => scanProject(target, detectors, probes);
  const requestPath = values['adoption-bindings'];
  if (current && requestPath !== undefined && !chosen?.length) {
    throw new Error('为已有受管项目设置 Rust 适配器映射时，请用 --select 指定要接入的能力');
  }
  const inspectAdoption = () => {
    const scan = scanAt(root);
    return automatic || chosen?.some(id => catalog.capabilities.get(id)?.cargoBinary) || requestPath !== undefined
      ? inspectRustAdoption({ root, scan, detectors, selection: chosen, requestPath }) : { scan, issues: [] };
  };
  const adoption = inspectAdoption();
  const { scan, bindings: rustAdoptionBindings } = adoption;
  if (!current && !scan.existing) throw new Error('需要既有项目。空目录请通过 create 或 add 创建');
  const issues = [...adoption.issues, ...adoptionScopeIssues(scan, automatic, catalog)];
  if (issues.length) {
    if (values.apply !== undefined) throw new Error(issues.join('\n'));
    return { status: 'needs-review', workflow: 'upgrade', action: current ? 'upgrade' : 'adopt', root, scan, issues };
  }
  const before = current ? planSelection(catalog, current.selection.selected) : null;
  const selected = before?.selected ?? [];
  const removeSet = new Set(deselected);
  for (const id of removeSet) {
    if (!selected.includes(id)) throw new Error('无法移除未显式选择的能力：' + id);
    if (catalog.capabilities.get(id)?.projectEntry) throw new Error('不能通过 --deselect 移除项目的核心适配器：' + id);
  }
  const remaining = selected.filter(id => !removeSet.has(id));
  const recommended = automatic ? await recommendAdoption(scan, catalog,
    (candidate, id) => checkProjectEntry(root, candidate, candidate.steps.find(step => step.id === id), rustAdoptionBindings)) : null;
  // 内置 Git 能力在接入时与新建项目一样自动纳入，保证 branch 与 push 可用。
  const adoptionDefaults = current ? [] : [...(automatic ? [] : [workspaceWorkflow, 'workflow.stages']), 'git.release'];
  const additions = recommended?.selected ?? chosen ?? [];
  const nextSelection = [...new Set([...remaining, ...adoptionDefaults, ...additions,
    ...(removeSet.has('workflow.records') ? [] : ['workflow.records'])])];
  let plan = planSelection(catalog, nextSelection);
  // Workflow-only adoptions have no adapter to pull in project defaults.
  if (!plan.steps.some(step => step.id === qaVerifyId)) plan = planSelection(catalog, [...plan.selected, qaVerifyId]);
  // 能力用 addWhenDetected 声明扫描到哪些技术时自动纳入。自更新传入完整目录，只考虑成员已使用的能力包。
  const detected = new Set(scan.projects.flatMap(project => project.technologies));
  const usedPacks = new Set(plan.steps.map(step => step.pack));
  const additionsForScan = [...catalog.capabilities.values()].filter(item => item.addWhenDetected?.some(tech => detected.has(tech)) &&
    (automatic || usedPacks.has(item.pack)) && !removeSet.has(item.id) && !plan.steps.some(step => step.id === item.id));
  if (additionsForScan.length) plan = planSelection(catalog, [...plan.selected, ...additionsForScan.map(item => item.id)]);
  for (const id of removeSet) {
    if (plan.steps.some(step => step.id === id)) {
      throw new Error('能力 ' + id + ' 仍被其他已保留能力依赖，无法移除');
    }
  }
  if (before) {
    const existing = new Set(projectEntries(before, 'check', true).map(step => step.id));
    if (existing.size && projectEntries(plan, 'check', true).some(step => !existing.has(step.id))) {
      throw new Error('新增适配器需要对应的项目接线，请通过 Workspace 添加子项目');
    }
  }
  const verified = await checkProject(root, plan, true, rustAdoptionBindings);
  const { repositoryIdentity } = await importCapabilityScript([catalog.capabilities.get('git.release')], 'git.release',
    'scripts/repository.mjs', '缺少 Git 能力 git.release，请先运行 packs sync --pack git');
  const bundle = buildLayer(plan, catalog, harnessRoot, undefined, current);
  const rustInstructions = rustAgentInstructions(bundle);
  const memberFiles = memberAgentRuleFiles(root);
  const created = projectStatePath(root, 'creation.json');
  const projectId = fs.lstatSync(created, { throwIfNoEntry: false })?.isFile() ? readCreation(root).project?.projectId : undefined;
  const core = !values['framework-plan'] && typeof projectId === 'string' && /^[a-z][a-z0-9_]*$/u.test(projectId)
    ? await generatedRustCore(root, plan, projectId) : null;
  if (core && parent && fs.lstatSync(ordinaryPath(parent.root, core.to), { throwIfNoEntry: false })) {
    throw new Error('framework 库目录已存在：' + core.to);
  }
  const currentFramework = inspectFramework(root, parent?.root, { snapshot: true });
  const bindingsEdit = rustAdapterBindingEdit(rustAdoptionBindings);
  const { defaultStageConfiguration } = await loadQaComponent(plan.steps, 'acceptance');
  const changes = frameworkChanges(root, parent?.root, values['framework-plan'], {
    edits: [...(bindingsEdit ? [bindingsEdit] : []), ...stageEdits(root, scan, verified, core, currentFramework, defaultStageConfiguration),
      ...memberFiles.map(rule => ({ path: rule.relative, content: null }))],
  });
  const moves = core ? [...changes.libraries, core] : changes.libraries;
  const migration = planWorkspaceMigration(root, parent, scan, repositoryIdentity, verified, { rustInstructions, memberFiles, moves });
  const migratedRoot = migration.summary.projectRoot;
  const patchedPaths = new Map(changes.files.map(edit => [edit.path, edit.content]));
  const references = patchedPaths.size ? dependencyReferences(root, patchedPaths, parent?.root)
    .filter(entry => patchedPaths.has(entry.file)) : [];
  const invalid = [...currentFramework.issues.filter(issue => !patchedPaths.has(issue.file)),
    ...references.filter(entry => localReference(entry.reference).absolute)
      .map(entry => ({ ...entry, reason: '本地依赖使用了绝对路径' }))];
  const plannedFramework = {
    ...changes.summary, ...(core ? { core: { from: core.from, to: core.to, sourceSha256: core.sourceSha256,
      manifestSha256: core.manifestSha256, backup: 'core-Cargo.toml' } } : {}),
    candidates: summarizeCandidates(scan, core, changes),
    references: references.map(({ file, field, reference }) => ({ file, field, reference })),
    libraries: currentFramework.libraries,
    ...(invalid.length ? { issues: invalid } : {}),
  };
  if (invalid.length) {
    const issues = invalid.map(issue => issue.file + ' ' + issue.reason + '：' + issue.reference);
    if (values.apply !== undefined) throw new Error(issues.join('\n'));
    return { status: 'needs-review', workflow: 'upgrade', action: current ? 'upgrade' : 'adopt',
      root, scan, migration: migration.summary, framework: plannedFramework, issues };
  }
  const operations = diffFiles(current?.files ?? [], bundle.lock.files);
  if (current?.sha256 !== bundle.lock.sha256) operations.push({ action: current ? 'update' : 'add', path: 'inventory.json' });
  const previous = new Map(current?.packSources?.map(source => [source.id, source.commit]));
  const packUpdates = bundle.lock.packSources?.filter(source => previous.get(source.id) !== source.commit)
    .map(({ id, commit, url, branch }) => ({ id, url, branch, before: previous.get(id) ?? null, after: commit }));
  const removedCapabilities = selected.filter(id => !plan.selected.includes(id));
  const rulesReceipt = parent?.manifest.repository === 'monorepo' && !fs.existsSync(projectStatePath(root, 'verification.json'))
    ? agentRulesReceipt(migration.workspaceEdits, memberFiles) : undefined;
  let receiptBefore = null;
  let receiptAfter;
  if (rulesReceipt) {
    const file = projectStatePath(root, agentRulesReceiptName);
    const entry = fs.lstatSync(file, { throwIfNoEntry: false });
    if (entry && !entry.isFile()) throw new Error('Agent 规则基线记录应为普通文件：' + file);
    if (entry) {
      receiptBefore = fs.readFileSync(file);
      const previousReceipt = parseAgentRulesReceipt(file, receiptBefore);
      rulesReceipt.rootChanges.unshift(...previousReceipt.rootChanges);
      rulesReceipt.memberRemovals = [...new Set([...previousReceipt.memberRemovals, ...rulesReceipt.memberRemovals])];
    }
    receiptAfter = jsonBytes(rulesReceipt);
  }
  const preview = { workflow: 'upgrade', root, before: current?.sha256 ?? null, after: bundle.lock.sha256,
    action: current ? 'upgrade' : 'adopt', scan, ...describeUpgrade(scan, plan, verified, recommended?.decisions),
    ...(rustAdoptionBindings ? { rustAdapterBindings: rustAdoptionBindings } : {}),
    migration: migration.summary, framework: plannedFramework,
    selection: plan.selected, addedCapabilities: plan.selected.filter(id => !selected.includes(id)),
    ...(removedCapabilities.length ? { removedCapabilities } : {}),
    ...(receiptAfter ? { agentRulesBaseline: { before: receiptBefore ? sha256(receiptBefore) : null, sha256: sha256(receiptAfter) } } : {}),
    writeRoot: path.relative(root, projectStatePath(root, 'bifang')).split(path.sep).join('/'), operations, verified,
    ...(packUpdates ? { packSources: bundle.lock.packSources, packUpdates } : {}) };
  const expected = digest(preview);
  if (values.apply === undefined) return { status: 'preview', sha256: expected, ...preview };
  if (values.apply !== expected) throw new Error('预览摘要不匹配，请重新预览');
  const scanSha256 = digest(adoption);
  const recheckSource = () => {
    if (digest(inspectAdoption()) !== scanSha256 ||
        digest(inspectFramework(root, parent?.root, { snapshot: true })) !== digest(currentFramework)) {
      throw new Error('项目扫描或共享库证据发生变化，请重新预览');
    }
  };
  const verification = await applyWorkspaceMigration(migration, plannedFramework, recheckSource, async (project, workspaceRoot, staging, undo) => {
    applyFrameworkChanges(project, workspaceRoot, changes, staging, undo);
    if (core) core.apply(project, workspaceRoot, undo, staging);
    const report = requireFrameworkPaths(inspectFramework(project, workspaceRoot, { snapshot: true }));
    const stagedScan = digest(scanAt(project));
    const recheck = () => {
      if (memberAgentRulePaths(project).length) throw new Error('项目 Agent 规则文件已变化，请重新预览：' + project);
      if (digest(scanAt(project)) !== stagedScan ||
          digest(inspectFramework(project, workspaceRoot, { snapshot: true })) !== digest(report)) {
        throw new Error('项目或 framework 在应用时发生变化，请重新预览');
      }
    };
    const mutated = Boolean(changes.libraries.length || changes.files.length || core);
    return installLayer(project, bundle, preview.before, async layer => {
      const installation = await verifyInstallation(project, layer, plan, catalog.roles, true);
      recheck();
      if (!mutated && digest(installation.adapters) !== digest(verified)) {
        throw new Error('适配器核对结果发生变化，请重新预览');
      }
      if (receiptAfter) {
        replaceWorkspaceFile(staging, agentRulesReceiptName, {
          file: projectStatePath(project, agentRulesReceiptName), before: receiptBefore, after: receiptAfter,
        }, undo);
      }
      await installRustCommitCheck(parent?.manifest.repository === 'monorepo' ? workspaceRoot : project, plan, catalog);
      return { ...installation, framework: report };
    }, recheck);
  });
  return { status: 'applied', sha256: expected, ...preview, root: migratedRoot, verification };
}

export async function verifyProject({ catalog, values, installed }) {
  const root = projectRoot(values.root);
  const layer = installed ?? readLayer(root);
  if (!layer) throw new Error('项目尚无受管清单');
  const plan = planSelection(catalog, layer.selection.selected);
  const { workspaceRoot, report: framework } = checkProjectFramework(root);
  const checks = await checkProject(root, plan, true);
  const report = workspaceRoot ? frameworkCoreReports(checks, framework) : checks;
  const managedScripts = checkManagedProjectScripts(root, report);
  return { root, stage: 'dev', inventorySha256: layer.sha256, evidence: report, managedScripts,
    ...(workspaceRoot ? { framework } : {}) };
}

export async function testProject(input) {
  const { root, evidence } = await verifyProject(input);
  const qa = await loadAcceptance([input.catalog.capabilities.get(qaVerifyId)], input.cargoConfigFile);
  return { root, ...qa.testProjectUnits(root, evidence) };
}

export function readCreation(root) {
  return readJson(projectStatePath(root, 'creation.json'));
}
