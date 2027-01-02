import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { byCodeUnit } from './lifecycle-io.mjs';
import { backendFieldIds } from './shared-creation-fields.mjs';
import { prepareSearch } from './knowledge-query.mjs';
import { dependencyPacks, isRetiredCapability, isRetiredPack, packOf } from './pack-dependencies.mjs';

export const phases = ['prepare', 'implement', 'verify', 'deliver'];
const packName = /^(?:bifang-skills-for-)([a-z0-9]+(?:-[a-z0-9]+)*)$/u;
const capabilityId = /^[a-z0-9]+(?:-[a-z0-9]+)*\.[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const relationFields = ['requires', 'includes', 'requiresSelection', 'conflicts'];
const hookNames = ['initialize', 'check', 'detect', 'version', 'renderVersion', 'ship', 'build', 'inspectBackend', 'renderBackend'];
const entryHooks = ['initialize', 'check', 'detect'];
const backendHooks = ['inspectBackend', 'renderBackend'];
const harnessRoot = fs.realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const catalogFile = fileURLToPath(new URL('./catalog.json', import.meta.url));
let builtInCatalog;
// 内置 catalog.json 在单次进程中不可变，只解析一次；返回深拷贝避免调用方改写共享对象。
const readBuiltInCatalog = () => structuredClone(builtInCatalog ??= readJson(catalogFile));

export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${file} 读取失败：${error.message}`, { cause: error });
  }
}

const envName = /^[A-Z][A-Z0-9_]*$/u;

/** 能力包声明的开发入口环境变量：env 始终注入，debug 仅调试模式注入且可被宿主环境覆盖。 */
function readDevelopmentEnv(value, label) {
  assertFields(value, ['env', 'debug'], label);
  for (const key of ['env', 'debug']) {
    if (value[key] === undefined) continue;
    assertFields(value[key], Object.keys(value[key]), label + '.' + key);
    for (const [name, text] of Object.entries(value[key])) {
      if (!envName.test(name) || typeof text !== 'string') throw new Error(label + '.' + key + ' 应为大写变量名到字符串的映射');
    }
  }
  return value;
}

/** 适配器按 Cargo 二进制接入时的识别规则。 */
function readCargoBinary(value, id) {
  assertFields(value, ['dependency', 'features', 'source', 'sourceRequiredWith', 'priority'], id + ' cargoBinary');
  const names = list => list === undefined || (Array.isArray(list) && list.length && list.every(name => typeof name === 'string' && /^[A-Za-z0-9_-]+$/u.test(name)));
  if (typeof value.dependency !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(value.dependency) || !names(value.features) ||
      !names(value.sourceRequiredWith) || (value.sourceRequiredWith && value.source === undefined) ||
      (value.priority !== undefined && !Number.isInteger(value.priority))) {
    throw new Error(id + ' 的 cargoBinary 应声明 Cargo 依赖名，可选 features、source、sourceRequiredWith 和整数 priority');
  }
  if (value.source !== undefined) {
    try { new RegExp(value.source, 'u'); } catch { throw new Error(id + ' 的 cargoBinary.source 不是有效正则'); }
  }
}

function readScanProbes(value, label) {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(item)) ||
      new Set(value).size !== value.length) {
    throw new Error(label + ' 应为不重复的小写扫描线索数组');
  }
  return value;
}

export function assertFields(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} 应为 JSON 对象`);
  }
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(`${label} 包含未知字段 ${key}`);
  }
}

export function assertIds(values, label) {
  if (!Array.isArray(values) || values.some(id => typeof id !== 'string' || !capabilityId.test(id))) {
    throw new Error(`${label} 应为能力 ID 数组`);
  }
  if (new Set(values).size !== values.length) throw new Error(`${label} 包含重复能力 ID`);
}

function assertTitle(value, label) {
  if (typeof value !== 'string' || !value.trim() || /[\r\n|]/u.test(value)) {
    throw new Error(`${label} 应为单行标题`);
  }
}

function ordinaryPackPath(root, relative, label) {
  const segments = typeof relative === 'string' ? relative.split('/') : [];
  if (!segments.length || segments.some(part => !/^[\w.-]+$/u.test(part) || part === '.' || part === '..')) {
    throw new Error(label + ' 应为包内相对路径');
  }
  let file = root;
  for (const part of segments) {
    file = path.join(file, part);
    if (fs.lstatSync(file).isSymbolicLink()) throw new Error(label + ' 不能通过符号链接加载');
  }
  return file;
}

function skillFile(root, relative, id) {
  const segments = typeof relative === 'string' ? relative.split('/') : [];
  if (segments[0] !== '.agents' || segments[1] !== 'skills' || segments.length < 4 ||
      segments.at(-1) !== 'SKILL.md' || segments.some(part => !/^[\w.-]+$/u.test(part) || part === '.' || part === '..')) {
    throw new Error(`${id} 的 skill 应为包内 .agents/skills 下的 SKILL.md`);
  }
  const file = path.join(root, ...segments);
  if (!fs.existsSync(file)) throw new Error(`${id} 的 Skill 缺失：${file}`);
  if (!fs.statSync(ordinaryPackPath(root, relative, id + ' Skill')).isFile()) {
    throw new Error(`${id} 的 Skill 必须是包内的普通文件：${file}`);
  }
  return file;
}

