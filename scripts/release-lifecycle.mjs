import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
import { checkProjectFramework } from './workspace-layout.mjs';
import { frameworkCoreReports } from './workspace-rust-core.mjs';

const notesPath = 'release-notes.json';
const contextPath = '.harness/release-context.json';
const touched = [contextPath, notesPath];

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
  return { layer, plan, driver: git({ root, env: stageEnvironment(stage) }) };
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

function saveMetadata(driver, edits, head, version) {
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
    return driver.commit(touched, 'chore(release): 发布 v' + version);
  } catch (error) {
    if (driver.oid('HEAD') !== head) throw error;
    if (staged) driver.unstage(touched);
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
  const { layer, plan, driver } = state;
  const framework = projectFramework(root);
  const checks = frameworkCoreReports(await checkProject(root, plan), framework);
  const { version } = await readProjectVersion(root, plan, choice.channel);
  if (version !== choice.version) throw new Error('先更新项目版本和镜像，再发布');
  const betaPrefix = 'v' + choice.version + '-beta.';
  const prefix = choice.channel === 'beta' ? betaPrefix : 'v' + choice.version + '-';
  const tag = prefix + choice.date.replaceAll('-', '');
  const shipping = await shippingRoute(catalog, root, state, choice);
  const position = driver.inspect(choice.branch, tag);
  const alreadyUsed = choice.channel === 'release'
    ? driver.versionTags(choice.version).filter(name => name !== tag && !name.startsWith(betaPrefix)) : [];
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
    gates: choice.gates, after: choice.after, ...(framework.libraries.length ? { framework: framework.libraries } : {}) };
  const saved = context.before ? JSON.parse(context.before.toString('utf8')) : null;
  const resuming = saved && position.parent === saved.sourceHead &&
    digest({ ...body, sourceHead: position.parent }) === digest(saved) &&
    driver.commitFiles(position.head).sort().join() === [...touched].sort().join();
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
    ], now.head, choice.version);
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
    return (result.stdout + result.stderr).trim().slice(-8000);
  } finally {
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
}

export async function shipRelease({ catalog, values }) {
  const root = projectRoot(values.root);
  const release = readJson(ordinaryPath(root, contextPath));
  if (!releaseStages.includes(release.channel)) throw new Error('发布上下文需要 beta 或 release 阶段');
  const state = releaseProject(catalog, root, release.channel);
  const framework = projectFramework(root);
  if (digest(framework.libraries) !== digest(release.framework ?? [])) {
    throw new Error('Workspace 的 framework 源码与发布版本不一致');
  }
  const routes = await shippingRoute(catalog, root, state, release);
  const { driver, layer, plan } = state;
  const position = driver.inspect(release.branch, release.tag);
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
  return driver.withLock(() => {
    const verifySource = () => {
      const now = driver.inspect(release.branch, release.tag);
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
        refs: driver.publish(routes.remote, release.branch, release.channel, release.tag, position.head) };
    }
    const output = executePackage(root, routes, release.channel);
    verifySource();
    const artifact = routes.artifact ?? routes.output;
    const artifacts = routes.artifacts ?? (typeof artifact === 'string' ? [artifact] : []);
    const verification = releaseGateResults(root, config, release, unit, artifacts);
    verifySource();
    return { status: 'package-command-completed', ...preview, output, verification, nextRole: 'operations' };
  });
}

export async function pushProject({ catalog, values }) {
  const root = projectRoot(values.root);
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
