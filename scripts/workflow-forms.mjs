import { pathToFileURL } from 'node:url';
import { assertFields, readExternalPackIndex, readJson, readSkill } from './catalog.mjs';
import { byCodeUnit, resolveRustAdapterBinding, skillResourceFor } from './lifecycle-io.mjs';
import { verifyReleaseVersion } from './project-version.mjs';
import { loadReleaseComponent } from './release-capability.mjs';
import { loadQaComponent } from './qa-capability.mjs';
import { releaseStages } from './stage-runner.mjs';
import { defaultBackendDevUrl, describeAdapterCreationForm, isBackendAdapter } from './shared-creation-fields.mjs';
import { inspectWorkspaceBackend, validateServiceUrls } from './workspace-backend.mjs';
import { parentWorkspace } from './workspace-layout.mjs';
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
const purposeField = { id: 'purpose', label: '子项目用途', type: 'string', required: false,
  help: '仅记录用户已主动提供的用途，省略时使用所选开发能力的名称。' };
const displayName = { ...chineseName, required: false, alternateField: 'nameEn', help: '中文或英文展示名只需提供一个。' };
const workspaceFields = [displayName,
  { ...englishName, required: false, help: '由助手补译中文展示名，沿用用户已提供的英文名。' }];
const rootField = { id: 'root', label: '您希望把项目放在哪个文件夹？', type: 'string', required: true,
  cliOption: '--root', help: '请提供当前项目目录之外的最终保存目录。路径各级目录均不得含中文。' };
const memberRootField = { ...rootField, label: '您希望把子项目加到哪个工作区？',
  help: '请提供 Harness 源码工程之外的已有下游 Workspace 目录。路径各级目录均不得含中文，创建确认时会显示子项目的最终保存目录。' };

function creationCapabilitiesFromCatalog(catalog) {
  const registered = readExternalPackIndex()
    .filter(pack => pack.creation)
    .sort((left, right) => (left.creation.order ?? 99) - (right.creation.order ?? 99) || byCodeUnit(left.id, right.id))
    .map(pack => {
      const { adapter, label, description } = pack.creation;
      return { value: adapter, label, description, pack: pack.id };
    });
  if (!catalog) return registered;
  const options = registered.filter(option => catalog.capabilities.get(option.value)?.projectEntry);
  const ids = new Set(options.map(option => option.value));
  for (const adapter of creationAdapters(catalog.capabilities.values())) {
    if (ids.has(adapter.id)) continue;
    options.push({ value: adapter.id, label: adapter.title, description: readSkill(adapter).description, pack: adapter.pack });
  }
  return options;
}

function capabilityField(catalog) {
  return {
    id: 'capabilities', label: '您想创建哪些类型的项目？', type: 'list', required: true,
    help: '可以多选，例如回复「1、3、5」。',
    options: creationCapabilitiesFromCatalog(catalog),
  };
}

const creationPhases = ['base', 'capabilities', 'details', 'logo', 'review'];

function projectRequestFields(member, members = false) {
  return [chineseName, projectIdField, englishName, ownerField, ...(member ? [purposeField] : []), requirementField,
    members ? adapterPlatformsField : { id: 'targetPlatforms', label: '目标平台', type: 'list', required: true },
    { id: 'adapterOptions', label: '各能力包的适配参数', type: 'object', required: false },
    { id: 'serviceUrls', label: 'Workspace 共用服务地址', type: 'object', required: false,
      help: '可选，按 dev/test/beta/release 一次配置同工作空间各端共用的服务地址；未提供时自动沿用 Workspace 已有配置或同批已填地址。' },
    logoCandidatesField, logoField, brandSupportField];
}