function readSkillForm(skill, relative, label, omitted) {
  if (typeof relative !== 'string' || !/^references\/[a-z0-9-]+\.json$/u.test(relative) ||
      omitted.some(name => relative === name || relative.startsWith(name + '/'))) {
    throw new Error(label + ' 应为可随 Skill 装入下游的 references/*.json 文件');
  }
  const file = ordinaryPackPath(path.dirname(skill), relative, label);
  if (!fs.statSync(file).isFile()) throw new Error(label + ' 应为普通文件');
  return { file, form: readJson(file) };
}

function readPackageForm(skill, relative, id, omitted) {
  const label = id + ' 的打包表单';
  const { file, form } = readSkillForm(skill, relative, label, omitted);
  assertFields(form, ['schemaVersion', 'title', 'targetPrompt', 'targets', 'confirmations'], label);
  if (form.schemaVersion !== 1 || !Array.isArray(form.targets) || !Array.isArray(form.confirmations) ||
      !form.confirmations.length) throw new Error(label + ' 应声明版本 1、目标和待核对项');
  assertTitle(form.title, label);
  assertTitle(form.targetPrompt, label);
  const targets = new Set();
  for (const target of form.targets) {
    const keys = ['value', 'label', 'workflow', 'guidance'];
    assertFields(target, [...keys, 'requires'], label + '目标');
    for (const key of keys) assertTitle(target[key], label + ' ' + key);
    if (!/^[a-z0-9][a-z0-9._/-]*$/u.test(target.value)) {
      throw new Error(label + ' 目标值格式无效：' + target.value);
    }
    if (target.requires !== undefined) assertIds(target.requires, label + ' ' + target.value + ' requires');
    if (targets.has(target.value) || !['ship', 'project'].includes(target.workflow)) {
      throw new Error(label + ' 目标值须唯一，且工作流须为 ship 或 project');
    }
    targets.add(target.value);
  }
  if (!form.targets.some(target => target.workflow === 'ship')) throw new Error(label + ' 须提供可供 ship 使用的目标');
  for (const item of form.confirmations) assertTitle(item, label + '待核对项');
  return { ...form, file };
}

function validateCreationCondition(condition, label, earlierFields) {
  if (condition === undefined) return;
  const context = label + ' when';
  assertFields(condition, earlierFields ? ['capabilities', 'answers'] : ['capabilities'], context);
  if (condition.capabilities !== undefined) {
    assertIds(condition.capabilities, context + '.capabilities');
    if (!condition.capabilities.length) throw new Error(context + '.capabilities 不能为空');
  }
  if (condition.answers === undefined) {
    if (condition.capabilities === undefined) throw new Error(context + ' 须包含至少一个条件');
    return;
  }
  assertFields(condition.answers, [...earlierFields.keys()], context + '.answers');
  const answers = Object.entries(condition.answers);
  if (!answers.length) throw new Error(context + '.answers 不能为空');
  for (const [id, values] of answers) {
    const field = earlierFields.get(id);
    const allowed = field.type === 'choice' ? field.options.map(option => option.value) : null;
    if (!Array.isArray(values) || !values.length || values.length !== new Set(values).size ||
        values.some(value => allowed ? !allowed.includes(value) :
          !['string', 'boolean'].includes(field.type) || typeof value !== field.type)) {
      throw new Error(context + '.answers.' + id + ' 须使用前置字段的有效值，且不能重复');
    }
  }
}

function readCreationOptions(options, label) {
  if (!Array.isArray(options) || !options.length) throw new Error(label + ' 应提供选项');
  const values = new Set();
  for (const option of options) {
    assertFields(option, ['value', 'label', 'when'], label);
    assertTitle(option.label, label + ' label');
    assertTitle(option.value, label + ' value');
    validateCreationCondition(option.when, label);
    if (values.has(option.value)) throw new Error(label + ' 包含重复选项 ' + option.value);
    values.add(option.value);
  }
  return values;
}

function validateCreationField(field, label) {
  const { type, options, required, default: fallback } = field;
  if (required !== undefined && typeof required !== 'boolean') throw new Error(label + ' required 应为布尔值');
  if (type === 'string' || type === 'boolean') {
    if (options !== undefined || (fallback !== undefined && typeof fallback !== type)) {
      throw new Error(label + ' 应提供正确类型的默认值');
    }
    return;
  }
  if (!['choice', 'list', 'capabilities'].includes(type)) throw new Error(label + ' 包含无效字段类型 ' + type);
  const values = readCreationOptions(options, label);
  if (type === 'capabilities') assertIds([...values], label + ' options');
  if (fallback === undefined) return;
  const valid = type === 'choice' ? values.has(fallback) : Array.isArray(fallback) &&
    fallback.length === new Set(fallback).size && fallback.every(value => values.has(value));
  if (!valid) throw new Error(label + ' 默认值须来自选项');
}

function validateSharedCreationFields(shared, ownedIds, label) {
  label += ' sharedFields';
  assertFields(shared, ['backend', 'primaryColor', 'sidebarMode'], label);
  const { backend, primaryColor, sidebarMode } = shared;
  if (backend !== undefined) {
    assertFields(backend, ['preferWorkspaceBackend'], label + '.backend');
    if (backend.preferWorkspaceBackend !== undefined && typeof backend.preferWorkspaceBackend !== 'boolean') {
      throw new Error(label + '.backend.preferWorkspaceBackend 应为布尔值');
    }
  }
  if (primaryColor !== undefined && primaryColor !== true) throw new Error(label + '.primaryColor 应为 true');
  if (sidebarMode !== undefined) {
    assertFields(sidebarMode, ['when'], label + '.sidebarMode');
    validateCreationCondition(sidebarMode.when, label + '.sidebarMode');
  }
  const sharedIds = [...(backend ? backendFieldIds : []), ...(primaryColor ? ['primaryColor'] : []),
    ...(sidebarMode ? ['sidebarMode'] : [])];
  for (const id of sharedIds) {
    if (ownedIds.has(id)) throw new Error(label + ' 重复声明共用字段 ' + id);
  }
}

