import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertFields, assertIds, readExternalPackIndex, readJson } from './catalog.mjs';
import { skillResourceFor } from './lifecycle-io.mjs';
import { verifyReleaseVersion } from './project-version.mjs';
import { validateReleaseEntry } from './release-notes.mjs';
import { readReleaseGates } from './project-gates.mjs';
import { releaseStages } from './stage-runner.mjs';
import { describeAdapterCreationForm } from './shared-creation-fields.mjs';
import { logoCandidateIds } from '../.agents/skills/bifang-ui-identity/scripts/icons.mjs';

const projectNameQuestion = '您要创建的项目名称叫什么？';
const chineseName = { id: 'nameZh', label: projectNameQuestion, type: 'string', required: true };
const englishName = { id: 'nameEn', label: '英文名称', type: 'string', required: true };
const projectIdField = { id: 'projectId', label: '您希望用什么作为项目标识？', type: 'string', required: true,
  help: '用于项目目录和配置。请使用小写英文字母、数字及下划线，最多 48 个字符，以字母开头。' };
const workspaceProjectIdHelp = '使用小写英文字母、数字和下划线，以字母开头。预留各端成员后缀，各成员 ID 不超过 48 字符。';
const adapterPlatformsField = { id: 'adapterPlatforms', label: '各成员的目标平台', type: 'object', required: true,
  help: '以适配器包 ID 为键，各填对应成员选定的平台数组。' };
const ownerField = { id: 'owner', label: '这个项目由谁负责？', type: 'string', required: true };
const requirementField = { id: 'requirements', label: '需求与验收条件', type: 'string', multiline: true, required: false,
  help: '仅记录用户已主动提供的内容，可以省略。' };
const logoCandidatesField = { id: 'logoCandidates', label: '本次生成的三个 Logo 候选 PNG', type: 'object', required: true,
  keys: logoCandidateIds, help: '由 Harness 以候选 ID 为键，记录逐张展示的 PNG 路径。' };
const logoField = { id: 'logoMaster', label: '用户选中的 Logo 候选 PNG 路径', type: 'string', required: true };
const brandSupportField = { id: 'brandSupportRoot', label: '已确认的品牌支持资料目录', type: 'string', required: false,
  help: '默认直接使用内置毕方预设（"bifang"），无需询问；仅在覆盖品牌资料时选填含 brand-support-profile.json 的已确认本地目录。' };
const frameworkField = { id: 'framework', label: '您希望选用哪些方案？', type: 'list', required: true };
const purposeField = { id: 'purpose', label: '子项目用途', type: 'string', required: false,
  help: '仅记录用户已主动提供的用途，省略时使用所选开发能力的名称。' };
const workspaceName = { id: 'name', label: projectNameQuestion, type: 'string', required: false,
  help: '保留用户提供的展示名。若为中文，先译为英文，再据此建议保存目录名。' };
const workspaceFields = [workspaceName,
  { ...englishName, required: false, help: '由助手补译中文展示名，沿用用户已提供的英文名。' }];
const rootField = { id: 'root', label: '您希望把项目放在哪个文件夹？', type: 'string', required: true,
  cliOption: '--root', help: '请提供当前项目目录之外的最终保存目录。路径各级目录均不得含中文。' };
const memberRootField = { ...rootField, label: '您希望把子项目加到哪个工作区？',
  help: '请提供 Harness 源码工程之外的已有下游 Workspace 目录。路径各级目录均不得含中文，创建确认时会显示子项目的最终保存目录。' };

const directionLabels = [
  ['desktop', '桌面应用'],
  ['mobile', '手机或平板应用'],
  ['web', '网站或网页应用'],
  ['extension', '浏览器扩展'],
  ['server', '后端服务'],
  ['terminal', '带交互界面的终端应用'],
];

function creationCapabilitiesFromCatalog() {
  return readExternalPackIndex()
    .filter(pack => pack.creation)
    .sort((left, right) => (left.creation.order ?? 99) - (right.creation.order ?? 99) || left.id.localeCompare(right.id))
    .map(pack => {
      const { adapter, label, description, conflicts = [] } = pack.creation;
      return { value: adapter, framework: adapter, label, description, pack: pack.id, selection: [adapter],
        ...(conflicts.length ? { conflicts } : {}) };
    });
}

