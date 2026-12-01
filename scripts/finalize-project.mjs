import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { assertFields, readJson } from './catalog.mjs';
import { gitDriver, workspaceGitDriver } from './git-capability.mjs';
import { digest, fileRecords, jsonBytes, ordinaryPath, projectRoot, projectStateDirectory, projectStatePath, readEntry, sha256 } from './lifecycle-io.mjs';
import { checkInstalledSkills, readLayer } from './managed-layer.mjs';
import { checkProject, readCreation } from './project-lifecycle.mjs';
import { planSelection } from './selection.mjs';
import { stageEnvironment } from './stage-runner.mjs';
import { dependencyReferences, inspectFramework, isDependencyDeclaration } from './workspace-framework.mjs';
import { checkProjectFramework, monorepoMember, workspaceFiles } from './workspace-layout.mjs';
import { readWorkspace, resolveWorkspaceProjects, validateWorkspace, workspaceManifest } from './workspace-runner.mjs';
import { cargoManifest, workspaceCargoMembers } from './workspace-cargo.mjs';

const verificationPath = '.harness/verification.json';

async function state(catalog, root) {
  readCreation(root);
  const layer = readLayer(root);
  if (!layer) throw new Error('需要通过创建复核的受管层');
  const plan = planSelection(catalog, layer.selection.selected);
  const driver = await gitDriver(plan, { root, initialization: true, env: stageEnvironment('dev') });
  const paths = driver.files();
  const sourceSha256 = digest(fileRecords(new Map(paths.map(name => [name, readEntry(ordinaryPath(root, name))]))));
  return { driver, layer, paths, sourceSha256, plan };
}

export async function verificationSnapshot({ catalog, values }) {
  const root = projectRoot(values.root);
  const prepared = await state(catalog, root);
  return { root, stage: 'dev', sourceSha256: prepared.sourceSha256, inventorySha256: prepared.layer.sha256,
    checks: await checkProject(root, prepared.plan) };
}

function evidenceFiles(supplied, expected) {
  assertFields(supplied, ['sourceSha256', 'checks'], '初始化证据');
  if (supplied.sourceSha256 !== expected.sourceSha256 || !Array.isArray(supplied.checks)) {
    throw new Error('初始化证据未绑定当前源码快照');
  }
  const capabilities = expected.plan.steps.filter(item => item.projectEntry).map(item => item.id);
  const visited = new Set();
  const records = supplied.checks.map(item => {
    assertFields(item, ['capability', 'kind', 'file', 'sha256', 'summary'], '证据条目');
    const key = item.capability + ':' + item.kind;
    if (!capabilities.includes(item.capability) || !['tests', 'native'].includes(item.kind) || visited.has(key) ||
        typeof item.file !== 'string' || !path.isAbsolute(item.file) ||
        typeof item.summary !== 'string' || !item.summary.trim()) throw new Error('无效或重复的证据：' + key);
    const stat = fs.lstatSync(item.file);
    if (!stat.isFile() || !stat.size || stat.size > 16 * 1024 * 1024 || sha256(fs.readFileSync(item.file)) !== item.sha256) {
      throw new Error('证据文件缺失、为空或摘要不匹配：' + item.file);
    }
    visited.add(key);
    return { capability: item.capability, kind: item.kind, sha256: item.sha256, summary: item.summary };
  });
  for (const id of capabilities) {
    for (const kind of ['tests', 'native']) if (!visited.has(id + ':' + kind)) throw new Error('缺少初始化证据：' + id + ':' + kind);
  }
  return records;
}

export async function finalizeProject({ catalog, values }) {
  const root = projectRoot(values.root);
  const prepared = await state(catalog, root);
  const checks = values.evidence ? evidenceFiles(readJson(values.evidence), prepared) : [];
  await checkProject(root, prepared.plan);
  const record = { schemaVersion: 1, stage: 'dev', sourceSha256: prepared.sourceSha256,
    inventorySha256: prepared.layer.sha256, evidence: values.evidence ? 'recorded' : 'deferred', checks };
  const expected = digest(record);
  if (values.apply === undefined) return { status: 'preview', root, sha256: expected, ...record };
  if (values.apply !== expected || (await state(catalog, root)).sourceSha256 !== prepared.sourceSha256) {
    throw new Error('收尾摘要不匹配，请重新预览');
  }
  const file = ordinaryPath(root, verificationPath);
  const bytes = jsonBytes(record);
  fs.writeFileSync(file, bytes, { flag: 'wx' });
  try {
    const result = prepared.driver.baseline({ paths: [...prepared.paths, verificationPath],
      fallbackUsername: values['fallback-username'] });
    return { status: 'finalized', root, ...record, ...result };
  } catch (error) {
    if (!fs.existsSync(path.join(root, '.git')) && fs.readFileSync(file).equals(bytes)) fs.unlinkSync(file);
    throw error;
  }
}

