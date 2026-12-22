import fs from 'node:fs';
import path from 'node:path';
import { buildPackage, loadArtifactCollector, workspaceBuildInputs } from './package-build.mjs';
import { collectionDirectory } from './build-artifacts.mjs';
import { assertFields, readJson } from './catalog.mjs';
import { digest, hook, jsonBytes, ordinaryPath, projectRoot, projectStatePath, relativeInside, sha256 } from './lifecycle-io.mjs';
import { commitBuildMembers, commitBuildSource, withCommitBuildSource } from './commit-build-source.mjs';
import { readLayer } from './managed-layer.mjs';
import { checkProject } from './project-lifecycle.mjs';
import { loadAcceptance } from './qa-capability.mjs';
import { readProjectVersion } from './project-version.mjs';
import { loadReleaseComponent } from './release-capability.mjs';
import { planSelection, qaVerifyId } from './selection.mjs';
import { releaseStages, spawnStage, stageEnvironment } from './stage-runner.mjs';
import { readReleaseRequest, requireShipTarget } from './workflow-forms.mjs';
import { gitDriver, workspaceGitDriver } from './git-capability.mjs';
import { checkProjectFramework, monorepoMember, parentWorkspace } from './workspace-layout.mjs';
import { frameworkCoreReports } from './workspace-rust-core.mjs';
import { readWorkspace, resolveWorkspaceProjects } from './workspace-runner.mjs';
import { checkRustStructure } from './structure-gate.mjs';

function workspaceChannels(manifest) {
  // Preserve the protection of branches created by the earlier per-member release workflow.
  return manifest.projects.flatMap(member => releaseStages.map(stage => member.id + '/' + stage));
}

function projectFramework(root) {
  return checkProjectFramework(root).report;
}

function verifyFramework(root, expected) {
  if (digest(projectFramework(root).libraries) !== digest(expected ?? [])) {
    throw new Error('Workspace 的 framework 源码与本次确认的版本不一致');
  }
}

function releaseProject(catalog, root, layer = readLayer(root)) {
  if (!layer) throw new Error('先建立项目的受管清单');
  const plan = planSelection(catalog, layer.selection.selected);
  const workspace = monorepoMember(root);
  return { layer, plan, member: workspace?.member, workspace };
}

async function releaseGit(state, root, stage) {
  return gitDriver(state.plan, { root: state.workspace?.root ?? root, env: stageEnvironment(stage) });
}

function assertReleasePush(branch, channel, target) {
  if (!['main', 'master'].includes(branch) || !releaseStages.includes(channel) || target !== channel) {
    throw new Error('发布推送必须从 main 或 master 到与渠道同名的 test、beta 或 release 分支');
  }
}

async function projectChecks(root, plan, framework, allowWorkflow = false) {
  return frameworkCoreReports(await checkProject(root, plan, allowWorkflow), framework);
}

async function resolvePackageRoute(catalog, root, plan, { capability, target, version, stage, sourceHead, destination }) {
  const delivery = catalog.capabilities.get(capability);
  if (!delivery?.hooks.ship) throw new Error('找不到打包能力：' + capability);
  requireShipTarget(delivery, target, plan);
  const selected = [...new Set([...plan.selected, capability])];
  const offered = planSelection(catalog, selected);
  const existing = new Set(plan.steps.filter(step => step.projectEntry).map(step => step.id));
  if (offered.steps.some(step => step.projectEntry && !existing.has(step.id))) {
    throw new Error('打包能力不匹配当前项目的适配器');
  }
  const workspaceRoot = monorepoMember(root)?.root;
  const route = await (await hook(delivery, 'ship'))({ root, target, version, stage, plan, workspaceRoot,
    ...(sourceHead ? { source: 'commit', sourceHead } : {}) });
  const sourceLabel = sourceHead ? '选定提交' : '标签';
  if (route.notesInputs || route.requiresReleaseNotes) {
    const { loadDocument, normalizeDisplayVersion } = await loadReleaseComponent(catalog, 'scripts/release-notes.mjs');
    const notesPath = ordinaryPath(root, 'release-notes.json');
    if (!fs.existsSync(notesPath)) throw new Error('所选打包目标需要' + sourceLabel + '中已提交的 release-notes.json');
    const notes = loadDocument(notesPath);
    if (notes.releases[0].version !== normalizeDisplayVersion(version)) {
      throw new Error('release-notes.json 的最新版本应与' + sourceLabel + '源码版本一致：' + version);
    }
  }
  return { route: { ...route, collectionDirectory: collectionDirectory(root, capability, target, stage, sourceHead ?? version, destination) },
    skill: delivery.skill, form: delivery.packageForm?.file };
}

