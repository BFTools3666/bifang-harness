import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { readCatalog, readHarnessRepository, readPackRegistry, validateCatalog } from './catalog.mjs';
import { digest, ordinaryPath, projectRoot, relativeInside, sha256 } from './lifecycle-io.mjs';
import { readLayer } from './managed-layer.mjs';
import { currentSources, gitOptions, openPackCatalog, packCache, packStatus, remoteHead, syncPacks, syncScopedPacks } from './pack-sources.mjs';
import { auditTargetCompliance } from './project-compliance.mjs';
import { upgradeProject, verifyProject } from './project-lifecycle.mjs';
import { scanProject } from './project-scan.mjs';
import { scanSourcePolicy } from './script-policy.mjs';
import { orderCapabilities } from './selection.mjs';
import { checkProjectFramework, parentWorkspace, workspaceAt, workspaceFiles, workspaceLock, workspaceRuntimeFiles } from './workspace-layout.mjs';
import { resolveWorkspaceProjects } from './workspace-runner.mjs';

/** Updated Harness and pack sources must pass the same script policy as validate. */
function assertSourcePolicy(harnessRoot, catalog) {
  const { cargoOverrides } = scanSourcePolicy([harnessRoot, ...catalog.packs.map(pack => pack.root)]);
  const locations = cargoOverrides.map(item => `${item.file}:${item.line} (${item.reason})`);
  if (locations.length) throw new Error('能力包或 Harness 私自修改 Rust 构建目录：' + locations.join('；'));
}

const runGit = promisify(execFile);
const oid = /^[a-f0-9]{40}$/u;
const blockingRepoStatuses = new Set(['dirty', 'branch-mismatch', 'unreachable', 'non-git']);

function gitIn(directory, ...args) {
  return runGit('git', ['-C', directory, ...args], gitOptions);
}

function normalizeGitUrl(url) {
  return typeof url === 'string' ? url.trim().replace(/\/+$/u, '').replace(/\.git$/iu, '').toLowerCase() : '';
}

async function isAncestor(directory, ancestor, descendant) {
  try {
    await gitIn(directory, 'cat-file', '-e', ancestor + '^{commit}');
    await gitIn(directory, 'merge-base', '--is-ancestor', ancestor, descendant);
    return true;
  } catch {
    return false;
  }
}

export async function inspectGitRepo(directory, repository, extra = {}) {
  const { url, branch } = repository;
  const entry = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!entry) {
    try {
      const latest = await remoteHead(url, branch);
      return { ...extra, directory, url, branch, installed: null, latest, status: 'missing' };
    } catch (error) {
      return { ...extra, directory, url, branch, installed: null, latest: null, status: 'unreachable',
        error: error.stderr?.trim() || error.message };
    }
  }
  if (!entry.isDirectory()) {
    return { ...extra, directory, url, branch, installed: null, latest: null, status: 'non-git',
      error: '目标路径不是普通目录' };
  }
  let topLevel;
  try {
    const inside = (await gitIn(directory, 'rev-parse', '--is-inside-work-tree')).stdout.trim();
    topLevel = (await gitIn(directory, 'rev-parse', '--show-toplevel')).stdout.trim();
    if (inside !== 'true' || fs.realpathSync.native(topLevel) !== fs.realpathSync.native(directory)) {
      return { ...extra, directory, url, branch, installed: null, latest: null, status: 'non-git',
        error: '目录不是独立的 Git 仓库根' };
    }
  } catch {
    return { ...extra, directory, url, branch, installed: null, latest: null, status: 'non-git',
      error: '目录不是独立的 Git 仓库根' };
  }
  let installed;
  try {
    installed = (await gitIn(directory, 'rev-parse', '--verify', 'HEAD')).stdout.trim();
    if (!oid.test(installed)) throw new Error('无效的 HEAD 提交');
  } catch (error) {
    return { ...extra, directory, url, branch, installed: null, latest: null, status: 'non-git',
      error: error.stderr?.trim() || error.message };
  }
  let currentBranch = null;
  try {
    currentBranch = (await gitIn(directory, 'symbolic-ref', '--quiet', '--short', 'HEAD')).stdout.trim() || null;
  } catch { /* detached HEAD */ }
  const porcelain = (await gitIn(directory, 'status', '--porcelain=v1', '--untracked-files=all')).stdout.trimEnd();
  const dirty = Boolean(porcelain);
  const dirtyFiles = dirty ? porcelain.split(/\r?\n/u).map(line => line.slice(3)).slice(0, 20) : [];

  let latest;
  try {
    latest = await remoteHead(url, branch);
  } catch (error) {
    return { ...extra, directory, url, branch, installed, currentBranch, dirty,
      ...(dirty ? { dirtyFiles } : {}), latest: null, status: 'unreachable',
      error: error.stderr?.trim() || error.message };
  }
  if (installed === latest) {
    return { ...extra, directory, url, branch, installed, latest, currentBranch, dirty,
      ...(dirty ? { dirtyFiles } : {}), ...(currentBranch !== branch ? { branchMismatch: true } : {}), status: 'current' };
  }
  if (await isAncestor(directory, latest, 'HEAD')) {
    return { ...extra, directory, url, branch, installed, latest, currentBranch, dirty,
      ...(dirty ? { dirtyFiles } : {}), ...(currentBranch !== branch ? { branchMismatch: true } : {}), status: 'ahead' };
  }
  if (dirty) {
    return { ...extra, directory, url, branch, installed, latest, currentBranch, dirty, dirtyFiles,
      status: 'dirty', error: '工作区存在未提交改动，无法安全替换' };
  }
  if (currentBranch !== branch) {
    return { ...extra, directory, url, branch, installed, latest, currentBranch, dirty: false,
      status: 'branch-mismatch', error: '当前位于 ' + (currentBranch ?? '分离 HEAD') + '，与登记分支 ' + branch + ' 不一致' };
  }
  return { ...extra, directory, url, branch, installed, latest, currentBranch, dirty: false, status: 'update-available' };
}