function isAdditiveBackendChange(previous, next) {
  if (!next) return !previous;
  if (!previous) return true;
  if (previous.member !== undefined && previous.member !== next.member) return false;
  const prevUrls = previous.baseUrls ?? {};
  const nextUrls = next.baseUrls ?? {};
  for (const [stage, url] of Object.entries(prevUrls)) {
    if (nextUrls[stage] !== url) return false;
  }
  return true;
}

function checkManifestScope(manifest, committed, selected) {
  const { projects: next, backend: nextBackend, ...nextRoot } = manifest;
  const { projects: previous, backend: previousBackend, ...previousRoot } = committed;
  const outsideScope = project => !selected.has(project.id);
  const before = previous.filter(outsideScope);
  const after = next.filter(outsideScope);
  if (!isDeepStrictEqual(before, after)) {
    const changed = new Set([...before.filter((project, index) => !isDeepStrictEqual(project, after[index])),
      ...after.filter((project, index) => !isDeepStrictEqual(project, before[index]))].map(project => project.id));
    throw new Error('workspace.json 包含未选项目的改动，请先单独提交或同选受影响项目 ' + [...changed].join('、'));
  }
  if (next.some(outsideScope) &&
      (!isDeepStrictEqual(previousRoot, nextRoot) || !isAdditiveBackendChange(previousBackend, nextBackend))) {
    throw new Error('workspace.json 包含 Workspace 根级改动，请先单独提交或选择全部项目');
  }
}

function checkLibraryScope(root, driver, head, unselected, libraries) {
  if (!unselected.length || !libraries.size || !head) return;
  const changed = driver.changedBaselinePaths([...libraries]);
  const changedLibraries = [...libraries].filter(library => changed.some(file => file.startsWith(library + '/')));
  if (!changedLibraries.length) return;

  const references = new Map();
  const readReferences = directory => {
    if (references.has(directory)) return references.get(directory);
    const scope = path.relative(root, directory).split(path.sep).join('/');
    const committedDeclarations = new Map();
    const declarations = driver.changedBaselinePaths([scope]).filter(file => isDependencyDeclaration(file.slice(scope.length + 1)));
    const committed = driver.committedPaths(head, declarations);
    for (const file of declarations) {
      committedDeclarations.set(file.slice(scope.length + 1), committed.has(file) ? driver.readCommitted(head, file) : null);
    }
    // An unselected member can still depend on a library in HEAD after a local manifest edit.
    const current = dependencyReferences(directory);
    const all = committedDeclarations.size ? [...current, ...dependencyReferences(directory, committedDeclarations)] : current;
    references.set(directory, all);
    return all;
  };
  const omitted = unselected.filter(member => {
    const { usages } = inspectFramework(ordinaryPath(root, member.directory), root, { readReferences });
    return usages.some(({ library }) => changedLibraries.includes(library));
  });
  if (omitted.length) {
    throw new Error('framework 共享库改动会影响其他子项目，请同时选择 ' + omitted.map(member => member.id).join('、') +
      '。本轮变更的共享库为 ' + changedLibraries.join('、'));
  }
}

function workspaceBaselineMembers(root, targets) {
  if (!Array.isArray(targets)) throw new Error('Workspace 基线需要已指定的项目');
  const { manifest } = readWorkspace(root);
  if (manifest.repository !== 'monorepo') throw new Error('Workspace Git 基线需要 Monorepo 清单');
  const members = resolveWorkspaceProjects(root, targets.map(target => target.id));
  return { manifest, members };
}

function workspaceStatePath(workspace, member, name) {
  return path.relative(workspace, projectStatePath(member.root, name)).split(path.sep).join('/');
}

function includesRootCargo(root, missing, previousHead, tracked, driver) {
  const rustProjects = missing.filter(project => project.technologies.includes('Rust'));
  if (previousHead && !rustProjects.length) return false;
  const file = ordinaryPath(root, cargoManifest);
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
  if (!previousHead) return true;
  const previousMembers = new Set(tracked.has(cargoManifest)
    ? workspaceCargoMembers(driver.readCommitted(previousHead, cargoManifest)) : []);
  return workspaceCargoMembers(fs.readFileSync(file, 'utf8')).some(crate => !previousMembers.has(crate) &&
    rustProjects.some(project => crate === project.directory || crate.startsWith(project.directory + '/')));
}