async function applyPackage({ catalog, root, release, preview, checks, config, driver, cargoConfigFile, qa }) {
  const verifySource = () => {
    const ownSource = release.schemaVersion === 3;
    const now = ownSource ? driver.inspectTaggedSource(release.tag) :
      driver.inspectShip(release.branch, release.channelRef ?? release.channel, release.tag);
    const source = ownSource ? now.head : now.parent;
    if (now.head !== preview.releaseHead || now.tagged !== now.head || source !== release.sourceHead) {
      throw new Error('发布引用发生变化');
    }
    verifyFramework(root, release.framework);
  };
  return driver.withLock(async () => {
    verifySource();
    const unit = qa.testProjectUnits(root, checks, config);
    verifySource();
    const result = await buildPackage({
      catalog, root, route: preview.route, cargoConfigFile,
      identity: { stage: release.channel, version: release.version, tag: release.tag, releaseHead: preview.releaseHead },
      verify(artifacts) {
        verifySource();
        const verification = qa.releaseGateResults(root, config, release, unit, artifacts);
        verifySource();
        return verification;
      },
    });
    return { status: 'package-command-completed', ...preview, ...result, nextRole: 'operations' };
  });
}

function startReleaseFix(driver, source) {
  const plan = driver.planBranch({ type: 'fixed', summary: 'release-' + source.head.slice(0, 12),
    remote: source.remote, base: source.branch, sourceHead: source.head });
  return driver.createBranch(plan);
}

// release.workflow addresses its context by the logical member path; map it to the resolved state directory.
export function releaseStateHost(releaseGit) {
  const context = '.harness/release-context.json';
  return {
    ordinaryPath: (root, file) => file === context ? projectStatePath(root, 'release-context.json') : ordinaryPath(root, file),
    async releaseGit(state, root, stage) {
      const git = await releaseGit(state, root, stage);
      const driver = { ...git, publish(remote, branch, channel, tag, head) {
        assertReleasePush(branch, stage, channel);
        return git.publish(remote, branch, channel, tag, head, { includeBranch: false });
      } };
      if (!state.member) return driver;
      const logical = state.member.directory + '/' + context;
      const actual = path.relative(state.workspace.root, projectStatePath(root, 'release-context.json')).split(path.sep).join('/');
      if (logical === actual) return driver;
      const physicalPaths = paths => paths.map(file => file === logical ? actual : file);
      return {
        ...driver,
        commit: (paths, ...args) => driver.commit(physicalPaths(paths), ...args),
        unstage: paths => driver.unstage(physicalPaths(paths)),
        commitFiles(head) {
          const files = driver.commitFiles(head);
          if (files.includes(logical)) throw new Error('发布提交仍包含旧的成员状态路径：' + logical);
          return files.map(file => file === actual ? logical : file);
        },
      };
    },
  };
}