async function applyGitRepoUpdate(directory, inspection) {
  const { url, branch, installed, latest, status } = inspection;
  if (status === 'missing') {
    const parent = path.dirname(directory);
    fs.mkdirSync(parent, { recursive: true });
    const stage = fs.mkdtempSync(path.join(parent, '.bifang-pack-clone-'));
    try {
      const target = path.join(stage, path.basename(directory));
      await runGit('git', ['init', '--quiet', '--initial-branch=' + branch, target], gitOptions);
      await gitIn(target, 'remote', 'add', 'origin', url);
      await gitIn(target, 'fetch', '--quiet', '--no-tags', 'origin', 'refs/heads/' + branch + ':refs/remotes/origin/' + branch);
      const fetched = (await gitIn(target, 'rev-parse', '--verify', 'refs/remotes/origin/' + branch)).stdout.trim();
      if (latest && fetched !== latest) throw new Error('上游提交在预览后发生变化，请重新运行 self-update 预览');
      await gitIn(target, '-c', 'core.autocrlf=false', 'checkout', '--quiet', '-B', branch, 'refs/remotes/origin/' + branch);
      await gitIn(target, 'branch', '--quiet', '--set-upstream-to=origin/' + branch, branch);
      fs.renameSync(target, directory);
      return { status: 'cloned', before: null, after: fetched };
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }
  if (status !== 'update-available') return { status, before: installed, after: installed };

  const currentHead = (await gitIn(directory, 'rev-parse', '--verify', 'HEAD')).stdout.trim();
  if (installed && currentHead !== installed) throw new Error('本地提交在预览后发生变化，请重新运行 self-update 预览');
  let currentBranch = null;
  try {
    currentBranch = (await gitIn(directory, 'symbolic-ref', '--quiet', '--short', 'HEAD')).stdout.trim() || null;
  } catch { /* detached HEAD */ }
  if (currentBranch !== branch) throw new Error('当前分支已变化，无法安全替换：' + (currentBranch ?? '分离 HEAD'));
  if ((await gitIn(directory, 'status', '--porcelain=v1', '--untracked-files=all')).stdout.trim()) {
    throw new Error('工作区在预览后出现未提交改动，已停止替换：' + directory);
  }
  await gitIn(directory, 'fetch', '--quiet', '--no-tags', url, 'refs/heads/' + branch);
  const fetched = (await gitIn(directory, 'rev-parse', '--verify', 'FETCH_HEAD')).stdout.trim();
  if (latest && fetched !== latest) throw new Error('上游提交在预览后发生变化，请重新运行 self-update 预览');
  if (!await isAncestor(directory, 'HEAD', 'FETCH_HEAD')) {
    throw new Error('本地分支与上游分叉，已停止替换，请手动合并后重试：' + directory);
  }
  await gitIn(directory, 'merge', '--quiet', '--ff-only', 'FETCH_HEAD');
  const after = (await gitIn(directory, 'rev-parse', '--verify', 'HEAD')).stdout.trim();
  if (after !== fetched) throw new Error('快进替换后提交校验失败：' + directory);
  try {
    const configured = (await gitIn(directory, 'config', '--get', 'remote.origin.url')).stdout.trim();
    const resolved = (await gitIn(directory, 'remote', 'get-url', 'origin')).stdout.trim();
    const target = normalizeGitUrl(url);
    if (normalizeGitUrl(configured) === target || normalizeGitUrl(resolved) === target) {
      await gitIn(directory, 'update-ref', 'refs/remotes/origin/' + branch, after);
    }
  } catch { /* no matching origin remote */ }
  return { status: 'updated', before: currentHead, after };
}

function inspectWorkspaceRuntime(workspaceRoot, manifest) {
  const expected = workspaceFiles(manifest);
  const diffs = [];
  for (const relative of workspaceRuntimeFiles) {
    const file = ordinaryPath(workspaceRoot, relative);
    const entry = fs.lstatSync(file, { throwIfNoEntry: false });
    if (entry && !entry.isFile()) throw new Error('Workspace 入口应为普通文件：' + relative);
    const before = entry ? fs.readFileSync(file) : null;
    const after = expected.get(relative).bytes;
    if (!before?.equals(after)) {
      diffs.push({ path: relative, before: before ? sha256(before) : null, after: sha256(after),
        bytes: after, mode: entry?.mode, original: before });
    }
  }
  return diffs;
}

function applyWorkspaceRuntimeUpdates(workspaceRoot, manifest) {
  const edits = inspectWorkspaceRuntime(workspaceRoot, manifest);
  if (!edits.length) return [];
  const lock = ordinaryPath(workspaceRoot, workspaceLock);
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Workspace 正在变更或保留恢复现场：' + lock);
    throw error;
  }
  const undo = [];
  let recovery = false;
  try {
    for (const [index, edit] of edits.entries()) {
      const file = ordinaryPath(workspaceRoot, edit.path);
      const entry = fs.lstatSync(file, { throwIfNoEntry: false });
      const mode = edit.mode ? edit.mode & 0o777 : 0o644;
      const staged = path.join(lock, 'runtime-' + index);
      fs.writeFileSync(staged, edit.bytes, { flag: 'wx', mode });
      if (entry) fs.renameSync(staged, file);
      else fs.linkSync(staged, file);
      undo.push(() => {
        if (edit.original) {
          const backup = path.join(lock, 'restore-' + index);
          fs.writeFileSync(backup, edit.original, { flag: 'wx', mode });
          fs.renameSync(backup, file);
        } else {
          fs.unlinkSync(file);
        }
      });
    }
    return edits.map(({ path: file, before, after }) => ({ path: file, before, after }));
  } catch (error) {
    try {
      for (const restore of undo.reverse()) restore();
    } catch (rollback) {
      recovery = true;
      throw new AggregateError([error, rollback], 'Workspace 运行脚本回退失败，请查看 ' + lock);
    }
    throw error;
  } finally {
    if (!recovery) fs.rmSync(lock, { recursive: true, force: true });
  }
}