function readCreationForm(skill, relative, id, omitted) {
  const label = id + ' 的创建表单';
  const { file, form } = readSkillForm(skill, relative, label, omitted);
  assertFields(form, ['schemaVersion', 'title', 'targetPlatforms', 'sharedFields', 'fields', 'questions', 'notes',
    'requirePlatformsFor'], label);
  if (form.schemaVersion !== 1 || !Array.isArray(form.fields) ||
      (form.questions !== undefined && !Array.isArray(form.questions)) ||
      (form.notes !== undefined && !Array.isArray(form.notes))) {
    throw new Error(label + ' 应声明版本 1、字段及可选的需求问题和说明');
  }
  assertTitle(form.title, label + ' title');
  assertFields(form.targetPlatforms, ['label', 'options'], label + ' targetPlatforms');
  assertTitle(form.targetPlatforms.label, label + ' targetPlatforms label');
  const platformOptions = readCreationOptions(form.targetPlatforms.options, label + ' targetPlatforms');
  for (const value of platformOptions) {
    if (!/^[a-z][a-z0-9-]*$/u.test(value)) throw new Error(label + ' 无效的目标平台 ' + value);
  }
  const ids = new Set();
  const earlierFields = new Map();
  function validatePrompt(prompt, allowed) {
    assertFields(prompt, ['id', 'label', 'when', ...allowed], label);
    if (typeof prompt.id !== 'string' || !/^[a-z][a-zA-Z0-9]*$/u.test(prompt.id) || ids.has(prompt.id)) {
      throw new Error(label + ' 包含无效或重复的字段 ID ' + prompt.id);
    }
    ids.add(prompt.id);
    assertTitle(prompt.label, label + ' ' + prompt.id);
    validateCreationCondition(prompt.when, label + ' ' + prompt.id, earlierFields);
  }
  for (const field of form.fields) {
    validatePrompt(field, ['type', 'options', 'required', 'default', 'help']);
    if (field.help !== undefined) assertTitle(field.help, label + ' ' + field.id + ' help');
    validateCreationField(field, label + ' ' + field.id);
    earlierFields.set(field.id, field);
  }
  for (const question of form.questions ?? []) validatePrompt(question, []);
  for (const note of form.notes ?? []) assertTitle(note, label + '说明');
  if (form.sharedFields !== undefined) validateSharedCreationFields(form.sharedFields, ids, label);
  const { requirePlatformsFor = [] } = form;
  assertIds(requirePlatformsFor, label + ' requirePlatformsFor');
  const targets = new Set(form.targetPlatforms.options.flatMap(option => option.when?.capabilities ?? []));
  for (const capability of requirePlatformsFor) {
    if (!targets.has(capability)) throw new Error(label + ' 缺少对应的目标平台选项：' + capability);
  }
  return { ...form, requirePlatformsFor, file };
}

function readRoles(definitions, repository) {
  if (!Array.isArray(definitions) || !definitions.length) throw new Error('目录须登记角色');
  const roles = new Map();
  for (const item of definitions) {
    assertFields(item, ['id', 'title', 'skill', 'capabilities'], 'roles');
    const { id, title, skill, capabilities } = item;
    if (typeof id !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(id) || roles.has(id)) {
      throw new Error('角色 ID 无效或重复：' + id);
    }
    assertTitle(title, id);
    if (capabilities !== undefined) assertIds(capabilities, id + ' 的工作能力');
    roles.set(id, { id, title, skill: skillFile(harnessRoot, skill, id),
      ...(capabilities && { capabilities }),
      source: sourceLocation(repository, skill) });
  }
  return roles;
}

function readRepository(repository, file) {
  if (repository === undefined) return undefined;
  assertFields(repository, ['url', 'branch'], file + ' repository');
  const { url, branch } = repository;
  if (typeof url !== 'string' || !/^https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9_.-]+$/iu.test(url) ||
      url.endsWith('.git') || typeof branch !== 'string' ||
      !/^[a-z0-9][a-z0-9_.-]*(?:\/[a-z0-9][a-z0-9_.-]*)*$/iu.test(branch) ||
      branch.includes('..') || branch.endsWith('.') || branch.split('/').some(part => part.endsWith('.lock'))) {
    throw new Error(file + ' repository 应提供 GitHub 仓库主页和默认分支');
  }
  return { url, branch };
}

export function readHarnessRepository() {
  const { harnessRepository } = readBuiltInCatalog();
  const repository = readRepository(harnessRepository, catalogFile);
  if (!repository) throw new Error('catalog.json 缺少 harnessRepository 声明');
  return repository;
}

