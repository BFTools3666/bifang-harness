import fs from 'node:fs';
import path from 'node:path';
import { assertFields, readJson } from './catalog.mjs';
import { planSelection } from './selection.mjs';
import { buildLayer, diffFiles, installLayer, readLayer } from './managed-layer.mjs';
import { digest, hook, jsonBytes, ordinaryPath, projectRoot, relativeInside, writeTree } from './lifecycle-io.mjs';
import { scaffoldIcon } from '../.agents/skills/bifang-ui-identity/scripts/icons.mjs';

const creationPath = '.harness/creation.json';

function textField(value, name) {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > 120 ||
      /[\u0000-\u001f\u007f]/u.test(value)) throw new Error('无效的 ' + name);
  return value;
}

function readRequest(file, plan) {
  if (!file) throw new Error('需要 --request <已确认的项目 JSON>');
  const model = readJson(file);
  assertFields(model, ['projectId', 'nameZh', 'nameEn', 'owner', 'targetPlatforms', 'adapterOptions'], file);
  const { projectId, nameZh, nameEn, owner, targetPlatforms, adapterOptions = {} } = model;
  if (typeof projectId !== 'string' || !/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u.test(projectId) || projectId.length > 48) {
    throw new Error('项目 ID 应为 ASCII snake_case，最多 48 字符');
  }
  if (!Array.isArray(targetPlatforms) || !targetPlatforms.length ||
      targetPlatforms.some(item => typeof item !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(item)) ||
      targetPlatforms.length !== new Set(targetPlatforms).size) throw new Error('请选择不重复的目标平台');
  assertFields(adapterOptions, [...new Set(plan.steps.filter(item => item.hooks.initialize).map(item => item.pack))], 'adapterOptions');
  for (const [name, input] of Object.entries(adapterOptions)) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error(name + ' 适配参数应为 JSON 对象');
  }
  return {
    projectId, nameZh: textField(nameZh, 'nameZh'), nameEn: textField(nameEn, 'nameEn'),
    owner: textField(owner, 'owner'), targetPlatforms, adapterOptions,
  };
}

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

function scaffoldFiles(identity, record, root) {
  const files = new Map();
  const put = (file, content) => files.set(file, { bytes: Buffer.from(content) });
  put('README.md', '# ' + identity.nameZh + '\n\n' + identity.nameEn + '\n\n' +
    '项目负责人 ' + identity.owner + '\n\n开发入口见 [AGENTS.md](AGENTS.md)。\n');
  put('AGENTS.md', '# 项目入口\n\n先读项目事实和 [角色与工作流程](.harness/bifang/WORKFLOWS.md)，从当前阶段继续。\n' +
    '按 [能力地图](.harness/bifang/SKILLS.md) 读取角色和适用能力的 Skill。产品配置、代码和本地证据由本项目负责。\n');
  put('docs/AGENT_POLICY.md', '---\nschema_version: 5\ndecision_mode: reuse_then_infer_then_ask\n' +
    'confirmed_by: "bifang-harness create --apply"\nconfirmed_at: ' + record.createdAt + '\n' +
    'superpowers: disabled\nuser_owned_tasks: disabled\ntask_worktrees: disabled\n' +
    'parallel_worktree_subagents: disabled\nacceptance_smoke: enabled\ne2e_hint: disabled\npost_release_action: pending\n---\n\n' +
    '# Agent 运行策略\n\n项目能力来自已确认的选择。发布后动作在首次实际发布前决定。\n');
  for (const [file, matcher, name] of [
    ['LICENSE.zh-CN.md', /(\*\*适用项目名称：)[^。]+/u, identity.nameZh],
    ['LICENSE.en.md', /(\*\*Applicable Project Name:\s*)[^.]+/u, identity.nameEn],
  ]) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    if (!matcher.test(source)) throw new Error('未找到许可证项目名称词元：' + file);
    put(file, source.replace(matcher, (_, prefix) => prefix + name));
  }
  put(creationPath, jsonBytes(record));
  return files;
}

function emptyTarget(root) {
  const entry = fs.lstatSync(root, { throwIfNoEntry: false });
  if (entry && (!entry.isDirectory() || fs.readdirSync(root).length)) throw new Error('创建目标必须为空：' + root);
}

