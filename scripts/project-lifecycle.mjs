import fs from 'node:fs';
import path from 'node:path';
import { assertIds, readJson } from './catalog.mjs';
import { planSelection } from './selection.mjs';
import { buildLayer, checkInstalledSkills, diffFiles, installLayer, layerPath, readLayer } from './managed-layer.mjs';
import { digest, hook, jsonBytes, ordinaryPath, projectRoot, relativeInside, writeTree } from './lifecycle-io.mjs';
import { scaffoldIcon } from '../.agents/skills/bifang-ui-identity/scripts/icons.mjs';
import { readCreateRequest } from './workflow-forms.mjs';
import { testProjectUnits } from './project-gates.mjs';
import { defaultStageConfiguration, stageConfigPath } from './stage-runner.mjs';

const creationPath = '.harness/creation.json';

function projectEntries(plan, operation) {
  const entries = plan.steps.filter(step => step.projectEntry);
  if (!entries.length) throw new Error('请选择一个有项目接线入口的适配器');
  for (const entry of entries) {
    if (!entry.hooks[operation]) throw new Error(entry.id + ' 尚无自动 ' + operation + ' 入口');
  }
  return entries;
}

export async function checkProject(root, plan) {
  const reports = [];
  for (const step of projectEntries(plan, 'check')) {
    reports.push({ capability: step.id, ...(await (await hook(step, 'check'))({ root, plan })) });
  }
  return reports;
}

// Generated projects can call managed scripts directly from their package.json.
function checkManagedProjectScripts(root, reports) {
  const manifests = new Set(['package.json']);
  for (const { member } of reports) {
    if (typeof member === 'string' && member) manifests.add(path.join(member, 'package.json'));
  }
  const managed = path.join(root, layerPath);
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
      const file = ordinaryPath(root, path.relative(root, entry));
      if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
        throw new Error(relative + ' 的 ' + name + ' 指向缺失的受管脚本：' + path.relative(root, file));
      }
      verified.push({ manifest: relative, script: name, entry: path.relative(root, file) });
    }
  }
  return verified;
}

async function verifyInstallation(root, layer, plan, roles) {
  const skills = checkInstalledSkills(root, layer, plan, roles);
  const adapters = await checkProject(root, plan);
  const managedScripts = checkManagedProjectScripts(root, adapters);
  return { inventorySha256: layer.sha256, skills, adapters, managedScripts };
}

function scaffoldFiles(identity, record, root) {
  const files = new Map();
  const put = (file, content) => files.set(file, { bytes: Buffer.from(content) });
  put('README.md', '# ' + identity.nameZh + '\n\n' + identity.nameEn + '\n\n' +
    (record.purpose ? record.purpose + '\n\n' : '') +
    '项目负责人 ' + identity.owner + '\n\n开发入口见 [AGENTS.md](AGENTS.md)。\n');
  put('AGENTS.md', '# 项目入口\n\n先读项目事实和 [角色与工作流程](.harness/bifang/WORKFLOWS.md)，从当前阶段继续。\n' +
    '按 [能力地图](.harness/bifang/SKILLS.md) 读取角色和适用能力的 Skill。' +
    '项目的四阶段入口见 [阶段配置](.harness/stages.json)，流程见 [阶段 Skill](.harness/bifang/skills/bifang-workflow-stages/SKILL.md)。\n');
  put('docs/AGENT_POLICY.md', '---\nschema_version: 5\ndecision_mode: reuse_then_infer_then_ask\n' +
    'confirmed_by: "bifang-harness ' + (record.purpose ? 'add' : 'create') + ' --apply"\nconfirmed_at: ' + record.createdAt + '\n' +
    'superpowers: disabled\nuser_owned_tasks: disabled\ntask_worktrees: disabled\n' +
    'parallel_worktree_subagents: disabled\nstage_config: .harness/stages.json\n---\n\n' +
    '# Agent 运行策略\n\n项目能力来自已确认的选择。每次 beta 或 release 确认门禁与交付动作。\n');
  for (const [file, matcher, name] of [
    ['LICENSE.zh-CN.md', /(\*\*适用项目名称：)[^。]+/u, identity.nameZh],
    ['LICENSE.en.md', /(\*\*Applicable Project Name:\s*)[^.]+/u, identity.nameEn],
  ]) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    if (!matcher.test(source)) throw new Error('未找到许可证项目名称词元：' + file);
    put(file, source.replace(matcher, (_, prefix) => prefix + name));
  }
  put(creationPath, jsonBytes(record));
  put(stageConfigPath, jsonBytes(defaultStageConfiguration(record.verified)));
  return files;
}

export function emptyTarget(root) {
  const entry = fs.lstatSync(root, { throwIfNoEntry: false });
  if (entry && (!entry.isDirectory() || fs.readdirSync(root).length)) throw new Error('创建目标必须为空：' + root);
}

export function assertCreationLocation(root, catalog, harnessRoot) {
  if ([harnessRoot, ...catalog.packs.map(pack => pack.root)].some(directory => relativeInside(directory, root) || relativeInside(root, directory))) {
    throw new Error('下游根须位于 Harness 与能力包目录之外');
  }
}

