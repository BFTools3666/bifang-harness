import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { hook, importCapabilityScript, ordinaryPath, relativeInside, resolveRustAdapterBinding } from './lifecycle-io.mjs';
import { checkProjectFramework, monorepoMember } from './workspace-layout.mjs';

function versionPolicy(plan) {
  return importCapabilityScript(plan?.steps ?? [], 'version.project', 'scripts/project-version.mjs',
    '项目缺少 version.project，请核对能力计划');
}

export async function verifyReleaseVersion(value, plan) {
  return (await versionPolicy(plan)).verifyReleaseVersion(value);
}

export async function readProjectVersion(root, plan, stage = 'release') {
  const { summarizeProjectVersions } = await versionPolicy(plan);
  const readers = plan.steps.filter(step => step.hooks.version);
  const sources = await Promise.all(readers.map(async step => ({
    capability: step.id, version: await (await hook(step, 'version'))({ root, plan, stage }),
  })));
  return summarizeProjectVersions(sources);
}

export async function readNextVersion(root, plan, stage = 'release', sourceHead = 'HEAD') {
  const calculate = (await versionPolicy(plan)).calculateReleaseVersion;
  if (!calculate) throw new Error('请升级成员的 version.project 能力以计算下一版本');
  const { version: currentVersion } = await readProjectVersion(root, plan, stage);
  const workspace = monorepoMember(root);
  const libraries = checkProjectFramework(root).report.libraries;
  return calculate({ repositoryRoot: workspace?.root ?? root, member: workspace?.member, currentVersion, channel: stage,
    sourceHead, sharedPaths: libraries.map(item => item.path) });
}

const cargoPackage = /^\[package\][ \t]*(?:#[^\r\n]*)?\r?\n[\s\S]*?(?=^\[|(?![\s\S]))/mu;
const cargoVersion = /^([ \t]*)version[ \t]*=[ \t]*(["'])([^"'\r\n]+)\2([ \t]*(?:#[^\r\n]*)?)\r?$/mu;
const inheritedCargoVersion = /^([ \t]*)version(?:\s*\.\s*workspace\s*=\s*true|\s*=\s*\{\s*workspace\s*=\s*true\s*\})([ \t]*(?:#[^\r\n]*)?)\r?$/mu;

async function editAdoptedCargoVersions(root, plan, bindings, previous, next, edit) {
  const workspace = monorepoMember(root)?.root;
  const locks = new Map();
  for (const { manifestPath, workspaceRoot, member } of bindings) {
    if (member.version !== previous || (workspaceRoot !== workspace && !relativeInside(root, workspaceRoot))) {
      throw new Error('已接入的 Cargo 版本或工作区与预览不一致：' + manifestPath);
    }
    const names = locks.get(workspaceRoot) ?? new Set();
    if (names.has(member.name)) continue;
    names.add(member.name);
    locks.set(workspaceRoot, names);
    edit(root, manifestPath, source => {
      const section = cargoPackage.exec(source)?.[0];
      const version = section && cargoVersion.exec(section);
      if (version && [previous, next].includes(version[3])) {
        return source.replace(cargoPackage, table => table.replace(version[0],
          version[0].replace(version[2] + version[3] + version[2], version[2] + next + version[2])));
      }
      if (section && inheritedCargoVersion.test(section)) {
        // Limit the version change to the selected crate even when other crates inherit the same version.
        return source.replace(cargoPackage, table => table.replace(inheritedCargoVersion, (line, indent, suffix) =>
          indent + 'version = "' + next + '"' + suffix + (line.endsWith('\r') ? '\r' : '')));
      }
      throw new Error('无法定位已接入 Cargo 包的版本字段：' + manifestPath);
    });
  }
  const { updateWorkspaceLock } = await importCapabilityScript(plan.steps, 'rust.core', 'scripts/workspace.mjs',
    '缺少 Cargo 版本更新所需的 rust.core');
  for (const [directory, names] of locks) {
    const tracked = spawnSync('git', ['ls-files', '--', 'Cargo.lock'], { cwd: directory, encoding: 'utf8' });
    if (tracked.status !== 0) throw new Error('无法读取 Cargo.lock 跟踪状态：' + directory);
    if (tracked.stdout.trim()) edit(directory, 'Cargo.lock', source => {
      const pending = new Set(names);
      for (const block of source.split(/(?=^\[\[package\]\])/mu)) {
        if (/^source = /mu.test(block)) continue;
        const name = /^name = "([^"]+)"\r?$/mu.exec(block)?.[1];
        if (cargoVersion.exec(block)?.[3] === next) pending.delete(name);
      }
      return updateWorkspaceLock(source, pending, previous, next);
    });
  }
}

export async function planVersionEdits(root, plan, stage, currentVersion, expectedVersion) {
  if (currentVersion === expectedVersion) return [];
  const edits = new Map();
  function recordEdit(base, relative, transform, compose = false) {
    const file = ordinaryPath(base, relative);
    if (!fs.statSync(file).isFile()) throw new Error('版本源应为普通文件：' + relative);
    const before = fs.readFileSync(file);
    const existing = edits.get(file);
    const input = (compose && existing) ? existing.payload : before;
    const payload = Buffer.from(transform(input.toString('utf8')));
    if (payload.equals(input)) return;
    if (!compose && existing && !existing.payload.equals(payload)) throw new Error('版本编辑冲突：' + relative);
    edits.set(file, { path: path.relative(root, file).split(path.sep).join('/'), file, before, payload });
  }
  const editText = (relative, transform) => recordEdit(root, relative, transform);
  function editWorkspaceCargoLock(transform) {
    const workspace = monorepoMember(root);
    if (!workspace) throw new Error('仅已登记的 Monorepo 成员可以更新 Workspace 根 Cargo.lock');
    recordEdit(workspace.root, 'Cargo.lock', transform);
  }
  const { renderJsonVersion } = await versionPolicy(plan);
  const editJsonVersion = relative => renderJsonVersion(relative, { root, ordinaryPath, editText, currentVersion, expectedVersion });
  const bindings = [];
  for (const step of plan.steps.filter(item => item.hooks.version)) {
    const binding = resolveRustAdapterBinding(root, step, plan.steps);
    if (binding) {
      bindings.push(binding);
      continue;
    }
    if (!step.hooks.renderVersion) throw new Error(step.id + ' 缺少版本写入入口，请升级成员能力或先同步项目版本到 ' + expectedVersion);
    await (await hook(step, 'renderVersion'))({ root, plan, stage, currentVersion, expectedVersion,
      editText, editJsonVersion, editWorkspaceCargoLock });
  }
  if (bindings.length) await editAdoptedCargoVersions(root, plan, bindings, currentVersion, expectedVersion,
    (base, relative, transform) => recordEdit(base, relative, transform, true));
  if (!edits.size) throw new Error('未定位到可更新的项目版本源');
  return [...edits.values()];
}