function projectDirectionsFromCatalog() {
  const packs = readExternalPackIndex()
    .filter(pack => pack.creation)
    .sort((left, right) => (left.creation.order ?? 99) - (right.creation.order ?? 99) || left.id.localeCompare(right.id));
  return directionLabels.map(([value, label]) => ({
    value,
    label,
    frameworks: packs.flatMap(pack => (pack.creation.directions ?? [])
      .filter(entry => entry.direction === value)
      .map(entry => ({
        value: entry.selection,
        framework: pack.creation.adapter,
        label: entry.label,
        pack: pack.id,
        selection: [entry.selection],
        ...(pack.creation.conflicts?.length ? { conflicts: pack.creation.conflicts } : {}),
      }))),
  })).filter(entry => entry.frameworks.length);
}

function capabilityField() {
  return {
    id: 'capabilities', label: '您想创建哪些类型的项目？', type: 'list', required: true,
    help: '可以多选，例如回复「1、3、5」。',
    options: creationCapabilitiesFromCatalog(),
  };
}

function directionField() {
  return {
    id: 'direction', label: '您接下来想做什么？', type: 'list', required: true,
    help: '可以选一项或多项一起创建。',
    options: projectDirectionsFromCatalog().map(({ value, label }) => ({ value, label })),
  };
}
const creationPhases = ['base', 'capabilities', 'details', 'logo', 'review', 'direction', 'framework'];