async function releaseWorkflow(catalog, cargoConfigFile) {
  const { createReleaseWorkflow } = await loadReleaseComponent(catalog, 'scripts/release-workflow.mjs');
  if (typeof createReleaseWorkflow !== 'function') throw new Error('release.workflow 缺少发布流程入口');
  const qa = await loadAcceptance([catalog.capabilities.get(qaVerifyId)], cargoConfigFile);
  const workflow = createReleaseWorkflow({
    digest, jsonBytes, ...releaseStateHost(releaseGit), projectRoot, readJson, sha256,
    readLayer, releaseProject, projectFramework, verifyFramework, projectChecks, readProjectVersion, startReleaseFix,
    readReleaseRequest, releaseStages, workspaceChannels,
    testProjectUnits: qa.testProjectUnits, releaseGateConfiguration: qa.releaseGateConfiguration,
    releaseGateResults: qa.releaseGateResults,
    spawnStage, resolvePackageRoute, loadArtifactCollector, parentWorkspace,
    applyPackage: context => applyPackage({ ...context, cargoConfigFile, qa }),
  });
  if (!workflow.usesRemoteSource || !workflow.buildsWithHarness) {
    throw new Error('release.workflow 版本过旧，请先预览并应用成员 upgrade');
  }
  return workflow;
}

export async function prepareRelease(input) {
  const workflow = await releaseWorkflow(input.catalog, input.cargoConfigFile);
  return workflow.prepareRelease(input);
}

const packageOptions = ['tag', 'stage', 'capability', 'target', 'e2e'];

export async function shipRelease(input, { packageOnly = false } = {}) {
  const { catalog, values, cargoConfigFile } = input;
  const root = projectRoot(values.root);
  const workflow = await releaseWorkflow(catalog, cargoConfigFile);
  if (packageOptions.some(key => values[key] !== undefined)) return workflow.shipRelease({ ...input, packageOnly: true });
  const context = projectStatePath(root, 'release-context.json');
  if (!fs.existsSync(context)) throw new Error('按标签打包需要 --tag、--stage、--capability 和 --target');
  const release = readJson(context);
  if (release.after?.action === 'push') assertReleasePush(release.branch, release.channel, release.channelRef ?? release.channel);
  return workflow.shipRelease({ ...input, packageOnly });
}

export async function buildProject(input) {
  const { catalog, values, cargoConfigFile } = input;
  const root = projectRoot(values.root);
  if (values.commit !== undefined) return buildCommitProjects(input);
  if (values.request !== undefined) throw new Error('build --request 需要 --commit 和 --stage release');
  if (values.local === undefined) {
    if (!packageOptions.some(key => values[key] !== undefined)) {
      throw new Error('先用 form package 核对本次构建项目和目标。按标签打包需要 --tag、--stage、--capability 和 --target');
    }
    return shipRelease(input, { packageOnly: true });
  }
  if (packageOptions.some(key => values[key] !== undefined)) throw new Error('--local 使用 dev 阶段，仅从当前工作树构建');

  const { layer, plan } = releaseProject(catalog, root);
  const step = plan.steps.find(item => item.id === values.local && item.hooks.build);
  if (!step) throw new Error('当前项目未启用本地构建能力：' + values.local);
  checkProjectFramework(root);
  const spec = await (await hook(step, 'build'))({ root, plan, stage: 'dev' });
  const route = { ...spec, capability: step.id, collectionDirectory:
    collectionDirectory(root, step.id, spec.target, 'dev', 'working-tree') };
  const identity = { stage: 'dev', source: 'working-tree' };
  const preview = { root, ...identity, inventorySha256: layer.sha256, route };
  const expected = digest(preview);
  if (values.apply === undefined) return { status: 'preview', sha256: expected, ...preview };
  if (values.apply !== expected) throw new Error('本地构建预览摘要不匹配');
  const result = await buildPackage({ catalog, root, route, identity, action: 'build', verify: () => ({}), cargoConfigFile });
  return { status: 'build-completed', ...preview, ...result };
}

