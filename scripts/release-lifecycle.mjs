import fs from 'node:fs';
import path from 'node:path';
import { buildPackage, loadArtifactCollector } from './package-build.mjs';
import { collectionDirectory } from './build-artifacts.mjs';
import { readJson } from './catalog.mjs';
import { digest, hook, jsonBytes, ordinaryPath, projectRoot, projectStatePath, sha256 } from './lifecycle-io.mjs';
import { readLayer } from './managed-layer.mjs';
import { checkProject } from './project-lifecycle.mjs';
import { releaseGateConfiguration, releaseGateResults, testProjectUnits } from './project-gates.mjs';
import { readProjectVersion } from './project-version.mjs';
import { loadReleaseComponent } from './release-capability.mjs';
import { planSelection } from './selection.mjs';
import { releaseStages, spawnStage, stageEnvironment } from './stage-runner.mjs';
import { readReleaseRequest, requireShipTarget } from './workflow-forms.mjs';
import { gitDriver, workspaceGitDriver } from './git-capability.mjs';
import { checkProjectFramework, monorepoMember, parentWorkspace } from './workspace-layout.mjs';
import { frameworkCoreReports } from './workspace-rust-core.mjs';
import { readWorkspace, resolveWorkspaceProjects } from './workspace-runner.mjs';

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

async function resolvePackageRoute(catalog, root, plan, { capability, target, version, stage }) {
  const delivery = catalog.capabilities.get(capability);
  if (!delivery?.hooks.ship) throw new Error('找不到打包能力：' + capability);
  requireShipTarget(delivery, target, plan);
  const selected = [...new Set([...plan.selected, capability])];
  const offered = planSelection(catalog, selected);
  const existing = new Set(plan.steps.filter(step => step.projectEntry).map(step => step.id));
  if (offered.steps.some(step => step.projectEntry && !existing.has(step.id))) {
    throw new Error('打包能力不匹配当前项目的适配器');
  }
  const route = await (await hook(delivery, 'ship'))({ root, target, version, stage, plan });
  if (route.notesInputs || route.requiresReleaseNotes) {
    const { loadDocument, normalizeDisplayVersion } = await loadReleaseComponent(catalog, 'scripts/release-notes.mjs');
    const notesPath = ordinaryPath(root, 'release-notes.json');
    if (!fs.existsSync(notesPath)) throw new Error('所选打包目标需要标签中已提交的 release-notes.json，请先通过 PR 合入更新日志并重新发布');
    const notes = loadDocument(notesPath);
    if (notes.releases[0].version !== normalizeDisplayVersion(version)) {
      throw new Error('release-notes.json 的最新版本应与标签源码版本一致：' + version);
    }
  }
  return { route: { ...route, collectionDirectory: collectionDirectory(root, capability, target, stage, version) },
    skill: delivery.skill, form: delivery.packageForm?.file };
}

