import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readJson } from './catalog.mjs';
import { digest, hook, jsonBytes, ordinaryPath, projectRoot, sha256 } from './lifecycle-io.mjs';
import { readLayer } from './managed-layer.mjs';
import { checkProject } from './project-lifecycle.mjs';
import { releaseGateConfiguration, releaseGateResults, testProjectUnits } from './project-gates.mjs';
import { readProjectVersion } from './project-version.mjs';
import { loadDocument, parseDocumentBytes, renderDocument, validateDocument } from './release-notes.mjs';
import { planSelection } from './selection.mjs';
import { releaseStages, spawnStage, stageEnvironment } from './stage-runner.mjs';
import { readReleaseRequest, requireShipTarget } from './workflow-forms.mjs';
import { git } from '../.agents/skills/bifang-git-release/scripts/repository.mjs';
import { checkProjectFramework, monorepoMember } from './workspace-layout.mjs';
import { frameworkCoreReports } from './workspace-rust-core.mjs';
import { readWorkspace, resolveWorkspaceProjects } from './workspace-runner.mjs';

const notesPath = 'release-notes.json';
const contextPath = '.harness/release-context.json';
const touched = [contextPath, notesPath];

function workspaceChannels(manifest) {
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

function releaseProject(catalog, root, stage) {
  const layer = readLayer(root);
  if (!layer) throw new Error('先建立项目的受管清单');
  const plan = planSelection(catalog, layer.selection.selected);
  const workspace = monorepoMember(root);
  const member = workspace?.member;
  const paths = member ? touched.map(file => member.directory + '/' + file) : touched;
  return { layer, plan, member, paths, workspace, driver: git({ root: workspace?.root ?? root, env: stageEnvironment(stage) }) };
}

function optionalFile(root, relative) {
  const file = ordinaryPath(root, relative);
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (entry && !entry.isFile()) throw new Error(relative + ' 应为普通文件');
  return { file, before: entry ? fs.readFileSync(file) : null };
}

function replace(file, payload) {
  const stage = fs.mkdtempSync(path.join(path.dirname(file), '.bifang-release-'));
  const candidate = path.join(stage, 'data');
  try {
    fs.writeFileSync(candidate, payload, { flag: 'wx' });
    fs.renameSync(candidate, file);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function saveMetadata(driver, edits, head, version, paths) {
  const written = [];
  let staged = false;
  try {
    for (const edit of edits) {
      const current = fs.lstatSync(edit.file, { throwIfNoEntry: false });
      if (current ? (!edit.before || !current.isFile() || !fs.readFileSync(edit.file).equals(edit.before)) : edit.before) {
        throw new Error('发布文件在准备后发生变化：' + edit.file);
      }
      replace(edit.file, edit.payload);
      written.push(edit);
    }
    staged = true;
    return driver.commit(paths, 'chore(release): 发布 v' + version);
  } catch (error) {
    if (driver.oid('HEAD') !== head) throw error;
    if (staged) driver.unstage(paths);
    for (const { file, before, payload } of written.reverse()) {
      if (!fs.existsSync(file) || !fs.readFileSync(file).equals(payload)) continue;
      if (before) replace(file, before);
      else fs.unlinkSync(file);
    }
    throw error;
  }
}

async function shippingRoute(catalog, root, state, { after, version, channel }) {
  if (after.action === 'none') return null;
  if (after.action === 'push') {
    state.driver.remoteKnown(after.remote);
    return { action: 'push', remote: after.remote };
  }
  const delivery = catalog.capabilities.get(after.capability);
  if (!delivery?.hooks.ship) throw new Error('找不到打包能力：' + after.capability);
  requireShipTarget(delivery, after.target, state.plan);
  const selected = [...new Set([...state.plan.selected, after.capability])];
  const offered = planSelection(catalog, selected);
  const existing = new Set(state.plan.steps.filter(step => step.projectEntry).map(step => step.id));
  if (offered.steps.some(step => step.projectEntry && !existing.has(step.id))) {
    throw new Error('打包能力不匹配当前项目的适配器');
  }
  const route = await (await hook(delivery, 'ship'))({ root, target: after.target, version, stage: channel, plan: state.plan });
  return { ...route, action: 'package', capability: after.capability, target: after.target,
    skill: delivery.skill, ...(delivery.packageForm ? { form: delivery.packageForm.file } : {}) };
}

export async function prepareRelease({ catalog, values }) {
  const root = projectRoot(values.root);
  const choice = readReleaseRequest(values.request);
  const state = releaseProject(catalog, root, choice.channel);
  if (state.workspace && workspaceChannels(state.workspace.manifest).includes(choice.branch)) {
    throw new Error('发布分支与 Workspace 渠道分支应使用不同名称');
  }
  const { layer, plan, driver, member, paths } = state;
  const framework = projectFramework(root);
  const checks = frameworkCoreReports(await checkProject(root, plan), framework);
  const { version } = await readProjectVersion(root, plan, choice.channel);
  if (version !== choice.version) throw new Error('先更新项目版本和镜像，再发布');
  const versionPrefix = member ? member.id + '/v' : 'v';
  const betaPrefix = versionPrefix + choice.version + '-beta.';
  const prefix = choice.channel === 'beta' ? betaPrefix : versionPrefix + choice.version + '-';
  const tag = prefix + choice.date.replaceAll('-', '');
  const shipping = await shippingRoute(catalog, root, state, choice);
  const position = driver.inspect(choice.branch, tag);
  const alreadyUsed = choice.channel === 'release'
    ? driver.versionTags(choice.version, versionPrefix).filter(name => name !== tag && !name.startsWith(betaPrefix)) : [];
  if (alreadyUsed.length) throw new Error('该版本已有发布标签：' + alreadyUsed.join('、'));

  const notes = optionalFile(root, notesPath);
  const context = optionalFile(root, contextPath);
  const previous = notes.before ? loadDocument(notes.file).releases : [];
  const document = validateDocument({ schemaVersion: 2, releases: [choice.entry, ...previous.filter(entry =>
    entry.version !== choice.entry.version)].slice(0, 10) });
  const notesBytes = jsonBytes(document);
  parseDocumentBytes(notesBytes);
  const body = { schemaVersion: 1, version: choice.version, date: choice.date, branch: choice.branch,
    channel: choice.channel, tag, selectionSha256: layer.sha256, notesSha256: sha256(notesBytes),
    gates: choice.gates, after: choice.after, ...(member ? { project: member.id, channelRef: member.id + '/' + choice.channel } : {}),
    ...(framework.libraries.length ? { framework: framework.libraries } : {}) };
  const saved = context.before ? JSON.parse(context.before.toString('utf8')) : null;
  const resuming = saved && position.parent === saved.sourceHead &&
    digest({ ...body, sourceHead: position.parent }) === digest(saved) &&
    JSON.stringify(driver.commitFiles(position.head).sort()) === JSON.stringify([...paths].sort());
  if (position.tagged && (!resuming || position.tagged !== position.head)) throw new Error('同名标签已存在且与本次发布不匹配');
  const release = { ...body, sourceHead: resuming ? position.parent : position.head };
  const config = releaseGateConfiguration(root, checks, release);
  const fingerprint = digest(release);
  const preview = { root, release, sha256: fingerprint, checks, shipping };
  if (values.apply === undefined) return { status: position.tagged ? 'released' : 'preview', ...preview };
  if (values.apply !== fingerprint) throw new Error('发布预览摘要不匹配');
  return driver.withLock(() => {
    verifyFramework(root, release.framework);
    const verification = choice.after.action === 'none'
      ? releaseGateResults(root, config, release, testProjectUnits(root, checks, config)) : undefined;
    verifyFramework(root, release.framework);
    const now = driver.inspect(choice.branch, tag);
    if (JSON.stringify(now) !== JSON.stringify(position) || readLayer(root).sha256 !== layer.sha256) {
      throw new Error('源码或工程层在发布准备后发生变化');
    }
    const head = resuming ? now.head : saveMetadata(driver, [
      { ...notes, payload: notesBytes }, { ...context, payload: jsonBytes(release) },
    ], now.head, choice.version, paths);
    const committed = driver.inspect(choice.branch, tag);
    if (committed.head !== head || committed.parent !== release.sourceHead ||
        !fs.readFileSync(notes.file).equals(notesBytes) || !fs.readFileSync(context.file).equals(jsonBytes(release))) {
      throw new Error('发布元数据提交复核失败');
    }
    driver.tag(tag, head);
    return { status: 'released', head, ...preview,
      ...(verification ? { verification } : {}),
      ...(shipping?.action === 'package' ? { nextRole: 'operations' } : {}) };
  });
}

function executePackage(root, route, stage) {
  const directory = route.notesInputs ? fs.mkdtempSync(path.join(os.tmpdir(), 'bifang-release-notes-')) : null;
  try {
    const env = {};
    if (directory) {
      const notes = loadDocument(ordinaryPath(root, notesPath));
      for (const [locale, key] of Object.entries(route.notesInputs)) {
        const file = path.join(directory, locale + '.txt');
        fs.writeFileSync(file, renderDocument(notes, locale), { flag: 'wx' });
        env[key] = file;
      }
    }
    const result = spawnStage(route, route.cwd, stage, env, {
      timeout: 30 * 60_000, maxBuffer: 24 * 1024 * 1024, encoding: 'utf8',
    });
    if (result.status !== 0) throw new Error('能力包打包失败：' + (result.error?.message ?? (result.stderr || result.stdout).slice(-6000)));
    return result;
  } finally {
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
}

export async function shipRelease({ catalog, values }) {
  const root = projectRoot(values.root);
  const release = readJson(ordinaryPath(root, contextPath));
  if (!releaseStages.includes(release.channel)) throw new Error('发布上下文需要 beta 或 release 阶段');
  const state = releaseProject(catalog, root, release.channel);
  if (state.member && (release.project !== state.member.id || release.channelRef !== state.member.id + '/' + release.channel ||
      !release.tag?.startsWith(state.member.id + '/v'))) {
    throw new Error('发布上下文与 Workspace 子项目不匹配');
  }
  const framework = projectFramework(root);
  if (digest(framework.libraries) !== digest(release.framework ?? [])) {
    throw new Error('Workspace 的 framework 源码与发布版本不一致');
  }
  const routes = await shippingRoute(catalog, root, state, release);
  const { driver, layer, plan } = state;
  const checkoutChannel = state.member ? release.channelRef : release.channel;
  const inspectSource = () => driver.inspectShip(release.branch, checkoutChannel, release.tag);
  const position = inspectSource();
  if (!routes || position.tagged !== position.head || position.parent !== release.sourceHead ||
      release.selectionSha256 !== layer.sha256 || release.version !== (await readProjectVersion(root, plan, release.channel)).version ||
      sha256(fs.readFileSync(ordinaryPath(root, notesPath))) !== release.notesSha256) {
    throw new Error('发布状态、标签、版本、发布后动作或更新日志无法复核');
  }
  const checks = frameworkCoreReports(await checkProject(root, plan), framework);
  const config = releaseGateConfiguration(root, checks, release);
  const preview = { releaseHead: position.head, tag: release.tag, stage: release.channel, route: routes,
    gates: release.gates ?? null, ...(release.framework ? { framework: release.framework } : {}) };
  const expected = digest(preview);
  if (values.apply === undefined) return { status: 'preview', sha256: expected, ...preview };
  if (values.apply !== expected) throw new Error('交付预览摘要不匹配');
  const { collectArtifacts } = routes.action === 'package'
    ? await import(pathToFileURL(catalog.capabilities.get(routes.capability).hooks.ship).href) : {};
  if (collectArtifacts !== undefined && typeof collectArtifacts !== 'function') {
    throw new Error(routes.capability + ' 的 collectArtifacts 应为函数');
  }
  return driver.withLock(async () => {
    const verifySource = () => {
      const now = inspectSource();
      if (now.head !== position.head || now.tagged !== position.head) throw new Error('发布引用发生变化');
      verifyFramework(root, release.framework);
    };
    verifySource();
    const unit = testProjectUnits(root, checks, config);
    verifySource();
    if (routes.action === 'push') {
      const verification = releaseGateResults(root, config, release, unit);
      verifySource();
      return { status: 'refs-verified', ...preview, verification,
        refs: driver.publish(routes.remote, release.branch, release.channelRef ?? release.channel, release.tag,
          position.head, { includeBranch: !state.member }) };
    }
    const { stdout, stderr } = executePackage(root, routes, release.channel);
    verifySource();
    const artifact = routes.artifact ?? routes.output;
    const artifacts = collectArtifacts
      ? await collectArtifacts({ route: routes, stdout, stderr })
      : routes.artifacts ?? (typeof artifact === 'string' ? [artifact] : []);
    if (!Array.isArray(artifacts) || artifacts.some(file => typeof file !== 'string' || !file)) {
      throw new Error(routes.capability + ' 返回了无效的制品路径');
    }
    const verification = releaseGateResults(root, config, release, unit, artifacts);
    verifySource();
    const output = (stdout + stderr).trim().slice(-8000);
    return { status: 'package-command-completed', ...preview, output, artifacts, verification, nextRole: 'operations' };
  });
}

export async function pushProject({ catalog, values }) {
  const root = projectRoot(values.root);
  const workspace = monorepoMember(root);
  if (workspace) {
    return pushWorkspaceProjects({ root: workspace.root, targets: [workspace.member], catalogFor: () => catalog, values });
  }
  const { driver, layer, plan } = releaseProject(catalog, root, 'test');
  const { remote } = values;
  driver.remoteKnown(remote);
  const position = driver.inspectBranch();
  if (releaseStages.includes(position.branch)) throw new Error('beta 和 release 渠道从 release 与 ship 发布');
  const framework = projectFramework(root);
  const checks = frameworkCoreReports(await checkProject(root, plan), framework);
  const preview = { root, stage: 'test', ...position, remote, inventorySha256: layer.sha256,
    ...(framework.libraries.length ? { framework: framework.libraries } : {}) };
  const expected = digest(preview);
  if (values.apply === undefined) return { status: 'preview', sha256: expected, ...preview };
  if (values.apply !== expected) throw new Error('推送预览摘要不匹配');
  return driver.withLock(() => {
    const verifySource = () => {
      if (driver.inspectBranch(position.branch).head !== position.head) throw new Error('源码提交发生变化');
      verifyFramework(root, preview.framework);
    };
    verifySource();
    const verification = testProjectUnits(root, checks);
    verifySource();
    return { status: 'refs-verified', ...preview, verification, refs: driver.pushBranch(remote, position) };
  });
}

export async function pushWorkspaceProjects({ root: input, targets, catalogFor, values }) {
  const root = projectRoot(input);
  const { manifest } = readWorkspace(root);
  if (manifest.repository !== 'monorepo') throw new Error('Workspace 分支推送需要 Monorepo 清单');
  const members = resolveWorkspaceProjects(root, targets.map(target => target.id));
  const driver = git({ root, env: stageEnvironment('test') });
  const position = driver.inspectBranch();
  const channels = [...releaseStages, ...workspaceChannels(manifest)];
  if (channels.includes(position.branch)) throw new Error('beta 和 release 渠道从 release 与 ship 发布');
  const { remote } = values;
  const remoteHead = driver.remoteBranch(remote, position.branch);
  const changes = driver.branchChanges(remoteHead, position.head);
  const affected = new Set();
  for (const file of changes ?? []) {
    const member = manifest.projects.find(project => file.startsWith(project.directory + '/'));
    if (member) affected.add(member.id);
    else for (const project of manifest.projects) affected.add(project.id);
  }
  if (!changes) for (const project of manifest.projects) affected.add(project.id);
  const selected = new Set(members.map(member => member.id));
  const omitted = [...affected].filter(id => !selected.has(id));
  if (omitted.length) throw new Error('推送会影响其他子项目，请同时选择：' + omitted.join('、'));
  const tests = [];
  for (const member of members) {
    const catalog = await catalogFor(member.root);
    const { layer, plan } = releaseProject(catalog, member.root, 'test');
    const framework = projectFramework(member.root);
    const checks = frameworkCoreReports(await checkProject(member.root, plan), framework);
    tests.push({ member, checks, identity: { id: member.id, inventorySha256: layer.sha256,
      ...(framework.libraries.length ? { framework: framework.libraries } : {}) } });
  }
  const preview = { root, stage: 'test', ...position, remote, remoteHead, projects: tests.map(test => test.identity) };
  const expected = digest(preview);
  if (values.apply === undefined) return { status: 'preview', sha256: expected, ...preview };
  if (values.apply !== expected) throw new Error('推送预览摘要不匹配');
  return driver.withLock(() => {
    const verifySource = () => {
      if (driver.inspectBranch(position.branch).head !== position.head) throw new Error('源码提交发生变化');
      for (const { member, identity } of tests) verifyFramework(member.root, identity.framework);
    };
    verifySource();
    const verification = tests.map(({ member, checks }) => ({ id: member.id, unit: testProjectUnits(member.root, checks) }));
    verifySource();
    if (driver.remoteBranch(remote, position.branch) !== remoteHead) throw new Error('远端分支已改变，请重新预览');
    return { status: 'refs-verified', ...preview, verification, refs: driver.pushBranch(remote, position) };
  });
}