export function resolveFormPhase(stage, { phase }, chosen) {
  if (!['create', 'add'].includes(stage)) {
    if (phase !== undefined) throw new Error('--phase 仅适用于 form create 或 form add');
    return undefined;
  }
  const selected = Boolean(chosen?.length);
  const current = phase ?? (selected ? 'details' : 'base');
  if (!creationPhases.includes(current)) throw new Error('--phase 请选择 ' + creationPhases.join('、'));
  if (['details', 'logo', 'review'].includes(current) && !selected) {
    throw new Error('--phase ' + current + ' 需要 --select <已确认的能力> 或 --selection <文件>');
  }
  return current;
}
const fieldIds = fields => fields.map(field => field.id);
const adapterPacks = plan => [...new Set(plan.steps.filter(step => step.hooks.initialize).map(step => step.pack))];
const creationAdapters = steps => [...steps].filter(step => step.projectEntry && step.hooks.initialize && step.hooks.check);
const shipTargets = form => form.targets.filter(target => target.workflow === 'ship');
const packageConfirmations = [
  '核对所选成员、本次阶段和产品版本，复用已确认的发布信息。',
  '确认交付目标、适用的系统与架构、构建宿主及可用性。',
  '向用户展示 Workspace 或独立项目根 release/artifacts/ 下的归档位置，确认安装、部署或分发用途。',
];

export const formStages = ['create', 'add', 'workspace', 'release', 'package'];
export const projectCreationTitle = '创建项目';
export const workspaceCreationTitle = '创建空 Workspace';

function enabledForm(form, plan) {
  const active = new Set(plan.steps.map(step => step.id));
  return { ...form, targets: form.targets.filter(target => (target.requires ?? []).every(id => active.has(id))) };
}

export async function projectPackageForm(step, plan, root) {
  const form = enabledForm(step.packageForm, plan);
  if (!root || !step.hooks.ship || !form.targets.length) return form;
  const { packageTargets } = await import(pathToFileURL(step.hooks.ship).href);
  if (packageTargets === undefined) return form;
  if (typeof packageTargets !== 'function') throw new Error(step.id + ' 的 packageTargets 应为函数');

  const rustAdapterBinding = resolveRustAdapterBinding(root, step, plan.steps);
  const targets = await packageTargets({ root, skillResource: skillResourceFor(step, plan),
    ...(rustAdapterBinding ? { rustAdapterBinding } : {}) });
  const declared = new Set(step.packageForm.targets.map(target => target.value));
  if (!Array.isArray(targets) || targets.some(target => !declared.has(target))) {
    throw new Error(step.id + ' 返回了打包表单未登记的项目目标');
  }
  const enabled = new Set(targets);
  return { ...form, targets: form.targets.filter(target => enabled.has(target.value)) };
}

function publicWorkspaceBackend(info) {
  if (!info || (!info.hasServer && !Object.keys(info.baseUrls).length)) return undefined;
  return { member: info.member, baseUrls: info.baseUrls, sources: info.sources };
}

const interaction = {
  mode: 'one-question-per-turn',
  instructions: '按字段顺序每轮只问一个尚未确认且适用的问题，收到明确答复后再继续。复用已确认的值，按本轮答复判断后续字段是否适用。',
};
const gateHelp = '在同一个多选问题中列出门禁，请用户一次回答本次启用哪些，也可明确回答「都不启用」。' +
  '已确认的开关直接沿用，只补问尚未确认的选择。把各项的 enabled 分别写入请求，语义审查启用时提供该成员本次源码提交的 evidence，关闭时省略 evidence。';
const packageTargetInstructions = '按已确认的项目顺序逐个核对构建目标，每轮只展示当前项目的 targets 选项。' +
  '有多个目标时，让用户多选并等到答复后再处理下一个项目。仅有一个目标时沿用该目标。' +
  '复用明确对应到该项目的目标选择。选择全部项目时仍逐项目确认多端目标。';