function commitPackageSelections(values) {
  if (values.stage !== 'release' || values.tag !== undefined || values.capability !== undefined) {
    throw new Error('提交打包需要 --commit 和 --stage release，能力通过 --local 或批量 --request 指定');
  }
  if (values.request === undefined) {
    if (values.project?.length > 1) throw new Error('多个成员的能力与目标请通过 --request 指定');
    if (!values.local?.trim() || !values.target?.trim()) {
      throw new Error('先用 form package --commit <SHA> --stage release 核对本次构建项目和目标。提交打包需要 --local <打包能力 ID> 和 --target <目标>');
    }
    return [{ project: values.project?.[0], capability: values.local, target: values.target }];
  }
  if (values.project || values.local !== undefined || values.target !== undefined) {
    throw new Error('批量 --request 内须提供完整的成员、打包能力和目标');
  }
  const request = readJson(path.resolve(values.request));
  assertFields(request, ['schemaVersion', 'projects'], '构建请求');
  if (request.schemaVersion !== 1 || !Array.isArray(request.projects) || !request.projects.length) {
    throw new Error('构建请求需要 schemaVersion 1 和非空的 projects');
  }
  const seen = new Set();
  for (const entry of request.projects) {
    assertFields(entry, ['project', 'capability', 'target'], '成员构建请求');
    const { project, capability, target } = entry;
    if ([project, capability, target].some(value => typeof value !== 'string' || !value.trim())) {
      throw new Error('成员构建请求需要 project、capability 和 target');
    }
    const key = JSON.stringify([project, capability, target]);
    if (seen.has(key)) throw new Error('重复的构建目标：' + [project, capability, target].join(' / '));
    seen.add(key);
  }
  return request.projects;
}

function displaySnapshotRoute(route, snapshot) {
  if (typeof route === 'string') return route.replaceAll(snapshot, '<源码快照>');
  if (Array.isArray(route)) return route.map(value => displaySnapshotRoute(value, snapshot));
  if (route && typeof route === 'object') return Object.fromEntries(Object.entries(route)
    .map(([key, value]) => [key, displaySnapshotRoute(value, snapshot)]));
  return route;
}

