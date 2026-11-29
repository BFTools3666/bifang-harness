#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { readCatalog, readSkill, renderMap, validateCatalog } from './catalog.mjs';
import { orderCapabilities, planSelection, readSelection } from './selection.mjs';
import { createProject, manageProject, verifyProject } from './project-lifecycle.mjs';
import { prepareRelease, shipRelease } from './release-lifecycle.mjs';
import { finalizeProject, verificationSnapshot } from './finalize-project.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const string = { type: 'string' };
const multiple = { type: 'string', multiple: true };
const choice = { select: multiple, selection: string };
const rolePlan = { ...choice, focus: multiple, role: string };
const project = { root: string };
const commands = {
  map: { format: string },
  select: { select: multiple, out: string },
  plan: rolePlan,
  load: rolePlan,
  validate: { 'check-map': { type: 'boolean' } },
  create: { ...project, ...choice, request: string, apply: { type: 'boolean' } },
  verify: { ...project, snapshot: { type: 'boolean' } },
  finalize: { ...project, evidence: string, 'fallback-username': string, apply: string },
  prune: { ...project, ...choice, apply: string },
  upgrade: { ...project, ...choice, adopt: { type: 'boolean' }, apply: string },
  release: { ...project, request: string, apply: string },
  ship: { ...project, apply: string },
};
const help = `用法
  node scripts/harness.mjs map [--format json|markdown]
  node scripts/harness.mjs select [--select <id> ...] [--out <新文件>]
  node scripts/harness.mjs plan [--role <角色 ID>] [--select <id> ... | --selection <文件> [--focus <id> ...]]
  node scripts/harness.mjs load [--role <角色 ID>] [--select <id> ... | --selection <文件> [--focus <id> ...]]
  node scripts/harness.mjs validate [--check-map]
  node scripts/harness.mjs create --root <项目根> --request <项目JSON> --selection <能力JSON> [--apply]
  node scripts/harness.mjs verify --root <项目根> [--snapshot]
  node scripts/harness.mjs finalize --root <项目根> --evidence <文件> [--apply <摘要>]
  node scripts/harness.mjs prune --root <项目根> [--selection <能力JSON>] [--apply <摘要>]
  node scripts/harness.mjs upgrade --root <项目根> [--adopt --selection <能力JSON>] [--apply <摘要>]
  node scripts/harness.mjs release --root <项目根> --request <发布JSON> [--apply <摘要>]
  node scripts/harness.mjs ship --root <项目根> [--apply <摘要>]
各命令可用 --packs-dir <目录> 指定能力包所在目录。
`;

function json(value) {
  return JSON.stringify(value, null, 2) + '\n';
}

/** 先完成写入再原子建立目标，重复运行不会覆盖已确认的选择。 */
function createSelection(file, contents) {
  file = path.resolve(file);
  const temporary = fs.mkdtempSync(path.join(path.dirname(file), '.bifang-selection-'));
  try {
    const staged = path.join(temporary, 'selection.json');
    fs.writeFileSync(staged, contents, { mode: 0o644 });
    fs.linkSync(staged, file);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`选择文件已存在，请审阅后编辑：${file}`);
    throw error;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

async function run([command, ...args]) {
  if (!command || command === '--help') return help;
  if (!Object.hasOwn(commands, command)) throw new Error(`未知命令 ${command}\n${help}`);
  const { values } = parseArgs({
    args,
    options: { ...commands[command], 'packs-dir': string },
    allowPositionals: false,
  });
  const catalog = readCatalog(values['packs-dir'] ?? path.resolve(root, '..'));
  if (command === 'map') {
    if (!values.format || values.format === 'markdown') return renderMap(catalog, root);
    if (values.format !== 'json') throw new Error('--format 请选择 json 或 markdown');
    return json({ roles: [...catalog.roles.values()], packs: catalog.packs, capabilities: [...catalog.capabilities.values()] });
  }
  if (command === 'validate') {
    validateCatalog(catalog);
    orderCapabilities(catalog, catalog.capabilities.keys());
    if (values['check-map'] && fs.readFileSync(path.join(root, 'CAPABILITIES.md'), 'utf8') !== renderMap(catalog, root)) {
      throw new Error('CAPABILITIES.md 已过期，请重新生成能力地图');
    }
    return json({ roles: catalog.roles.size, packs: catalog.packs.length, capabilities: catalog.capabilities.size, valid: true });
  }
  if (values.selection !== undefined && values.select !== undefined) {
    throw new Error('--selection 与 --select 请选择一种');
  }
  if (values.focus && !values.selection) throw new Error('--focus 需要 --selection');
  const chosen = values.selection !== undefined ? readSelection(values.selection) : values.select;
  const lifecycle = { catalog, chosen, values, harnessRoot: root };
  if (command === 'create') return json(await createProject({ ...lifecycle, chosen: chosen ?? [] }));
  if (command === 'verify') return json(await (values.snapshot ? verificationSnapshot(lifecycle) : verifyProject(lifecycle)));
  if (command === 'finalize') return json(await finalizeProject(lifecycle));
  if (command === 'prune' || command === 'upgrade') return json(await manageProject(command, lifecycle));
  if (command === 'release') return json(await prepareRelease(lifecycle));
  if (command === 'ship') return json(await shipRelease(lifecycle));
  const plan = planSelection(catalog, chosen ?? [], values.focus);
  if (values.role !== undefined) {
    const role = catalog.roles.get(values.role);
    if (!role) throw new Error(`未知角色 ${values.role}，请查看能力地图`);
    plan.role = command === 'load' ? { ...role, ...readSkill(role) } : role;
  }
  if (command === 'select') {
    const contents = json({ schemaVersion: plan.schemaVersion, selected: plan.selected });
    if (values.out !== undefined) createSelection(values.out, contents);
    return contents;
  }
  if (command === 'load') {
    plan.steps = plan.steps.map(item => ({ ...item, ...readSkill(item) }));
  }
  return json(plan);
}

try {
  process.stdout.write(await run(process.argv.slice(2)));
} catch (error) {
  process.stderr.write(`bifang-harness: ${error.message}\n`);
  process.exitCode = 1;
}
