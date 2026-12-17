import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ordinaryPath, sha256 } from './lifecycle-io.mjs';

const named = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(value);
const nonempty = value => typeof value === 'string' && !!value.trim();
function names(items) {
  return Array.isArray(items) && items.every(named) && new Set(items).size === items.length;
}

// The manifest supplies data, never a shell command. Read each patch once for both hashing and trial.
export function patchPlan(filename, framework, target) {
  if (!framework?.targets.includes(target)) throw new Error('框架补丁目标无效或能力包未提供补丁协议');
  const file = path.resolve(filename);
  const dir = path.dirname(file);
  if (!fs.lstatSync(file).isFile()) throw new Error('补丁清单须为普通文件');
  const bytes = fs.readFileSync(file);
  const manifest = JSON.parse(bytes);
  if (manifest?.schemaVersion !== 1 || !Array.isArray(manifest.patches) || !manifest.patches.length) {
    throw new Error('需要 schemaVersion 1 及非空 patches');
  }
  const entries = new Map();
  const seen = new Set();
  for (const item of manifest.patches) {
    if (!named(item?.id) || entries.has(item.id) || !named(item.component) ||
        !names(item.targets) || !item.targets.length || item.targets.some(t => !framework.targets.includes(t)) ||
        !names(item.dependsOn) || !names(item.supportedVersions) || !item.supportedVersions.length ||
        ![item.reason, item.verification, item.retirementCondition].every(nonempty) ||
        (item.upstreamReference !== undefined && !nonempty(item.upstreamReference))) {
      throw new Error('补丁登记缺失、无效或 ID 重复：' + item?.id);
    }
    if (item.sourceRevision !== framework.revision || !item.supportedVersions.includes(framework.version)) {
      throw new Error('补丁版本或来源提交不匹配，需复测或退役：' + item.id);
    }
    if (!nonempty(item.file) || !item.file.endsWith('.patch') || !item.file.split('/').every(named)) {
      throw new Error('补丁只允许清单目录内的相对路径');
    }
    const patch = ordinaryPath(dir, item.file);
    if (!fs.lstatSync(patch).isFile()) throw new Error('补丁须为普通文件');
    const data = fs.readFileSync(patch);
    if (!data.length || sha256(data) !== item.sha256 || seen.has(item.sha256)) {
      throw new Error('补丁摘要不符或重复：' + item.id);
    }
    seen.add(item.sha256);
    entries.set(item.id, { item, data });
  }

  // A dependent's dependsOn array must not reorder peers in the manifest.
  const visiting = new Set();
  function level(id) {
    const row = entries.get(id);
    if (row.level !== undefined) return row.level;
    if (visiting.has(id)) throw new Error('补丁依赖成环：' + id);
    visiting.add(id);
    let depth = 0;
    for (const parent of row.item.dependsOn) {
      const prior = entries.get(parent);
      if (!prior || row.item.targets.some(t => !prior.item.targets.includes(t))) {
        throw new Error('补丁依赖缺失或未覆盖同一目标：' + parent);
      }
      depth = Math.max(depth, level(parent) + 1);
    }
    visiting.delete(id);
    row.level = depth;
    return depth;
  }
  for (const id of entries.keys()) level(id);
  const ordered = [...entries.values()].filter(row => row.item.targets.includes(target))
    .sort((a, b) => a.level - b.level);
  const patches = ordered.map(({ item: { id, component, sha256 } }) => ({ id, component, sha256 }));
  const evidence = { manifestSha256: sha256(bytes), sourceRevision: framework.revision, version: framework.version, target, patches };
  return { evidence, contents: ordered.map(row => row.data) };
}

// Stage only the ordered, already verified bytes in the private build directory.
export function stagePatches(root, scratch, framework, target, env) {
  const manifest = path.join(root, 'framework-patches.json');
  if (!fs.lstatSync(manifest, { throwIfNoEntry: false })) return;
  const { evidence, contents } = patchPlan(manifest, framework, target);
  if (!contents.length) return;
  const dir = path.join(scratch, 'patches');
  fs.mkdirSync(dir);
  contents.forEach((bytes, i) => fs.writeFileSync(path.join(dir, i + '.patch'), bytes, { flag: 'wx' }));
  env.BIFANG_PATCH_MANIFEST = manifest;
  env.BIFANG_PATCH_PLAN = path.join(dir, 'plan.json');
  env.BIFANG_PATCH_RECEIPT = path.join(scratch, 'patch-receipt.json');
  fs.writeFileSync(env.BIFANG_PATCH_PLAN, JSON.stringify(evidence), { flag: 'wx' });
  return evidence;
}

export function reportedPatches(file, expected) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error('构建缺少实际应用的补丁回执');
  const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!isDeepStrictEqual(expected, receipt)) throw new Error('构建补丁回执与本次计划不匹配');
  return { ...expected, status: 'reported' };
}