export function prepareProject({ catalog, chosen, values, harnessRoot }, workspaceRoot) {
  let root = workspaceRoot === undefined ? projectRoot(values.root, true) : undefined;
  if (root) {
    assertCreationLocation(root, catalog, harnessRoot);
    emptyTarget(root);
  }
  const plan = planSelection(catalog, chosen);
  projectEntries(plan, 'initialize');
  projectEntries(plan, 'check');
  const { identity, purpose } = readCreateRequest(values.request, plan, workspaceRoot !== undefined);
  if (workspaceRoot !== undefined) {
    root = path.join(workspaceRoot, identity.projectId);
    assertCreationLocation(root, catalog, harnessRoot);
  }
  if (path.basename(root) !== identity.projectId) throw new Error('--root 的末段应与项目 ID 一致：' + identity.projectId);
  const initializers = plan.steps.filter(step => step.hooks.initialize);
  const bundle = buildLayer(plan, catalog, harnessRoot);
  const preview = { root, identity, selection: plan.selected, initializers: initializers.map(step => step.id),
    retainedRoles: [...catalog.roles.keys()], retainedSkills: bundle.lock.active, inventorySha256: bundle.lock.sha256,
    ...(bundle.lock.packSources ? { packSources: bundle.lock.packSources } : {}) };
  return { root, plan, identity, purpose, initializers, bundle, roles: catalog.roles, preview };
}

export async function scaffoldProject(prepared, directory, harnessRoot) {
  const { identity, purpose, plan, initializers, bundle, roles } = prepared;
  fs.mkdirSync(directory);
  const initialized = [];
  for (const step of initializers) {
    initialized.push({ capability: step.id,
      ...(await (await hook(step, 'initialize'))({ root: directory, identity, plan,
        options: identity.adapterOptions[step.pack] ?? {}, scaffoldIcon })) });
  }
  const { adapters: verified } = await installLayer(directory, bundle, null,
    layer => verifyInstallation(directory, layer, plan, roles));
  const { adapterOptions, ...project } = identity;
  const record = { schemaVersion: 1, createdAt: new Date().toISOString(), project, inventorySha256: bundle.lock.sha256,
    ...(purpose ? { purpose } : {}), initialized, verified, stage: 'dev', nativeVerification: 'pending' };
  writeTree(directory, scaffoldFiles(identity, record, harnessRoot));
  return record;
}

export async function createProject(input) {
  const { values, harnessRoot } = input;
  const prepared = prepareProject(input);
  const { root, identity, preview } = prepared;
  if (!values.apply) return { status: 'preview', ...preview };

  const stage = fs.mkdtempSync(path.join(path.dirname(root), '.bifang-create-'));
  try {
    const workspace = path.join(stage, identity.projectId);
    const record = await scaffoldProject(prepared, workspace, harnessRoot);
    emptyTarget(root);
    fs.renameSync(workspace, root);
    return { status: 'created', root, ...record };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

export async function upgradeProject({ catalog, chosen, values, harnessRoot }) {
  const root = projectRoot(values.root);
  const current = readLayer(root);
  if (!current && (!values.adopt || !chosen?.length)) {
    throw new Error('目标缺少受管清单。已有项目接入使用 upgrade --adopt 并明确选择能力');
  }
  if (current && values.adopt) throw new Error('该项目已有受管层');
  if (chosen) assertIds(chosen, '新增能力选择');
  const before = current ? planSelection(catalog, current.selection.selected) : null;
  const selected = new Set(before?.selected);
  const plan = planSelection(catalog, [...new Set([...selected, ...(chosen ?? [])])]);
  if (before) {
    const existing = new Set(projectEntries(before, 'check').map(step => step.id));
    if (projectEntries(plan, 'check').some(step => !existing.has(step.id))) {
      throw new Error('新增适配器需要对应的项目接线，请通过 Workspace 添加子项目');
    }
  }
  const verified = await checkProject(root, plan);
  const bundle = buildLayer(plan, catalog, harnessRoot);
  const operations = diffFiles(current?.files ?? [], bundle.lock.files);
  const previous = new Map(current?.packSources?.map(source => [source.id, source.commit]));
  const packUpdates = bundle.lock.packSources?.filter(source => previous.get(source.id) !== source.commit)
    .map(({ id, commit, url, branch }) => ({ id, url, branch, before: previous.get(id) ?? null, after: commit }));
  const preview = { workflow: 'upgrade', root, before: current?.sha256 ?? null, after: bundle.lock.sha256,
    selection: plan.selected, addedCapabilities: plan.selected.filter(id => !selected.has(id)), operations, verified,
    ...(packUpdates ? { packUpdates } : {}) };
  const expected = digest(preview);
  if (values.apply === undefined) return { status: 'preview', sha256: expected, ...preview };
  if (values.apply !== expected) throw new Error('预览摘要不匹配，请重新预览');
  const verification = await installLayer(root, bundle, preview.before,
    layer => verifyInstallation(root, layer, plan, catalog.roles));
  return { status: 'applied', sha256: expected, ...preview, verification };
}

export async function verifyProject({ catalog, values }) {
  const root = projectRoot(values.root);
  const layer = readLayer(root);
  if (!layer) throw new Error('项目尚无受管清单');
  const plan = planSelection(catalog, layer.selection.selected);
  const report = await checkProject(root, plan);
  const managedScripts = checkManagedProjectScripts(root, report);
  return { root, stage: 'dev', inventorySha256: layer.sha256, evidence: report, managedScripts };
}

export async function testProject({ catalog, values }) {
  const { root, evidence } = await verifyProject({ catalog, values });
  return { root, ...testProjectUnits(root, evidence) };
}

export function readCreation(root) {
  return readJson(ordinaryPath(root, creationPath));
}