export async function buildCommitProjects({ values, catalogFor, cargoConfigFile }) {
  const targets = commitPackageSelections(values);
  const source = commitBuildSource(values.root, values.commit);
  const identity = { source: 'commit', sourceHead: source.sourceHead, stage: values.stage };
  const gates = { e2e: { enabled: values.e2e === true } };
  const host = { platform: process.platform, arch: process.arch };

  async function prepare({ snapshot, scope, readCommittedFile }, member, { capability, target }) {
    const root = member.root;
    const layer = readLayer(root);
    const catalog = await catalogFor(root, layer);
    const { plan } = releaseProject(catalog, root, layer);
    const workspace = monorepoMember(root);
    const workspaceRoot = workspace?.root;
    const destination = { root: workspaceRoot ? path.resolve(source.live, path.relative(scope, workspaceRoot)) : source.live,
      project: member.id ?? workspace?.member.id ?? path.basename(source.live) };
    const { version } = await readProjectVersion(root, plan, identity.stage);
    const resolved = await resolvePackageRoute(catalog, root, plan, { ...identity, capability, target, version, destination });
    const route = { ...resolved.route, capability, target };
    if (!route.prepare && route.command === 'pnpm') {
      let directory = route.cwd;
      while (relativeInside(snapshot, directory)) {
        if (fs.lstatSync(path.join(directory, 'pnpm-lock.yaml'), { throwIfNoEntry: false })?.isFile()) {
          route.prepare = { cwd: directory, command: 'pnpm', args: ['install', '--frozen-lockfile'] };
          break;
        }
        if (directory === snapshot) break;
        directory = path.dirname(directory);
      }
    }
    for (const cwd of [route.cwd, route.prepare?.cwd ?? route.cwd]) {
      if (!path.isAbsolute(cwd) || !relativeInside(snapshot, fs.realpathSync(cwd))) {
        throw new Error('打包命令目录必须位于选定提交的源码快照：' + cwd);
      }
    }
    const inputs = workspaceBuildInputs(root, route);
    for (const input of inputs) {
      const original = readCommittedFile(ordinaryPath(workspaceRoot, input.path));
      if (sha256(original) !== input.sha256) {
        throw new Error(`${destination.project} / ${target} 的 Workspace 暂存文件与选定提交字节不同：${input.path}`);
      }
    }
    const checks = await projectChecks(root, plan, projectFramework(root));
    const release = { channel: identity.stage, gates };
    const qa = await loadAcceptance(plan.steps, cargoConfigFile);
    const config = qa.releaseGateConfiguration(root, checks, release);
    const adapter = catalog.capabilities.get(capability).hooks.ship;
    const preview = { project: destination.project, version, inventorySha256: layer.sha256,
      adapterSha256: sha256(fs.readFileSync(adapter)), workspaceInputs: inputs,
      route: displaySnapshotRoute({ ...route, skill: resolved.skill, form: resolved.form }, snapshot) };
    return { catalog, root, route, destination, checks, release, config, preview, qa };
  }

  const ids = targets[0].project === undefined ? undefined : [...new Set(targets.map(target => target.project))];
  const projects = await withCommitBuildSource(source, async context => {
    const members = new Map(commitBuildMembers(context.scope, ids).map(member => [member.id, member]));
    const projects = [];
    for (const target of targets) projects.push((await prepare(context, members.get(target.project), target)).preview);
    return projects;
  });
  const preview = { root: source.live, ...identity, host, gates, projects };
  const expected = digest(preview);
  if (values.apply === undefined) return { status: 'preview', sha256: expected, ...preview };
  if (values.apply !== expected) throw new Error('本地提交打包预览摘要不匹配，请重新预览');

  const completed = [];
  for (const target of targets) {
    try {
      const result = await withCommitBuildSource(source, async context => {
        const [member] = commitBuildMembers(context.scope, target.project === undefined ? undefined : [target.project]);
        const { catalog, root, route, destination, checks, release, config, preview, qa } = await prepare(context, member, target);
        if (digest(preview) !== digest(projects[completed.length])) throw new Error('成员打包输入已改变，请重新预览');
        let unit;
        return buildPackage({ catalog, root, route, destination, snapshot: context.snapshot, cargoConfigFile,
          identity: { ...identity, version: preview.version, workspaceInputs: preview.workspaceInputs },
          beforeBuild() { unit = qa.testProjectUnits(root, checks, config); },
          verify: artifacts => qa.releaseGateResults(root, config, release, unit, artifacts),
        });
      });
      completed.push({ ...projects[completed.length], ...result });
    } catch (error) {
      const earlier = completed.length ? '\n已完成的成员清单：\n' + completed.map(project => project.manifest).join('\n') : '';
      throw new Error([target.project, target.target].filter(Boolean).join(' / ') + '：' + error.message + earlier, { cause: error });
    }
  }
  return { status: 'build-completed', ...preview, projects: completed,
    artifacts: completed.flatMap(project => project.artifacts),
    ...(completed.length === 1 ? { manifest: completed[0].manifest, verification: completed[0].verification } : {}) };
}

function syncBeforePush(driver, remote, base, approvedTarget) {
  if (driver.isRemoteEmpty(remote) || typeof driver.syncPrimary !== 'function') return undefined;
  const selected = base ?? approvedTarget?.base;
  const targetBase = ['main', 'master'].includes(selected) ? selected : undefined;
  const expectedBaseHead = approvedTarget?.base === targetBase ? approvedTarget?.baseHead : undefined;
  return driver.syncPrimary({ remote, base: targetBase, expectedBaseHead });
}

function requireApprovedTarget(approved, current) {
  if (approved !== undefined && (approved?.base !== current?.base || approved?.baseHead !== current?.baseHead)) {
    throw new Error('PR 目标分支已变化，请重新预览推送');
  }
}

