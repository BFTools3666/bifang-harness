import fs from 'node:fs';
import path from 'node:path';
import { assertFields, assertIds, readJson } from './catalog.mjs';
import { verifyReleaseVersion } from './project-version.mjs';
import { validateReleaseEntry } from './release-notes.mjs';
import { readReleaseGates } from './project-gates.mjs';
import { releaseStages } from './stage-runner.mjs';

const projectNameQuestion = '您要创建的项目名称叫什么？';
const chineseName = { id: 'nameZh', label: projectNameQuestion, type: 'string', required: true };
const englishName = { id: 'nameEn', label: '英文名称', type: 'string', required: true };
const projectIdField = { id: 'projectId', label: '您希望用什么作为项目标识？', type: 'string', required: true,
  help: '用于项目目录和配置。请使用小写英文字母、数字及下划线，最多 48 个字符，以字母开头。' };
const ownerField = { id: 'owner', label: '这个项目由谁负责？', type: 'string', required: true };
const requirementField = { id: 'requirements', label: '需求与验收条件', type: 'string', multiline: true, required: false };
const logoField = { id: 'logoMaster', label: '已确认的 Logo 母版 PNG 路径', type: 'string', required: true };
const brandSupportField = { id: 'brandSupportRoot', label: '已确认的品牌支持资料目录', type: 'string', required: false };
const frameworkField = { id: 'framework', label: '您希望选用哪些方案？', type: 'list', required: true };
const purposeField = { id: 'purpose', label: '子项目用途', type: 'string', required: true };
const workspaceName = { id: 'name', label: projectNameQuestion, type: 'string', required: false,
  help: '保留用户提供的展示名。若为中文，先译为英文，再据此建议保存目录名。' };
const workspaceFields = [workspaceName,
  { ...englishName, required: false, help: '由助手补译中文展示名，沿用用户已提供的英文名。' }];
const rootField = { id: 'root', label: '您希望把项目放在哪个文件夹？', type: 'string', required: true,
  cliOption: '--root', help: '请提供当前项目目录之外的最终保存目录。路径各级目录均不得含中文。' };
const memberRootField = { ...rootField, label: '您希望把子项目加到哪个工作区？',
  help: '请提供 Harness 源码工程之外的已有下游 Workspace 目录。路径各级目录均不得含中文，预览会显示子项目的最终保存目录。' };

function frameworkOption(framework, label, value = framework) {
  return { value, framework, label, pack: framework.split('.')[0], selection: [value] };
}

const nsh = (target) => ({
  ...frameworkOption('nsh.adapter', 'Native Shell（NSH）', 'nsh.' + target),
  conflicts: ['tauri.adapter'],
});
const tauri = { ...frameworkOption('tauri.adapter', 'Tauri'), conflicts: ['nsh.adapter'] };
const projectDirections = [
  { value: 'desktop', label: '桌面应用', frameworks: [tauri, nsh('desktop')] },
  { value: 'mobile', label: '手机或平板应用', frameworks: [nsh('mobile')] },
  { value: 'web', label: '网站或网页应用',
    frameworks: [frameworkOption('react-web.adapter', 'React Web'), nsh('web')] },
  { value: 'extension', label: '浏览器扩展', frameworks: [frameworkOption('plasmo-extension.adapter', 'Plasmo')] },
  { value: 'server', label: '后端服务', frameworks: [frameworkOption('go-server.adapter', 'Go Server')] },
  { value: 'terminal', label: '带交互界面的终端应用', frameworks: [nsh('tui')] },
];
const directionField = { id: 'direction', label: '您接下来想做什么？', type: 'list', required: true,
  help: '可以选一项或多项一起创建。',
  options: projectDirections.map(({ value, label }) => ({ value, label })) };
const creationPhases = ['base', 'direction', 'framework', 'details', 'logo', 'review'];

function projectRequestFields(member) {
  return [chineseName, projectIdField, englishName, ownerField, ...(member ? [purposeField] : []), requirementField,
    { id: 'framework', label: '所选框架 ID', type: 'string', required: false },
    { id: 'frameworks', label: '本次创建的框架 ID', type: 'list', required: false },
    { id: 'targetPlatforms', label: '目标平台', type: 'list', required: true },
    { id: 'adapterOptions', label: '各能力包的适配参数', type: 'object', required: false },
    logoField, brandSupportField];
}

