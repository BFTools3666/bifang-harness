import { assertIds } from './catalog.mjs';
import { canonicalCapabilityId, orderCapabilities, planSelection, projectDefaultsFor } from './selection.mjs';

// 仅用于兼容未升级 pack.json 的旧版远端缓存。
const legacyMemberSuffixes = new Map([
  ['nsh', 'nsh'],
  ['tauri', 'tauri'],
  ['go-server', 'server'],
  ['react-web', 'web'],
  ['plasmo-extension', 'extension'],
]);

function memberSuffixFor(adapter) {
  return adapter.memberSuffix ?? legacyMemberSuffixes.get(adapter.pack);
}

export function planWorkspaceMembers(catalog, chosen = []) {
  assertIds(chosen, '能力选择');
  const selected = [...new Set(chosen.map(id => canonicalCapabilityId(catalog, id)))];
  const choices = selected.map(id => {
    const capability = catalog.capabilities.get(id);
    if (!capability) throw new Error(`未知能力 ${id}，请查看能力地图`);
    return { capability, prerequisites: orderCapabilities(catalog, [id]) };
  });

  const adapters = new Map();
  for (const { capability, prerequisites } of choices) {
    for (const adapter of prerequisites) {
      if (adapter.pack !== capability.pack || !adapter.projectEntry || !adapter.hooks.initialize || !adapter.hooks.check) continue;
      const existing = adapters.get(adapter.pack);
      if (existing && existing.id !== adapter.id) throw new Error(`同一 Workspace 成员不能选择多个 ${adapter.pack} 适配器`);
      if (!memberSuffixFor(adapter)) throw new Error(`Workspace 没有为 ${adapter.id} 定义成员目录后缀`);
      adapters.set(adapter.pack, adapter);
    }
  }
  if (!adapters.size) throw new Error('请选择一个有创建入口的框架能力');

  const sharedPacks = new Set(catalog.packs.filter(pack => pack.builtIn).map(pack => pack.id));
  for (const step of orderCapabilities(catalog, projectDefaultsFor(catalog))) sharedPacks.add(step.pack);
  const assigned = new Set();
  const members = [...adapters.values()].map(adapter => {
    const relevantPacks = new Set(choices.filter(({ capability }) => capability.pack === adapter.pack)
      .flatMap(({ prerequisites }) => prerequisites.map(step => step.pack)));
    const memberSelection = choices.filter(({ capability: { pack } }) => sharedPacks.has(pack) ||
      (adapters.has(pack) ? pack === adapter.pack : relevantPacks.has(pack)))
      .map(({ capability: { id } }) => id);
    for (const id of memberSelection) assigned.add(id);
    const { selected, steps } = planSelection(catalog, memberSelection);
    const otherAdapter = steps.find(step => step.projectEntry && step.id !== adapter.id);
    if (otherAdapter) throw new Error(`${adapter.id} 的 Workspace 成员不能同时启用 ${otherAdapter.id}`);
    return { adapter, selected, steps, suffix: memberSuffixFor(adapter) };
  });
  const unused = selected.filter(id => !assigned.has(id));
  if (unused.length) throw new Error('这些能力不适用于已选择的 Workspace 成员：' + unused.join('、'));

  const explicit = new Set(selected);
  const active = new Set(members.flatMap(({ steps }) => steps.map(({ id }) => id)));
  const steps = orderCapabilities(catalog, active).map(step => ({ ...step, explicit: explicit.has(step.id) }));
  return { selected, steps, members };
}
