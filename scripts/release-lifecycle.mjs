import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { assertFields, readJson } from './catalog.mjs';
import { digest, hook, jsonBytes, ordinaryPath, projectRoot, sha256 } from './lifecycle-io.mjs';
import { readLayer } from './managed-layer.mjs';
import { checkProject } from './project-lifecycle.mjs';
import { loadDocument, parseDocumentBytes, renderDocument, validateDocument, validateReleaseEntry } from './release-notes.mjs';
import { planSelection } from './selection.mjs';
import { git } from '../.agents/skills/bifang-git-release/scripts/repository.mjs';

const notesPath = 'release-notes.json';
const contextPath = '.harness/release-context.json';
const touched = [contextPath, notesPath];
const semver = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;

function requestData(input) {
  assertFields(input, ['branch', 'channel', 'version', 'date', 'notes', 'after'], 'release');
  if (typeof input.branch !== 'string' || !input.branch || !['release', 'beta'].includes(input.channel) ||
      typeof input.version !== 'string' || !semver.test(input.version)) {
    throw new Error('发布须指定 Git 分支、release/beta 渠道和实际项目版本');
  }
  if (input.branch === 'release' || input.branch === 'beta') throw new Error('发布分支与渠道分支应使用不同名称');
  assertFields(input.notes, ['featureOptimizations', 'bugFixes'], 'notes');
  const entry = validateReleaseEntry({
    releaseDate: input.date, version: input.version,
    featureOptimizations: input.notes.featureOptimizations ?? [], bugFixes: input.notes.bugFixes ?? [],
  });
  const after = input.after;
  if (!after || !['none', 'package', 'push'].includes(after.action)) throw new Error('after.action 请选择 none、package 或 push');
  const extra = after.action === 'package' ? ['capability', 'target'] : after.action === 'push' ? ['remote'] : [];
  assertFields(after, ['action', ...extra], 'after');
  for (const key of extra) if (typeof after[key] !== 'string' || !after[key]) throw new Error('after 缺少 ' + key);
  return { branch: input.branch, channel: input.channel, version: input.version, date: entry.releaseDate, entry,
    after: { action: after.action, ...Object.fromEntries(extra.map(key => [key, after[key]])) } };
}

async function releaseProject(catalog, root) {
  const layer = readLayer(root);
  if (!layer) throw new Error('先建立项目的受管清单');
  const plan = planSelection(catalog, layer.selection.selected);
  const versionSteps = plan.steps.filter(step => step.hooks.version);
  if (!versionSteps.length) throw new Error('需要至少一个项目版本来源');
  const driver = git({ root });
  const sources = await Promise.all(versionSteps.map(step => hook(step, 'version')));
  async function readVersion(context) {
    const versions = await Promise.all(sources.map(read => read(context)));
    if (new Set(versions).size !== 1) {
      const details = versionSteps.map((step, index) => step.id + '=' + versions[index]);
      throw new Error('组合项目的发布版本须一致：' + details.join('、'));
    }
    return versions[0];
  }
  return { layer, plan, driver, readVersion };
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

async function shippingRoute(catalog, root, state, after, version, validateRemote = false) {
  if (after.action === 'none') return null;
  if (after.action === 'push') {
    if (validateRemote) state.driver.remoteKnown(after.remote);
    return { action: 'push', remote: after.remote };
  }
  const delivery = catalog.capabilities.get(after.capability);
  if (!delivery?.hooks.ship) throw new Error('找不到打包能力：' + after.capability);
  if (delivery.packageForm && !delivery.packageForm.targets.some(target =>
    target.value === after.target && target.workflow === 'ship')) {
    throw new Error(delivery.id + ' 的打包表单未提供此 ship 目标：' + after.target);
  }
  const selected = [...new Set([...state.plan.selected, after.capability])];
  const offered = planSelection(catalog, selected);
  const existing = new Set(state.plan.steps.filter(step => step.projectEntry).map(step => step.id));
  if (offered.steps.some(step => step.projectEntry && !existing.has(step.id))) {
    throw new Error('打包能力不匹配当前项目的适配器');
  }
  const route = await (await hook(delivery, 'ship'))({ root, target: after.target, version, plan: state.plan });
  return { ...route, action: 'package', capability: after.capability, target: after.target,
    skill: delivery.skill, ...(delivery.packageForm ? { form: delivery.packageForm.file } : {}) };
}

export async function prepareRelease({ catalog, values }) {
  const root = projectRoot(values.root);
  if (!values.request) throw new Error('需要 --request <发布 JSON>');
  const choice = requestData(readJson(values.request));
  const state = await releaseProject(catalog, root);
  const { layer, plan, driver, readVersion } = state;
  const checks = await checkProject(root, plan);
  if (await readVersion({ root }) !== choice.version) throw new Error('先更新项目版本和镜像，再发布');
  const tag = 'v' + choice.version + '-' + choice.date.replaceAll('-', '');
  const shipping = await shippingRoute(catalog, root, state, choice.after, choice.version, true);
  const position = driver.inspect(choice.branch, tag);
  const alreadyUsed = driver.versionTags(choice.version).filter(name => name !== tag);
  if (alreadyUsed.length) throw new Error('该版本已有发布标签：' + alreadyUsed.join('、'));

  const notes = optionalFile(root, notesPath);
  const context = optionalFile(root, contextPath);
  const previous = notes.before ? loadDocument(notes.file).releases : [];
  const document = validateDocument({ schemaVersion: 2, releases: [choice.entry, ...previous.filter(entry =>
    entry.version !== choice.entry.version)].slice(0, 10) });
  const notesBytes = jsonBytes(document);
  parseDocumentBytes(notesBytes);
  const body = { schemaVersion: 1, version: choice.version, date: choice.date, branch: choice.branch,
    channel: choice.channel, tag, selectionSha256: layer.sha256, notesSha256: sha256(notesBytes), after: choice.after };
  const saved = context.before ? JSON.parse(context.before.toString('utf8')) : null;
  const resuming = saved && position.parent === saved.sourceHead &&
    digest({ ...body, sourceHead: position.parent }) === digest(saved) &&
    driver.commitFiles(position.head).sort().join() === [...touched].sort().join();
  if (position.tagged && (!resuming || position.tagged !== position.head)) throw new Error('同名标签已存在且与本次发布不匹配');
  const release = { ...body, sourceHead: resuming ? position.parent : position.head };
  const fingerprint = digest(release);
  const preview = { root, release, sha256: fingerprint, checks, shipping };
  if (values.apply === undefined) return { status: position.tagged ? 'released' : 'preview', ...preview };
  if (values.apply !== fingerprint) throw new Error('发布预览摘要不匹配');
  return driver.withLock(() => {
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
      ...(shipping?.action === 'package' ? { nextRole: 'operations' } : {}) };
  });
}