function memberExternalPackIds(layer, registeredIds, root) {
  const ids = new Set(['git']);
  for (const source of layer.packSources ?? []) {
    if (registeredIds.has(source.id)) ids.add(source.id);
  }
  for (const capability of [...(layer.selection?.selected ?? []), ...(layer.active ?? [])]) {
    const pack = capability.split('.')[0];
    if (registeredIds.has(pack)) ids.add(pack);
  }
  if (registeredIds.has('rust') && !ids.has('rust') &&
      scanProject(root).projects.some(project => project.technologies.includes('Rust'))) ids.add('rust');
  return [...ids].sort();
}

function resolveTargets(roots, projectIds, harnessRoot, packsDir) {
  if (projectIds?.length && roots?.length !== 1) {
    throw new Error('--project 仅支持搭配单个 --root <Workspace>');
  }
  const resolved = [];
  const seen = new Set();
  const realHarness = fs.realpathSync.native(harnessRoot);
  const realPacks = packsDir === undefined ? undefined : fs.realpathSync.native(path.resolve(packsDir));
  for (const input of roots ?? []) {
    const target = projectRoot(input);
    if (seen.has(target)) continue;
    seen.add(target);
    if (relativeInside(realHarness, target) || relativeInside(target, realHarness)) {
      throw new Error('项目检查目标须位于 Harness 目录之外：' + target);
    }
    if (realPacks && (relativeInside(realPacks, target) && target !== realPacks &&
        fs.existsSync(path.join(target, 'pack.json')))) {
      throw new Error('项目检查目标不能是能力包源码目录：' + target);
    }
    const workspace = workspaceAt(target);
    if (workspace) {
      const members = projectIds?.length
        ? resolveWorkspaceProjects(target, projectIds, workspace.manifest)
        : workspace.manifest.projects.map(member => ({ ...member, root: ordinaryPath(target, member.directory) }));
      resolved.push({ kind: 'workspace', root: target, manifest: workspace.manifest, members });
    } else {
      if (projectIds?.length) throw new Error('--root 必须为 Harness Workspace 根');
      const parent = parentWorkspace(target);
      resolved.push({
        kind: 'project',
        root: target,
        parent,
        members: [{ id: parent?.member?.id ?? path.basename(target), directory: path.basename(target), root: target }],
      });
    }
  }
  return resolved;
}

function collectProjectPackIds(targets, registeredIds) {
  const ids = new Set();
  for (const target of targets) {
    for (const member of target.members) {
      try {
        const layer = readLayer(member.root);
        if (!layer) continue;
        for (const id of memberExternalPackIds(layer, registeredIds, member.root)) ids.add(id);
      } catch { /* reported during member inspection */ }
    }
  }
  return [...ids].sort();
}

function collectProjectPins(targets, registeredIds) {
  const pins = new Map();
  for (const target of targets) {
    for (const member of target.members) {
      try {
        const layer = readLayer(member.root);
        for (const source of layer?.packSources ?? []) {
          if (registeredIds.has(source.id) && !pins.has(source.id)) pins.set(source.id, source);
        }
      } catch { /* reported during member inspection */ }
    }
  }
  return pins;
}

async function inspectPacks(registry, { packsDir, cache, targets }) {
  if (packsDir !== undefined) {
    const resolvedDir = path.resolve(packsDir);
    const packs = await Promise.all(registry.map(source =>
      inspectGitRepo(path.join(resolvedDir, 'bifang-skills-for-' + source.id), source, { id: source.id })));
    return { mode: 'packs-dir', packsDir: resolvedDir, packs };
  }
  const fullCurrent = currentSources(cache);
  const registeredIds = new Set(registry.map(source => source.id));
  if (fullCurrent || !targets.length) {
    const packs = await packStatus(cache, registry);
    return { mode: 'cache', scope: 'full', cache, packs };
  }
  const needed = collectProjectPackIds(targets, registeredIds);
  if (!needed.length) {
    return { mode: 'cache', scope: 'none', cache, packs: [] };
  }
  const scopedRegistry = registry.filter(source => needed.includes(source.id));
  const scopedCache = ordinaryPath(cache, '.bifang-pack-scopes/' + needed.join('+'));
  if (currentSources(scopedCache)) {
    const packs = await packStatus(scopedCache, scopedRegistry);
    return { mode: 'cache', scope: 'scoped', cache: scopedCache, baseCache: cache, packs };
  }
  const projectPins = collectProjectPins(targets, registeredIds);
  const pins = needed.every(id => projectPins.has(id)) ? needed.map(id => projectPins.get(id)) : undefined;
  let cachedPins;
  if (pins) {
    try {
      openPackCatalog(cache, registry, pins);
      cachedPins = pins;
    } catch { /* snapshot not cached yet */ }
  }
  const packs = await packStatus(cachedPins ? cache : scopedCache, scopedRegistry, cachedPins);
  return { mode: 'cache', scope: 'scoped', cache: scopedCache, baseCache: cache, ...(cachedPins ? { pins: cachedPins } : {}), packs };
}

function upgradeHasChanges(preview) {
  return preview.operations.length > 0 ||
    (preview.packUpdates?.length ?? 0) > 0 ||
    (preview.framework?.files?.length ?? 0) > 0 ||
    (preview.migration?.workspaceFiles?.length ?? 0) > 0 ||
    Boolean(preview.migration?.updateWorkspaceManifest) ||
    Boolean(preview.migration?.createFramework) ||
    preview.before !== preview.after;
}

