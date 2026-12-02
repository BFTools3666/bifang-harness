import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { artifactStamp, collectBuild, collectionDirectory } from './build-artifacts.mjs';
import { loadReleaseComponent } from './release-capability.mjs';
import { cargoBuildResource, spawnStage } from './stage-runner.mjs';
import { ordinaryPath } from './lifecycle-io.mjs';
import { parentWorkspace } from './workspace-layout.mjs';

export async function loadArtifactCollector(catalog, capability, action = 'ship') {
  const { collectArtifacts } = await import(pathToFileURL(catalog.capabilities.get(capability).hooks[action]).href);
  if (collectArtifacts !== undefined && typeof collectArtifacts !== 'function') {
    throw new Error(capability + ' 的 collectArtifacts 应为函数');
  }
  return collectArtifacts;
}

function sourcePaths(paths, route) {
  if (!Array.isArray(paths) || paths.some(file => typeof file !== 'string' || !file.trim())) {
    throw new Error(route.capability + ' 返回了无效的制品路径');
  }
  return paths.map(file => path.resolve(route.cwd, file));
}

export async function buildPackage({ catalog, root, route, identity, action = 'ship', verify, cargoConfigFile }) {
  const { capability, target } = route;
  const { stage, version } = identity;
  const collect = await loadArtifactCollector(catalog, capability, action);
  const artifact = route.artifact ?? route.output;
  const declared = sourcePaths(route.artifacts ?? (artifact === undefined ? [] : [artifact]), route);
  const before = new Map(declared.map(file => [file, artifactStamp(file)]));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'bifang-build-'));
  let completed;
  let failure;
  try {
    const env = {};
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
    const result = spawnStage({ ...route, args }, route.cwd, stage, env, {
      projectRoot: root, cargoConfigFile, cargoConfigCandidate,
      timeout: 30 * 60_000, maxBuffer: 24 * 1024 * 1024, encoding: 'utf8',
    });
    if (result.error || result.status !== 0) {
      throw new Error('能力包打包失败：' + (result.error?.message ?? (result.stderr || result.stdout || '').slice(-6000)));
    }
    const { stdout, stderr } = result;
    const sources = collect ? sourcePaths(await collect({ route, stdout, stderr, buildOutput }), route) : declared;
    for (const file of sources) {
      if (before.has(file) && before.get(file) !== null && before.get(file) === artifactStamp(file)) {
        throw new Error('构建未更新已存在的制品：' + file);
      }
    }
    const directory = collectionDirectory(root, capability, target, stage, version ?? 'working-tree');
    if (directory !== route.collectionDirectory) throw new Error('制品归档目录已改变，请重新预览');
    const { artifactPurpose, releaseCandidate, signingStatus } = route;
    const delivery = await collectBuild({ directory, sources, verify, identity: {
      project: parentWorkspace(root)?.member?.id ?? path.basename(root),
      ...identity, capability, target, host: { platform: process.platform, arch: process.arch },
      artifactPurpose, releaseCandidate, signingStatus,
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
