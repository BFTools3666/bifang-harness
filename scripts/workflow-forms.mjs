import { assertFields, readJson } from './catalog.mjs';
import { verifyReleaseVersion } from './project-version.mjs';
import { validateReleaseEntry } from './release-notes.mjs';
import { readReleaseGates } from './project-gates.mjs';
import { releaseStages } from './stage-runner.mjs';

const projectNameQuestion = '您要创建的项目名称叫什么？';
const englishNameField = { id: 'nameEn', label: '英文名称', type: 'string', required: true };
const identityFields = [
  { id: 'nameZh', label: projectNameQuestion, type: 'string', required: true },
  { id: 'projectId', label: '项目 ID', type: 'string', required: true },
  englishNameField,
  { id: 'owner', label: '项目负责人', type: 'string', required: true },
];
const requirementField = { id: 'requirements', label: '需求与验收条件', type: 'string', multiline: true, required: false };
const projectAssetFields = [
  { id: 'logoMaster', label: '已确认的 Logo 母版 PNG 路径', type: 'string', required: false },
  { id: 'brandSupportRoot', label: '已确认的品牌支持资料目录', type: 'string', required: false },
];
const frameworkField = { id: 'framework', label: '项目框架', type: 'choice', required: true };
const purposeField = { id: 'purpose', label: '子项目用途', type: 'string', required: true };
const workspaceName = { id: 'name', label: projectNameQuestion, type: 'string', required: false,
  help: '保留用户提供的展示名。若为中文，先译为英文，再据此建议保存目录名。' };
const workspaceFields = [workspaceName,
  { ...englishNameField, required: false, help: '由助手补译中文展示名，沿用用户已提供的英文名。' }];
const createFields = [...identityFields, requirementField, frameworkField, ...projectAssetFields];
const memberFields = [...identityFields, purposeField, requirementField, frameworkField, ...projectAssetFields];
const rootField = { id: 'root', label: '您希望把项目放在哪个文件夹？', type: 'string', required: true,
  cliOption: '--root', help: '请提供当前项目目录之外的最终保存目录。路径各级目录均不得含中文。' };
const memberRootField = { ...rootField, label: '您希望把子项目加到哪个工作区？',
  help: '请提供 Harness 源码工程之外的已有下游 Workspace 目录。路径各级目录均不得含中文，预览会显示子项目的最终保存目录。' };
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
const creationAdapters = steps => [...steps].filter(step => step.projectEntry && step.hooks.initialize && step.hooks.check);
const shipTargets = form => form.targets.filter(target => target.workflow === 'ship');

export const formStages = ['workspace', 'add', 'create', 'release', 'package'];

function enabledForm(form, plan) {
  const active = new Set(plan.steps.map(step => step.id));
  return { ...form, targets: form.targets.filter(target => (target.requires ?? []).every(id => active.has(id))) };
}

