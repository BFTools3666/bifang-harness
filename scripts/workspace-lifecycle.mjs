import fs from 'node:fs';
import path from 'node:path';
import { assertFields, readJson } from './catalog.mjs';
import { initializeGitWorkspace, initializeGitWorkspaceFromCatalog } from './git-capability.mjs';
import { jsonBytes, ordinaryPath, writeTree } from './lifecycle-io.mjs';
import { assertDownstreamLocation, emptyTarget, prepareProject, scaffoldProject } from './project-lifecycle.mjs';
import { acceptsWorkspaceGo } from './shared-creation-fields.mjs';
import { inspectWorkspaceBackend, resolveBatchBackendOptions } from './workspace-backend.mjs';
import { assertOutsideProject, creationRoot } from './project-creation-location.mjs';
import { describeWorkspaceProject } from './workspace-project.mjs';
import { readWorkspace, workspaceManifest } from './workspace-runner.mjs';
import { projectCreationTitle, readCreateRequest, readWorkspaceRequest, workspaceCreationTitle } from './workflow-forms.mjs';
import { planWorkspaceMembers } from './workspace-creation-plan.mjs';
import { ensureFramework, withFramework, workspaceFiles, workspaceLock } from './workspace-layout.mjs';
import { frameworkDirectory, inspectFramework, requireFrameworkPaths } from './workspace-framework.mjs';
import { prepareLogoSelection } from '../.agents/skills/bifang-ui-identity/scripts/icons.mjs';