export function readPackRegistry() {
  const { externalPacks, builtInPacks } = readBuiltInCatalog();
  const reserved = new Set(builtInPacks.map(({ id }) => id));
  const entries = Object.entries(externalPacks);
  const creationOrders = new Map();
  for (const [id, entry] of entries) {
    if (!packName.test('bifang-skills-for-' + id) || reserved.has(id) || isRetiredPack(id)) {
      throw new Error('无效的远端能力包 ID：' + id);
    }
    assertFields(entry, ['url', 'branch', 'title', 'summary', 'keywords', 'creation'], id);
    if (entry.creation !== undefined) {
      // 创建入口只登记同步前展示所需的信息；成员后缀、布局、角色与互斥以 pack.json 为准。
      assertFields(entry.creation, ['order', 'adapter', 'label', 'description'], id + ' creation');
      assertIds([entry.creation.adapter], id + ' creation.adapter');
      if (!Number.isInteger(entry.creation.order) || entry.creation.order < 1) {
        throw new Error('无效的 creation.order：' + id);
      }
      if (creationOrders.has(entry.creation.order)) {
        throw new Error(`重复的 creation.order ${entry.creation.order}：${creationOrders.get(entry.creation.order)}、${id}`);
      }
      creationOrders.set(entry.creation.order, id);
    }
    if (entry.url === undefined || entry.branch === undefined) throw new Error('远端能力包须声明仓库和分支：' + id);
    readRepository({ url: entry.url, branch: entry.branch }, id);
  }
  return entries.map(([id, { url, branch }]) => ({ id, url, branch }));
}

export function readExternalPackIndex() {
  const { externalPacks } = readBuiltInCatalog();
  return Object.entries(externalPacks).map(([id, entry]) => ({
    id,
    url: entry.url,
    branch: entry.branch,
    title: entry.title ?? id,
    summary: entry.summary ?? '',
    keywords: entry.keywords ?? [],
    ...(entry.creation ? { creation: entry.creation } : {}),
  }));
}

function sourceLocation(repository, relative, commit) {
  const ref = commit ?? repository.branch;
  const file = relative.split('/').map(encodeURIComponent).join('/');
  return { repository, path: relative, ...(commit ? { commit } : {}),
    url: repository.url + '/blob/' + ref.split('/').map(encodeURIComponent).join('/') + '/' + file };
}

export function pinSourceLinks(markdown, sources = []) {
  return sources.reduce((content, { url, branch, commit }) =>
    content.replaceAll(url + '/blob/' + branch + '/', url + '/blob/' + commit + '/')
      .replaceAll(url + '/tree/' + branch + '/', url + '/tree/' + commit + '/'), markdown);
}

export function sourceReference(target, catalog) {
  const link = target.split('#', 1)[0];
  for (const { root, repository, commit } of catalog.packs) {
    if (!repository) continue;
    const refs = commit ? [commit, repository.branch] : [repository.branch];
    for (const ref of refs) {
      const sourceRoot = repository.url + '/blob/' + ref + '/';
      const treeRoot = repository.url + '/tree/' + ref + '/';
      const prefix = link.startsWith(sourceRoot) ? sourceRoot : link.startsWith(treeRoot) ? treeRoot : undefined;
      if (prefix === undefined) continue;
      const file = path.resolve(root, decodeURIComponent(link.slice(prefix.length)));
      const relative = path.relative(root, file);
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return undefined;
      return file;
    }
  }
  return undefined;
}