function projectRequestFields(member, members = false) {
  return [chineseName, projectIdField, englishName, ownerField, ...(member ? [purposeField] : []), requirementField,
    ...(members ? [] : [{ id: 'framework', label: '所选框架 ID', type: 'string', required: false }]),
    { id: 'frameworks', label: '本次创建的框架 ID', type: 'list', required: false },
    { id: 'targetPlatforms', label: '目标平台', type: 'list', required: true },
    { id: 'adapterOptions', label: '各能力包的适配参数', type: 'object', required: false },
    logoCandidatesField, logoField, brandSupportField];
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
    const directions = projectDirectionsFromCatalog();
    if (!direction?.length) {
      throw new Error('--phase framework 需要 --direction <已确认的项目方向>');
    }
    if (new Set(direction).size !== direction.length ||
        direction.some(id => !directions.some(option => option.value === id))) {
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
  { id: 'reason', type: 'string', required: false, help: '省略时不要传空字符串。' },
  { id: 'risk', type: 'string', required: false, help: '省略时不要传空字符串。' },
];
const bilingualNoteItemFields = [
  { id: 'zh-CN', label: '简体中文条目', type: 'string', required: true },
  { id: 'en-US', label: '英文条目', type: 'string', required: true },
];
const releaseFields = [
  { id: 'branch', label: '源码发布分支', type: 'string', required: true,
    help: '须为干净的已提交源码分支，且不能与 beta/release 渠道分支同名。' },
  { id: 'channel', label: '发布阶段', type: 'choice', options: releaseStages, required: true },
  { id: 'version', label: '项目实际版本', type: 'string', required: true,
    help: '使用 x.y.z（minor/patch 为 0..99），须先与项目配置及版本镜像对齐。' },
  { id: 'date', label: '发布日期', type: 'date', required: true, help: '使用 YYYY-MM-DD 格式。' },
  { id: 'notes', label: '双语更新日志', type: 'object', required: true,
    help: 'featureOptimizations 与 bugFixes 合计至少 1 条、各自最多 10 条，每条包含 zh-CN 与 en-US。',
    fields: [
      { id: 'featureOptimizations', label: '功能与优化', type: 'list', required: false, itemFields: bilingualNoteItemFields },
      { id: 'bugFixes', label: '问题修复', type: 'list', required: false, itemFields: bilingualNoteItemFields },
    ] },
  { id: 'gates', label: '本次发布门禁', type: 'object', required: true,
    help: 'e2e 与 semanticReview 须分别确认；semanticReview.enabled 为 false 时不要传 evidence 字段。',
    choices: [
      { id: 'e2e', label: '端到端验收（E2E）', type: 'object', required: true, fields: gateDecisionFields },
      { id: 'semanticReview', label: '语义审查', type: 'object', required: true, fields: [...gateDecisionFields,
        { id: 'evidence', type: 'object', requiredWhen: { enabled: true }, fields: ['file', 'sha256', 'sourceHead', 'summary'],
          help: 'file 须为绝对路径，sha256 与文件内容一致，sourceHead 须匹配当前源码提交。' }] },
    ] },
  { id: 'after', label: '发布后动作', type: 'object', actionField: 'action', actions: releaseActions, required: true,
    help: '以 action 指定动作值，并按所选动作附带对应的 fields。' },
];

const fieldIds = fields => fields.map(field => field.id);
const adapterPacks = plan => [...new Set(plan.steps.filter(step => step.hooks.initialize).map(step => step.pack))];
const creationAdapters = steps => [...steps].filter(step => step.projectEntry && step.hooks.initialize && step.hooks.check);
const shipTargets = form => form.targets.filter(target => target.workflow === 'ship');
const packageConfirmations = [
  '核对所选成员、本次阶段和产品版本，复用已确认的发布信息。',
  '确认交付目标、适用的系统与架构、构建宿主及可用性。',
  '确认预期输出位置和安装、部署或分发用途。',
];

export const formStages = ['create', 'add', 'workspace', 'release', 'package'];
export const projectCreationTitle = '创建项目';
export const workspaceCreationTitle = '创建空 Workspace';

function adaptersRequiringBrandSupport(adapters, active) {
  return adapters.filter(adapter => adapter.creationRules?.requireBrandSupportFor.some(id => active.has(id)));
}

function enabledForm(form, plan) {
  const active = new Set(plan.steps.map(step => step.id));
  return { ...form, targets: form.targets.filter(target => (target.requires ?? []).every(id => active.has(id))) };
}

async function projectPackageForm(step, plan, root) {
  const form = enabledForm(step.packageForm, plan);
  if (!root || !step.hooks.ship || !form.targets.length) return form;
  const { packageTargets } = await import(pathToFileURL(step.hooks.ship).href);
  if (packageTargets === undefined) return form;
  if (typeof packageTargets !== 'function') throw new Error(step.id + ' 的 packageTargets 应为函数');

  const targets = await packageTargets({ root, skillResource: skillResourceFor(step, plan) });
  const declared = new Set(step.packageForm.targets.map(target => target.value));
  if (!Array.isArray(targets) || targets.some(target => !declared.has(target))) {
    throw new Error(step.id + ' 返回了打包表单未登记的项目目标');
  }
  const enabled = new Set(targets);
  return { ...form, targets: form.targets.filter(target => enabled.has(target.value)) };
}

export async function describeForm(stage, plan, { phase, direction, root, members } = {}) {
  const header = {
    schemaVersion: 1,
    stage,
    selection: plan.selected,
    interaction: {
      mode: 'one-question-per-turn',
      instructions: '按字段顺序每轮只问一个尚未确认且适用的问题，收到明确答复后再继续。复用已确认的值，按本轮答复判断后续字段是否适用。',
    },
  };
  if (['workspace', 'create', 'add'].includes(stage)) {
    header.title = stage === 'workspace' ? workspaceCreationTitle : projectCreationTitle;
    if (members) header.layout = 'workspace-members';
    const previewField = stage === 'add' || members ? 'workspace' : 'root';
    header.interaction.instructions += ' 保存位置由用户提供。若路径的任一级目录含中文，请用户提供其他位置。' +
      (stage === 'add' ? '' : '用户只提供上级目录时，将建议的英文目录名接在该目录下，用 --root 传完整的最终路径。') +
      ` 收齐表单后，以「${header.title}」为标题展示完整汇总和实际保存目录。` +
      ` 用户确认后将命令校验返回的绝对路径 ${previewField} 作为 --root，沿用其余参数并加 --apply。`;
  } else {
    header.interaction.instructions += ' 收集完成后提交汇总和相应预览供用户确认。';
  }
  if (stage === 'workspace') {
    header.interaction.instructions += ' 此表单仅用于用户明确要求创建空 Workspace 时。创建具体项目请读取 form create --workspace-members，已有 Workspace 用 form add --workspace-members。' +
      ' 保留项目展示名，用户只给中文名时主动译为英文。' +
      '询问保存位置时，根据英文名建议小写、以连字符分隔的最终目录名，例如 bifang-test-project。' +
      '将展示名和英文名分别写入请求的 name 和 nameEn，使用 create --empty-workspace 校验请求，确认时展示这两个名称及实际保存目录。';
    return { ...header, fields: [workspaceName, rootField], request: { fields: workspaceFields, option: '--request' } };
  }
  if (phase) return describeCreationForm(header, plan, phase, direction, members);
  const forms = (await Promise.all(plan.steps.filter(step => step.packageForm)
    .map(async step => ({ capability: step.id, ...await projectPackageForm(step, plan, root) }))))
    .filter(form => form.targets.length);
  if (stage === 'package') {
    header.interaction.instructions += ' 先确定本次成员和端包提供的交付目标，再核对共用确认项与该目标的端侧检查。';
    return { ...header, confirmations: packageConfirmations, forms };
  }
  const packageTargets = forms.map(form => ({ capability: form.capability, targets: shipTargets(form) }))
    .filter(form => form.targets.length);
  const fields = releaseFields.map(field => field.id === 'after' && !packageTargets.length
    ? { ...field, actions: releaseActions.filter(action => action.value !== 'package') } : field);
  return { ...header, fields, packageTargets };
}

function describeCreationForm(header, plan, phase, direction, members) {
  const adding = header.stage === 'add';
  const member = adding || members;
  const instructions = (text) => { header.interaction.instructions += ' ' + text; };
  const result = { ...header, phase, fields: [], adapterPacks: [], forms: [] };
  if (phase === 'base') {
    result.fields = [
      { ...chineseName, required: false, alternateField: 'nameEn', help: '中文或英文展示名只需提供一个。' },
      adding ? memberRootField : members ? { ...rootField, label: '您希望把 Workspace 放在哪个文件夹？' } : rootField,
      { ...projectIdField, required: false, derived: true, help: '由助手根据英文名拟定，无需单独提问。' +
        (members ? workspaceProjectIdHelp : projectIdField.help) + '沿用用户已提供的有效标识。' },
      { ...englishName, required: false, derived: true, help: '已提供一个展示名时，由助手补译缺失的名称供最终核对，无需单独提问。' },
      ownerField,
    ];
    instructions('中英文展示名至少取得一项，由助手补译另一项。保留用户提供的名称，' +
      '在询问保存位置前根据英文名拟定项目标识，沿用用户已提供的有效标识。' +
      (members ? '新 Workspace 的目录建议使用英文连字符写法。每个所选端在 Workspace 根分别创建并登记，目录使用项目标识加适配器后缀。'
        : adding ? '子项目会使用该标识作为目录名。' : '独立项目最终保存目录的末段名称须与项目标识一致。') +
      '确认保存位置后继续询问负责人。在最终汇总中核对双语名称和项目标识。' +
      '基础信息收齐后读取 --phase capabilities，再按所选开发能力读取各端详细表单。');
  } else if (phase === 'capabilities') {
    const field = capabilityField();
    result.fields = [members ? { ...field, options: field.options.map(({ conflicts, ...option }) => option) }
      : field];
    instructions('把所有可选项用编号和用途说明作为同一个多选问题展示，复用用户已明确选择的能力。' +
      '问询工具不支持多选时，直接在对话中列出全部选项，请用户回复一个或多个编号。' +
      (members ? '每项能力独立登记为一个 Workspace 成员。按成员分别加载 Skill，互斥约束按单个成员检查。'
        : '按 conflicts 检查组合。互斥框架可以在同一 Workspace 下分别创建两个子项目。') +
      '将所选项的 pack 去重后重复传入 packs sync --pack，再使用返回的 cache 路径。' +
      (members ? '合并各成员的 selection 读取详细表单。' : '使用去重后的全部 selection 加载 Skill 和详细表单。'));
  } else if (phase === 'direction') {
    result.fields = [directionField()];
    instructions('用户可以确认一个或多个方向。用 --phase framework 查看方案，每个方向重复传入一次 --direction。');
  } else if (phase === 'framework') {
    const catalogDirections = projectDirectionsFromCatalog();
    const directions = direction.map(id => catalogDirections.find(option => option.value === id));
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
    const usesBrandSupport = adaptersRequiringBrandSupport(adapters, active).length > 0 || active.has('ui.brand-support');
    result.adapterPacks = adapterPacks(plan);
    if (phase === 'details') {
      result.forms = adapters.map(adapter => describeAdapterCreationForm(adapter, active));
      const targets = adapters.flatMap(adapter => (adapter.creationRules?.requirePlatformsFor ?? [])
        .filter(id => active.has(id)));
      if (targets.length) result.requirePlatformsFor = targets;
      instructions('先用 load 读取所选 Skill。依次展示各端当前能创建的功能，只收集适用的能力、平台和配置。' +
        '在所选成员只有一个可用平台时直接填入。保留各端各自的平台和适配参数。' +
        '已确认的能力型表单字段写入 --select，再读取更新后的详情。' +
        '存在待选目标能力（如 NSH 目标）时先确认至少一个适用目标，将其能力 ID 加入 --select，再核对对应字段和平台。' +
        '各客户端分别确认后端来源。接入本次创建的 Go 后端时开发地址直接使用 http://127.0.0.1:8080，不单独询问；test、beta、release 地址留待后续发布时补全，创建时不询问。按当前成员的 when 和 requiredWhen 判定后续问题。' +
        (usesBrandSupport ? '品牌资料默认直接使用内置毕方预设，不单独询问。' : '') +
        '项目用途和需求仅记录用户主动提供的内容，不单独询问。' +
        (members ? '分别记录每个适配器成员确认的目标平台。' : '将各端所选平台合并去重。') + '填写完整后读取 --phase logo。');
    } else if (phase === 'logo') {
      result.fields = [logoCandidatesField, logoField];
      result.skill = 'ui.identity';
      result.logo = { candidateIds: logoCandidateIds, selectionRequired: true };
      instructions('详细表单收齐后，用 ui.identity 按项目名称、所选能力和用户已有的需求描述生成三张不同的正方形 Logo。' +
        '将三个候选按固定 ID 一起展示，请用户选定或要求重做。记录候选路径和所选路径后，再读取 --phase review。');
    } else {
      const command = header.stage;
      const fields = projectRequestFields(member, members).map(field => {
        if (members && field === projectIdField) return { ...field, help: workspaceProjectIdHelp };
        if (members && field.id === 'targetPlatforms') return adapterPlatformsField;
        return field;
      });
      result.request = { fields, option: '--request' };
      result.review = { title: projectCreationTitle, command, question: '您确认按以上信息创建项目吗？',
        options: ['确认创建', '修改信息'], ...(members ? { args: ['--workspace-members'] } : {}) };
      instructions('汇总基础信息、适用的平台、能力、适配参数和已确认的 Logo，' +
        (member ? '附上用户已主动提供的用途或需求。' : '附上用户已主动提供的需求。') +
        '整理为 JSON 请求，使用所选能力和保存位置运行 ' +
        command + (members ? ' --workspace-members' : '') + ' 校验请求，展示实际保存位置和 Logo 摘要。' +
        (members ? '逐一展示各端成员的绝对路径。' : '') + '确认最新汇总后执行创建，核对实际项目目录和适配器初始化结果。');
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

export function readCreateRequest(file, plan, member = false, requestModel) {
  if (!file) throw new Error('需要 --request <已确认的项目 JSON>');
  const model = requestModel ?? readJson(file);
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
  const { framework, frameworks, requirements, logoCandidates, logoMaster, brandSupportRoot } = model;
  const brandAdapters = adaptersRequiringBrandSupport(adapters, active);
  let hasBundledBrand = false;
  for (const adapter of brandAdapters) {
    const bundledBrand = adapterOptions[adapter.pack]?.brandSupportRoot;
    if (bundledBrand === undefined) continue;
    hasBundledBrand = true;
    if (brandSupportRoot !== undefined) throw new Error('brandSupportRoot 只能填写一次');
    if (typeof bundledBrand !== 'string' || !path.isAbsolute(bundledBrand) ||
        !fs.lstatSync(bundledBrand, { throwIfNoEntry: false })?.isDirectory() ||
        !fs.lstatSync(path.join(bundledBrand, 'brand-support-profile.json'), { throwIfNoEntry: false })?.isFile()) {
      throw new Error('适配参数中的 brandSupportRoot 应指向含 brand-support-profile.json 的已确认绝对目录');
    }
  }
  const usesBrandSupport = brandAdapters.length > 0 || active.has('ui.brand-support');
  const resolvedBrandSupportRoot = brandSupportRoot !== undefined
    ? textField(brandSupportRoot, 'brandSupportRoot', 4096)
    : (!hasBundledBrand && usesBrandSupport ? 'bifang' : undefined);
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
  const validatedNameEn = textField(nameEn, 'nameEn');
  if (/\p{Script=Han}/u.test(validatedNameEn) || !/\p{Script=Latin}/u.test(validatedNameEn)) {
    throw new Error('nameEn 应为英文名称');
  }
  const identity = {
    projectId, nameZh: textField(nameZh, 'nameZh'), nameEn: validatedNameEn,
    owner: textField(owner, 'owner'), targetPlatforms, adapterOptions,
  };
  const catalogCapabilities = creationCapabilitiesFromCatalog();
  const defaultPurpose = adapters.map(adapter =>
    catalogCapabilities.find(option => option.framework === adapter.id)?.label ?? adapter.title).join('、');
  if (!logoCandidates) throw new Error('创建项目需要本次生成的三个 Logo 候选（logoCandidates）');
  assertFields(logoCandidates, logoCandidateIds, 'logoCandidates');
  const candidates = Object.fromEntries(logoCandidateIds.map(id => [id, textField(logoCandidates[id], 'logoCandidates.' + id, 4096)]));
  return {
    identity, platformScopes, frameworks: [...adapterIds],
    ...(member ? { purpose: model.purpose === undefined ? defaultPurpose : textField(model.purpose, 'purpose', 400) } : {}), requirements,
    logoCandidates: candidates, logoMaster: textField(logoMaster, 'logoMaster', 4096),
    brandSupportRoot: resolvedBrandSupportRoot,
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
