import fs from 'node:fs';
import path from 'node:path';
import { isRetiredCapability } from './pack-dependencies.mjs';
import { hook, jsonBytes, ordinaryPath, projectRoot, projectStatePath } from './lifecycle-io.mjs';
import { readLayer } from './managed-layer.mjs';
import { planSelection } from './selection.mjs';
import { acceptsWorkspaceBackend, backendFieldIds, defaultBackendDevUrl, effectiveServerMode, isBackendAdapter }
  from './shared-creation-fields.mjs';
import { workspaceAt } from './workspace-layout.mjs';
import { resolveWorkspaceProjects, validateWorkspace, workspaceManifest } from './workspace-runner.mjs';

const serviceStages = ['dev', 'test', 'beta', 'release'];
export const stageOptionKeys = Object.freeze({
  dev: 'devBaseUrl',
  test: 'testBaseUrl',
  beta: 'betaBaseUrl',
  release: 'releaseBaseUrl',
});
const serverModes = ['none', 'existing', 'create'];
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const requiresHttps = stage => stage === 'beta' || stage === 'release';

/** 唯一的服务地址校验：无凭据、查询参数或片段的 HTTP(S) 地址，beta/release 的远端须为 HTTPS。 */
function parseServiceUrl(value, key, requireHttps = false) {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || !/^https?:\/\//iu.test(value) || /[\s\u0000-\u001f\u007f"'#?*\\]/u.test(value)) {
    throw new Error(key + ' 应为无凭据、查询参数或片段的 HTTP(S) 地址');
  }
  const url = URL.canParse(value) ? new URL(value) : null;
  const host = url?.hostname.replace(/\.+$/u, '');
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      !/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])$/iu.test(host) || url.port === '0') {
    throw new Error(key + ' 应为无凭据、查询参数或片段的 HTTP(S) 地址');
  }
  if (requireHttps && url.protocol !== 'https:' && !loopbackHosts.has(host)) {
    throw new Error(key + ' 的远端地址须使用 HTTPS');
  }
  return url.href.replace(/\/+$/u, '');
}

export function validateServiceUrls(input, label = 'serviceUrls') {
  if (input === undefined) return {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(label + ' 应为包含 dev、test、beta 或 release 的 JSON 对象');
  }
  const result = {};
  for (const [key, value] of Object.entries(input)) {
    if (!serviceStages.includes(key)) {
      throw new Error(label + ' 包含未知阶段：' + key);
    }
    const parsed = parseServiceUrl(value, label + '.' + key, requiresHttps(key));
    if (parsed) result[key] = parsed;
  }
  return result;
}

/** 拆出端侧自有参数与 Harness 统一生成的后端参数。 */
export function splitBackendOptions(options = {}) {
  const own = {};
  const backend = {};
  for (const [key, value] of Object.entries(options)) (backendFieldIds.includes(key) ? backend : own)[key] = value;
  return { own, backend };
}

/** Harness 统一校验接入方式和地址，并在已知同 Workspace 适配器时提供其 ID。 */
export function normalizeBackendOptions(adapter, input, hasServer, adapterId) {
  const serverMode = effectiveServerMode(adapter, input, hasServer);
  if (!serverModes.includes(serverMode)) throw new Error(adapter.id + ' 的 serverMode 请选择 ' + serverModes.join('、'));
  if (serverMode === 'create' && !hasServer) {
    throw new Error(adapter.id + ' 的 serverMode=create 需要同批选择后端适配器，或追加到已有后端的 Workspace');
  }
  const baseUrls = {};
  for (const stage of serviceStages) {
    const key = stageOptionKeys[stage];
    const raw = input[key] ?? (stage === 'dev' && serverMode === 'create' ? defaultBackendDevUrl : undefined);
    const url = parseServiceUrl(raw, key, requiresHttps(stage));
    if (url) baseUrls[stage] = url;
  }
  if (serverMode === 'none' && Object.keys(baseUrls).length) {
    throw new Error(adapter.id + ' 的 serverMode=none 不能配置服务地址');
  }
  if (serverMode !== 'none' && !baseUrls.dev) throw new Error(adapter.id + ' 的服务接线需要 devBaseUrl');
  return { serverMode, baseUrls, ...(serverMode === 'create' && adapterId ? { adapterId } : {}) };
}

function readJsonIfExists(file) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