/** 能力包只提供数据和文件路径，读取地图时不执行包内代码。 */
export function readCatalog(directory, packSources, { requestedPacks, verifySource, verifiedCatalog } = {}) {
  const root = directory === undefined ? undefined : fs.realpathSync(directory);
  const { roles, builtInPacks, harnessRepository } = readBuiltInCatalog();
  const ownRepository = readRepository(harnessRepository, catalogFile);
  const managedIds = new Set(builtInPacks.map(pack => pack.id));
  const sources = builtInPacks.map(manifest => ({ id: manifest.id, packRoot: harnessRoot, file: catalogFile, manifest }));
  const revisions = new Map(packSources?.map(source => [source.id, source]));
  const available = new Set(packSources ? revisions.keys() : (root ? fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => packName.exec(entry.name)?.[1])
    .filter(id => id && !managedIds.has(id)) : []));
  function enqueue(id) {
    if (isRetiredPack(id) || !available.delete(id)) return;
    const revision = revisions.get(id);
    if (revision) verifySource?.(revision);
    if (verifiedCatalog) {
      const pack = verifiedCatalog.packs.find(p => p.id === id && p.commit === revision?.commit);
      if (!pack) throw new Error('能力包与已校验的目录不一致：' + id);
      sources.push({ id, pack });
      return;
    }
    const packRoot = ordinaryPackPath(root, 'bifang-skills-for-' + id, id);
    const file = ordinaryPackPath(packRoot, 'pack.json', id);
    sources.push({ id, packRoot, file, manifest: readJson(file), revision });
  }
  for (const id of requestedPacks ?? available) enqueue(id);

  const packs = [];
  const capabilities = new Map();
  // 处理完一个包再追加实际依赖，未选端的清单、表单和脚本均不打开。
  for (const { id, packRoot, file, manifest, revision, pack } of sources) {
    if (pack) {
      packs.push(pack);
      for (const key of pack.capabilities) {
        const item = verifiedCatalog.capabilities.get(key);
        capabilities.set(key, item);
        if (requestedPacks) for (const dependency of dependencyPacks(item)) enqueue(dependency);
      }
      continue;
    }
    assertFields(manifest, ['schemaVersion', 'id', 'title', 'repository', 'capabilities', 'scanProbes', 'developmentEnv'], file);
    const scanProbes = manifest.scanProbes === undefined ? undefined : readScanProbes(manifest.scanProbes, file + ' scanProbes');
    const developmentEnv = manifest.developmentEnv === undefined
      ? undefined : readDevelopmentEnv(manifest.developmentEnv, file + ' developmentEnv');
    if (manifest.schemaVersion !== 1 || manifest.id !== id ||
        !Array.isArray(manifest.capabilities) || !manifest.capabilities.length) {
      throw new Error(`${file} 应声明 schemaVersion 1、目录对应的 id 和至少一项能力`);
    }
    assertTitle(manifest.title, `${file} title`);
    const repository = file === catalogFile ? ownRepository : readRepository(manifest.repository, file);
    if (revision && (revision.url !== repository?.url || revision.branch !== repository.branch)) {
      throw new Error(id + ' 的 pack.json 仓库声明与 Harness 登记不一致');
    }
    const ids = [];
    for (const item of manifest.capabilities) {
      assertFields(item, ['id', 'title', 'phase', 'skill', 'hooks', 'projectEntry', 'memberSuffix', 'workspaceLayout',
        'workspaceRole', 'memberProjectId', 'supersedes', 'addWhenDetected', 'cargoBinary', 'cargoBinaryOf', 'omitFromDownstream', 'downstreamSkill', 'creationForm', 'packageForm', 'keywords',
        ...relationFields], file);
      if (item.projectEntry !== undefined && typeof item.projectEntry !== 'boolean') throw new Error('projectEntry 应为布尔值');
      if (item.addWhenDetected !== undefined && (!Array.isArray(item.addWhenDetected) || !item.addWhenDetected.length ||
          item.addWhenDetected.some(tech => typeof tech !== 'string' || !tech.trim()))) {
        throw new Error(item.id + ' 的 addWhenDetected 应为非空技术名称数组');
      }
      if (item.cargoBinary !== undefined) readCargoBinary(item.cargoBinary, item.id);
      if (item.cargoBinaryOf !== undefined && (item.cargoBinary !== undefined || typeof item.cargoBinaryOf !== 'string' ||
          packOf(item.cargoBinaryOf) !== manifest.id)) {
        throw new Error(item.id + ' 的 cargoBinaryOf 应指向同包内声明 cargoBinary 的适配器');
      }
      if (Boolean(item.projectEntry) !== (item.memberSuffix !== undefined) ||
          (item.memberSuffix !== undefined && (typeof item.memberSuffix !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(item.memberSuffix)))) {
        throw new Error(item.id + ' 的 projectEntry 须声明小写标识 memberSuffix，其他能力不得声明');
      }
      if (Boolean(item.projectEntry) !== (item.workspaceLayout !== undefined) ||
          (item.workspaceLayout !== undefined && !['flat', 'nested'].includes(item.workspaceLayout))) {
        throw new Error(item.id + ' 的 projectEntry 须声明 flat 或 nested 的 workspaceLayout，其他能力不得声明');
      }
      if (item.memberProjectId !== undefined && (!item.projectEntry || item.memberProjectId !== true)) {
        throw new Error(item.id + ' 的 memberProjectId 仅适用于 projectEntry 且须为 true');
      }
      if (item.supersedes !== undefined) {
        if (!item.projectEntry) throw new Error(item.id + ' 的 supersedes 仅适用于 projectEntry');
        assertIds(item.supersedes, item.id + ' supersedes');
      }
      if (item.workspaceRole !== undefined) {
        if (!item.projectEntry || item.workspaceRole !== 'backend') {
          throw new Error(item.id + ' 的 workspaceRole 仅适用于 projectEntry 且当前支持 backend');
        }
      }
      assertIds([item.id], file);
      if (!item.id.startsWith(`${manifest.id}.`) || capabilities.has(item.id)) {
        throw new Error(`${file} 的能力 ID 前缀不匹配或已重复：${item.id}`);
      }
      assertTitle(item.title, item.id);
      if (item.keywords !== undefined) {
        if (!Array.isArray(item.keywords) || new Set(item.keywords).size !== item.keywords.length) {
          throw new Error(item.id + ' 的 keywords 应为不重复的检索词数组');
        }
        for (const keyword of item.keywords) assertTitle(keyword, item.id + ' keyword');
      }
      if (!phases.includes(item.phase)) throw new Error(`${item.id} 的 phase 无效`);
      const relations = {};
      for (const field of relationFields) {
        const values = item[field] === undefined ? [] : item[field];
        assertIds(values, `${item.id} ${field}`);
        if (values.includes(item.id)) throw new Error(`${item.id} 的 ${field} 不能引用自身`);
        relations[field] = field === 'conflicts' ? values.filter(other => !isRetiredCapability(other)) : values;
      }
      const skill = skillFile(packRoot, item.skill, item.id);
      const hooks = item.hooks ?? {};
      assertFields(hooks, hookNames, item.id + ' hooks');
      const resolvedHooks = Object.fromEntries(Object.entries(hooks).map(([name, relative]) => {
        const hook = ordinaryPackPath(packRoot, relative, item.id + ' ' + name);
        if (!hook.endsWith('.mjs') || !fs.statSync(hook).isFile()) throw new Error(item.id + ' 的 hook 应为 .mjs 文件');
        return [name, hook];
      }));
      const omitFromDownstream = item.omitFromDownstream ?? [];
      if (!Array.isArray(omitFromDownstream)) throw new Error(item.id + ' omitFromDownstream 应为路径数组');
      for (const relative of omitFromDownstream) ordinaryPackPath(path.dirname(skill), relative, item.id);
      const downstreamSkill = item.downstreamSkill === undefined
        ? skill : ordinaryPackPath(path.dirname(skill), item.downstreamSkill, item.id);
      if (item.packageForm !== undefined && (!resolvedHooks.ship || item.phase !== 'deliver')) {
        throw new Error(item.id + ' 的打包表单须随交付阶段的 ship hook 登记');
      }
      if (item.projectEntry && entryHooks.some(name => !resolvedHooks[name])) {
        throw new Error(item.id + ' 作为项目适配器须登记 ' + entryHooks.join('、') + ' hook');
      }
      if (!item.projectEntry && (item.creationForm !== undefined || entryHooks.some(name => name !== 'initialize' && resolvedHooks[name]))) {
        throw new Error(item.id + ' 的创建表单、check 与 detect 仅适用于项目适配器');
      }
      const creationForm = item.creationForm === undefined
        ? undefined : readCreationForm(skill, item.creationForm, item.id, omitFromDownstream);
      const backendHookCount = backendHooks.filter(name => resolvedHooks[name]).length;
      if (backendHookCount !== (creationForm?.sharedFields?.backend ? backendHooks.length : 0)) {
        throw new Error(item.id + ' 声明后端共用字段时须同时登记 ' + backendHooks.join('、') + ' hook，反之亦然');
      }
      const packageForm = item.packageForm === undefined
        ? undefined : readPackageForm(skill, item.packageForm, item.id, omitFromDownstream);
      if (repository) {
        for (const [form, name] of [[creationForm, item.creationForm], [packageForm, item.packageForm]]) {
          if (form) form.source = sourceLocation(repository, path.posix.join(path.posix.dirname(item.skill), name), revision?.commit);
        }
      }
      capabilities.set(item.id, { ...item, ...relations, skill, pack: manifest.id, hooks: resolvedHooks,
        ...(developmentEnv && item.projectEntry ? { developmentEnv } : {}),
        omitFromDownstream, downstreamSkill, ...(creationForm ? { creationForm } : {}), ...(packageForm ? { packageForm } : {}),
        ...(repository ? { source: sourceLocation(repository, item.skill, revision?.commit) } : {}) });
      ids.push(item.id);
      if (requestedPacks && file !== catalogFile) {
        for (const pack of dependencyPacks(capabilities.get(item.id))) enqueue(pack);
      }
    }
    packs.push({ id: manifest.id, title: manifest.title, root: packRoot, capabilities: ids,
      builtIn: file === catalogFile, ...(scanProbes ? { scanProbes } : {}),
      ...(repository ? { repository } : {}), ...(revision ? { commit: revision.commit } : {}) });
  }
  packs.sort((a, b) => byCodeUnit(a.id, b.id));
  const loadedPacks = new Set(packs.map(pack => pack.id));
  return { packs, capabilities, roles: readRoles(roles, ownRepository),
    packSources: packSources?.filter(source => loadedPacks.has(source.id)), repository: ownRepository };
}