export async function createProject({ catalog, chosen, values, harnessRoot }) {
  const root = projectRoot(values.root, true);
  if ([harnessRoot, ...catalog.packs.map(pack => pack.root)].some(directory => relativeInside(directory, root) || relativeInside(root, directory))) {
    throw new Error('下游根须位于 Harness 与能力包目录之外');
  }
  emptyTarget(root);
  const plan = planSelection(catalog, chosen);
  projectEntries(plan, 'initialize');
  projectEntries(plan, 'check');
  const identity = readRequest(values.request, plan);
  if (path.basename(root) !== identity.projectId) throw new Error('--root 的末段应与项目 ID 一致：' + identity.projectId);
  const initializers = plan.steps.filter(step => step.hooks.initialize);
  const bundle = buildLayer(plan, catalog.roles, harnessRoot);
  const preview = { root, identity, selection: plan.selected, initializers: initializers.map(step => step.id),
    retainedRoles: [...catalog.roles.keys()], retainedSkills: bundle.lock.active, inventorySha256: bundle.lock.sha256 };
  if (!values.apply) return { status: 'preview', ...preview };

  const stage = fs.mkdtempSync(path.join(path.dirname(root), '.bifang-create-'));
  try {
    const workspace = path.join(stage, identity.projectId);
    fs.mkdirSync(workspace);
    const initialized = [];
    for (const step of initializers) {
      initialized.push({ capability: step.id,
        ...(await (await hook(step, 'initialize'))({ root: workspace, identity, plan,
          options: identity.adapterOptions[step.pack] ?? {}, scaffoldIcon })) });
    }
    const verified = await checkProject(workspace, plan);
    installLayer(workspace, bundle, null);
    const { adapterOptions, ...project } = identity;
    const record = { schemaVersion: 1, createdAt: new Date().toISOString(), project, inventorySha256: bundle.lock.sha256,
      initialized, verified, nativeVerification: 'pending' };
    writeTree(workspace, scaffoldFiles(identity, record, harnessRoot));
    emptyTarget(root);
    fs.renameSync(workspace, root);
    return { status: 'created', root, ...record };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

export async function manageProject(command, { catalog, chosen, values, harnessRoot }) {
  const root = projectRoot(values.root);
  const current = readLayer(root);
  if (!current && (command !== 'upgrade' || !values.adopt || !chosen?.length)) {
    throw new Error('目标缺少受管清单。已有项目接入使用 upgrade --adopt 并明确选择能力');
  }
  if (current && values.adopt) throw new Error('该项目已有受管层');
  const plan = planSelection(catalog, chosen ?? current.selection.selected);
  const verified = await checkProject(root, plan);
  if (current) {
    const before = planSelection(catalog, current.selection.selected);
    const idList = projectEntries(before, 'check').map(step => step.id).sort();
    if (JSON.stringify(idList) !== JSON.stringify(projectEntries(plan, 'check').map(step => step.id).sort())) {
      throw new Error('工程层升级和裁剪须保留既有接线适配器');
    }
  }
  const bundle = buildLayer(plan, catalog.roles, harnessRoot);
  const operations = diffFiles(current?.files ?? [], bundle.lock.files);
  if (command === 'prune' && operations.some(item => item.action === 'add' ||
      (item.action === 'update' && !['SKILLS.md', 'capabilities.json'].includes(item.path)))) {
    throw new Error('裁剪只移除不再适用的受管文件，新增或更新请使用 upgrade');
  }
  const preview = { workflow: command, root, before: current?.sha256 ?? null, after: bundle.lock.sha256, operations, verified };
  const expected = digest(preview);
  if (values.apply !== undefined && values.apply !== expected) throw new Error('预览摘要不匹配，请重新预览');
  if (values.apply !== undefined && preview.before !== preview.after) installLayer(root, bundle, preview.before);
  return { status: values.apply === undefined ? 'preview' : 'applied', sha256: expected, ...preview };
}

export async function verifyProject({ catalog, values }) {
  const root = projectRoot(values.root);
  const layer = readLayer(root);
  if (!layer) throw new Error('项目尚无受管清单');
  const plan = planSelection(catalog, layer.selection.selected);
  const report = await checkProject(root, plan);
  return { root, inventorySha256: layer.sha256, evidence: report };
}

export function readCreation(root) {
  return readJson(ordinaryPath(root, creationPath));
}