async function applyPackage({ catalog, root, release, preview, checks, config, driver, cargoConfigFile }) {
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
    const unit = testProjectUnits(root, checks, config, cargoConfigFile);
    verifySource();
    const result = await buildPackage({
      catalog, root, route: preview.route, cargoConfigFile,
      identity: { stage: release.channel, version: release.version, tag: release.tag, releaseHead: preview.releaseHead },
      verify(artifacts) {
        verifySource();
        const verification = releaseGateResults(root, config, release, unit, artifacts, cargoConfigFile);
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

// Pinned release packs use the original logical context path for filesystem and Git operations.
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
  return createReleaseWorkflow({
    digest, jsonBytes, ...releaseStateHost(releaseGit), projectRoot, readJson, sha256,
    readLayer, releaseProject, projectFramework, verifyFramework, projectChecks, readProjectVersion, startReleaseFix,
    readReleaseRequest, releaseStages, workspaceChannels, releaseGateConfiguration,
    releaseGateResults: (root, config, release, unit, artifacts) => releaseGateResults(root, config, release, unit, artifacts, cargoConfigFile),
    spawnStage, resolvePackageRoute, loadArtifactCollector, parentWorkspace,
    testProjectUnits: (root, reports, config) => testProjectUnits(root, reports, config, cargoConfigFile),
    applyPackage: context => applyPackage({ ...context, cargoConfigFile }),
  });
}

export async function prepareRelease(input) {
  const workflow = await releaseWorkflow(input.catalog, input.cargoConfigFile);
  if (!workflow.usesRemoteSource) throw new Error('新发布需要支持远端主分支同步的 release.workflow，请先预览并应用成员 upgrade');
  return workflow.prepareRelease(input);
}

const packageOptions = ['tag', 'stage', 'capability', 'target', 'e2e'];

export async function shipRelease(input, { packageOnly = false } = {}) {
  const { catalog, values, cargoConfigFile } = input;
  const root = projectRoot(values.root);
  const workflow = await releaseWorkflow(catalog, cargoConfigFile);
  if (packageOptions.some(key => values[key] !== undefined)) {
    if (!workflow.usesRemoteSource) throw new Error('按标签打包需要更新 release.workflow 与 git.release 能力');
    return workflow.shipRelease({ ...input, packageOnly: true });
  }
  const context = projectStatePath(root, 'release-context.json');
  if (!fs.existsSync(context)) throw new Error('按标签打包需要 --tag、--stage、--capability 和 --target');
  const release = readJson(context);
  if (release.after?.action === 'push') assertReleasePush(release.branch, release.channel, release.channelRef ?? release.channel);
  if (workflow.buildsWithHarness) return workflow.shipRelease({ ...input, packageOnly });
  if (values.apply === undefined && !packageOnly) return workflow.shipRelease(input);
  // A pinned older release pack still owns its tag checks and preview format.
  if (release.after?.action !== 'package') {
    if (packageOnly) throw new Error('build 需要已登记的 package 构建动作');
    return workflow.shipRelease(input);
  }
  const { sha256: expected, status, ...preview } = await workflow.shipRelease({ ...input, values: { ...values, apply: undefined } });
  if (status !== 'preview' || preview.route?.action !== 'package') throw new Error('需要打包预览');
  if (values.apply === undefined) return { status, sha256: expected, ...preview };
  if (values.apply !== expected) throw new Error('交付预览摘要不匹配');
  const state = releaseProject(catalog, root);
  const checks = await projectChecks(root, state.plan, projectFramework(root));
  return applyPackage({ catalog, root, release, preview, checks, cargoConfigFile,
    config: releaseGateConfiguration(root, checks, release), driver: await releaseGit(state, root, release.channel) });
}

export async function buildProject(input) {
  const { catalog, values, cargoConfigFile } = input;
  const root = projectRoot(values.root);
  if (values.local === undefined) return shipRelease(input, { packageOnly: true });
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

export async function pushProject({ catalog, values, installed, cargoConfigFile }) {
  const root = projectRoot(values.root);
  const workspace = monorepoMember(root);
  if (workspace) {
    return pushWorkspaceProjects({ root: workspace.root, targets: [workspace.member], catalogFor: () => catalog, values, cargoConfigFile });
  }
  const state = releaseProject(catalog, root, installed);
  const { layer, plan } = state;
  const driver = await releaseGit(state, root, 'test');
  const remote = driver.resolveRemote ? driver.resolveRemote(values.remote) : values.remote ?? 'origin';
  driver.remoteKnown(remote);
  const position = driver.inspectBranch();
  if (releaseStages.includes(position.branch)) throw new Error('test、beta 和 release 渠道通过 release 发布');
  driver.assertPushAllowed(remote, position.branch);
  const pullRequest = driver.describePullRequest(remote, {
    branch: position.branch,
    head: position.head,
    base: values.base,
    title: values['pr-title'],
    body: values['pr-body'],
  });
  const framework = projectFramework(root);
  const checks = await projectChecks(root, plan, framework, true);
  const preview = { root, stage: 'test', ...position, remote, inventorySha256: layer.sha256,
    ...(pullRequest ? { pullRequest } : {}),
    ...(framework.libraries.length ? { framework: framework.libraries } : {}) };
  const proposed = pushPreview(values, preview);
  if (proposed) return proposed;
  return driver.withLock(() => {
    const verifySource = () => {
      if (driver.inspectBranch(position.branch).head !== position.head) throw new Error('源码提交发生变化');
      driver.assertPushAllowed(remote, position.branch);
      verifyFramework(root, preview.framework);
    };
    verifySource();
    const verification = testProjectUnits(root, checks, undefined, cargoConfigFile);
    verifySource();
    const refs = driver.pushBranch(remote, position, pullRequest);
    const pr = driver.createPullRequest(remote, pullRequest);
    return { status: 'refs-verified', ...preview, verification, refs, pullRequest: pr };
  });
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
  const position = driver.inspectBranch();
  const channels = [...releaseStages, ...workspaceChannels(manifest)];
  if (channels.includes(position.branch)) throw new Error('test、beta 和 release 渠道通过 release 发布');
  const remote = driver.resolveRemote ? driver.resolveRemote(values.remote) : values.remote ?? 'origin';
  driver.assertPushAllowed(remote, position.branch);
  const remoteHead = driver.remoteBranch(remote, position.branch);
  const pullRequest = driver.describePullRequest(remote, {
    branch: position.branch,
    head: position.head,
    base: values.base,
    title: values['pr-title'],
    body: values['pr-body'],
  });
  const changes = driver.branchChanges(remoteHead ?? pullRequest?.baseHead, position.head, { fromMergeBase: !remoteHead });
  const affected = new Set();
  for (const file of changes ?? []) {
    const recordOwner = /^docs\/(?:work_plan|adr|changelog)\/([^/]+)\/[^/]+\.md$/u.exec(file)?.[1];
    const member = manifest.projects.find(project => project.id === recordOwner || file.startsWith(project.directory + '/') ||
      file.startsWith('.harness/projects/' + project.id + '/'));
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
    tests.push({ member, checks, identity: { id: member.id, inventorySha256: layer.sha256,
      ...(framework.libraries.length ? { framework: framework.libraries } : {}) } });
  }
  const preview = { root, stage: 'test', ...position, remote, remoteHead,
    ...(pullRequest ? { pullRequest } : {}), projects: tests.map(test => test.identity) };
  const proposed = pushPreview(values, preview);
  if (proposed) return proposed;
  return driver.withLock(() => {
    const verifySource = () => {
      if (driver.inspectBranch(position.branch).head !== position.head) throw new Error('源码提交发生变化');
      driver.assertPushAllowed(remote, position.branch);
      for (const { member, identity } of tests) verifyFramework(member.root, identity.framework);
    };
    verifySource();
    const verification = tests.map(({ member, checks }) => ({
      id: member.id, unit: testProjectUnits(member.root, checks, undefined, cargoConfigFile),
    }));
    verifySource();
    if (driver.remoteBranch(remote, position.branch) !== remoteHead) throw new Error('远端分支已改变，请重新预览');
    const refs = driver.pushBranch(remote, position, pullRequest);
    const pr = driver.createPullRequest(remote, pullRequest);
    return { status: 'refs-verified', ...preview, verification, refs, pullRequest: pr };
  });
}