function executePackage(root, route) {
  const directory = route.notesInputs ? fs.mkdtempSync(path.join(os.tmpdir(), 'bifang-release-notes-')) : null;
  try {
    const env = { ...process.env };
    if (directory) {
      const notes = loadDocument(ordinaryPath(root, notesPath));
      for (const [locale, key] of Object.entries(route.notesInputs)) {
        const file = path.join(directory, locale + '.txt');
        fs.writeFileSync(file, renderDocument(notes, locale), { flag: 'wx' });
        env[key] = file;
      }
    }
    const result = spawnSync(route.command, route.args, {
      cwd: route.cwd, env, timeout: 30 * 60_000, maxBuffer: 24 * 1024 * 1024, encoding: 'utf8',
    });
    if (result.status !== 0) throw new Error('能力包打包失败：' + (result.error?.message ?? (result.stderr || result.stdout).slice(-6000)));
    return (result.stdout + result.stderr).trim().slice(-8000);
  } finally {
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
}

export async function shipRelease({ catalog, values }) {
  const root = projectRoot(values.root);
  const state = await releaseProject(catalog, root);
  const release = readJson(ordinaryPath(root, contextPath));
  const routes = await shippingRoute(catalog, root, state, release.after, release.version, true);
  const { driver, layer, readVersion } = state;
  const position = driver.inspect(release.branch, release.tag);
  if (!routes || position.tagged !== position.head || position.parent !== release.sourceHead ||
      release.selectionSha256 !== layer.sha256 || release.version !== await readVersion({ root }) ||
      sha256(fs.readFileSync(ordinaryPath(root, notesPath))) !== release.notesSha256) {
    throw new Error('发布状态、标签、版本、发布后动作或更新日志无法复核');
  }
  const preview = { releaseHead: position.head, tag: release.tag, route: routes };
  const expected = digest(preview);
  if (values.apply === undefined) return { status: 'preview', sha256: expected, ...preview };
  if (values.apply !== expected) throw new Error('交付预览摘要不匹配');
  return driver.withLock(() => {
    const now = driver.inspect(release.branch, release.tag);
    if (now.head !== position.head || now.tagged !== position.head) throw new Error('发布引用发生变化');
    if (routes.action === 'push') {
      return { status: 'refs-verified', ...preview,
        refs: driver.publish(routes.remote, release.branch, release.channel, release.tag, position.head) };
    }
    const output = executePackage(root, routes);
    return { status: 'package-command-completed', ...preview, output, nextRole: 'operations' };
  });
}