function workspaceBaselineState(root, { manifest, members }, driver) {
  const position = driver.inspectBaseline();
  const tracked = position.head ? driver.committedPaths(position.head, [workspaceManifest, cargoManifest,
    ...manifest.projects.map(project => project.directory),
    ...members.map(member => workspaceStatePath(root, member, 'verification.json'))]) : new Set();
  const committed = tracked.has(workspaceManifest)
    ? validateWorkspace(JSON.parse(driver.readCommitted(position.head, workspaceManifest))) : null;
  const committedProjects = committed?.projects ?? [];
  const missing = manifest.projects.filter(project => !committedProjects.some(item => item.id === project.id &&
    item.directory === project.directory) || !tracked.has(project.directory));
  const selected = new Set(members.map(member => member.id));
  const unselected = manifest.projects.filter(member => !selected.has(member.id));
  const commitManifest = !committed || missing.some(member => selected.has(member.id));
  if (commitManifest) {
    const omitted = missing.filter(member => !selected.has(member.id));
    if (omitted.length) throw new Error('Workspace 清单引用了尚未提交的项目，请同时选择：' + omitted.map(member => member.id).join('、'));
    if (committed) checkManifestScope(manifest, committed, selected);
  }

  // Monorepos created by earlier versions did not generate a root .gitattributes.
  const rootFiles = !committed ? [...workspaceFiles(manifest).keys()].filter(file =>
    file !== '.gitattributes' || fs.existsSync(ordinaryPath(root, file))) : commitManifest ? [workspaceManifest] : [];
  if (commitManifest && includesRootCargo(root, missing, committed && position.head, tracked, driver)) rootFiles.push(cargoManifest);
  const scopes = new Set(rootFiles);
  const libraries = new Set();
  const initializing = [];
  const affectedProjects = [];
  for (const member of members) {
    monorepoMember(member.root);
    const relative = workspaceStatePath(root, member, 'verification.json');
    if (tracked.has(relative)) {
      affectedProjects.push(member.id);
      continue;
    }
    if (fs.lstatSync(ordinaryPath(root, relative), { throwIfNoEntry: false })) {
      throw new Error('项目已经存在未提交的初始化验证记录：' + relative);
    }
    initializing.push(member);
    scopes.add(member.directory);
    if (projectStateDirectory(member.root) !== path.join(member.root, '.harness')) {
      scopes.add(workspaceStatePath(root, member, '.'));
    }
    for (const library of checkProjectFramework(member.root).report.libraries) libraries.add(library.path);
  }
  if (!initializing.length) throw new Error('所选项目已经存在初始化验证记录，请选择待初始化的成员');
  const baselineScopes = [...scopes, ...libraries];
  driver.assertScopeUnstaged(baselineScopes);
  checkLibraryScope(root, driver, position.head, unselected, libraries);
  const paths = driver.baselineFiles(baselineScopes);
  const included = new Set(paths);
  for (const file of rootFiles) {
    if (!included.has(file)) throw new Error('Workspace 入口文件不在 Git 基线范围：' + file);
  }
  const files = new Map(paths.map(name => {
    const file = ordinaryPath(root, name);
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error('Workspace 基线文件缺失：' + name);
    return [name, readEntry(file)];
  }));
  const sourceSha256 = digest(fileRecords(files));
  return { members, initializing, affectedProjects, position, paths, included, sourceSha256 };
}