function requireCurrentPrimary(pullRequest, actual) {
  if (['main', 'master'].includes(pullRequest?.base) && pullRequest.baseHead !== actual) {
    throw Object.assign(new Error('PR 目标主分支已变化，请重新同步后推送'), { code: 'BIFANG_PR_BASE_CHANGED' });
  }
}

async function withCurrentPrimary(operation, { apply }) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (error?.code !== 'BIFANG_PR_BASE_CHANGED' || apply !== undefined || attempt === 3) throw error;
    }
  }
}

function requireReadyPullRequestDriver(driver) {
  if (driver.readyPullRequestCreation !== true) {
    throw new Error('当前项目锁定的 git.release 尚未支持新版草稿 PR 检查，请升级 Harness 受管层后重新执行 push');
  }
}

function finalizePushDelivery(driver, remote, position, pullRequest) {
  const refs = driver.pushBranch(remote, position, pullRequest);
  const pr = driver.createPullRequest(remote, pullRequest);
  const verifyBase = () => {
    if (pr?.status !== 'skipped' && ['main', 'master'].includes(pullRequest?.base) && typeof driver.remoteBranch === 'function') {
      requireCurrentPrimary(pullRequest, driver.remoteBranch(remote, pullRequest.base));
    }
  };
  verifyBase();
  const merge = typeof driver.mergePullRequest === 'function'
    ? driver.mergePullRequest(remote, pr, { head: position.head })
    : { status: 'skipped', reason: '当前加载的 git.release 版本尚未支持自动合并 PR，请更新 git 能力包或升级受管层' };
  if (merge?.status === 'skipped') verifyBase();
  const cleanup = pullRequest && pr?.status === 'skipped'
    ? { status: 'skipped', reason: 'PR 尚未创建，保留本地与远端工作分支以便继续提交' }
    : typeof driver.finishPushCleanup === 'function'
    ? driver.finishPushCleanup(remote, {
      branch: position.branch,
      head: position.head,
      base: pullRequest?.base,
      merged: merge?.status === 'merged',
    })
    : { status: 'skipped', reason: '当前加载的 git.release 版本尚未支持自动切回主分支与清理业务分支，请更新 git 能力包或升级受管层' };
  return { refs, pr, merge, cleanup };
}