async function inspectMemberPreview(member, { harness, packInfo, previewCatalog, registeredIds, workspaceRuntimeDiffs, harnessRoot }) {
  let layer;
  try {
    layer = readLayer(member.root);
  } catch (error) {
    return { id: member.id, root: member.root, status: 'layer-modified', error: error.message };
  }
  if (!layer) {
    return { id: member.id, root: member.root, status: 'unmanaged', message: '该项目尚未接入受管层，如需接入请运行 upgrade --adopt' };
  }
  const requiredPacks = memberExternalPackIds(layer, registeredIds, member.root);
  const byId = new Map(packInfo.packs.map(pack => [pack.id, pack]));
  const upstreamPackUpdates = [];
  for (const id of requiredPacks) {
    const check = byId.get(id);
    if (!check?.latest) continue;
    if (packInfo.mode === 'cache') {
      const locked = layer.packSources?.find(source => source.id === id)?.commit ?? null;
      if (locked !== check.latest) upstreamPackUpdates.push({ id, before: locked, after: check.latest });
    } else if (check.status === 'update-available' || check.status === 'missing') {
      upstreamPackUpdates.push({ id, before: check.installed, after: check.latest });
    }
  }
  const harnessUpdating = harness.status === 'update-available';
  const packsUpdating = requiredPacks.some(id => ['update-available', 'missing'].includes(byId.get(id)?.status));

  if (!harnessUpdating && !packsUpdating && previewCatalog) {
    try {
      const preview = await upgradeProject({ catalog: previewCatalog, chosen: undefined, values: { root: member.root }, harnessRoot });
      if (preview.status === 'needs-review') {
        return { id: member.id, root: member.root, status: 'needs-review', before: layer.sha256, issues: preview.issues };
      }
      const changed = upgradeHasChanges(preview);
      return {
        id: member.id,
        root: member.root,
        status: changed ? 'update-available' : 'current',
        before: preview.before,
        after: preview.after,
        ...(changed ? { upgradeSha256: preview.sha256 } : {}),
        migrationAction: preview.migration?.action,
        operations: preview.operations,
        projectFiles: preview.framework?.files ?? [],
        packUpdates: preview.packUpdates ?? [],
        workspaceFiles: preview.migration?.workspaceFiles ?? [],
      };
    } catch (error) {
      return { id: member.id, root: member.root, status: 'error', before: layer.sha256, error: error.message };
    }
  }

  try {
    checkProjectFramework(member.root);
  } catch (error) {
    return { id: member.id, root: member.root, status: 'needs-review', before: layer.sha256,
      issues: [error.message], packUpdates: upstreamPackUpdates, recheckAfterUpstreamSync: true };
  }
  if (upstreamPackUpdates.length || workspaceRuntimeDiffs.length) {
    return { id: member.id, root: member.root, status: 'update-available', before: layer.sha256,
      packUpdates: upstreamPackUpdates, recheckAfterUpstreamSync: true };
  }
  if (harnessUpdating || packsUpdating) {
    return { id: member.id, root: member.root, status: 'pending-recheck', before: layer.sha256,
      packUpdates: [], recheckAfterUpstreamSync: true,
      message: '上游 Harness 或能力包替换后将自动复核受管层与运行脚本并按需更新' };
  }
  return { id: member.id, root: member.root, status: 'current', before: layer.sha256, packUpdates: [] };
}

function tryOpenPreviewCatalog(packInfo, registry) {
  try {
    if (packInfo.mode === 'packs-dir') {
      if (packInfo.packs.some(pack => pack.status === 'missing' || pack.status === 'update-available')) return null;
      return readCatalog(packInfo.packsDir);
    }
    if (packInfo.scope === 'none') return null;
    if (packInfo.packs.some(pack => pack.status !== 'current')) return null;
    if (packInfo.pins) return openPackCatalog(packInfo.baseCache ?? packInfo.cache, registry, packInfo.pins);
    return openPackCatalog(packInfo.cache, registry);
  } catch {
    return null;
  }
}

