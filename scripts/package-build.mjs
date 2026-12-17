import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { artifactStamp, collectBuild, collectionDirectory, installerName } from './build-artifacts.mjs';
import { patchPlan, reportedPatches, stagePatches } from './framework-patches.mjs';
import { loadReleaseComponent } from './release-capability.mjs';
import { cargoBuildResource, spawnStage } from './stage-runner.mjs';
import { ordinaryPath, projectStatePath, relativeInside, sha256 } from './lifecycle-io.mjs';
import { parentWorkspace } from './workspace-layout.mjs';

export async function loadArtifactCollector(catalog, capability, action = 'ship') {
  const { collectArtifacts } = await deliveryModule(catalog, capability, action);
  if (collectArtifacts !== undefined && typeof collectArtifacts !== 'function') {
    throw new Error(capability + ' 的 collectArtifacts 应为函数');
  }
  return collectArtifacts;
}

function deliveryModule(catalog, capability, action) {
  return import(pathToFileURL(catalog.capabilities.get(capability).hooks[action]).href);
}

export async function inspectFrameworkPatches(catalog, { capability, target, request, source }) {
  if (!catalog.capabilities.get(capability)?.hooks.ship) throw new Error('需要已登记的打包能力');
  const { patchFramework } = await deliveryModule(catalog, capability, 'ship');
  const { evidence, contents } = patchPlan(request, patchFramework, target);
  if (!contents.length) return { status: 'not-applicable', ...evidence };
  if (!source) return { status: 'metadata-only', ...evidence };
  const tree = await patchFramework.trial(source, contents);
  return { status: 'trial-applied', tree, ...evidence };
}

export function workspaceBuildInputs(root, route) {
  if (route.workspaceInputs === undefined) return [];
  const workspace = parentWorkspace(root);
  const paths = route.workspaceInputs;
  if (!workspace?.member || !Array.isArray(paths) || new Set(paths).size !== paths.length || paths.some(file =>
    typeof file !== 'string' || file.split('/').some(part => !part || part === '.' || part === '..' || /[\\:\u0000-\u001f]/u.test(part)))) {
    throw new Error('打包的 workspaceInputs 必须为已登记 Workspace 的根级相对文件路径');
  }
  return paths.map(relative => {
    const file = ordinaryPath(workspace.root, relative);
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`${workspace.member.id} / ${route.target} 的构建源码缺少 Workspace 输入：${relative}`);
    }
    return { path: relative, sha256: sha256(fs.readFileSync(file)) };
  });
}

// The app's English name comes from the Workspace manifest, or from the creation record of a standalone project.
export function applicationNameEn(root) {
  const workspace = parentWorkspace(root);
  if (workspace) {
    if (workspace.manifest.nameEn === undefined) {
      throw new Error('桌面安装包命名需要应用英文名，请在 Workspace 根 workspace.json 顶层登记 nameEn');
    }
    return workspace.manifest.nameEn;
  }
  const record = projectStatePath(root, 'creation.json');
  const nameEn = fs.lstatSync(record, { throwIfNoEntry: false })?.isFile()
    ? JSON.parse(fs.readFileSync(record, 'utf8')).project?.nameEn : undefined;
  if (nameEn === undefined) throw new Error('桌面安装包命名需要应用英文名，独立项目的 creation.json 缺少 project.nameEn');
  return nameEn;
}

function sourcePaths(paths, route) {
  if (!Array.isArray(paths) || paths.some(file => typeof file !== 'string' || !file.trim())) {
    throw new Error(route.capability + ' 返回了无效的制品路径');
  }
  return paths.map(file => path.resolve(route.cwd, file));
}