export function describeForm(stage, plan, catalog) {
  const header = {
    schemaVersion: 1,
    stage,
    selection: plan.selected,
    interaction: {
      mode: 'one-question-per-turn',
      instructions: '按字段顺序每轮只问一个尚未确认且适用的问题，收到明确答复后再继续。复用已确认的值，按本轮答复判断后续字段是否适用。收集完成后提交汇总和相应预览供用户确认。',
    },
  };
  if (['workspace', 'create', 'add'].includes(stage)) {
    const previewField = stage === 'add' ? 'workspace' : 'root';
    header.interaction.instructions += ' 保存位置由用户提供。若路径的任一级目录含中文，请用户提供其他位置。' +
      (stage === 'add' ? '' : '用户只提供上级目录时，将建议的英文目录名接在该目录下，预览用 --root 传完整的最终路径。') +
      '预览时展示实际保存目录。' +
      ` 确认后将预览返回的绝对路径 ${previewField} 作为 --root，沿用其余参数并加 --apply。`;
  }
  if (stage === 'workspace') {
    header.interaction.instructions += ' 保留项目展示名，用户只给中文名时主动译为英文。' +
      '询问保存位置时，根据英文名建议小写、以连字符分隔的最终目录名，例如 bifang-test-project。' +
      '将展示名和英文名分别写入请求的 name 和 nameEn，预览时展示这两个名称。';
    return { ...header, fields: [workspaceName, rootField], request: { fields: workspaceFields, option: '--request' } };
  }
  if (stage === 'add' || stage === 'create') {
    header.interaction.instructions += ' 保留用户提供的展示名，主动补译缺失的展示名。' +
      '询问保存位置前根据英文名拟定 snake_case 项目标识，沿用用户已提供的有效标识。' +
      '使用该标识作为项目目录名，在最终汇总中核对双语名称和项目标识。';
    const adapters = creationAdapters(plan.steps);
    const frameworks = creationAdapters(catalog?.capabilities.values() ?? adapters)
      .map(({ id, title, source }) => ({ id, title, source }));
    const [name, ...remaining] = stage === 'add' ? memberFields : createFields;
    const fields = [name, stage === 'add' ? memberRootField : rootField, ...remaining.map(field => field === frameworkField
      ? { ...field, options: frameworks.map(({ id, title }) => ({ value: id, label: title })) } : field)];
    const forms = adapters.map(({ id, pack, title, source, creationForm }) => ({
      capability: id, pack, ...(creationForm ?? { title, source, fields: [] }),
    }));
    return { ...header, fields, frameworks, adapterPacks: adapterPacks(plan), forms };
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
  const name = textField(Object.hasOwn(model, 'name') ? model.name : defaultName, 'name');
  if (!Object.hasOwn(model, 'nameEn')) return { name };
  const nameEn = textField(model.nameEn, 'nameEn');
  if (/\p{Script=Han}/u.test(nameEn) || !/\p{Script=Latin}/u.test(nameEn)) {
    throw new Error('nameEn 应为英文名称');
  }
  return { name, nameEn };
}

export function readCreateRequest(file, plan, member = false) {
  if (!file) throw new Error('需要 --request <已确认的项目 JSON>');
  const model = readJson(file);
  assertFields(model, [...fieldIds(member ? memberFields : createFields), 'targetPlatforms', 'adapterOptions'], file);
  const { projectId, nameZh, nameEn, owner, targetPlatforms, adapterOptions = {} } = model;
  if (typeof projectId !== 'string' || !/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u.test(projectId) || projectId.length > 48) {
    throw new Error('项目 ID 应为 ASCII snake_case，最多 48 字符');
  }
  if (!Array.isArray(targetPlatforms) || !targetPlatforms.length ||
      targetPlatforms.some(item => typeof item !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(item)) ||
      targetPlatforms.length !== new Set(targetPlatforms).size) throw new Error('请选择不重复的目标平台');
  const adapters = creationAdapters(plan.steps);
  if (adapters.length && adapters.every(adapter => adapter.creationForm)) {
    const active = new Set(plan.steps.map(step => step.id));
    const available = new Set(adapters.flatMap(adapter => adapter.creationForm.targetPlatforms.options)
      .filter(option => !option.when || option.when.capabilities.some(id => active.has(id)))
      .map(option => option.value));
    const unavailable = targetPlatforms.filter(platform => !available.has(platform));
    if (unavailable.length) throw new Error('所选框架的创建表单未提供目标平台：' + unavailable.join('、'));
  }
  assertFields(adapterOptions, adapterPacks(plan), 'adapterOptions');
  for (const [name, input] of Object.entries(adapterOptions)) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error(name + ' 适配参数应为 JSON 对象');
  }
  const { framework, requirements, logoMaster, brandSupportRoot } = model;
  if (framework !== undefined && !adapters.some(adapter => adapter.id === framework)) {
    throw new Error('framework 须与所选项目框架一致');
  }
  if (requirements !== undefined && (typeof requirements !== 'string' || !requirements.trim() ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(requirements))) {
    throw new Error('无效的 requirements');
  }
  const identity = {
    projectId, nameZh: textField(nameZh, 'nameZh'), nameEn: textField(nameEn, 'nameEn'),
    owner: textField(owner, 'owner'), targetPlatforms, adapterOptions,
  };
  return {
    identity, ...(member ? { purpose: textField(model.purpose, 'purpose', 400) } : {}), requirements,
    logoMaster: logoMaster === undefined ? undefined : textField(logoMaster, 'logoMaster', 4096),
    brandSupportRoot: brandSupportRoot === undefined ? undefined : textField(brandSupportRoot, 'brandSupportRoot', 4096),
  };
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