async function buildPreview({ harnessRoot, values }) {
  const repository = readHarnessRepository();
  const registry = readPackRegistry();
  const registeredIds = new Set(registry.map(source => source.id));
  const packsDir = values['packs-dir'];
  const cache = packsDir === undefined ? packCache(values['cache-dir']) : undefined;
  const targets = resolveTargets(values.root, values.project, harnessRoot, packsDir);

  const [harness, packInfo] = await Promise.all([
    inspectGitRepo(harnessRoot, repository),
    inspectPacks(registry, { packsDir, cache, targets }),
  ]);

  const previewCatalog = harness.status === 'update-available' ? null : tryOpenPreviewCatalog(packInfo, registry);
  const targetReports = [];
  for (const target of targets) {
    const runtimeDiffs = target.kind === 'workspace'
      ? inspectWorkspaceRuntime(target.root, target.manifest)
      : target.parent?.member ? inspectWorkspaceRuntime(target.parent.root, target.parent.manifest) : [];
    const workspaceRuntimeFilesDiff = runtimeDiffs.map(({ path: file, before, after }) => ({ path: file, before, after }));
    const members = [];
    for (const member of target.members) {
      members.push(await inspectMemberPreview(member, {
        harness, packInfo, previewCatalog, registeredIds, workspaceRuntimeDiffs: workspaceRuntimeFilesDiff, harnessRoot,
      }));
    }
    const status = members.some(member => ['layer-modified', 'error'].includes(member.status)) ? 'blocked'
      : members.some(member => member.status === 'needs-review') ? 'needs-review'
      : members.some(member => member.status === 'update-available') || workspaceRuntimeFilesDiff.length ? 'update-available'
      : members.some(member => member.status === 'pending-recheck') || (target.kind === 'workspace' && !members.length && harness.status === 'update-available')
        ? 'pending-recheck'
      : members.length && members.every(member => member.status === 'unmanaged') ? 'unmanaged'
      : 'current';
    const compliance = auditTargetCompliance(target, { harnessRoot });
    targetReports.push({
      kind: target.kind,
      root: target.root,
      status,
      ...(target.kind === 'workspace' ? { workspaceRuntimeUpdates: workspaceRuntimeFilesDiff } : {}),
      projects: members,
      compliance,
    });
  }

  const blockers = [];
  if (blockingRepoStatuses.has(harness.status)) {
    blockers.push({ scope: 'harness', status: harness.status, error: harness.error ?? harness.status });
  }
  for (const pack of packInfo.packs) {
    if (blockingRepoStatuses.has(pack.status)) {
      blockers.push({ scope: 'pack', id: pack.id, status: pack.status, error: pack.error ?? pack.status });
    }
  }
  const hasUpdates = harness.status === 'update-available' ||
    packInfo.packs.some(pack => ['update-available', 'missing'].includes(pack.status)) ||
    targetReports.some(target => target.status === 'update-available' || target.status === 'pending-recheck');
  const compliancePassed = targetReports.every(target => target.compliance.passed);

  const core = {
    workflow: 'self-update',
    harness: { url: harness.url, branch: harness.branch, installed: harness.installed, latest: harness.latest, status: harness.status },
    packMode: packInfo.mode,
    packs: packInfo.packs.map(({ id, url, branch, installed, latest, status }) => ({ id, url, branch, installed, latest, status })),
    targets: targetReports.map(target => ({
      kind: target.kind,
      root: target.root,
      status: target.status,
      workspaceRuntimeUpdates: target.workspaceRuntimeUpdates ?? [],
      projects: target.projects.map(({ id, root, status, before, after, packUpdates, upgradeSha256 }) =>
        ({ id, root, status, before: before ?? null, after: after ?? null, packUpdates: packUpdates ?? [], upgradeSha256: upgradeSha256 ?? null })),
    })),
  };

  return {
    status: 'preview',
    workflow: 'self-update',
    sha256: digest(core),
    hasUpdates,
    compliancePassed,
    blockers,
    harness,
    packs: packInfo,
    targets: targetReports,
  };
}

async function applyPostHarness({ harnessRoot, values }) {
  const registry = readPackRegistry();
  const registeredIds = new Set(registry.map(source => source.id));
  const packsDir = values['packs-dir'];
  const cache = packsDir === undefined ? packCache(values['cache-dir']) : undefined;
  const targets = resolveTargets(values.root, values.project, harnessRoot, packsDir);

  let catalog = null;
  let packsResult;
  if (packsDir !== undefined) {
    const resolvedDir = path.resolve(packsDir);
    const checks = await Promise.all(registry.map(source =>
      inspectGitRepo(path.join(resolvedDir, 'bifang-skills-for-' + source.id), source, { id: source.id })));
    const blocked = checks.filter(check => blockingRepoStatuses.has(check.status));
    if (blocked.length) {
      throw new Error('能力包存在阻塞项，无法替换：' + blocked.map(item => item.id + '(' + (item.error ?? item.status) + ')').join('；'));
    }
    const updated = [];
    for (const check of checks) {
      const result = await applyGitRepoUpdate(check.directory, check);
      updated.push({ id: check.id, directory: check.directory, url: check.url, branch: check.branch, ...result });
    }
    catalog = readCatalog(resolvedDir);
    validateCatalog(catalog);
    orderCapabilities(catalog, catalog.capabilities.keys());
    assertSourcePolicy(harnessRoot, catalog);
    packsResult = { mode: 'packs-dir', packsDir: resolvedDir, validated: true, packs: updated };
  } else {
    const fullCurrent = currentSources(cache);
    if (fullCurrent || !targets.length) {
      const synced = await syncPacks(cache, registry);
      catalog = openPackCatalog(cache, registry);
      packsResult = { mode: 'cache', scope: 'full', cache, status: synced.status, sources: synced.sources };
    } else {
      const needed = collectProjectPackIds(targets, registeredIds);
      if (needed.length) {
        const synced = await syncScopedPacks(cache, registry, needed);
        catalog = openPackCatalog(synced.cache, registry);
        packsResult = { mode: 'cache', scope: 'scoped', cache: synced.cache, baseCache: cache, status: synced.status, sources: synced.sources };
      } else {
        packsResult = { mode: 'cache', scope: 'none', cache, status: 'skipped', sources: [] };
      }
    }
    if (catalog) assertSourcePolicy(harnessRoot, catalog);
  }

  // Adapter checks may query Cargo metadata with the project's existing toolchain.
  process.env.RUSTUP_AUTO_INSTALL = '0';
  const targetResults = [];
  for (const target of targets) {
    const projectResults = [];
    let wrappedTarget = false;
    for (const member of target.members) {
      let layer;
      try {
        layer = readLayer(member.root);
      } catch (error) {
        projectResults.push({ id: member.id, root: member.root, status: 'layer-modified', error: error.message });
        continue;
      }
      if (!layer) {
        projectResults.push({ id: member.id, root: member.root, status: 'unmanaged',
          message: '该项目尚未接入受管层，如需接入请运行 upgrade --adopt' });
        continue;
      }
      try {
        const preview = await upgradeProject({ catalog, chosen: undefined, values: { root: member.root }, harnessRoot });
        if (preview.status === 'needs-review') {
          projectResults.push({ id: member.id, root: member.root, status: 'needs-review', before: layer.sha256, issues: preview.issues });
          continue;
        }
        if (upgradeHasChanges(preview)) {
          const applied = await upgradeProject({
            catalog,
            chosen: undefined,
            values: { root: member.root, apply: preview.sha256 },
            harnessRoot,
          });
          if (applied.root !== member.root && target.kind === 'project') wrappedTarget = true;
          const verified = await verifyProject({
            catalog,
            values: { root: applied.root },
            installed: readLayer(applied.root),
          });
          projectResults.push({
            id: member.id,
            root: applied.root,
            ...(applied.root !== member.root ? { previousRoot: member.root } : {}),
            status: 'updated',
            before: preview.before,
            after: preview.after,
            migrationAction: preview.migration?.action,
            operations: preview.operations,
            projectFiles: preview.framework?.files ?? [],
            packUpdates: preview.packUpdates ?? [],
            workspaceFiles: preview.migration?.workspaceFiles ?? [],
            verification: verified,
          });
        } else {
          const verified = await verifyProject({ catalog, values: { root: member.root }, installed: layer });
          projectResults.push({
            id: member.id,
            root: member.root,
            status: 'current',
            inventorySha256: layer.sha256,
            verification: verified,
          });
        }
      } catch (error) {
        projectResults.push({ id: member.id, root: member.root, status: 'error', error: error.message });
      }
    }
    const effectiveTarget = wrappedTarget
      ? resolveTargets([target.root], undefined, harnessRoot, packsDir)[0]
      : target;
    const workspaceRuntimeUpdates = effectiveTarget.kind === 'workspace'
      ? applyWorkspaceRuntimeUpdates(effectiveTarget.root, effectiveTarget.manifest)
      : effectiveTarget.parent?.member ? applyWorkspaceRuntimeUpdates(effectiveTarget.parent.root, effectiveTarget.parent.manifest) : [];
    const compliance = auditTargetCompliance(effectiveTarget, { harnessRoot });
    const status = projectResults.some(item => item.status === 'error' || item.status === 'layer-modified') ? 'partial'
      : projectResults.some(item => item.status === 'needs-review') ? 'needs-review'
      : projectResults.some(item => item.status === 'updated') || workspaceRuntimeUpdates.length ? 'updated'
      : projectResults.length && projectResults.every(item => item.status === 'unmanaged') ? 'unmanaged'
      : 'current';
    targetResults.push({
      kind: effectiveTarget.kind,
      root: effectiveTarget.root,
      status,
      ...(effectiveTarget.kind === 'workspace' || workspaceRuntimeUpdates.length ? { workspaceRuntimeUpdates } : {}),
      projects: projectResults,
      compliance,
    });
  }

  return {
    packs: packsResult,
    targets: targetResults,
    compliancePassed: targetResults.every(target => target.compliance.passed),
  };
}