export function describeProjectSelection(stage, workspace, projects) {
  if (!projects.length) throw new Error('Workspace 尚未登记子项目，请用 form add --workspace-members 添加项目');
  return {
    schemaVersion: 1, stage, workspace,
    interaction: { ...interaction, instructions: '用户已点名成员或明确要求全部时，将对应 ID 分别传给 --project。' +
      '范围未定时将下列所有项目作为同一个多选问题展示，工具只支持单选时允许在对话中回复多个编号或 ID。取得选择后用相同表单继续。' +
      (stage === 'package' ? '先等用户选定项目，再读取所选项目的打包目标。' : '') },
    fields: [{ id: 'projects', label: stage === 'release' ? '本次要发布哪些项目？' : '本次要构建哪些项目？',
      type: 'list', required: true, multiple: true, minItems: 1, cliOption: '--project',
      options: projects.map(({ id, name, purpose, directory }) => ({ value: id, label: name, description: purpose, directory })) }],
  };
}

export function describeBatchForm(stage, workspace, projects) {
  if (stage === 'package') {
    return { schemaVersion: 1, stage, workspace, fields: [], projects,
      interaction: { ...interaction, instructions: interaction.instructions + ' ' + packageTargetInstructions +
        '从 projects 各成员的 result.fields 读取目标问题。沿用已确认的共用来源、阶段和制品 E2E。' } };
  }
  const options = new Map();
  const members = projects.map(project => {
    const { result } = project;
    const gates = result.fields?.find(field => field.id === 'gates');
    if (!gates) return project;
    for (const { id, label } of gates.choices) options.set(id, { value: id, label });
    return { ...project, result: { ...result, fields: result.fields.filter(field => field !== gates),
      inheritedFields: [{ ...gates, help: '将本批已确认的门禁开关写入此成员请求。语义审查启用时填写本成员本次发布的证据。' }] } };
  });
  return {
    schemaVersion: 1, stage, workspace,
    interaction: { ...interaction, instructions: interaction.instructions + ' 本次范围为 projects 所列成员。' +
      '本批通用选择只回答一次，沿用已确认的阶段和门禁。' +
      '逐成员核对发布提交、版本、标签和检查证据。将同一份门禁开关填入每个适用成员的 inheritedFields，对每个成员分别生成请求和预览。' },
    fields: options.size ? [{ id: 'gates', label: '本次所选项目统一启用哪些发布门禁？', type: 'list',
      required: true, multiple: true, minItems: 0, options: [...options.values()], help: gateHelp }] : [],
    projects: members,
  };
}

function packageTargetFields(forms, member) {
  const options = forms.flatMap(form => shipTargets(form).map(({ value: target, label, guidance }) => ({
    value: form.capability + ':' + target, label, capability: form.capability, target, description: guidance,
  })));
  if (!options.length) return [];
  const label = member ? member.name + '（' + member.id + '）' : '此项目';
  return [{ id: 'targets', label: label + '本次要构建哪些端？', type: 'list', required: true, multiple: true,
    minItems: 1, options, ...(options.length === 1 && { derived: true, default: [options[0].value] }),
    help: '可多选，保留每个所选项的 capability 与 target。核对目标要求的宿主与架构。' }];
}

