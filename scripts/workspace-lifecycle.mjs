import fs from 'node:fs';
import path from 'node:path';
import { assertFields, readJson } from './catalog.mjs';
import { initializeGitWorkspace, initializeGitWorkspaceFromCatalog, installRustCommitCheck } from './git-capability.mjs';
import { jsonBytes, ordinaryPath, projectStatePath, writeTree } from './lifecycle-io.mjs';
import { layerSourceCache } from './managed-layer.mjs';
import { assertDownstreamLocation, emptyTarget, prepareProject, scaffoldProject } from './project-lifecycle.mjs';
import { isBackendAdapter, workspaceBackendClients } from './shared-creation-fields.mjs';
import { inspectWorkspaceBackend, resolveBatchBackendOptions } from './workspace-backend.mjs';
import { assertOutsideProject, assertWindowsCanReplaceDirectory, creationRoot } from './project-creation-location.mjs';
import { describeWorkspaceProject } from './workspace-project.mjs';
import { readWorkspace, workspaceManifest } from './workspace-runner.mjs';
import { projectCreationTitle, readCreateRequest, readWorkspaceRequest, workspaceCreationTitle } from './workflow-forms.mjs';
import { planWorkspaceMembers } from './workspace-creation-plan.mjs';
import { ensureFramework, withFramework, workspaceFiles, workspaceLock } from './workspace-layout.mjs';
import { replaceWorkspaceFile } from './workspace-migration.mjs';
import { rustAgentInstructions } from './rust-project-agents.mjs';
import { agentRulesReceipt, agentRulesReceiptName, agentsPath, planWorkspaceAgentRules, workspaceEditRecords } from './workspace-agent-rules.mjs';
import { frameworkDirectory, inspectFramework, requireFrameworkPaths } from './workspace-framework.mjs';
import { cargoManifest, liftProjectWorkspace, validateWorkspaceCargo, workspaceCargoTemplate } from './workspace-cargo.mjs';
import { prepareLogoSelection } from '../.agents/skills/bifang-ui-identity/scripts/icons.mjs';