export async function pushProject({ catalog, values, installed, cargoConfigFile }) {
  const root = projectRoot(values.root);
  const workspace = monorepoMember(root);
  if (workspace) {
    return pushWorkspaceProjects({ root: workspace.root, targets: [workspace.member], catalogFor: () => catalog, values, cargoConfigFile });
  }
  const state = releaseProject(catalog, root, installed);
  const { layer, plan } = state;
  const driver = await releaseGit(state, root, 'test');
  requireReadyPullRequestDriver(driver);
  const remote = driver.resolveRemote ? driver.resolveRemote(values.remote) : values.remote ?? 'origin';
  driver.remoteKnown(remote);
  const initialPosition = driver.inspectBranch();
  if (releaseStages.includes(initialPosition.branch)) throw new Error('test、beta 和 release 渠道通过 release 发布');
  driver.assertPushAllowed(remote, initialPosition.branch);
  let approvedTarget;
  async function inspectPushState(position, sync) {
    const pullRequest = driver.describePullRequest(remote, {
      branch: position.branch,
      head: position.head,
      base: values.base,
      title: values['pr-title'],
      body: values['pr-body'],
    });
    requireApprovedTarget(approvedTarget, pullRequest);
    if (sync && sync.base === pullRequest?.base) requireCurrentPrimary(pullRequest, sync.baseHead);
    const framework = projectFramework(root);
    const checks = await projectChecks(root, plan, framework, true);
    const preview = { root, stage: 'test', ...position, remote, inventorySha256: layer.sha256,
      ...(pullRequest ? { pullRequest } : {}),
      ...(framework.libraries.length ? { framework: framework.libraries } : {}) };
    return { pullRequest, checks, preview };
  }
  if (values.preview || values.apply !== undefined) {
    const { preview } = await inspectPushState(initialPosition);
    const proposed = pushPreview(values, preview);
    if (proposed) return proposed;
    approvedTarget = preview.pullRequest ?? null;
  }
  return driver.withLock(() => withCurrentPrimary(async () => {
    const sync = syncBeforePush(driver, remote, values.base, approvedTarget);
    const position = driver.inspectBranch(initialPosition.branch);
    const { pullRequest, checks, preview } = await inspectPushState(position, sync);
    const verifySource = () => {
      if (driver.inspectBranch(position.branch).head !== position.head) throw new Error('源码提交发生变化');
      driver.assertPushAllowed(remote, position.branch);
      verifyFramework(root, preview.framework);
    };
    verifySource();
    const qa = await loadAcceptance(plan.steps, cargoConfigFile);
    const verification = qa.testProjectUnits(root, checks);
    const structure = await checkRustStructure({ gateRoot: root, members: [{ root, plan }], cargoConfigFile });
    verifySource();
    const { refs, pr, merge, cleanup } = finalizePushDelivery(driver, remote, position, pullRequest);
    return { status: 'refs-verified', ...preview, ...(sync ? { sync } : {}), verification,
      ...(structure.length ? { structure } : {}), refs, pullRequest: pr,
      ...(merge ? { merge } : {}), ...(cleanup ? { cleanup } : {}) };
  }, values));
}

function pushPreview(values, preview) {
  if (values.preview && values.apply !== undefined) throw new Error('--preview 与 --apply 请选择一种');
  if (!values.preview && values.apply === undefined) return;
  const expected = digest(preview);
  if (values.preview) return { status: 'preview', sha256: expected, ...preview };
  if (values.apply !== expected) throw new Error('推送预览摘要不匹配');
}

