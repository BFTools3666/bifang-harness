import { assertFields, assertIds, phases, readJson } from './catalog.mjs';

const phaseOrder = new Map(phases.map((phase, index) => [phase, index]));
export const releaseWorkflowId = 'release.workflow';
const projectDefaultCapabilities = ['git.release', 'ui.identity', 'version.project', releaseWorkflowId];

export function projectDefaultsFor() {
  return projectDefaultCapabilities;
}

export function canonicalCapabilityId(catalog, id) {
  return catalog.capabilities.has(id) ? id : catalog.aliases.get(id) ?? id;
}

export function readSelection(file) {
  const value = readJson(file);
  assertFields(value, ['schemaVersion', 'selected'], file);
  if (value.schemaVersion !== 1) throw new Error(`${file} 应声明 schemaVersion 1`);
  assertIds(value.selected, file);
  return value.selected;
}

function getCapability(catalog, id, owner) {
  const item = catalog.capabilities.get(id);
  if (!item) {
    const message = owner ? `${owner} 需要缺失的能力 ${id}` : `未知能力 ${id}，请查看能力地图`;
    throw new Error(message);
  }
  return item;
}

function orderedPrerequisites(item) {
  return [...item.requires, ...item.requiresSelection];
}

export function orderCapabilities(catalog, ids) {
  const finished = new Set();
  const stack = new Set();
  const ordered = [];

  function visit(id) {
    if (finished.has(id)) return;
    if (stack.has(id)) throw new Error(`能力前置成环：${[...stack, id].join(' → ')}`);
    const item = getCapability(catalog, id);
    stack.add(id);
    for (const dependency of orderedPrerequisites(item)) {
      const prerequisite = getCapability(catalog, dependency, id);
      if (phaseOrder.get(prerequisite.phase) > phaseOrder.get(item.phase)) {
        throw new Error(`${id} 的前置 ${dependency} 位于更晚的阶段`);
      }
      visit(dependency);
    }
    stack.delete(id);
    finished.add(id);
    ordered.push(item);
  }

  for (const id of [...ids].sort()) visit(id);
  return ordered.sort((left, right) => phaseOrder.get(left.phase) - phaseOrder.get(right.phase));
}

function activate(catalog, roots, selected, includeProjectDefaults = false) {
  const active = new Set(roots);
  for (const id of active) {
    const item = getCapability(catalog, id);
    if (includeProjectDefaults && item.projectEntry) {
      for (const dependency of projectDefaultsFor(catalog)) {
        getCapability(catalog, dependency, id);
        active.add(dependency);
      }
    }
    for (const dependency of item.requiresSelection) {
      if (!selected.has(dependency)) throw new Error(`${id} 要求显式同选 ${dependency}`);
    }
    for (const dependency of [...orderedPrerequisites(item), ...item.includes]) {
      getCapability(catalog, dependency, id);
      active.add(dependency);
    }
  }
  for (const id of [...active].sort()) {
    const item = getCapability(catalog, id);
    const conflict = [...item.conflicts].sort().find(other => active.has(other));
    if (conflict) throw new Error(`${id} 与 ${conflict} 互斥`);
  }
  return active;
}

/** 前置关系确定加载顺序。随附关系只展开选择，可以回指基础能力。 */
export function planSelection(catalog, selectedIds, focus = []) {
  assertIds(selectedIds, '能力选择');
  assertIds(focus, '本次关注能力');
  const canonicalId = id => canonicalCapabilityId(catalog, id);
  const selected = new Set(selectedIds.map(canonicalId));
  const focused = [...new Set(focus.map(canonicalId))];
  const active = activate(catalog, selected, selected, true);
  for (const id of focused) {
    if (!active.has(id)) throw new Error(`${id} 未启用，请先在能力选择中确认`);
  }
  const scoped = focused.length ? activate(catalog, focused, selected) : active;
  return {
    schemaVersion: 1,
    selected: [...selected],
    ...(focused.length ? { focus: focused } : {}),
    steps: orderCapabilities(catalog, scoped).map(item => ({ ...item, explicit: selected.has(item.id) })),
  };
}
