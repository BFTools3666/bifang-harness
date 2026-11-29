import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const phases = ['prepare', 'implement', 'verify', 'deliver'];
const packName = /^(?:bifang-skills-for-)([a-z0-9]+(?:-[a-z0-9]+)*)$/u;
const capabilityId = /^[a-z0-9]+(?:-[a-z0-9]+)*\.[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const relationFields = ['requires', 'includes', 'requiresSelection', 'conflicts'];
const hookNames = ['initialize', 'check', 'version', 'ship'];
const harnessRoot = fs.realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const catalogFile = fileURLToPath(new URL('./catalog.json', import.meta.url));

export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${file} 读取失败：${error.message}`, { cause: error });
  }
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
  const resolved = fs.realpathSync(file);
  const inside = path.relative(root, resolved);
  if (inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside) || !fs.statSync(resolved).isFile()) {
    throw new Error(`${id} 的 Skill 必须是包内的普通文件：${file}`);
  }
  return file;
}

function readPackageForm(skill, relative, id, omitted) {
  const label = id + ' 的打包表单';
  if (typeof relative !== 'string' || !/^references\/[a-z0-9-]+\.json$/u.test(relative) ||
      omitted.some(name => relative === name || relative.startsWith(name + '/'))) {
    throw new Error(label + ' 应为可随 Skill 装入下游的 references/*.json 文件');
  }
  const file = ordinaryPackPath(path.dirname(skill), relative, label);
  if (!fs.statSync(file).isFile()) throw new Error(label + ' 应为普通文件');
  const form = readJson(file);
  assertFields(form, ['schemaVersion', 'title', 'targetPrompt', 'targets', 'confirmations'], label);
  if (form.schemaVersion !== 1 || !Array.isArray(form.targets) || !Array.isArray(form.confirmations) ||
      !form.confirmations.length) throw new Error(label + ' 应声明版本 1、目标和待核对项');
  assertTitle(form.title, label);
  assertTitle(form.targetPrompt, label);
  const targets = new Set();
  for (const target of form.targets) {
    const keys = ['value', 'label', 'workflow', 'guidance'];
    assertFields(target, keys, label + '目标');
    for (const key of keys) assertTitle(target[key], label + ' ' + key);
    if (targets.has(target.value) || !['ship', 'project'].includes(target.workflow)) {
      throw new Error(label + ' 目标值须唯一，且工作流须为 ship 或 project');
    }
    targets.add(target.value);
  }
  if (!form.targets.some(target => target.workflow === 'ship')) throw new Error(label + ' 须提供可供 ship 使用的目标');
  for (const item of form.confirmations) assertTitle(item, label + '待核对项');
  return { ...form, file };
}

function readRoles(definitions) {
  if (!Array.isArray(definitions) || !definitions.length) throw new Error('目录须登记角色');
  const roles = new Map();
  for (const item of definitions) {
    assertFields(item, ['id', 'title', 'skill'], 'roles');
    const { id, title, skill } = item;
    if (typeof id !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(id) || roles.has(id)) {
      throw new Error('角色 ID 无效或重复：' + id);
    }
    assertTitle(title, id);
    roles.set(id, { id, title, skill: skillFile(harnessRoot, skill, id) });
  }
  return roles;
}

function readRepository(repository, file) {
  if (repository === undefined) return undefined;
  assertFields(repository, ['url', 'branch'], file + ' repository');
  const { url, branch } = repository;
  if (typeof url !== 'string' || !/^https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9_.-]+$/iu.test(url) ||
      typeof branch !== 'string' || !/^[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*$/iu.test(branch)) {
    throw new Error(file + ' repository 应提供 GitHub 仓库主页和默认分支');
  }
  return { url, branch };
}

/** 能力包只提供数据和文件路径，读取地图时不执行包内代码。 */
export function readCatalog(directory) {
  const root = fs.realpathSync(directory);
  const { roles, builtInPacks, disabledPacks, capabilityAliases } = readJson(catalogFile);
  const aliases = new Map(Object.entries(capabilityAliases ?? {}));
  assertIds([...aliases.keys()], '能力别名');
  assertIds([...new Set(aliases.values())], '能力别名目标');
  const managedIds = new Set([...disabledPacks, ...builtInPacks.map(pack => pack.id)]);
  const sources = builtInPacks.map(manifest => ({ id: manifest.id, packRoot: harnessRoot, file: catalogFile, manifest }));
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const match = packName.exec(entry.name);
    if (!match || !entry.isDirectory() || managedIds.has(match[1])) continue;
    const packRoot = path.join(root, entry.name);
    const file = path.join(packRoot, 'pack.json');
    sources.push({ id: match[1], packRoot, file, manifest: readJson(file) });
  }

  const packs = [];
  const capabilities = new Map();
  for (const { id, packRoot, file, manifest } of sources.sort((a, b) => a.id.localeCompare(b.id))) {
    assertFields(manifest, ['schemaVersion', 'id', 'title', 'repository', 'capabilities'], file);
    if (manifest.schemaVersion !== 1 || manifest.id !== id ||
        !Array.isArray(manifest.capabilities) || !manifest.capabilities.length) {
      throw new Error(`${file} 应声明 schemaVersion 1、目录对应的 id 和至少一项能力`);
    }
    assertTitle(manifest.title, `${file} title`);
    const repository = readRepository(manifest.repository, file);
    const ids = [];
    for (const item of manifest.capabilities) {
      assertFields(item, ['id', 'title', 'phase', 'skill', 'hooks', 'projectEntry', 'omitFromDownstream', 'downstreamSkill',
        'packageForm', ...relationFields], file);
      if (item.projectEntry !== undefined && typeof item.projectEntry !== 'boolean') throw new Error('projectEntry 应为布尔值');
      assertIds([item.id], file);
      if (!item.id.startsWith(`${manifest.id}.`) || capabilities.has(item.id)) {
        throw new Error(`${file} 的能力 ID 前缀不匹配或已重复：${item.id}`);
      }
      assertTitle(item.title, item.id);
      if (!phases.includes(item.phase)) throw new Error(`${item.id} 的 phase 无效`);
      const relations = {};
      for (const field of relationFields) {
        const values = item[field] === undefined ? [] : item[field];
        assertIds(values, `${item.id} ${field}`);
        if (values.includes(item.id)) throw new Error(`${item.id} 的 ${field} 不能引用自身`);
        relations[field] = values;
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
      const packageForm = item.packageForm === undefined
        ? undefined : readPackageForm(skill, item.packageForm, item.id, omitFromDownstream);
      capabilities.set(item.id, { ...item, ...relations, skill, pack: manifest.id, hooks: resolvedHooks,
        omitFromDownstream, downstreamSkill, ...(packageForm ? { packageForm } : {}) });
      ids.push(item.id);
    }
    packs.push({ id: manifest.id, title: manifest.title, root: packRoot, capabilities: ids,
      ...(repository ? { repository } : {}) });
  }
  return { packs, capabilities, roles: readRoles(roles), aliases };
}

export function readSkill(capability) {
  const content = fs.readFileSync(capability.skill, 'utf8');
  const header = /^---\r?\n([\s\S]+?)\r?\n---(?:\r?\n|$)/u.exec(content)?.[1];
  const name = header?.match(/^name:\s*([a-z0-9-]+)\s*$/mu)?.[1];
  if (!name || name !== path.basename(path.dirname(capability.skill)) ||
      !/^description:[ \t]*\S/mu.test(header)) {
    throw new Error(`${capability.id} 的 SKILL.md 应声明与目录同名的 name 和有效 description`);
  }
  return { name, content };
}

/** 源工作区验收同时检查所有入口的可达性与互相引用。 */
export function validateCatalog(catalog) {
  const installedPacks = new Set(catalog.packs.map(pack => pack.id));
  for (const [alias, target] of catalog.aliases) {
    if (catalog.aliases.has(target) || (installedPacks.has(target.split('.')[0]) && !catalog.capabilities.has(target))) {
      throw new Error(`无效的能力别名 ${alias} → ${target}`);
    }
  }
  const names = new Set();
  const registered = new Set();
  for (const entry of [...catalog.roles.values(), ...catalog.capabilities.values()]) {
    const { name } = readSkill(entry);
    if (names.has(name)) throw new Error(`Skill 名称重复：${name}`);
    names.add(name);
    registered.add(entry.skill);
  }
  for (const capability of catalog.capabilities.values()) {
    if (capability.hooks.ship && !capability.packageForm) throw new Error(capability.id + ' 缺少打包指引表单');
    for (const field of relationFields) {
      for (const id of capability[field]) {
        if (field === 'conflicts' && !installedPacks.has(id.split('.')[0])) continue;
        if (!catalog.capabilities.has(id)) throw new Error(`${capability.id} 引用了缺失能力 ${id}`);
      }
    }
  }
  for (const directory of new Set(catalog.packs.map(pack => pack.root))) {
    const root = path.join(directory, '.agents', 'skills');
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      const file = path.join(root, entry.name, 'SKILL.md');
      if (entry.isDirectory() && fs.existsSync(file) && !registered.has(file)) {
        throw new Error(`Skill 尚未登记：${file}`);
      }
    }
  }
}

export function renderMap(catalog, harnessRoot) {
  const labels = { prepare: '准备', implement: '实施', verify: '验证', deliver: '交付' };
  const ids = values => values.length ? values.map(id => `\`${id}\``).join('、') : '—';
  const relativeLink = (root, file) => path.relative(root, file).split(path.sep).map(encodeURIComponent).join('/');
  const link = (file, pack) => pack?.repository
    ? pack.repository.url + '/blob/' + pack.repository.branch + '/' + relativeLink(pack.root, file)
    : relativeLink(harnessRoot, file);
  const lines = [
    '# 能力地图',
    '',
    '本页由 `node scripts/harness.mjs map --format markdown` 生成。',
    '项目适配器默认带入 `git.commits`、`git.release` 和 `ui.identity`。各端的打包能力随适配器加载。',
    '“前置”和“随附”会自动加载。“显式同选”需要写入选择。“互斥”按本次实际加载集合检查。',
    '',
    '## 角色',
    '',
    '按 [角色与工作流程](WORKFLOWS.md) 使用 `load --role <ID>` 读取当前角色。',
    '',
    '| 角色 ID | Skill |',
    '| --- | --- |',
  ];
  for (const role of catalog.roles.values()) lines.push(`| \`${role.id}\` | [${role.title}](${link(role.skill)}) |`);
  lines.push('');
  for (const pack of catalog.packs) {
    const heading = pack.repository ? `[${pack.title}](${pack.repository.url})` : pack.title;
    lines.push(`## ${heading}`, '',
      '| 能力 | 实施入口 | 阶段 | 前置 | 随附 | 显式同选 | 互斥 |',
      '| --- | --- | --- | --- | --- | --- | --- |');
    for (const id of pack.capabilities) {
      const item = catalog.capabilities.get(id);
      const form = item.packageForm ? ` · [表单](${link(item.packageForm.file, pack)})` : '';
      lines.push(`| \`${id}\` | [${item.title}](${link(item.skill, pack)})${form} | ${labels[item.phase]} | ${ids(item.requires)} | ${ids(item.includes)} | ${ids(item.requiresSelection)} | ${ids(item.conflicts)} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