export async function buildPackage({ catalog, root, route, identity, action = 'ship', verify, cargoConfigFile,
  destination, beforeBuild, snapshot }) {
  const { capability, target } = route;
  const { stage, version } = identity;
  const collect = await loadArtifactCollector(catalog, capability, action);
  const { verifyArtifacts, patchFramework } = await deliveryModule(catalog, capability, action);
  if (verifyArtifacts !== undefined && typeof verifyArtifacts !== 'function') {
    throw new Error(capability + ' 的 verifyArtifacts 应为函数');
  }
  // Desktop targets are built on their native host; validate the installer name before spending a build on it.
  const installer = ['macos', 'windows'].includes(target)
    ? { nameEn: applicationNameEn(root), version, arch: process.arch } : undefined;
  if (installer) installerName({ ...installer, target });
  const artifact = route.artifact ?? route.output;
  const declared = sourcePaths(route.artifacts ?? (artifact === undefined ? [] : [artifact]), route);
  const before = new Map(declared.map(file => [file, artifactStamp(file)]));
  function assertFresh(file) {
    const previous = before.get(file);
    if (previous != null && previous === artifactStamp(file)) throw new Error('构建未更新已存在的制品：' + file);
  }
  if (snapshot && [...before.values()].some(stamp => stamp !== null)) {
    throw new Error('选定提交包含固定路径的已有产物，请使用本次独立输出目录：' + capability);
  }
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-build-'));
  let completed;
  let failure;
  try {
    const inputs = workspaceBuildInputs(root, route);
    if (identity.workspaceInputs && JSON.stringify(inputs) !== JSON.stringify(identity.workspaceInputs)) {
      throw new Error('Workspace 构建输入与预览不一致：' + capability);
    }
    const env = {
      // Mask the parent process's patch paths, including during dependency preparation.
      BIFANG_PATCH_MANIFEST: undefined, BIFANG_PATCH_PLAN: undefined, BIFANG_PATCH_RECEIPT: undefined,
      ...(identity.sourceHead ? { BIFANG_SOURCE_HEAD: identity.sourceHead } : {}),
      ...(inputs.length ? { BIFANG_WORKSPACE_INPUTS: JSON.stringify(inputs.map(input => input.path)) } : {}),
    };
    if (route.notesInputs) {
      const { loadDocument, renderDocument } = await loadReleaseComponent(catalog, 'scripts/release-notes.mjs');
      const notes = loadDocument(ordinaryPath(root, 'release-notes.json'));
      for (const [locale, key] of Object.entries(route.notesInputs)) {
        const file = ordinaryPath(scratch, locale + '.txt');
        fs.writeFileSync(file, renderDocument(notes, locale), { flag: 'wx' });
        env[key] = file;
      }
    }
    let buildOutput;
    let args = route.args;
    if (route.buildOutputEnv) {
      if (!/^BIFANG_[A-Z0-9_]+$/u.test(route.buildOutputEnv)) throw new Error('无效的构建输出环境变量');
      buildOutput = path.join(scratch, 'output');
      fs.mkdirSync(buildOutput);
      env[route.buildOutputEnv] = buildOutput;
      args = args.map(argument => argument === '{buildOutput}' ? buildOutput : argument);
    }
    const rust = catalog.capabilities.get('rust.core');
    const cargoConfigCandidate = rust && path.join(path.dirname(rust.skill), cargoBuildResource);
    const options = {
      projectRoot: root, cargoConfigFile, cargoConfigCandidate,
      timeout: 30 * 60_000, maxBuffer: 24 * 1024 * 1024, encoding: 'utf8',
    };
    const patchEnv = {};
    const patches = stagePatches(root, scratch, patchFramework, target, patchEnv);
    if (route.prepare) {
      const result = spawnStage(route.prepare, route.prepare.cwd ?? route.cwd, stage, env, options);
      if (result.error || result.status !== 0) {
        throw new Error('准备打包依赖失败：' + (result.error?.message ?? (result.stderr || result.stdout || '').slice(-6000)));
      }
    }
    await beforeBuild?.();
    if (JSON.stringify(workspaceBuildInputs(root, route)) !== JSON.stringify(inputs)) {
      throw new Error('准备打包时改变了 Workspace 构建输入：' + capability);
    }
    const result = spawnStage({ ...route, args }, route.cwd, stage, { ...env, ...patchEnv }, options);
    if (result.error || result.status !== 0) {
      throw new Error('能力包打包失败：' + (result.error?.message ?? (result.stderr || result.stdout || '').slice(-6000)));
    }
    if (collect && route.collectsDeclaredArtifact) declared.forEach(assertFresh);
    const frameworkPatches = patches && reportedPatches(patchEnv.BIFANG_PATCH_RECEIPT, patches);
    const { stdout, stderr } = result;
    const sources = collect ? sourcePaths(await collect({ route, stdout, stderr, buildOutput }), route) : declared;
    const buildRoots = [snapshot, scratch];
    if (snapshot && collect && route.artifactRoot) buildRoots.push(fs.realpathSync(route.artifactRoot));
    for (const file of sources) {
      const actual = fs.realpathSync(file);
      if (snapshot && !buildRoots.some(directory => relativeInside(directory, actual))) {
        throw new Error('本次制品位于构建源码和临时输出目录之外：' + file);
      }
      assertFresh(file);
    }
    const directory = collectionDirectory(root, capability, target, stage, identity.sourceHead ?? version ?? 'working-tree', destination);
    if (directory !== route.collectionDirectory) throw new Error('制品归档目录已改变，请重新预览');
    const { artifactPurpose, releaseCandidate, signingStatus } = route;
    const delivery = await collectBuild({ directory, sources, installer, async verify(artifacts) {
      const verification = await verify(artifacts);
      const evidence = verifyArtifacts && await verifyArtifacts({ root, route, identity, artifacts });
      return { ...verification, ...(evidence ? { artifacts: evidence } : {}) };
    }, identity: {
      project: destination?.project ?? parentWorkspace(root)?.member?.id ?? path.basename(root),
      ...identity, ...(frameworkPatches ? { frameworkPatches } : {}), capability, target, host: { platform: process.platform, arch: process.arch },
      artifactPurpose, releaseCandidate, signingStatus: identity.source === 'commit' ? 'unrecorded' : signingStatus,
    } });
    completed = { ...delivery, output: (stdout + stderr).trim().slice(-8000) };
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      const warning = '临时构建目录待清理：' + scratch + '（' + error.message + '）';
      if (completed) completed.cleanupWarning = warning;
      else if (failure instanceof Error) failure.message += '\n' + warning;
    }
  }
  return completed;
}