const readCreation = memberRoot => readJsonIfExists(projectStatePath(memberRoot, 'creation.json'));

function recordedServerMode(memberRoot) {
  return readCreation(memberRoot)?.initialized?.find(item => typeof item?.serverMode === 'string')?.serverMode;
}

/** 从成员记录识别后端。接入的旧项目可能只有选择清单，不加载范围外的能力包。 */
function recordedServerAdapter(workspace, memberId) {
  const project = workspace.manifest.projects.find(item => item.id === memberId);
  const root = ordinaryPath(workspace.root, project.directory);
  const verified = readCreation(root)?.verified;
  if (Array.isArray(verified)) {
    if (verified.length === 1) return verified[0]?.capability;
    const retired = verified.find(item => isRetiredCapability(item?.capability));
    if (retired) return retired.capability;
  }
  const selected = readJsonIfExists(projectStatePath(root, 'bifang/capabilities.json'))?.selected;
  return Array.isArray(selected) ? selected.find(isRetiredCapability) : undefined;
}

const posixPath = value => value.split(path.sep).join('/');

async function inspectMemberBackend(workspaceRoot, project, catalogFor) {
  const memberRoot = path.join(workspaceRoot, project.directory);
  const layer = readLayer(memberRoot);
  if (!layer) return null;
  const plan = planSelection(catalogFor(memberRoot, layer), layer.selection.selected);
  const base = { id: project.id, directory: project.directory };
  const server = plan.steps.find(isBackendAdapter);
  if (server) return { ...base, role: 'server', adapterId: server.id, connected: false, baseUrls: {}, sources: {} };
  const client = plan.steps.find(step => step.hooks.inspectBackend);
  if (!client) return null;
  const report = await (await hook(client, 'inspectBackend'))({ root: memberRoot, plan });
  if (!report) return null;
  const baseUrls = {};
  const sources = {};
  for (const stage of serviceStages) {
    try {
      const url = parseServiceUrl(report.baseUrls?.[stage], stageOptionKeys[stage], requiresHttps(stage));
      if (!url) continue;
      baseUrls[stage] = url;
      sources[stage] = posixPath(path.join(project.directory, report.sources[stage]));
    } catch {
      // 成员中未通过统一校验的占位地址不参与 Workspace 共享地址推导
    }
  }
  const recorded = recordedServerMode(memberRoot);
  const connected = recorded === undefined ? Boolean(report.connected) : recorded !== 'none';
  return { ...base, role: 'client', connected, baseUrls, sources, memberRoot, client, plan };
}

/** 追加成员时沿用 Workspace 共享配置。只有显式选中的存量成员才需要加载适配器。 */
export async function inspectWorkspaceBackend(workspaceRoot, catalogFor, inspectedIds = []) {
  const workspace = workspaceAt(workspaceRoot);
  return workspace && inspectBackendOf(workspace, catalogFor, inspectedIds);
}

/** inspectedIds 列出本次加载适配器检查的成员。 */
async function inspectBackendOf(workspace, catalogFor, inspectedIds) {
  const { manifest } = workspace;
  const projects = manifest.projects.filter(project => inspectedIds.includes(project.id));
  const complete = projects.length === manifest.projects.length;
  // 局部查询沿用根清单，不能调用范围外的 hook 或将单个成员的覆盖值推断为全局设置。
  const members = (await Promise.all(projects.map(project =>
    inspectMemberBackend(workspace.root, project, catalogFor)))).filter(Boolean);
  const projectIds = new Set(manifest.projects.map(project => project.id));
  const recordedMember = manifest.backend?.member && projectIds.has(manifest.backend.member) ? manifest.backend.member : undefined;
  const server = recordedMember ?? members.find(item => item.role === 'server')?.id ?? null;
  const adapterId = server && (members.find(item => item.id === server && item.role === 'server')?.adapterId
    ?? recordedServerAdapter(workspace, server));
  // 旧成员保留原登记，追加其他成员时不再提供或默认接入其适配器。
  const member = isRetiredCapability(adapterId) ? null : server;
  const recordedBaseUrls = {};
  const baseUrls = {};
  const sources = {};

  for (const stage of serviceStages) {
    const value = manifest.backend?.baseUrls?.[stage];
    if (value) {
      recordedBaseUrls[stage] = value;
      baseUrls[stage] = value;
      sources[stage] = workspaceManifest;
    }
  }

  const connectedClients = complete ? members.filter(item => item.role === 'client' && item.connected) : [];
  for (const stage of serviceStages) {
    if (baseUrls[stage]) continue;
    const found = connectedClients.filter(client => client.baseUrls[stage]);
    if (new Set(found.map(client => client.baseUrls[stage])).size === 1) {
      baseUrls[stage] = found[0].baseUrls[stage];
      sources[stage] = found[0].sources[stage];
    }
  }

  if (!baseUrls.dev && member && complete) {
    baseUrls.dev = defaultBackendDevUrl;
    sources.dev = 'workspace-default';
  }

  return {
    workspaceRoot: workspace.root,
    hasServer: Boolean(member),
    member,
    adapterId: member && adapterId,
    recordedMember: recordedMember ?? null,
    recordedBaseUrls,
    baseUrls,
    sources,
    members: members.map(({ id, directory, role, client, connected, baseUrls: urls, sources: memberSources }) =>
      ({ id, directory, role, ...(client ? { capability: client.id } : {}), connected, baseUrls: urls, sources: memberSources })),
    _detailedMembers: members,
  };
}