export function skillMetadata(capability, content) {
  const header = /^---\r?\n([\s\S]+?)\r?\n---(?:\r?\n|$)/u.exec(content)?.[1];
  const name = header?.match(/^name:\s*([a-z0-9-]+)\s*$/mu)?.[1];
  const value = header?.match(/^description:[ \t]*(.*(?:\r?\n[ \t]+[^\r\n]*)*)/mu)?.[1].trim();
  const description = value?.replace(/^[|>][-+]?(?:\r?\n|$)/u, '').trim().replace(/\s+/gu, ' ')
    .replace(/^(["'])(.*)\1$/u, '$2').trim();
  if (!name || name !== path.basename(path.dirname(capability.skill)) || !description) {
    throw new Error(`${capability.id} 的 SKILL.md 应声明与目录同名的 name 和有效 description`);
  }
  return { name, description };
}

function* skillReferences(markdown, catalog, capability) {
  const pack = catalog.packs.find(item => item.id === capability.pack);
  for (const [, url] of markdown.matchAll(/\]\(([^()\s]+)\)/gu)) {
    let file = sourceReference(url, catalog);
    if (!file && pack && !/^(?:#|[\\/]|[a-z][a-z0-9+.-]*:)/iu.test(url)) {
      const candidate = path.resolve(path.dirname(capability.skill), decodeURIComponent(url.split('#', 1)[0]));
      const relative = path.relative(pack.root, candidate);
      if (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) file = candidate;
    }
    if (file) yield [url, file];
  }
}

export function readSkill(capability, catalog) {
  const content = fs.readFileSync(capability.skill, 'utf8');
  const markdown = pinSourceLinks(content, catalog?.packSources);
  const resources = new Map();
  if (catalog) {
    for (const [url, file] of skillReferences(markdown, catalog, capability)) if (fs.existsSync(file)) resources.set(url, file);
  }
  return { ...skillMetadata(capability, content), content: markdown,
    ...(resources.size ? { resources: [...resources].map(([url, file]) => ({ url, file })) } : {}) };
}

export function checkReferences(catalog, owner, content) {
  for (const [url, file] of skillReferences(content, catalog, owner)) {
    if (!fs.existsSync(file)) throw new Error(owner.id + ' 引用了缺失的文件：' + url);
  }
}

export function discoverSkills(catalog, options) {
  return prepareDiscovery(catalog, options)(options.query);
}

export function prepareDiscovery(catalog, { pack, phase, includeUnsynced = false }) {
  const externalIndex = includeUnsynced ? readExternalPackIndex() : [];
  const installedIds = new Set(catalog.packs.map(item => item.id));
  if (pack !== undefined && !installedIds.has(pack) && !externalIndex.some(item => item.id === pack)) {
    throw new Error('未知能力包：' + pack);
  }
  if (phase !== undefined && !phases.includes(phase)) throw new Error('无效的阶段：' + phase);
  const entries = [];
  for (const { id, title, ...entry } of catalog.capabilities.values()) {
    if ((pack !== undefined && entry.pack !== pack) || (phase !== undefined && entry.phase !== phase)) continue;
    const { name, description } = readSkill({ id, ...entry });
    const keywords = entry.keywords ?? [];
    entries.push({ fields: [id, title, name, ...keywords], detail: description,
      item: { id, title, pack: entry.pack, phase: entry.phase, name, description, keywords,
        ...Object.fromEntries(relationFields.map(field => [field, entry[field]])),
        ...(entry.source ? { source: entry.source } : {}) } });
  }
  for (const entry of externalIndex) {
    if (installedIds.has(entry.id) || (pack !== undefined && entry.id !== pack)) continue;
    if (phase !== undefined && phase !== 'implement' && entry.creation) continue;
    const fields = [entry.id, entry.title, ...(entry.creation ? [entry.creation.adapter, entry.creation.label] : []),
      ...entry.keywords];
    const detail = entry.summary + ' ' + (entry.creation?.description ?? '');
    entries.push({ fields, detail, item: {
      id: entry.creation?.adapter ?? entry.id,
      title: entry.creation?.label ?? entry.title,
      pack: entry.id,
      description: entry.summary,
      keywords: entry.keywords,
      synced: false,
      syncCommand: 'node scripts/harness.mjs packs sync --pack ' + entry.id,
      source: { url: entry.url, branch: entry.branch },
    } });
  }
  const search = prepareSearch(entries);
  return (query = '') => search(query).sort((a, b) => Number(b.complete) - Number(a.complete) ||
    b.score - a.score || byCodeUnit(a.item.id, b.item.id)).map(({ item }) => item);
}

/** 未同步的能力包只能靠离线登记检索，包内声明的检索词须全部登记。 */
export function missingOfflineKeywords(catalog) {
  const offline = new Map(readExternalPackIndex().map(entry => [entry.id, new Set(entry.keywords)]));
  const missing = new Map();
  for (const { pack, keywords = [] } of catalog.capabilities.values()) {
    const words = keywords.filter(keyword => offline.has(pack) && !offline.get(pack).has(keyword));
    if (words.length) missing.set(pack, [...new Set([...(missing.get(pack) ?? []), ...words])]);
  }
  return missing;
}

/** 源工作区验收同时检查所有入口的可达性与互相引用。 */
export function validateCatalog(catalog) {
  const installedPacks = new Set(catalog.packs.map(pack => pack.id));
  const optionalPacks = new Set(readPackRegistry().map(pack => pack.id).filter(id => !installedPacks.has(id)));
  for (const role of catalog.roles.values()) {
    for (const id of role.capabilities ?? []) {
      if (!catalog.capabilities.has(id) && !optionalPacks.has(packOf(id))) {
        throw new Error(role.id + ' 的工作能力不存在：' + id);
      }
    }
  }
  const names = new Set();
  const registered = new Set();
  for (const entry of [...catalog.roles.values(), ...catalog.capabilities.values()]) {
    const { name, content } = readSkill(entry);
    if (names.has(name)) throw new Error(`Skill 名称重复：${name}`);
    names.add(name);
    registered.add(entry.skill);
    checkReferences(catalog, entry, content);
  }
  for (const capability of catalog.capabilities.values()) {
    if (capability.downstreamSkill !== capability.skill) {
      const content = fs.readFileSync(capability.downstreamSkill, 'utf8');
      skillMetadata(capability, content);
      checkReferences(catalog, { ...capability, skill: capability.downstreamSkill }, content);
    }
    if (capability.hooks.ship && !capability.packageForm) throw new Error(capability.id + ' 缺少打包指引表单');
    if (capability.creationForm) {
      const { fields, questions = [], targetPlatforms, sharedFields } = capability.creationForm;
      const options = [...targetPlatforms.options, ...fields.flatMap(field => field.options ?? [])];
      const referenced = [...fields, ...questions, ...options].flatMap(item => item.when?.capabilities ?? []);
      referenced.push(...(sharedFields?.sidebarMode?.when?.capabilities ?? []));
      referenced.push(...fields.filter(field => field.type === 'capabilities')
        .flatMap(field => field.options.map(option => option.value)));
      for (const id of referenced) {
        if (!catalog.capabilities.has(id) && !optionalPacks.has(packOf(id))) {
          throw new Error(capability.id + ' 的创建表单引用了缺失能力 ' + id);
        }
      }
    }
    for (const target of capability.packageForm?.targets ?? []) {
      for (const required of target.requires ?? []) {
        if (!catalog.capabilities.has(required)) {
          throw new Error(capability.id + ' 的打包目标 ' + target.value + ' 引用了缺失能力 ' + required);
        }
      }
    }
    for (const field of relationFields) {
      for (const id of capability[field]) {
        if (field === 'conflicts' && !installedPacks.has(packOf(id))) continue;
        if (!catalog.capabilities.has(id)) throw new Error(`${capability.id} 引用了缺失能力 ${id}`);
        if (field === 'conflicts' && !catalog.capabilities.get(id).conflicts.includes(capability.id)) {
          throw new Error(`${capability.id} 与 ${id} 的 conflicts 声明不对称`);
        }
      }
    }
  }
  for (const entry of readExternalPackIndex()) {
    if (!installedPacks.has(entry.id) || !entry.creation) continue;
    const adapter = catalog.capabilities.get(entry.creation.adapter);
    if (adapter && (!adapter.projectEntry || adapter.pack !== entry.id)) {
      throw new Error(`catalog.json 的 ${entry.id} 创建入口须指向该包的项目适配器`);
    }
  }
  for (const directory of new Set(catalog.packs.map(pack => pack.root))) {
    const root = path.join(directory, '.agents', 'skills');
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillDir = path.join(root, entry.name);
      const file = path.join(skillDir, 'SKILL.md');
      if (fs.existsSync(file) && !registered.has(file)) {
        throw new Error(`Skill 尚未登记：${file}`);
      }
      const vendorDir = path.join(skillDir, 'assets', 'vendor');
      if (fs.lstatSync(vendorDir, { throwIfNoEntry: false })?.isDirectory()) {
        for (const vendored of fs.readdirSync(vendorDir, { withFileTypes: true })) {
          const vendoredFile = path.join(vendorDir, vendored.name, 'SKILL.md');
          if (vendored.isDirectory() && fs.existsSync(vendoredFile) && !registered.has(vendoredFile)) {
            throw new Error(`Vendored Skill 尚未登记：${vendoredFile}`);
          }
        }
      }
    }
  }
}

export function renderMap(catalog, harnessRoot, { published = false } = {}) {
  const labels = { prepare: '准备', implement: '实施', verify: '验证', deliver: '交付' };
  const ids = values => values.length ? values.map(id => `\`${id}\``).join('、') : '—';
  const relativeLink = (root, file) => path.relative(root, file).split(path.sep).map(encodeURIComponent).join('/');
  const link = (file, pack) => pack?.repository
    ? pack.repository.url + '/blob/' + pack.repository.branch + '/' + relativeLink(pack.root, file)
    : relativeLink(harnessRoot, file);
  const lines = [
    '# 能力地图',
    '',
    '用 `node scripts/harness.mjs map --published --format markdown` 生成发布版，收录内置包和已登记的能力包。',
    '使用同级本地包时传 `--packs-dir <共同父目录>`。新建项目使用远端包时，用 `packs sync --pack <包 ID>` 同步所选能力包。多个包重复传入 `--pack`。查看全部远端能力时用 `packs sync`，按主题用 `discover --query <检索词>`。',
    '各端能力包声明原生构建命令和产物。Harness 通过 `build` 统一执行构建、验证和制品归档。Git、版本管理、测试验收和源码发布由对应能力包提供。',
    '按[工程与设计专项](' + sourceLocation(catalog.repository, 'WORKFLOWS.md').url +
      '#工程与设计专项)使用 `load --task` 加载 T01 至 T06 和 D01 至 D06。专项参考沿用已选能力，测试人员通过 `qa.verify` 取用例。',
    '项目适配器默认带入 `qa.verify`、`release.workflow`、`git.commits`、`git.cleanup`、`git.release`、`version.project` 和 `ui.identity`。选定一个或多个方案后，读取各所选端的创建表单。',
    '“前置”和“随附”会自动加载。“显式同选”需要写入选择。“互斥”按本次实际加载集合检查；多成员创建（--workspace-members）按单个成员分别检查。',
    '',
    '## 角色',
    '',
    '按 [角色与工作流程](' + sourceLocation(catalog.repository, 'WORKFLOWS.md').url +
      ') 使用 `load --role <ID>` 读取当前角色。',
    '',
    '| 角色 ID | Skill | 随角色加载 |',
    '| --- | --- | --- |',
  ];
  for (const role of catalog.roles.values()) lines.push(`| \`${role.id}\` | [${role.title}](${role.source.url}) | ${ids(role.capabilities ?? [])} |`);
  lines.push('');
  const registered = published && new Set(readPackRegistry().map(pack => pack.id));
  for (const pack of catalog.packs) {
    if (published && !pack.builtIn && !registered.has(pack.id)) continue;
    const heading = pack.repository ? `[${pack.title}](${pack.repository.url})` : pack.title;
    lines.push(`## ${heading}`, '',
      '| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |',
      '| --- | --- | --- | --- | --- | --- | --- |');
    for (const id of pack.capabilities) {
      const item = catalog.capabilities.get(id);
      const creation = item.creationForm ? ` · [创建表单](${link(item.creationForm.file, pack)})` : '';
      const packaging = item.packageForm ? ` · [表单](${link(item.packageForm.file, pack)})` : '';
      lines.push(`| \`${id}\` | [${item.title}](${link(item.skill, pack)})${creation}${packaging} | ${labels[item.phase]} | ${ids(item.requires)} | ${ids(item.includes)} | ${ids(item.requiresSelection)} | ${ids(item.conflicts)} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