function handoffArgs(values, mode = '--continue') {
  const args = ['self-update', mode, '--format', 'json'];
  if (values['packs-dir'] !== undefined) args.push('--packs-dir', path.resolve(values['packs-dir']));
  if (values['cache-dir'] !== undefined) args.push('--cache-dir', path.resolve(values['cache-dir']));
  for (const root of values.root ?? []) args.push('--root', path.resolve(root));
  for (const project of values.project ?? []) args.push('--project', project);
  return args;
}

function readSelfUpdateSkillMeta(harnessRoot) {
  const relative = '.agents/skills/bifang-workflow-self-update/SKILL.md';
  const file = path.join(harnessRoot, relative);
  const bytes = fs.readFileSync(file);
  return { id: 'workflow.self-update', path: relative, sha256: sha256(bytes) };
}

async function runRecheck({ harnessRoot, values }) {
  const skill = readSelfUpdateSkillMeta(harnessRoot);
  const preview = await buildPreview({ harnessRoot, values });
  const registry = readPackRegistry();
  const previewCatalog = preview.harness.status === 'update-available'
    ? null : tryOpenPreviewCatalog(preview.packs, registry);
  const issues = [];

  for (const blocker of preview.blockers) {
    issues.push(`阻塞项(${blocker.id ?? blocker.scope}): ${blocker.error ?? blocker.status}`);
  }
  if (!['current', 'ahead'].includes(preview.harness.status)) {
    issues.push(`Harness 尚未与上游一致：${preview.harness.status}`);
  }
  for (const pack of preview.packs.packs ?? []) {
    if (!['current', 'ahead'].includes(pack.status)) {
      issues.push(`能力包 ${pack.id} 尚未与上游一致：${pack.status}`);
    }
  }

  const sourceDirs = [harnessRoot];
  if (preview.packs.mode === 'packs-dir') {
    for (const pack of preview.packs.packs ?? []) {
      if (pack.directory && fs.lstatSync(pack.directory, { throwIfNoEntry: false })?.isDirectory()) {
        sourceDirs.push(pack.directory);
      }
    }
  } else if (previewCatalog) {
    for (const pack of previewCatalog.packs) {
      if (pack.root && fs.lstatSync(pack.root, { throwIfNoEntry: false })?.isDirectory()) {
        sourceDirs.push(pack.root);
      }
    }
  }
  const policy = scanSourcePolicy(sourceDirs);
  for (const hit of policy.cargoOverrides) {
    issues.push(`辅助脚本禁止私自修改 Rust 构建目录：${hit.file}:${hit.line} (${hit.reason})`);
  }
  process.env.RUSTUP_AUTO_INSTALL = '0';
  const verifiedTargets = [];
  for (const target of preview.targets) {
    if (target.workspaceRuntimeUpdates?.length) {
      issues.push(`${target.root} Workspace 运行脚本尚未同步：${target.workspaceRuntimeUpdates.map(item => item.path).join('、')}`);
    }
    const projects = [];
    for (const project of target.projects) {
      let verification = null;
      let verifyError = null;
      if (project.status !== 'current') {
        issues.push(`${target.root} 成员 ${project.id} 状态未就绪：${project.status}`);
      } else if (previewCatalog) {
        try {
          verification = await verifyProject({
            catalog: previewCatalog,
            values: { root: project.root },
            installed: readLayer(project.root),
          });
        } catch (error) {
          verifyError = error.message;
          issues.push(`${target.root} 成员 ${project.id} verify 校验失败：${error.message}`);
        }
      }
      projects.push({ ...project, ...(verification ? { verification } : {}), ...(verifyError ? { verifyError } : {}) });
    }
    if (!target.compliance.passed) {
      const c = target.compliance;
      const parts = [];
      if (c.structureIssues.length) parts.push(`结构问题 ${c.structureIssues.length} 项`);
      if (c.cargoTargetOverrides.length) parts.push(`私自修改 Rust 构建目录 ${c.cargoTargetOverrides.length} 项`);
      if (c.brokenReferences.length) parts.push(`失效引用 ${c.brokenReferences.length} 项`);
      issues.push(`${target.root} 合规检查未通过：${parts.join('，')}`);
    }
    verifiedTargets.push({ ...target, projects });
  }

  const passed = issues.length === 0;
  if (!passed) process.exitCode = 1;
  return {
    status: 'recheck',
    workflow: 'self-update',
    passed,
    upgradeComplete: passed,
    compliancePassed: preview.compliancePassed && !policy.cargoOverrides.length,
    skill,
    harness: preview.harness,
    packs: preview.packs,
    targets: verifiedTargets,
    ...(policy.cargoOverrides.length ? { harnessCargoOverrides: policy.cargoOverrides } : {}),
    ...(policy.pythonUsage.length ? { harnessPythonUsage: policy.pythonUsage } : {}),
    blockers: preview.blockers,
    issues,
  };
}

