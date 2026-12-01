import fs from 'node:fs';
import path from 'node:path';
import { hook, importCapabilityScript, ordinaryPath } from './lifecycle-io.mjs';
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

export async function planVersionEdits(root, plan, stage, currentVersion, expectedVersion) {
  if (currentVersion === expectedVersion) return [];
  const edits = new Map();
  function recordEdit(base, relative, transform) {
    const file = ordinaryPath(base, relative);
    if (!fs.statSync(file).isFile()) throw new Error('版本源应为普通文件：' + relative);
    const before = fs.readFileSync(file);
    const payload = Buffer.from(transform(before.toString('utf8')));
    if (payload.equals(before)) return;
    if (edits.has(file) && !edits.get(file).payload.equals(payload)) throw new Error('版本编辑冲突：' + relative);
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
  for (const step of plan.steps.filter(item => item.hooks.version)) {
    if (!step.hooks.renderVersion) throw new Error(step.id + ' 缺少版本写入入口，请升级成员能力或先同步项目版本到 ' + expectedVersion);
    await (await hook(step, 'renderVersion'))({ root, plan, stage, currentVersion, expectedVersion,
      editText, editJsonVersion, editWorkspaceCargoLock });
  }
  if (!edits.size) throw new Error('未定位到可更新的项目版本源');
  return [...edits.values()];
}
