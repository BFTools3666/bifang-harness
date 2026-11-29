import { assertFields, readJson } from './catalog.mjs';
import { verifyReleaseVersion } from './project-version.mjs';
import { validateReleaseEntry } from './release-notes.mjs';
import { readReleaseGates } from './project-gates.mjs';
import { releaseStages } from './stage-runner.mjs';

const createFields = [
  { id: 'projectId', label: '项目 ID', type: 'string', required: true },
  { id: 'nameZh', label: '中文名称', type: 'string', required: true },
  { id: 'nameEn', label: '英文名称', type: 'string', required: true },
  { id: 'owner', label: '项目负责人', type: 'string', required: true },
  { id: 'targetPlatforms', label: '所选适配器的目标平台', type: 'list', required: true },
  { id: 'adapterOptions', label: '所选适配器的可选参数', type: 'object', required: false },
];
const workspaceFields = [{ id: 'name', label: 'Workspace 名称', type: 'string', required: false }];
const memberFields = [...createFields.slice(0, 4),
  { id: 'purpose', label: '子项目用途', type: 'string', required: true }, ...createFields.slice(4)];
const releaseActions = [
  { value: 'none', label: '仅完成本地源码发布', fields: [] },
  { value: 'package', label: '调用已登记的打包入口', fields: ['capability', 'target'] },
  { value: 'push', label: '推送到已配置且明确选择的远端', fields: ['remote'] },
];
const gateDecisionFields = [
  { id: 'enabled', type: 'boolean', required: true },
  { id: 'reason', type: 'string', required: false },
  { id: 'risk', type: 'string', required: false },
];
const releaseFields = [
  { id: 'branch', label: '源码发布分支', type: 'string', required: true },
  { id: 'channel', label: '发布阶段', type: 'choice', options: releaseStages, required: true },
  { id: 'version', label: '项目实际版本', type: 'string', required: true },
  { id: 'date', label: '发布日期', type: 'date', required: true },
  { id: 'notes', label: '双语更新日志', type: 'object', required: true },
  { id: 'gates', label: '本次发布门禁', type: 'object', required: true,
    choices: [
      { id: 'e2e', label: '端到端验收（E2E）', type: 'object', required: true, fields: gateDecisionFields },
      { id: 'semanticReview', label: '语义审查', type: 'object', required: true, fields: [...gateDecisionFields,
        { id: 'evidence', type: 'object', requiredWhen: { enabled: true }, fields: ['file', 'sha256', 'sourceHead', 'summary'] }] },
    ] },
  { id: 'after', label: '发布后动作', type: 'object', actions: releaseActions, required: true },
];

const fieldIds = fields => fields.map(field => field.id);
const adapterPacks = plan => [...new Set(plan.steps.filter(step => step.hooks.initialize).map(step => step.pack))];
const shipTargets = form => form.targets.filter(target => target.workflow === 'ship');

export const formStages = ['workspace', 'add', 'create', 'release', 'package'];

function enabledForm(form, plan) {
  const active = new Set(plan.steps.map(step => step.id));
  return { ...form, targets: form.targets.filter(target => (target.requires ?? []).every(id => active.has(id))) };
}

export function describeForm(stage, plan) {
  const header = { schemaVersion: 1, stage, selection: plan.selected };
  if (stage === 'workspace') return { ...header, fields: workspaceFields };
  if (stage === 'add' || stage === 'create') {
    return { ...header, fields: stage === 'add' ? memberFields : createFields, adapterPacks: adapterPacks(plan) };
  }
  const forms = plan.steps.filter(step => step.packageForm)
    .map(step => ({ capability: step.id, ...enabledForm(step.packageForm, plan) }))
    .filter(form => form.targets.length);
  if (stage === 'package') return { ...header, forms };
  const packageTargets = forms.map(form => ({ capability: form.capability, targets: shipTargets(form) }))
    .filter(form => form.targets.length);
  const fields = releaseFields.map(field => field.id === 'after' && !packageTargets.length
    ? { ...field, actions: releaseActions.filter(action => action.value !== 'package') } : field);
  return { ...header, fields, packageTargets };
}

function textField(value, name, limit = 120) {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > limit ||
      /[\u0000-\u001f\u007f]/u.test(value)) throw new Error('无效的 ' + name);
  return value;
}

export function readWorkspaceRequest(file, defaultName) {
  if (!file) return { name: textField(defaultName, 'name') };
  const model = readJson(file);
  assertFields(model, fieldIds(workspaceFields), file);
  return { name: textField(Object.hasOwn(model, 'name') ? model.name : defaultName, 'name') };
}

export function readCreateRequest(file, plan, member = false) {
  if (!file) throw new Error('需要 --request <已确认的项目 JSON>');
  const model = readJson(file);
  assertFields(model, fieldIds(member ? memberFields : createFields), file);
  const { projectId, nameZh, nameEn, owner, targetPlatforms, adapterOptions = {} } = model;
  if (typeof projectId !== 'string' || !/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u.test(projectId) || projectId.length > 48) {
    throw new Error('项目 ID 应为 ASCII snake_case，最多 48 字符');
  }
  if (!Array.isArray(targetPlatforms) || !targetPlatforms.length ||
      targetPlatforms.some(item => typeof item !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(item)) ||
      targetPlatforms.length !== new Set(targetPlatforms).size) throw new Error('请选择不重复的目标平台');
  assertFields(adapterOptions, adapterPacks(plan), 'adapterOptions');
  for (const [name, input] of Object.entries(adapterOptions)) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error(name + ' 适配参数应为 JSON 对象');
  }
  const identity = {
    projectId, nameZh: textField(nameZh, 'nameZh'), nameEn: textField(nameEn, 'nameEn'),
    owner: textField(owner, 'owner'), targetPlatforms, adapterOptions,
  };
  return { identity, ...(member ? { purpose: textField(model.purpose, 'purpose', 400) } : {}) };
}

export function readReleaseRequest(file) {
  if (!file) throw new Error('需要 --request <发布 JSON>');
  const input = readJson(file);
  assertFields(input, fieldIds(releaseFields), 'release');
  const { branch, channel, date, notes, after } = input;
  if (typeof branch !== 'string' || !branch || !releaseStages.includes(channel)) {
    throw new Error('发布须指定 Git 分支和 release/beta 渠道');
  }
  if (releaseStages.includes(branch)) throw new Error('发布分支与渠道分支应使用不同名称');
  const version = verifyReleaseVersion(input.version);
  assertFields(notes, ['featureOptimizations', 'bugFixes'], 'notes');
  const entry = validateReleaseEntry({
    releaseDate: date, version, featureOptimizations: notes.featureOptimizations ?? [], bugFixes: notes.bugFixes ?? [],
  });
  const action = releaseActions.find(item => item.value === after?.action);
  if (!action) throw new Error('after.action 请选择 none、package 或 push');
  assertFields(after, ['action', ...action.fields], 'after');
  for (const key of action.fields) if (typeof after[key] !== 'string' || !after[key]) throw new Error('after 缺少 ' + key);
  return { branch, channel, version, date: entry.releaseDate, entry, gates: readReleaseGates(input.gates),
    after: { action: action.value, ...Object.fromEntries(action.fields.map(key => [key, after[key]])) } };
}

export function requireShipTarget(capability, target, plan) {
  const form = capability.packageForm;
  if (form && !shipTargets(enabledForm(form, plan)).some(option => option.value === target)) {
    throw new Error(capability.id + ' 的打包表单未提供此 ship 目标：' + target);
  }
}