export function resolveFormPhase(stage, { phase, direction }, chosen) {
  if (!['create', 'add'].includes(stage)) {
    if (phase !== undefined || direction !== undefined) throw new Error('--phase 与 --direction 仅适用于 form create 或 form add');
    return undefined;
  }
  const selected = Boolean(chosen?.length);
  const current = phase ?? (selected ? 'details' : 'base');
  if (!creationPhases.includes(current)) throw new Error('--phase 请选择 ' + creationPhases.join('、'));
  if (current === 'framework') {
    if (!direction?.length) {
      throw new Error('--phase framework 需要 --direction <已确认的项目方向>');
    }
    if (new Set(direction).size !== direction.length ||
        direction.some(id => !projectDirections.some(option => option.value === id))) {
      throw new Error('请选择有效且不重复的项目方向');
    }
  } else if (direction !== undefined) {
    throw new Error('--direction 仅适用于 --phase framework');
  }
  if (['details', 'logo', 'review'].includes(current) && !selected) {
    throw new Error('--phase ' + current + ' 需要 --select <已确认的能力> 或 --selection <文件>');
  }
  return current;
}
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

function adaptersRequiringBrandSupport(adapters, active) {
  return adapters.filter(adapter => adapter.creationRules?.requireBrandSupportFor.some(id => active.has(id)));
}

function enabledForm(form, plan) {
  const active = new Set(plan.steps.map(step => step.id));
  return { ...form, targets: form.targets.filter(target => (target.requires ?? []).every(id => active.has(id))) };
}