export async function describeForm(stage, plan, { phase, root, workspaceRoot, members, catalog, catalogFor, backend, buildSource } = {}) {
  const header = {
    schemaVersion: 1,
    stage,
    selection: plan.selected,
    interaction: { ...interaction },
  };
  if (['workspace', 'create', 'add'].includes(stage)) {
    header.title = stage === 'workspace' ? workspaceCreationTitle : projectCreationTitle;
    if (members) header.layout = 'workspace-members';
    const previewField = stage === 'add' || members ? 'workspace' : 'root';
    header.interaction.instructions += ' 保存位置由用户提供。若路径的任一级目录含中文，请用户提供其他位置。' +
      (stage === 'add' ? '' : '用户只提供上级目录时，将建议的英文目录名接在该目录下，用 --root 传完整的最终路径。') +
      ` 收齐表单后，以「${header.title}」为标题展示完整汇总和实际保存目录。` +
      (stage === 'add' ? ' 预览有 workspaceFiles 时，同轮展示 Workspace 根规则文件的新增、更新或清理项。' : '') +
      ` 用户确认后将命令校验返回的绝对路径 ${previewField} 作为 --root，沿用其余参数并加 --apply。`;
  } else if (stage === 'package') {
    header.interaction.instructions += ' 收集完成后提交汇总和相应预览供用户确认。';
  }
  if (stage === 'workspace') {
    header.interaction.instructions += ' 此表单仅用于用户明确要求创建空 Workspace 时。创建具体项目请读取 form create --workspace-members，已有 Workspace 用 form add --workspace-members。' +
      ' 保留项目展示名，用户只给中文名时主动译为英文。' +
      '询问保存位置时，根据英文名建议小写、以连字符分隔的最终目录名，例如 bifang-test-project。' +
      '将中文名和英文名分别写入请求的 nameZh 和 nameEn，使用 create --empty-workspace 校验请求，确认时展示这两个名称及实际保存目录。';
    return { ...header, fields: [displayName, rootField], request: { fields: workspaceFields, option: '--request' } };
  }
  if (phase) return describeCreationForm(header, plan, phase, { members, workspaceRoot, catalogFor, catalog });
  const workspace = root ? parentWorkspace(root) : null;
  const workspaceBackend = publicWorkspaceBackend(backend ?? (workspace ? await inspectWorkspaceBackend(
    workspace.root, catalogFor, workspace.member ? [workspace.member.id] : undefined) : null));
  if (workspaceBackend) {
    header.interaction.instructions += ' 同一 Workspace 同一阶段的服务地址直接沿用已提交的共用配置。' +
      (stage === 'release' ? '发布检查确认必须新增或更换地址时，使用 fixed 分支更新配置并提 PR，用户合并后重新发布。'
        : buildSource ? '打包读取选定提交中的配置。' : '打包读取选定源码中的配置。');
  }
  if (stage === 'package') {
    const forms = (await Promise.all(plan.steps.filter(step => step.packageForm)
      .map(async step => ({ capability: step.id, ...await projectPackageForm(step, plan, root) }))))
      .filter(form => form.targets.length);
    const fields = packageTargetFields(forms, workspace?.member);
    const localBuilds = plan.steps.filter(step => !buildSource && step.hooks.build)
      .map(({ id, title }) => ({ capability: id, title, stage: 'dev' }));
    header.interaction.instructions += ' ' + packageTargetInstructions;
    if (localBuilds.length) header.interaction.instructions += ' 使用当前源码编译开发制品时，从 localBuilds 选择能力并运行 build --local <能力 ID>。';
    header.interaction.instructions += (buildSource
      ? ' 本批共用已选提交和 release 阶段。用 build --commit <SHA> --stage release 配合 --local <能力 ID> --target <目标> 或批量 --request 预览。批量请求中每个确认的目标占一行。'
      : ' 从已发布标签打包时，按已确认的项目和目标逐一用 build --tag <标签> --stage <渠道> --capability <能力 ID> --target <目标> 预览。' +
        '本地提交用 form package --commit <SHA> --stage release 读取该提交中的目标。') +
      '按摘要执行构建，从 artifacts 和 manifest 取得最终制品与清单。仅供运行验证的目标按其指南验收。';
    if (!fields.length) header.interaction.instructions += ' 此成员没有可选打包目标，请报告受阻的成员和缺少的受管目标。';
    return { ...header, ...(workspaceBackend ? { workspaceBackend } : {}), ...(buildSource ? { buildSource } : {}),
      fields, confirmations: packageConfirmations, forms,
      ...(localBuilds.length ? { localBuilds } : {}) };
  }
  const { describeReleaseFields } = await loadReleaseComponent(catalog, 'scripts/release-forms.mjs');
  const fields = describeReleaseFields({ releaseStages })
    .filter(field => !['after', 'notes'].includes(field.id))
    .map(field => field.id === 'gates' ? { ...field, help: gateHelp } : field);
  header.interaction.instructions += ' 用户指定渠道和门禁后，预览并按摘要发布远端主分支源码。完成同步即结束发布。';
  return { ...header, ...(workspaceBackend ? { workspaceBackend } : {}), fields };
}