function invokeFreshRecheck(harnessRoot, values) {
  const engine = path.join(harnessRoot, 'scripts', 'harness.mjs');
  const child = spawnSync(process.execPath, [engine, ...handoffArgs(values, '--recheck')], {
    cwd: harnessRoot,
    env: process.env,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (child.error) {
    throw new Error('新版升级 Skill 二次复检子进程启动失败：' + child.error.message);
  }
  const output = child.stdout?.trim();
  if (!output) {
    throw new Error('新版升级 Skill 二次复检未返回有效报告：' + (child.stderr?.trim() || '未知错误'));
  }
  try {
    return JSON.parse(output);
  } catch (error) {
    throw new Error('新版升级 Skill 二次复检输出解析失败：' + error.message);
  }
}

export async function runSelfUpdate({ harnessRoot, values }) {
  if (values.continue) {
    if (values.apply !== undefined || values.recheck) throw new Error('--continue 不能与 --apply 或 --recheck 同时使用');
    return { status: 'continued', workflow: 'self-update', ...await applyPostHarness({ harnessRoot, values }) };
  }
  if (values.recheck) {
    if (values.apply !== undefined) throw new Error('--recheck 不能与 --apply 同时使用');
    return runRecheck({ harnessRoot, values });
  }
  const preview = await buildPreview({ harnessRoot, values });
  if (values.apply === undefined) {
    if (preview.harness.status === 'unreachable' || preview.packs.packs.some(pack => pack.status === 'unreachable')) {
      process.exitCode = 1;
    }
    return preview;
  }
  if (values.apply !== preview.sha256) throw new Error('预览摘要不匹配，请重新运行 self-update 预览');
  if (preview.blockers.length) {
    throw new Error('存在阻塞项，无法执行替换：' + preview.blockers.map(item =>
      (item.id ? item.id : item.scope) + '(' + item.error + ')').join('；'));
  }

  const harnessResult = preview.harness.status === 'update-available'
    ? { ...preview.harness, ...await applyGitRepoUpdate(harnessRoot, preview.harness) }
    : { ...preview.harness };

  let continuation;
  if (harnessResult.status === 'updated') {
    // Harness 源码已替换，使用全新子进程加载更新后的脚本与 catalog.json。
    const engine = path.join(harnessRoot, 'scripts', 'harness.mjs');
    const child = spawnSync(process.execPath, [engine, ...handoffArgs(values, '--continue')], {
      cwd: harnessRoot,
      env: process.env,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
    if (child.status !== 0) {
      throw new Error('Harness 已替换（' + harnessResult.before + ' → ' + harnessResult.after +
        '），但后续 Skills 或项目更新失败：' + (child.stderr?.trim() || child.error?.message || '未知错误'));
    }
    continuation = JSON.parse(child.stdout);
  } else {
    continuation = await applyPostHarness({ harnessRoot, values });
  }

  // 由全新子进程加载升级后的新版 Harness 与新版升级 Skill 执行二次复检。
  const recheck = invokeFreshRecheck(harnessRoot, values);

  return {
    status: 'applied',
    workflow: 'self-update',
    sha256: preview.sha256,
    upgradeComplete: Boolean(recheck.passed),
    compliancePassed: Boolean(recheck.compliancePassed),
    harness: harnessResult,
    packs: continuation.packs,
    targets: continuation.targets,
    recheck,
  };
}

const shortSha = value => typeof value === 'string' && value.length >= 12 ? value.slice(0, 12) : value ?? '—';

export function renderSelfUpdateReport(report) {
  const applied = report.status === 'applied';
  const recheck = report.status === 'recheck';
  const title = recheck ? 'Harness 与 Skills 升级二次复检报告'
    : applied ? 'Harness 与 Skills 自检更新结果'
    : 'Harness 与 Skills 自检更新预览';
  const lines = [
    '# ' + title,
    '',
    '## 上游 Harness',
    '',
    '- 仓库 ' + report.harness.url + ' (' + report.harness.branch + ')',
    '- 状态 ' + report.harness.status +
      (report.harness.before && report.harness.after && report.harness.before !== report.harness.after
        ? ' · ' + shortSha(report.harness.before) + ' → ' + shortSha(report.harness.after)
        : ' · 本地 ' + shortSha(report.harness.installed) + ' · 上游 ' + shortSha(report.harness.latest)),
  ];
  if (report.harness.error) lines.push('- 说明 ' + report.harness.error);

  lines.push('', '## 上游 Skills 能力包', '');
  if (report.packs.mode === 'packs-dir') {
    lines.push('- 模式 本地能力包目录 (' + report.packs.packsDir + ')');
    for (const pack of report.packs.packs ?? []) {
      const change = pack.before !== undefined && pack.after !== undefined
        ? shortSha(pack.before) + ' → ' + shortSha(pack.after)
        : '本地 ' + shortSha(pack.installed) + ' · 上游 ' + shortSha(pack.latest);
      lines.push('- `' + pack.id + '` · ' + pack.status + ' · ' + change + (pack.error ? ' · ' + pack.error : ''));
    }
  } else {
    lines.push('- 模式 远端缓存 (' + report.packs.cache + ') · 范围 ' + (report.packs.scope ?? 'full'));
    const entries = report.packs.packs ?? report.packs.sources ?? [];
    if (!entries.length) lines.push('- 无需同步能力包');
    for (const pack of entries) {
      if (pack.commit) {
        lines.push('- `' + pack.id + '` · synced · ' + shortSha(pack.commit));
      } else {
        lines.push('- `' + pack.id + '` · ' + pack.status + ' · 本地 ' + shortSha(pack.installed) + ' · 上游 ' + shortSha(pack.latest) +
          (pack.error ? ' · ' + pack.error : ''));
      }
    }
  }

  if (report.targets?.length) {
    lines.push('', '## 现有项目检查与合规审计', '');
    for (const target of report.targets) {
      lines.push('### ' + target.root + ' (' + target.kind + ' · ' + target.status + ')', '');
      if (target.workspaceRuntimeUpdates?.length) {
        lines.push('- Workspace 运行脚本：' + target.workspaceRuntimeUpdates.map(item => item.path).join('、'));
      }
      if (!target.projects.length) lines.push('- 尚无已登记成员');
      for (const project of target.projects) {
        lines.push('- `' + project.id + '` · ' + project.status +
          (project.migrationAction === 'wrap' ? ' · 封装为 Workspace' : '') +
          (project.before && project.after && project.before !== project.after
            ? ' · 清单 ' + shortSha(project.before) + ' → ' + shortSha(project.after)
            : ''));
        if (project.packUpdates?.length) {
          lines.push('  - 能力包更新：' + project.packUpdates.map(item =>
            item.id + ' ' + shortSha(item.before) + ' → ' + shortSha(item.after)).join('，'));
        }
        if (project.operations?.length) {
          lines.push('  - 受管文件：' + project.operations.map(item => item.action + ' ' + item.path).join('，'));
        }
        if (project.projectFiles?.length) {
          lines.push('  - 项目文件 ' + project.projectFiles.map(item => item.path).join('、'));
        }
        if (project.workspaceFiles?.length) {
          lines.push('  - Workspace 文件 ' + project.workspaceFiles.map(item => item.path).join('、'));
        }
        if (project.issues?.length) lines.push('  - 待确认：' + project.issues.join('；'));
        if (project.verifyError) lines.push('  - verify 失败：' + project.verifyError);
        if (project.error) lines.push('  - 错误：' + project.error);
        if (project.message) lines.push('  - 说明：' + project.message);
      }
      if (target.compliance) {
        const c = target.compliance;
        lines.push('- 合规审计：' + (c.passed ? '通过（0 项问题）' : `未通过（共 ${c.totalIssues} 项需整改）`));
        for (const item of [...c.structureIssues, ...c.cargoTargetOverrides, ...c.brokenReferences]) {
          const location = item.line ? `${item.relative}:${item.line}` : item.relative;
          lines.push(`  - [${item.category}] \`${location}\` · ${item.reason} · 建议：${item.recommendation}`);
        }
        if (c.pythonWarnings?.length) {
          lines.push(`- Python 警告（不阻断） ${c.pythonWarnings.length} 项`);
          for (const item of c.pythonWarnings) {
            const location = item.line ? `${item.relative}:${item.line}` : item.relative;
            lines.push(`  - \`${location}\` · ${item.reason} · 建议 ${item.recommendation}`);
          }
        }
      }
      lines.push('');
    }
  }

  if (report.blockers?.length) {
    lines.push('## 阻塞项', '');
    for (const blocker of report.blockers) {
      lines.push('- ' + (blocker.id ?? blocker.scope) + ' · ' + blocker.status + ' · ' + blocker.error);
    }
    lines.push('');
  }

  const recheckInfo = recheck ? report : report.recheck;
  if (recheckInfo) {
    if (recheckInfo.harnessPythonUsage?.length) {
      lines.push('## Harness 与能力包的 Python 警告', '',
        '- 建议清理闲置脚本和依赖。仍在使用的辅助脚本可迁移到 Node.js 标准库。');
      for (const { file, line } of recheckInfo.harnessPythonUsage) {
        lines.push('- `' + (line ? file + ':' + line : file) + '`');
      }
      lines.push('');
    }
    if (lines.at(-1) !== '') lines.push('');
    lines.push('## 新版升级 Skill 二次复检', '');
    if (recheckInfo.skill) {
      lines.push('- 复检 Skill：`' + recheckInfo.skill.id + '` (`' + shortSha(recheckInfo.skill.sha256) + '`)');
    }
    lines.push('- 复检结论：' + (recheckInfo.passed ? '通过' : '未通过（请先完成整改后重新运行 `self-update --recheck`）'));
    lines.push('- 升级完成状态：' + (recheckInfo.upgradeComplete ? '已完成' : '未完成'));
    for (const issue of recheckInfo.issues ?? []) {
      lines.push('- 未通过项：' + issue);
    }
    lines.push('');
  }

  if (report.sha256) {
    if (lines.at(-1) !== '') lines.push('');
    lines.push(applied ? '已应用的检查摘要' : '确认后用于 --apply 的检查摘要', '', '`' + report.sha256 + '`');
  }
  return lines.join('\n') + '\n';
}