export async function pushWorkspaceProjects({ root: input, targets, catalogFor, values, cargoConfigFile }) {
  const root = projectRoot(input);
  const { manifest } = readWorkspace(root);
  if (manifest.repository !== 'monorepo') throw new Error('Workspace 分支推送需要 Monorepo 清单');
  const members = resolveWorkspaceProjects(root, targets.map(target => target.id));
  const states = await Promise.all(members.map(async member => {
    const layer = readLayer(member.root);
    return { ...releaseProject(await catalogFor(member.root, layer), member.root, layer), member };
  }));
  const driver = await workspaceGitDriver(states.map(({ plan }) => plan), { root, env: stageEnvironment('test') });
  requireReadyPullRequestDriver(driver);
  const initialPosition = driver.inspectBranch();
  const channels = [...releaseStages, ...workspaceChannels(manifest)];
  if (channels.includes(initialPosition.branch)) throw new Error('test、beta 和 release 渠道通过 release 发布');
  const remote = driver.resolveRemote ? driver.resolveRemote(values.remote) : values.remote ?? 'origin';
  driver.assertPushAllowed(remote, initialPosition.branch);
  let approvedTarget;
  async function inspectWorkspacePush(position, sync) {
    const remoteHead = driver.remoteBranch(remote, position.branch);
    const pullRequest = driver.describePullRequest(remote, {
      branch: position.branch,
      head: position.head,
      base: values.base,
      title: values['pr-title'],
      body: values['pr-body'],
    });
    requireApprovedTarget(approvedTarget, pullRequest);
    if (sync && sync.base === pullRequest?.base) requireCurrentPrimary(pullRequest, sync.baseHead);
    const compareToBase = pullRequest?.baseHead && (sync?.status === 'synchronized' ||
      (sync?.baseHead === pullRequest.baseHead && remoteHead && !driver.branchChanges(pullRequest.baseHead, remoteHead)));
    const changes = compareToBase
      ? driver.branchChanges(pullRequest.baseHead, position.head, { fromMergeBase: true })
      : driver.branchChanges(remoteHead ?? pullRequest?.baseHead, position.head, { fromMergeBase: !remoteHead });
    const affected = new Set();
    for (const file of changes ?? []) {
      const docsDirectory = /^docs\/([^/]+)\//u.exec(file)?.[1];
      const isRecordDirectory = ['work_plan', 'adr', 'changelog'].includes(docsDirectory);
      const recordOwner = isRecordDirectory ? /^docs\/[^/]+\/([^/]+)\/[^/]+\.md$/u.exec(file)?.[1] : undefined;
      const documentationOwner = isRecordDirectory ? undefined : docsDirectory;
      const member = manifest.projects.find(project => {
        const versionPaths = project.versionInputs?.paths;
        return project.id === recordOwner || file.startsWith(project.directory + '/') ||
          file.startsWith('.harness/projects/' + project.id + '/') ||
          (project.id === documentationOwner && Array.isArray(versionPaths) && versionPaths.includes('docs/' + project.id));
      });
      if (member) affected.add(member.id);
      else for (const project of manifest.projects) affected.add(project.id);
    }
    if (!changes) for (const project of manifest.projects) affected.add(project.id);
    const selected = new Set(members.map(member => member.id));
    const omitted = [...affected].filter(id => !selected.has(id));
    if (omitted.length) throw new Error('推送会影响其他子项目，请同时选择：' + omitted.join('、'));
    const tests = [];
    for (const { member, layer, plan } of states) {
      const framework = projectFramework(member.root);
      const checks = await projectChecks(member.root, plan, framework, true);
      const qa = await loadAcceptance(plan.steps, cargoConfigFile);
      tests.push({ member, checks, qa, identity: { id: member.id, inventorySha256: layer.sha256,
        ...(framework.libraries.length ? { framework: framework.libraries } : {}) } });
    }
    const preview = { root, stage: 'test', ...position, remote, remoteHead,
      ...(pullRequest ? { pullRequest } : {}), projects: tests.map(test => test.identity) };
    return { remoteHead, pullRequest, tests, preview };
  }
  if (values.preview || values.apply !== undefined) {
    const { preview } = await inspectWorkspacePush(initialPosition);
    const proposed = pushPreview(values, preview);
    if (proposed) return proposed;
    approvedTarget = preview.pullRequest ?? null;
  }
  return driver.withLock(() => withCurrentPrimary(async () => {
    const sync = syncBeforePush(driver, remote, values.base, approvedTarget);
    const position = driver.inspectBranch(initialPosition.branch);
    const { remoteHead, pullRequest, tests, preview } = await inspectWorkspacePush(position, sync);
    const verifySource = () => {
      if (driver.inspectBranch(position.branch).head !== position.head) throw new Error('源码提交发生变化');
      driver.assertPushAllowed(remote, position.branch);
      for (const { member, identity } of tests) verifyFramework(member.root, identity.framework);
    };
    verifySource();
    const verification = tests.map(({ member, checks, qa }) => ({
      id: member.id, unit: qa.testProjectUnits(member.root, checks),
    }));
    const structure = await checkRustStructure({ gateRoot: root,
      members: states.map(({ member, plan }) => ({ root: member.root, plan })), cargoConfigFile });
    verifySource();
    if (driver.remoteBranch(remote, position.branch) !== remoteHead) throw new Error('远端分支已改变，请重新预览');
    const { refs, pr, merge, cleanup } = finalizePushDelivery(driver, remote, position, pullRequest);
    return { status: 'refs-verified', ...preview, ...(sync ? { sync } : {}), verification,
      ...(structure.length ? { structure } : {}), refs, pullRequest: pr,
      ...(merge ? { merge } : {}), ...(cleanup ? { cleanup } : {}) };
  }, values));
}