async function describeCreationForm(header, plan, phase, { members, workspaceRoot, catalogFor, catalog }) {
  const adding = header.stage === 'add';
  const member = adding || members;
  const instructions = (text) => { header.interaction.instructions += ' ' + text; };
  const result = { ...header, phase, fields: [], adapterPacks: [], forms: [] };
  instructions('QA（qa.verify）随项目适配器默认加载，不询问是否启用，也无需写入 --select 或创建请求。');
  if (phase === 'base') {
    result.fields = [
      displayName,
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
      '基础信息收齐后读取 --phase capabilities。base 和 capabilities 阶段不传 --select，从 details 阶段开始传入所选开发能力。');
  } else if (phase === 'capabilities') {
    result.fields = [capabilityField(catalog)];
    instructions('把所有可选项用编号和用途说明作为同一个多选问题展示，复用用户已明确选择的能力。' +
      '问询工具不支持多选时，直接在对话中列出全部选项，请用户回复一个或多个编号。' +
      (members ? '每项能力独立登记为一个 Workspace 成员。按成员分别加载 Skill，互斥约束按单个成员检查。'
        : '互斥组合在同步能力包后由 plan 校验，互斥框架可以在同一 Workspace 下分别创建为两个成员。') +
      (catalog ? '后续命令继续使用相同的 --packs-dir。'
        : '对所选项的 pack 去重后逐个传给 packs sync --pack，后续用返回的 cache 作为 --cache-dir。') +
      '将所选项的 value 去重后逐个传给 --select，读取 --phase details 详细表单。');
  } else {
    const adapters = creationAdapters(plan.steps);
    if (!adapters.length) throw new Error('请选择一个有创建入口的框架能力');
    const active = new Set(plan.steps.map(step => step.id));
    const usesBrandSupport = active.has('ui.brand-support');
    result.adapterPacks = adapterPacks(plan);
    if (phase === 'details') {
      const inspectedBackend = workspaceRoot ? await inspectWorkspaceBackend(workspaceRoot, catalogFor) : null;
      const workspaceBackend = publicWorkspaceBackend(inspectedBackend);
      if (workspaceBackend) result.workspaceBackend = workspaceBackend;
      const batchBackend = plan.steps.find(isBackendAdapter);
      result.forms = adapters.map(adapter => describeAdapterCreationForm(adapter, { batchBackend, workspaceBackend: inspectedBackend }));
      const targets = adapters.flatMap(adapter => (adapter.creationForm?.requirePlatformsFor ?? [])
        .filter(id => active.has(id)));
      if (targets.length) result.requirePlatformsFor = targets;
      instructions('先用 load 读取所选 Skill。依次展示各端当前能创建的功能，只收集适用的能力、平台和配置。' +
        '在所选成员只有一个可用平台时直接填入。保留各端各自的平台和适配参数。' +
        '已确认的能力型表单字段写入 --select，再读取更新后的详情。' +
        '存在待选目标能力时先确认至少一个适用目标，将其能力 ID 加入 --select，再核对对应字段和平台。' +
        '同一 Workspace 的服务端地址（dev、test、beta、release）只需配置一次：只要 Workspace 或同批已有成员配置过，其他接入端及后续新增成员默认直接沿用，不再重复询问，除非用户明确要求更换。' +
        '接入同 Workspace 或本次创建的后端时，开发地址默认使用已有配置或 ' + defaultBackendDevUrl + '。' +
        '未配置的 test、beta、release 地址在创建时跳过，后续按需在工作分支统一配置并通过 PR 合入。按当前成员的 when 和 requiredWhen 判定后续问题。' +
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
      const fields = projectRequestFields(member, members).map(field =>
        members && field === projectIdField ? { ...field, help: workspaceProjectIdHelp } : field);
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
  const name = textField(model.nameZh ?? model.nameEn ?? defaultName, 'nameZh');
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
    for (const target of adapter.creationForm.requirePlatformsFor) {
      if (active.has(target) && !options.some(option => option.when?.capabilities.includes(target) &&
          platforms.includes(option.value))) throw new Error(target + ' 缺少适用的目标平台');
    }
    platformScopes.set(adapter.pack, [...new Set([...(platformScopes.get(adapter.pack) ?? []), ...platforms])]);
  }
  for (const adapter of adapters) if (!adapter.creationForm) platformScopes.delete(adapter.pack);
  assertFields(adapterOptions, adapterPacks(plan), 'adapterOptions');
  for (const [name, input] of Object.entries(adapterOptions)) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error(name + ' 适配参数应为 JSON 对象');
    const capabilityField = adapters.find(adapter => adapter.pack === name)?.creationForm?.fields
      ?.find(field => field.type === 'capabilities' && Object.hasOwn(input, field.id));
    if (capabilityField) {
      throw new Error(name + '.' + capabilityField.id + ' 是能力型字段，请把所选能力 ID 逐个用 --select 传入，并从 adapterOptions 删除该字段');
    }
  }
  const { logoCandidates, logoMaster, brandSupportRoot, serviceUrls } = model;
  // 可选字段留空与省略等价。
  const requirements = typeof model.requirements === 'string' && !model.requirements.trim() ? undefined : model.requirements;
  if (serviceUrls !== undefined) validateServiceUrls(serviceUrls);
  const resolvedBrandSupportRoot = brandSupportRoot !== undefined
    ? textField(brandSupportRoot, 'brandSupportRoot', 4096)
    : (active.has('ui.brand-support') ? 'bifang' : undefined);
  if (requirements !== undefined && (typeof requirements !== 'string' ||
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
    catalogCapabilities.find(option => option.value === adapter.id)?.label ?? adapter.title).join('、');
  if (!logoCandidates) throw new Error('创建项目需要本次生成的三个 Logo 候选（logoCandidates）');
  assertFields(logoCandidates, logoCandidateIds, 'logoCandidates');
  const candidates = Object.fromEntries(logoCandidateIds.map(id => [id, textField(logoCandidates[id], 'logoCandidates.' + id, 4096)]));
  return {
    identity, platformScopes, adapters: adapters.map(adapter => adapter.id),
    ...(member ? { purpose: model.purpose === undefined ? defaultPurpose : textField(model.purpose, 'purpose', 400) } : {}), requirements,
    logoCandidates: candidates, logoMaster: textField(logoMaster, 'logoMaster', 4096),
    brandSupportRoot: resolvedBrandSupportRoot,
  };
}

export async function readReleaseRequest(request, plan, catalog, options = {}) {
  if (!request) throw new Error('需要 --request <发布 JSON>');
  const { parseReleaseRequest } = await loadReleaseComponent(catalog, 'scripts/release-forms.mjs');
  const { readReleaseGates } = await loadQaComponent(plan.steps, 'evidence');
  return parseReleaseRequest(typeof request === 'string' ? readJson(request) : request, {
    assertFields,
    readReleaseGates,
    releaseStages,
    verifyReleaseVersion: value => verifyReleaseVersion(value, plan),
    ...options,
  });
}

export function requireShipTarget(capability, target, plan) {
  const form = capability.packageForm;
  if (form && !shipTargets(enabledForm(form, plan)).some(option => option.value === target)) {
    throw new Error(capability.id + ' 的打包表单未提供此 ship 目标：' + target);
  }
}