async function prepareWorkspace(root, targets, catalogFor) {
  const input = workspaceBaselineMembers(root, targets);
  const contexts = await Promise.all(input.members.map(async member => {
    const layer = readLayer(member.root);
    if (!layer) throw new Error('需要通过创建或接入复核的受管层：' + member.id);
    const catalog = await catalogFor(member.root, layer);
    return [member.id, { catalog, layer, plan: planSelection(catalog, layer.selection.selected) }];
  }));
  const driver = await workspaceGitDriver(contexts.map(([, { plan }]) => plan), { root, env: stageEnvironment('dev') });
  const scope = workspaceBaselineState(root, input, driver);
  const contextByMember = new Map(contexts);
  const projects = [];
  for (const member of scope.initializing) {
    const creation = fs.lstatSync(projectStatePath(member.root, 'creation.json'), { throwIfNoEntry: false });
    if (creation) {
      if (!creation.isFile() || !scope.included.has(workspaceStatePath(root, member, 'creation.json'))) {
        throw new Error('子项目的受管创建记录不在 Git 基线范围：' + member.id);
      }
      readCreation(member.root);
    }
    const { catalog, layer, plan } = contextByMember.get(member.id);
    if (!creation) {
      checkInstalledSkills(member.root, layer, plan, catalog.roles);
      const prefix = workspaceStatePath(root, member, 'bifang') + '/';
      if (!['inventory.json', ...layer.files.map(file => file.path)].every(file => scope.included.has(prefix + file))) {
        throw new Error('子项目的接入受管层不在 Git 基线范围：' + member.id);
      }
    }
    projects.push({ id: member.id, root: member.root, inventorySha256: layer.sha256, plan,
      checks: await checkProject(member.root, plan, !creation) });
  }
  return { driver, scope, projects };
}

export async function verificationWorkspaceSnapshot({ root: input, targets, catalogFor }) {
  const root = projectRoot(input);
  const { scope, projects } = await prepareWorkspace(root, targets, catalogFor);
  return { root, stage: 'dev', sourceSha256: scope.sourceSha256,
    ...(scope.affectedProjects.length ? { affectedProjects: scope.affectedProjects } : {}),
    projects: projects.map(({ plan, ...project }) => project) };
}

function workspaceEvidence(file, sourceSha256, projects) {
  if (!file) return new Map();
  const supplied = readJson(file);
  if (projects.length === 1 && Object.hasOwn(supplied ?? {}, 'checks')) {
    const only = projects[0];
    return new Map([[only.id, evidenceFiles(supplied, { sourceSha256, plan: only.plan })]]);
  }
  const ids = projects.map(project => project.id);
  assertFields(supplied, ['sourceSha256', 'projects'], 'Workspace 初始化证据');
  assertFields(supplied.projects, ids, 'Workspace 初始化项目证据');
  return new Map(projects.map(project => [project.id, evidenceFiles({ sourceSha256: supplied.sourceSha256,
    checks: supplied.projects[project.id] }, { sourceSha256, plan: project.plan })]));
}

export async function finalizeWorkspace({ root: input, targets, catalogFor, values }) {
  const root = projectRoot(input);
  const { driver, scope, projects } = await prepareWorkspace(root, targets, catalogFor);
  const { sourceSha256, position, affectedProjects } = scope;
  const verificationPaths = scope.initializing.map(member => workspaceStatePath(root, member, 'verification.json'));
  const evidence = workspaceEvidence(values.evidence, sourceSha256, projects);
  const records = projects.map(({ id, inventorySha256 }) => ({ id, record: { schemaVersion: 1, stage: 'dev',
    sourceSha256, inventorySha256, evidence: evidence.has(id) ? 'recorded' : 'deferred', checks: evidence.get(id) ?? [] } }));
  const body = { root, stage: 'dev', sourceSha256, ...position, projects: records,
    ...(affectedProjects.length ? { affectedProjects } : {}) };
  const expected = digest(body);
  const preview = { status: 'preview', sha256: expected, ...body };
  if (values.apply === undefined) return preview;
  if (values.apply !== expected) throw new Error('Workspace 收尾摘要不匹配，请重新预览');
  return driver.withLock(() => {
    const current = workspaceBaselineState(root, workspaceBaselineMembers(root, targets), driver);
    if (current.sourceSha256 !== sourceSha256 || !isDeepStrictEqual(current.position, position) ||
        !isDeepStrictEqual(current.members, scope.members) || !isDeepStrictEqual(current.affectedProjects, affectedProjects)) {
      throw new Error('Workspace 源码或项目范围发生变化，请重新预览');
    }
    const written = [];
    try {
      for (const [index, relative] of verificationPaths.entries()) {
        const file = ordinaryPath(root, relative);
        const bytes = jsonBytes(records[index].record);
        fs.writeFileSync(file, bytes, { flag: 'wx' });
        written.push({ file, bytes });
      }
      const head = driver.baseline({ paths: [...current.paths, ...verificationPaths], position,
        fallbackUsername: values['fallback-username'] });
      return { ...preview, status: 'finalized', head };
    } catch (error) {
      if (driver.oid('HEAD') === position.head) {
        for (const { file, bytes } of written) {
          if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() && fs.readFileSync(file).equals(bytes)) {
            fs.unlinkSync(file);
          }
        }
      }
      throw error;
    }
  });
}