export function describeForm(stage, plan, phase, direction) {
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
  if (phase) return describeCreationForm(header, plan, phase, direction);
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

function describeCreationForm(header, plan, phase, direction) {
  const member = header.stage === 'add';
  const instructions = (text) => { header.interaction.instructions += ' ' + text; };
  const result = { ...header, phase, fields: [], adapterPacks: [], forms: [] };
  if (phase === 'base') {
    result.fields = [
      { ...chineseName, required: false, alternateField: 'nameEn', help: '中文或英文展示名只需提供一个。' },
      member ? memberRootField : rootField,
      { ...projectIdField, required: false, help: '由助手根据英文名拟定。使用小写英文字母、数字和下划线，' +
        '以字母开头，最多 48 字符。沿用用户已提供的有效标识。' },
      { ...englishName, required: false, help: '已提供一个展示名时，由助手补译缺失的名称供最终核对。' },
      ownerField, ...(member ? [purposeField] : []), requirementField,
    ];
    instructions('中英文展示名至少取得一项，由助手补译另一项。保留用户提供的名称，' +
      '在询问保存位置前根据英文名拟定项目标识，沿用用户已提供的有效标识。' +
      (member ? '子项目会使用该标识作为目录名。' : '建议使用项目标识作为最终保存目录名。') +
      '在最终汇总中核对双语名称和项目标识。基础信息收齐后读取 --phase direction。');
  } else if (phase === 'direction') {
    result.fields = [directionField];
    instructions('用户可以确认一个或多个方向。用 --phase framework 查看方案，每个方向重复传入一次 --direction。');
  } else if (phase === 'framework') {
    const directions = direction.map(id => projectDirections.find(option => option.value === id));
    const options = directions.flatMap(({ value, label, frameworks }) => frameworks.map(option => ({
      ...option, direction: value, label: directions.length === 1 ? option.label : label + ' · ' + option.label,
    })));
    result.fields = [{ ...frameworkField, options }];
    instructions('每个方向至少确认一个可共建的方案。只有一个方案的方向直接带入。' +
      '按 conflicts 检查所选框架是否互斥。将所选项的 pack 去重后重复传入 packs sync --pack，' +
      '再使用返回的 cache 路径和去重后的全部 selection 加载 Skill 和详细表单。');
  } else {
    const adapters = creationAdapters(plan.steps);
    if (!adapters.length) throw new Error('请选择一个有创建入口的框架能力');
    const active = new Set(plan.steps.map(step => step.id));
    const brandRequired = adaptersRequiringBrandSupport(adapters, active).length > 0;
    const brand = { ...brandSupportField, required: brandRequired };
    result.adapterPacks = adapterPacks(plan);
    if (phase === 'details') {
      result.forms = adapters.map(({ id, pack, title, source, creationForm }) => ({
        capability: id, pack, ...(creationForm ?? { title, source, fields: [] }),
      }));
      if (brandRequired || active.has('ui.brand-support')) result.fields = [brand];
      const targets = adapters.flatMap(adapter => (adapter.creationRules?.requirePlatformsFor ?? [])
        .filter(id => active.has(id)));
      if (targets.length) result.requirePlatformsFor = targets;
      instructions('先用 load 读取所选 Skill。依次填写所选各端的表单，先确认决定适用性的选项，再问对应的平台、参数和需求。' +
        '复用方向已确认的能力，将各端所选平台合并去重。填写完整后读取 --phase logo。');
    } else if (phase === 'logo') {
      result.fields = [logoField];
      result.skill = 'ui.identity';
      instructions('详细表单收齐后，用 ui.identity 创建 Logo 或沿用获准使用的母版，确认后记录 logoMaster，再读取 --phase review。');
    } else {
      const command = header.stage;
      const fields = projectRequestFields(member).map(field => field === brandSupportField ? brand : field);
      result.request = { fields, option: '--request' };
      result.review = { command, question: '您确认按以上信息创建项目吗？',
        options: ['确认创建', '修改信息'] };
      instructions('汇总基础信息、适用的平台、能力、适配参数、需求和已确认的 Logo。整理为 JSON 请求，使用所选能力和保存位置运行 ' +
        command + ' 预览，展示实际保存位置和 Logo 摘要。确认最新汇总后才应用。');
    }
  }
  return result;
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
  assertFields(model, fieldIds(projectRequestFields(member)), file);
  const { projectId, nameZh, nameEn, owner, targetPlatforms, adapterOptions = {} } = model;
  if (typeof projectId !== 'string' || !/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u.test(projectId) || projectId.length > 48) {
    throw new Error('项目 ID 应为 ASCII snake_case，最多 48 字符');
  }
  if (!Array.isArray(targetPlatforms) || !targetPlatforms.length ||
      targetPlatforms.some(item => typeof item !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(item)) ||
      targetPlatforms.length !== new Set(targetPlatforms).size) throw new Error('请选择不重复的目标平台');
  const adapters = creationAdapters(plan.steps);
  const active = new Set(plan.steps.map(step => step.id));
  const available = new Set();
  const scopedAdapters = adapters.filter(adapter => adapter.creationForm).map(adapter => {
    const options = adapter.creationForm.targetPlatforms.options
      .filter(option => !option.when || option.when.capabilities.some(id => active.has(id)));
    const platforms = new Set(options.map(option => option.value));
    for (const platform of platforms) available.add(platform);
    return { adapter, options, platforms: targetPlatforms.filter(platform => platforms.has(platform)) };
  });
  if (scopedAdapters.length === adapters.length) {
    const unavailable = targetPlatforms.filter(platform => !available.has(platform));
    if (unavailable.length) throw new Error('所选框架的创建表单未提供目标平台：' + unavailable.join('、'));
  }
  const platformScopes = new Map();
  for (const { adapter, options, platforms } of scopedAdapters) {
    if (!platforms.length) throw new Error(adapter.id + ' 缺少适用的目标平台');
    for (const target of adapter.creationRules?.requirePlatformsFor ?? []) {
      if (active.has(target) && !options.some(option => option.when?.capabilities.includes(target) &&
          platforms.includes(option.value))) throw new Error(target + ' 缺少适用的目标平台');
    }
    platformScopes.set(adapter.pack, [...new Set([...(platformScopes.get(adapter.pack) ?? []), ...platforms])]);
  }
  for (const adapter of adapters) if (!adapter.creationForm) platformScopes.delete(adapter.pack);
  assertFields(adapterOptions, adapterPacks(plan), 'adapterOptions');
  for (const [name, input] of Object.entries(adapterOptions)) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error(name + ' 适配参数应为 JSON 对象');
  }
  const { framework, frameworks, requirements, logoMaster, brandSupportRoot } = model;
  for (const adapter of adaptersRequiringBrandSupport(adapters, active)) {
    const bundledBrand = adapterOptions[adapter.pack]?.brandSupportRoot;
    if (bundledBrand === undefined) {
      if (brandSupportRoot === undefined) throw new Error('所选功能需要已确认的品牌资料（brandSupportRoot）');
      continue;
    }
    if (brandSupportRoot !== undefined) throw new Error('brandSupportRoot 只能填写一次');
    if (typeof bundledBrand !== 'string' || !path.isAbsolute(bundledBrand) ||
        !fs.statSync(bundledBrand, { throwIfNoEntry: false })?.isDirectory() ||
        !fs.statSync(path.join(bundledBrand, 'brand-support-profile.json'), { throwIfNoEntry: false })?.isFile()) {
      throw new Error('适配参数中的 brandSupportRoot 应指向含 brand-support-profile.json 的已确认绝对目录');
    }
  }
  const adapterIds = new Set(adapters.map(adapter => adapter.id));
  if (framework !== undefined && !adapterIds.has(framework)) {
    throw new Error('framework 须与所选项目框架一致');
  }
  if (frameworks !== undefined) {
    assertIds(frameworks, 'frameworks');
    if (frameworks.length !== adapterIds.size || frameworks.some(id => !adapterIds.has(id))) {
      throw new Error('frameworks 须与全部所选项目框架一致');
    }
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
    identity, platformScopes, frameworks: [...adapterIds],
    ...(member ? { purpose: textField(model.purpose, 'purpose', 400) } : {}), requirements,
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