async function installNewWorkspace(root, values, manifest, { populate, plan, catalog, rustInstructions } = {}) {
  assertWindowsCanReplaceDirectory(root);
  const stage = fs.mkdtempSync(path.join(path.dirname(root), '.bifang-workspace-'));
  try {
    const stagedRoot = path.join(stage, 'workspace');
    fs.mkdirSync(stagedRoot);
    fs.mkdirSync(path.join(stagedRoot, frameworkDirectory));
    fs.writeFileSync(path.join(stagedRoot, cargoManifest), workspaceCargoTemplate(), { flag: 'wx' });
    const members = populate ? await populate(stagedRoot) : [];
    writeTree(stagedRoot, workspaceFiles(withFramework({ ...manifest, projects: members }), rustInstructions));
    validateWorkspaceCargo(stagedRoot);
    if (plan) await initializeGitWorkspace(plan, stagedRoot);
    else await initializeGitWorkspaceFromCatalog(catalog, stagedRoot);
    creationRoot(values.root, { expected: root });
    assertOutsideProject(root);
    emptyTarget(root);
    const existing = fs.lstatSync(root, { throwIfNoEntry: false });
    const mode = existing?.mode & 0o777;
    if (existing && process.platform !== 'win32') fs.chmodSync(stagedRoot, mode);
    // Remove only an empty directory, even if a file arrived after emptyTarget checked it.
    if (existing) fs.rmdirSync(root);
    try {
      fs.renameSync(stagedRoot, root);
    } catch (error) {
      if (existing && !fs.lstatSync(root, { throwIfNoEntry: false })) {
        fs.mkdirSync(root);
        if (process.platform !== 'win32') fs.chmodSync(root, mode);
      }
      throw error;
    }
    return members;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

export async function createWorkspace({ values, harnessRoot, catalog }) {
  const root = creationRoot(values.root);
  assertOutsideProject(root);
  assertDownstreamLocation(root, catalog ?? { packs: [] }, harnessRoot);
  emptyTarget(root);
  const names = readWorkspaceRequest(values.request, path.basename(root));
  const manifest = workspaceBlueprint(names);
  const result = { title: workspaceCreationTitle, root, ...names, projects: [], manifest: workspaceManifest,
    repository: manifest.repository, framework: frameworkDirectory, scripts: ['projects', 'dev', 'debug', 'test'] };
  if (!values.apply) return { status: 'preview', ...result };
  await installNewWorkspace(root, values, manifest, { catalog });
  return { status: 'created', ...result };
}

function workspaceBlueprint(names, backend) {
  return { schemaVersion: 1, ...names, repository: 'monorepo', ...(backend ? { backend } : {}), projects: [] };
}

function mergeWorkspacePlatforms(adapterPlatforms, members) {
  if (adapterPlatforms === undefined) throw new Error('需要 adapterPlatforms 为各成员选择目标平台');
  const packs = members.map(member => member.adapter.pack);
  assertFields(adapterPlatforms, packs, 'adapterPlatforms');
  const all = packs.flatMap(pack => {
    const platforms = adapterPlatforms[pack];
    if (!Object.hasOwn(adapterPlatforms, pack) || !Array.isArray(platforms) || !platforms.length) {
      throw new Error('adapterPlatforms.' + pack + ' 需要为成员选择至少一个平台');
    }
    return platforms;
  });
  return [...new Set(all)];
}

async function prepareWorkspaceMembers(input, workspace, command) {
  const { catalog, chosen, values, catalogFor = () => catalog } = input;
  if (!values.request) throw new Error('需要 --request <已确认的项目 JSON>');
  const raw = readJson(values.request);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('需要项目 JSON 对象');
  if (Object.hasOwn(raw, 'targetPlatforms')) throw new Error('Workspace 成员请用 adapterPlatforms 填写各端平台，无需 targetPlatforms');
  const { adapterPlatforms, ...model } = raw;
  const plan = planWorkspaceMembers(catalog, chosen);
  model.targetPlatforms = mergeWorkspacePlatforms(adapterPlatforms, plan.members);
  const { identity, logoCandidates, logoMaster } = readCreateRequest(values.request, plan, true, model);
  const logo = prepareLogoSelection(values.request, logoCandidates, logoMaster);
  const existingBackend = command === 'add' ? await inspectWorkspaceBackend(workspace, catalogFor) : null;
  const batchServerMember = plan.members.find(member => isBackendAdapter(member.adapter));
  const batchServer = batchServerMember?.adapter;
  const hasServer = Boolean(batchServer || existingBackend?.hasServer);
  const resolvedBackend = resolveBatchBackendOptions({
    members: plan.members,
    adapterOptions: model.adapterOptions,
    serviceUrls: model.serviceUrls,
    existingBackend,
    batchServer,
    serverMemberId: batchServerMember ? identity.projectId + '_' + batchServerMember.suffix : undefined,
  });
  const resolvedOptions = resolvedBackend.adapterOptions;
  const platformsFor = adapter => adapterPlatforms[adapter.pack];
  const backendClients = workspaceBackendClients(plan.members.map(member => member.adapter),
    adapter => resolvedOptions[adapter.pack], hasServer)
    .map(adapter => ({ id: adapter.id, targetPlatforms: platformsFor(adapter) }));
  const layerCache = layerSourceCache();
  const entries = await Promise.all(plan.members.map(async ({ adapter, selected, steps, suffix }) => {
    const projectId = identity.projectId + '_' + suffix;
    if (projectId.length > 48) throw new Error(suffix + ' 成员的 ID 超过 48 字符，请缩短项目 ID：' + identity.projectId);
    const option = resolvedOptions[adapter.pack];
    const scoped = { ...model, projectId, targetPlatforms: platformsFor(adapter),
      adapterOptions: option ? { [adapter.pack]: option } : {} };
    delete scoped.serviceUrls;
    if (!steps.some(step => step.id === 'ui.brand-support')) delete scoped.brandSupportRoot;
    const layout = { projectId: adapter.memberProjectId ? projectId : identity.projectId, hasServer,
      backendAdapterId: resolvedBackend.backendAdapterId, backendClients, logo, layerCache,
      command: command + ' --workspace-members',
      flatAdapter: adapter.workspaceLayout === 'flat' ? adapter.id : undefined };
    const prepared = await prepareProject({ ...input, chosen: selected }, workspace, scoped, layout);
    return { prepared, layout };
  }));
  return { entries, names: { name: identity.nameZh, nameEn: identity.nameEn }, backend: resolvedBackend.backend };
}

function workspaceCreationSummary(workspace, entries, backend) {
  return { title: projectCreationTitle, workspace, root: workspace, framework: frameworkDirectory,
    ...(backend ? { backend } : {}),
    projects: entries.map(({ prepared }) => ({ ...prepared.preview, purpose: prepared.purpose })) };
}

function workspaceRustInstructions(entries) {
  return entries.map(({ prepared }) => rustAgentInstructions(prepared.bundle)).find(Boolean);
}

function rustMemberPlan(entries) {
  return entries.find(({ prepared }) => prepared.plan.steps.some(step => step.id === 'rust.core'))?.prepared.plan;
}

export async function createWorkspaceProjects(input) {
  const { values, catalog, harnessRoot } = input;
  const root = creationRoot(values.root);
  assertOutsideProject(root);
  assertDownstreamLocation(root, catalog, harnessRoot);
  emptyTarget(root);
  const { entries, names, backend } = await prepareWorkspaceMembers(input, root, 'create');
  const result = { ...names, ...workspaceCreationSummary(root, entries, backend) };
  if (!values.apply) return { status: 'preview', ...result };
  const projects = await installNewWorkspace(root, values, workspaceBlueprint(names, backend), {
    plan: rustMemberPlan(entries) ?? entries[0].prepared.plan,
    rustInstructions: workspaceRustInstructions(entries),
    populate: async stagedRoot => {
      const staged = await scaffoldMembers(entries, stagedRoot, harnessRoot, true);
      return staged.map(({ member }) => member);
    },
  });
  return { status: 'created', ...result, projects };
}

function vacant(target, manifest, id) {
  if (id === frameworkDirectory || (manifest.repository === 'monorepo' && id === 'docs') ||
      manifest.projects.some(project => project.id === id ||
      project.directory.toLowerCase() === id.toLowerCase()) || fs.lstatSync(target, { throwIfNoEntry: false })) {
    throw new Error('子项目 ID 或目录已存在：' + id);
  }
}

export async function addWorkspaceProject(input) {
  const { values, harnessRoot, catalog } = input;
  const workspace = creationRoot(values.root, { existing: true });
  assertDownstreamLocation(workspace, catalog, harnessRoot, { allowAncestor: true });
  const original = readWorkspace(workspace);
  const { entries, backend } = await prepareWorkspaceMembers(input, workspace, 'add');
  assertVacantEntries(entries, original.manifest);
  const result = workspaceCreationSummary(workspace, entries, backend);
  const { edits } = planWorkspaceAgentRules(workspace, { initial: workspaceFiles(original.manifest).get(agentsPath).bytes,
    memberFiles: [], moves: [], rustInstructions: workspaceRustInstructions(entries) });
  if (edits.length) result.workspaceFiles = workspaceEditRecords(edits);
  if (!values.apply) return { status: 'preview', ...result };
  const staged = await appendMembers(workspace, values, entries, harnessRoot, backend, edits);
  return { status: 'added', ...result, projects: staged.map(({ member }) => member) };
}

function assertVacantEntries(entries, manifest) {
  for (const { prepared } of entries) vacant(prepared.root, manifest, prepared.identity.projectId);
}

function installStagedDirectory(source, target, installed) {
  if (fs.lstatSync(target, { throwIfNoEntry: false })) throw new Error('目标目录已存在：' + target);
  const entry = fs.lstatSync(source);
  fs.renameSync(source, target);
  installed.push({ source, target, entry });
}

function frameworkEntries(stage) {
  const directory = path.join(stage, frameworkDirectory);
  return fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() ? fs.readdirSync(directory) : [];
}

/** Monorepo 成员的独立 Cargo 工作区并入暂存根 Cargo.toml，成员只保留 `.workspace = true` 引用。 */
function liftMemberCargo(stage, directory, before) {
  const file = path.join(stage, cargoManifest);
  const frameworkCrates = frameworkEntries(stage).filter(name => !before.has(name) &&
    fs.lstatSync(path.join(stage, frameworkDirectory, name, cargoManifest), { throwIfNoEntry: false })?.isFile())
    .map(name => frameworkDirectory + '/' + name);
  const text = liftProjectWorkspace({ root: stage, directory, rootText: fs.readFileSync(file, 'utf8'), frameworkCrates });
  if (text !== null) fs.writeFileSync(file, text);
}

async function scaffoldMembers(entries, stage, harnessRoot, monorepo) {
  const staged = [];
  for (const { prepared, layout } of entries) {
    const source = path.join(stage, prepared.identity.projectId);
    if (path.basename(prepared.root) !== prepared.identity.projectId) throw new Error('成员目录应与项目 ID 一致：' + prepared.root);
    const before = new Set(frameworkEntries(stage));
    const record = await scaffoldProject(prepared, source, harnessRoot, stage, layout);
    if (monorepo && fs.lstatSync(path.join(source, '.git'), { throwIfNoEntry: false })) {
      throw new Error('适配器不应在 Monorepo 成员内建立 Git 仓库：' + prepared.identity.projectId);
    }
    if (monorepo) liftMemberCargo(stage, prepared.identity.projectId, before);
    const member = describeWorkspaceProject(source, record);
    for (const entry of member.development) {
      if (!fs.lstatSync(ordinaryPath(source, entry.cwd), { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error(member.id + ' 的开发目录缺失：' + entry.cwd);
      }
    }
    staged.push({ source, target: prepared.root, member, record });
  }
  return staged;
}

async function appendMembers(workspace, values, entries, harnessRoot, backend, agentEdits) {
  const directory = ordinaryPath(workspace, '.harness');
  const lock = ordinaryPath(workspace, workspaceLock);
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Workspace 有另一次添加正在进行');
    throw error;
  }
  try {
    const current = readWorkspace(workspace);
    assertVacantEntries(entries, current.manifest);
    const monorepo = current.manifest.repository === 'monorepo';
    const stage = fs.mkdtempSync(path.join(directory, '.bifang-project-'));
    let preserveStage = false;
    const rootCargo = ordinaryPath(workspace, cargoManifest);
    const cargoBefore = fs.lstatSync(rootCargo, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(rootCargo) : null;
    try {
      ensureFramework(stage);
      if (monorepo) fs.writeFileSync(path.join(stage, cargoManifest), cargoBefore ?? workspaceCargoTemplate(), { flag: 'wx' });
      const staged = await scaffoldMembers(entries, stage, harnessRoot, monorepo);
      const rulesReceipt = monorepo && agentRulesReceipt(agentEdits);
      if (rulesReceipt) {
        const owner = entries.findIndex(({ prepared }) => rustAgentInstructions(prepared.bundle));
        fs.writeFileSync(projectStatePath(staged[Math.max(owner, 0)].source, agentRulesReceiptName), jsonBytes(rulesReceipt), { flag: 'wx' });
      }
      const next = withFramework({ ...current.manifest, ...(backend ? { backend } : {}),
        projects: [...current.manifest.projects, ...staged.map(({ member }) => member)] });
      const stagedManifest = path.join(stage, workspaceManifest);
      fs.writeFileSync(stagedManifest, jsonBytes(next));
      creationRoot(values.root, { existing: true, expected: workspace });
      assertVacantEntries(entries, current.manifest);
      const frameworkCreated = ensureFramework(workspace);
      const installed = [];
      const workspaceUndo = [];
      try {
        for (const name of fs.readdirSync(path.join(stage, frameworkDirectory))) {
          const relative = frameworkDirectory + '/' + name;
          const target = ordinaryPath(workspace, relative);
          const source = ordinaryPath(stage, relative);
          installStagedDirectory(source, target, installed);
        }
        const stagedCargo = path.join(stage, cargoManifest);
        if (monorepo && !fs.readFileSync(stagedCargo).equals(cargoBefore ?? Buffer.from(workspaceCargoTemplate()))) {
          const now = fs.lstatSync(rootCargo, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(rootCargo) : null;
          if ((now === null) !== (cargoBefore === null) || (now && !now.equals(cargoBefore))) {
            throw new Error('Workspace 根 Cargo.toml 已改变，请重新核对');
          }
          fs.copyFileSync(stagedCargo, rootCargo);
          installed.push({ cargo: true });
        }
        for (const { source, target } of staged) {
          installStagedDirectory(source, target, installed);
          requireFrameworkPaths(inspectFramework(target, workspace));
        }
        if (installed.some(item => item.cargo)) validateWorkspaceCargo(workspace);
        if (!fs.readFileSync(current.file).equals(current.bytes)) throw new Error('Workspace 清单已改变，请重新核对');
        for (const [index, edit] of agentEdits.entries()) {
          replaceWorkspaceFile(stage, 'next-workspace-agents-' + index, edit, workspaceUndo);
        }
        const rust = monorepo && rustMemberPlan(entries);
        if (rust) await installRustCommitCheck(workspace, rust);
        fs.renameSync(stagedManifest, current.file);
      } catch (error) {
        // A published directory may have received user edits while its name was visible.
        preserveStage = installed.some(item => !item.cargo);
        try {
          for (const undo of workspaceUndo.reverse()) undo();
          for (const { source, target, entry, cargo } of installed.reverse()) {
            if (cargo) {
              if (cargoBefore) fs.writeFileSync(rootCargo, cargoBefore);
              else fs.rmSync(rootCargo, { force: true });
              continue;
            }
            const current = fs.lstatSync(target, { throwIfNoEntry: false });
            if (current?.dev !== entry.dev || current.ino !== entry.ino) {
              throw new Error('回退前目标目录已改变：' + target);
            }
            fs.renameSync(target, source);
          }
          if (frameworkCreated) fs.rmdirSync(path.join(workspace, frameworkDirectory));
        } catch (rollback) {
          preserveStage = true;
          throw new AggregateError([error, rollback], '子项目或 framework 未能完整回退：' + stage);
        }
        if (preserveStage) throw new Error(error.message + '。回退目录保留于：' + stage, { cause: error });
        throw error;
      }
      return staged;
    } finally {
      if (!preserveStage) fs.rmSync(stage, { recursive: true, force: true });
    }
  } finally {
    fs.rmdirSync(lock);
  }
}