export function resolveBatchBackendOptions({ members, adapterOptions = {}, serviceUrls, existingBackend, batchServer, serverMemberId }) {
  const explicitShared = validateServiceUrls(serviceUrls);
  const hasWorkspaceServer = Boolean(batchServer || existingBackend?.hasServer);
  const clientInfo = members
    .filter(({ adapter }) => acceptsWorkspaceBackend(adapter))
    .map(({ adapter }) => {
      const option = adapterOptions[adapter.pack] ?? {};
      return { pack: adapter.pack, option, explicitMode: option.serverMode,
        effectiveMode: effectiveServerMode(adapter, option, hasWorkspaceServer) };
    });

  const sharedUrls = { ...(existingBackend?.baseUrls ?? {}), ...explicitShared };
  const connected = clientInfo.filter(client => client.effectiveMode !== 'none');

  for (const stage of serviceStages) {
    if (sharedUrls[stage]) continue;
    const key = stageOptionKeys[stage];
    const candidates = new Set();
    let sawValue = false;
    for (const { option } of connected) {
      if (option[key] === undefined || option[key] === '') continue;
      sawValue = true;
      try {
        const parsed = parseServiceUrl(option[key], key, requiresHttps(stage));
        if (parsed) candidates.add(parsed);
      } catch {
        // 保留原始值，由 normalizeBackendOptions 在预览阶段抛出对应成员的校验错误
      }
    }
    if (sawValue && candidates.size === 1) {
      sharedUrls[stage] = [...candidates][0];
    }
  }

  if (!sharedUrls.dev && hasWorkspaceServer && (batchServer || connected.some(client => client.effectiveMode === 'create'))) {
    sharedUrls.dev = defaultBackendDevUrl;
  }

  const resolvedAdapterOptions = { ...adapterOptions };
  for (const { pack, option, explicitMode, effectiveMode } of clientInfo) {
    if (effectiveMode === 'none') continue;
    const next = { ...option };
    let mutated = false;
    for (const stage of serviceStages) {
      const key = stageOptionKeys[stage];
      if (next[key] === undefined && sharedUrls[stage]) {
        next[key] = sharedUrls[stage];
        mutated = true;
      }
    }
    if (mutated && explicitMode === undefined && effectiveMode === 'create') {
      next.serverMode = 'create';
    }
    if (mutated || Object.hasOwn(adapterOptions, pack)) {
      resolvedAdapterOptions[pack] = next;
    }
  }

  const member = existingBackend?.member ?? (batchServer ? serverMemberId : existingBackend?.recordedMember);
  const backendAdapterId = existingBackend?.member ? existingBackend.adapterId : batchServer?.id;
  const nextBaseUrls = { ...(existingBackend?.baseUrls ?? {}), ...explicitShared };
  if (member || connected.length) {
    for (const stage of serviceStages) {
      if (!nextBaseUrls[stage] && sharedUrls[stage]) {
        nextBaseUrls[stage] = sharedUrls[stage];
      }
    }
  }

  const backend = member || Object.keys(nextBaseUrls).length
    ? { ...(member ? { member } : {}), ...(Object.keys(nextBaseUrls).length ? { baseUrls: nextBaseUrls } : {}) }
    : undefined;

  return { adapterOptions: resolvedAdapterOptions, sharedUrls, backend, backendAdapterId };
}

