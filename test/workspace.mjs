import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCatalog, readPackRegistry } from '../scripts/catalog.mjs';
import { openPackCatalog, packCache } from '../scripts/pack-sources.mjs';
import { planWorkspaceMembers } from '../scripts/workspace-creation-plan.mjs';

export const engineFile = fileURLToPath(new URL('../scripts/harness.mjs', import.meta.url));
const directory = process.env.BIFANG_TEST_PACKS_DIR;

export function engineArgs(args) {
  if (!directory || args.includes('--packs-dir') || args.includes('--cache-dir')) return args;
  return [...args, '--packs-dir', path.resolve(directory)];
}

// 每次返回新实例：部分用例会改写 catalog（例如注入失败的 hook）。
export function testCatalog() {
  return directory ? readCatalog(directory) : openPackCatalog(packCache(), readPackRegistry());
}

// 只读查询共用一份 catalog，避免每次调用重新校验全部能力包。
let readOnlyCatalog;
const sharedCatalog = () => readOnlyCatalog ??= testCatalog();

export function packRoot(id) {
  return sharedCatalog().packs.find(pack => pack.id === id).root;
}

export function resource(id, relative) {
  const item = sharedCatalog().capabilities.get(id);
  return path.join(path.dirname(item.skill), relative);
}

/** 按各成员创建表单可选的平台，把平台列表拆成 Workspace 成员请求的 adapterPlatforms。 */
export function adapterPlatformsFor(selections, platforms) {
  const { members } = planWorkspaceMembers(sharedCatalog(), selections);
  return Object.fromEntries(members.map(({ adapter, steps }) => {
    const active = new Set(steps.map(step => step.id));
    const options = adapter.creationForm.targetPlatforms.options
      .filter(option => !option.when || option.when.capabilities.some(id => active.has(id))).map(option => option.value);
    return [adapter.pack, platforms.filter(platform => options.includes(platform))];
  }));
}