async function installNewWorkspace(root, values, manifest, { populate, plan, catalog } = {}) {
  const stage = fs.mkdtempSync(path.join(path.dirname(root), '.bifang-workspace-'));
  try {
    const stagedRoot = path.join(stage, 'workspace');
    fs.mkdirSync(stagedRoot);
    fs.mkdirSync(path.join(stagedRoot, frameworkDirectory));
    const members = populate ? await populate(stagedRoot) : [];
    writeTree(stagedRoot, workspaceFiles(withFramework({ ...manifest, projects: members })));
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

function mergeWorkspacePlatforms(adapterPlatforms, targetPlatforms, members) {
  if (adapterPlatforms === undefined) return targetPlatforms;
  const packs = members.map(member => member.adapter.pack);
  assertFields(adapterPlatforms, packs, 'adapterPlatforms');
  const all = packs.flatMap(pack => {
    const platforms = adapterPlatforms[pack];
    if (!Object.hasOwn(adapterPlatforms, pack) || !Array.isArray(platforms) || !platforms.length) {
      throw new Error('adapterPlatforms.' + pack + ' 需要为成员选择至少一个平台');
    }
    return platforms;
  });
  const merged = [...new Set(all)];
  if (targetPlatforms !== undefined && (!Array.isArray(targetPlatforms) || targetPlatforms.length !== merged.length ||
      new Set(targetPlatforms).size !== merged.length || merged.some(platform => !targetPlatforms.includes(platform)))) {
    throw new Error('targetPlatforms 与 adapterPlatforms 的平台汇总不一致');
  }
  return merged;
}

async function prepareWorkspaceMembers(input, workspace, command) {
  const { catalog, chosen, values } = input;
  if (!values.request) throw new Error('需要 --request <已确认的项目 JSON>');
  const raw = readJson(values.request);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('需要项目 JSON 对象');
  const { adapterPlatforms, ...model } = raw;
  const plan = planWorkspaceMembers(catalog, chosen);
  model.targetPlatforms = mergeWorkspacePlatforms(adapterPlatforms, model.targetPlatforms, plan.members);
  const { identity, platformScopes, logoCandidates, logoMaster } = readCreateRequest(values.request, plan, true, model);
  const logo = prepareLogoSelection(values.request, logoCandidates, logoMaster);
  const existingBackend = command === 'add' ? inspectWorkspaceBackend(workspace) : null;
  const batchServerMember = plan.members.find(member =>
    member.adapter.workspaceRole === 'backend' || member.adapter.id === 'go-server.adapter');
  const batchServer = batchServerMember?.adapter;
  const existingServer = !batchServer && existingBackend?.hasServer ? catalog.capabilities.get('go-server.adapter') : undefined;
  const server = batchServer ?? existingServer;
  const resolvedBackend = resolveBatchBackendOptions({
    members: plan.members,
    adapterOptions: model.adapterOptions,
    serviceUrls: model.serviceUrls,
    existingBackend,
    batchServer,
    serverMemberId: batchServerMember ? identity.projectId + '_' + batchServerMember.suffix : undefined,
  });
  const resolvedOptions = resolvedBackend.adapterOptions;
  const platformsFor = adapter => adapterPlatforms?.[adapter.pack] ?? platformScopes.get(adapter.pack) ?? identity.targetPlatforms;
  const backendClients = plan.members.map(member => member.adapter)
    .filter(adapter => {
      if (!acceptsWorkspaceGo(adapter)) return false;
      const mode = resolvedOptions[adapter.pack]?.serverMode;
      return mode === 'create' || (mode === undefined && Boolean(server) &&
        Boolean(adapter.creationForm?.sharedFields?.backend?.preferWorkspaceGo));
    })
    .map(adapter => ({ id: adapter.id, targetPlatforms: platformsFor(adapter) }));
  const entries = await Promise.all(plan.members.map(async ({ adapter, selected, steps, suffix }) => {
    const projectId = identity.projectId + '_' + suffix;
    if (projectId.length > 48) throw new Error(suffix + ' 成员的 ID 超过 48 字符，请缩短项目 ID：' + identity.projectId);
    const option = resolvedOptions[adapter.pack];
    if (option?.serverMode === 'create' && !server && acceptsWorkspaceGo(adapter)) {
      throw new Error(adapter.id + ' 选用同次创建 Go 服务时需要同时选择 go-server.adapter');
    }
    const scoped = { ...model, projectId, frameworks: [adapter.id],
      targetPlatforms: platformsFor(adapter),
      adapterOptions: option ? { [adapter.pack]: option } : {} };
    delete scoped.framework;
    delete scoped.serviceUrls;
    if (!steps.some(step => step.id === 'ui.brand-support')) delete scoped.brandSupportRoot;
    const isFlat = adapter.workspaceLayout === 'flat' ||
      (adapter.workspaceLayout === undefined && ['server', 'web', 'extension'].includes(suffix));
    const layout = { projectId: suffix === 'tauri' ? projectId : identity.projectId, server, backendClients, logo,
      command: command + ' --workspace-members',
      flatAdapter: isFlat ? adapter.id : undefined };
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
    plan: entries[0].prepared.plan,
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
  if (values['workspace-members']) {
    const { entries, backend } = await prepareWorkspaceMembers(input, workspace, 'add');
    assertVacantEntries(entries, original.manifest);
    const result = workspaceCreationSummary(workspace, entries, backend);
    if (!values.apply) return { status: 'preview', ...result };
    const staged = await appendMembers(workspace, values, entries, harnessRoot, backend);
    return { status: 'added', ...result, projects: staged.map(({ member }) => member) };
  }
  const prepared = await prepareProject(input, workspace);
  const { root, identity: { projectId }, purpose } = prepared;
  vacant(root, original.manifest, projectId);
  const preview = { workspace, ...prepared.preview, purpose, framework: frameworkDirectory };
  if (!values.apply) return { status: 'preview', ...preview };

  const [{ member, record }] = await appendMembers(workspace, values, [{ prepared }], harnessRoot);
  return { status: 'added', title: preview.title, workspace, root, member, ...record };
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

async function scaffoldMembers(entries, stage, harnessRoot, monorepo) {
  const staged = [];
  for (const { prepared, layout } of entries) {
    const source = path.join(stage, prepared.identity.projectId);
    const record = await scaffoldProject(prepared, source, harnessRoot, stage, layout);
    if (monorepo && fs.lstatSync(path.join(source, '.git'), { throwIfNoEntry: false })) {
      throw new Error('适配器不应在 Monorepo 成员内建立 Git 仓库：' + prepared.identity.projectId);
    }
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

async function appendMembers(workspace, values, entries, harnessRoot, backend) {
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
    const stage = fs.mkdtempSync(path.join(directory, '.bifang-project-'));
    let preserveStage = false;
    try {
      ensureFramework(stage);
      const staged = await scaffoldMembers(entries, stage, harnessRoot, current.manifest.repository === 'monorepo');
      const next = withFramework({ ...current.manifest, ...(backend ? { backend } : {}),
        projects: [...current.manifest.projects, ...staged.map(({ member }) => member)] });
      const stagedManifest = path.join(stage, workspaceManifest);
      fs.writeFileSync(stagedManifest, jsonBytes(next));
      creationRoot(values.root, { existing: true, expected: workspace });
      assertVacantEntries(entries, current.manifest);
      const frameworkCreated = ensureFramework(workspace);
      const installed = [];
      try {
        for (const name of fs.readdirSync(path.join(stage, frameworkDirectory))) {
          const relative = frameworkDirectory + '/' + name;
          const target = ordinaryPath(workspace, relative);
          const source = ordinaryPath(stage, relative);
          installStagedDirectory(source, target, installed);
        }
        for (const { source, target } of staged) {
          installStagedDirectory(source, target, installed);
          requireFrameworkPaths(inspectFramework(target, workspace));
        }
        if (!fs.readFileSync(current.file).equals(current.bytes)) throw new Error('Workspace 清单已改变，请重新核对');
        fs.renameSync(stagedManifest, current.file);
      } catch (error) {
        // A published directory may have received user edits while its name was visible.
        preserveStage = installed.length > 0;
        try {
          for (const { source, target, entry } of installed.reverse()) {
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