function atomicWrite(file, bytes) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const stage = fs.mkdtempSync(path.join(dir, '.bifang-backend-'));
  try {
    const candidate = path.join(stage, 'data');
    fs.writeFileSync(candidate, bytes, { flag: 'wx' });
    fs.renameSync(candidate, file);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

async function renderMemberEdits(workspaceRoot, member, baseUrls) {
  const files = await (await hook(member.client, 'renderBackend'))({ root: member.memberRoot, plan: member.plan, baseUrls });
  if (!Array.isArray(files) || files.some(item => typeof item?.path !== 'string' || typeof item.content !== 'string')) {
    throw new Error(member.client.id + ' 的 renderBackend 应返回 { path, content } 数组');
  }
  const edits = [];
  for (const { path: relative, content } of files) {
    const file = ordinaryPath(member.memberRoot, relative);
    const bytes = Buffer.from(content);
    const before = fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(file) : null;
    if (before?.equals(bytes)) continue;
    edits.push({ file, relative: posixPath(path.relative(workspaceRoot, file)), bytes });
  }
  return edits;
}

export async function syncWorkspaceBackend({ root, stage, url, projects, apply = false, catalogFor }) {
  if (!root) throw new Error('需要 --root <Workspace>');
  const workspaceRoot = projectRoot(root);
  const workspace = workspaceAt(workspaceRoot);
  if (!workspace) throw new Error('--root 必须为 Harness Workspace 根');
  const workspaceWide = !projects?.length;
  const selectedIds = (workspaceWide ? workspace.manifest.projects
    : resolveWorkspaceProjects(workspaceRoot, projects, workspace.manifest)).map(item => item.id);
  const info = await inspectBackendOf(workspace, catalogFor, selectedIds);
  if (stage === undefined && url === undefined) {
    if (apply) throw new Error('配置服务地址需要 --stage <dev|test|beta|release> 与 --url <地址>');
    return {
      workspace: workspaceRoot,
      hasServer: info.hasServer,
      member: info.member,
      baseUrls: info.baseUrls,
      sources: info.sources,
      members: info.members,
    };
  }
  if (stage === undefined || url === undefined) {
    throw new Error('配置服务地址需要同时提供 --stage 与 --url');
  }
  if (!serviceStages.includes(stage)) {
    throw new Error('--stage 请选择 ' + serviceStages.join('、'));
  }
  const normalizedUrl = parseServiceUrl(url, stageOptionKeys[stage], requiresHttps(stage));

  const edits = [];
  const skippedMembers = [];
  let nextBackend = info.member || Object.keys(info.baseUrls).length
    ? { ...(info.member ? { member: info.member } : {}), baseUrls: { ...info.baseUrls } }
    : undefined;

  if (workspaceWide) {
    nextBackend = { ...(info.member ? { member: info.member } : {}), baseUrls: { ...info.baseUrls, [stage]: normalizedUrl } };
    edits.push({ file: workspace.file, relative: workspaceManifest,
      bytes: jsonBytes(validateWorkspace({ ...workspace.manifest, backend: nextBackend })) });
  }

  const targetMembers = workspaceWide
    ? info._detailedMembers.filter(item => item.role === 'client')
    : info._detailedMembers;

  for (const member of targetMembers) {
    if (member.role === 'server') throw new Error(member.id + ' 是服务端成员，无需同步客户端服务地址');
    if (!member.connected) {
      if (!workspaceWide) throw new Error(member.id + ' 尚未启用后端接线，无法同步服务地址');
      skippedMembers.push({ id: member.id, reason: '未启用后端接线（serverMode=none）' });
      continue;
    }
    edits.push(...await renderMemberEdits(workspaceRoot, member, { ...member.baseUrls, [stage]: normalizedUrl }));
  }

  if (apply) {
    for (const edit of edits) {
      ordinaryPath(workspaceRoot, edit.relative);
      atomicWrite(edit.file, edit.bytes);
    }
  }

  return {
    status: apply ? 'applied' : 'preview',
    workspace: workspaceRoot,
    scope: workspaceWide ? 'workspace' : 'members',
    stage,
    url: normalizedUrl,
    ...(nextBackend ? { backend: nextBackend } : {}),
    updatedFiles: edits.map(edit => edit.relative),
    skippedMembers,
  };
}
