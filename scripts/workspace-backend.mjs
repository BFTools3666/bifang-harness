import fs from 'node:fs';
import path from 'node:path';
import { jsonBytes, ordinaryPath, projectRoot } from './lifecycle-io.mjs';
import { acceptsWorkspaceGo } from './shared-creation-fields.mjs';
import { workspaceAt } from './workspace-layout.mjs';
import { readWorkspace, resolveWorkspaceProjects, validateWorkspace, workspaceManifest } from './workspace-runner.mjs';

export const serviceStages = ['dev', 'test', 'beta', 'release'];
export const stageOptionKeys = Object.freeze({
  dev: 'devBaseUrl',
  test: 'testBaseUrl',
  beta: 'betaBaseUrl',
  release: 'releaseBaseUrl',
});
export const defaultWorkspaceGoDevUrl = 'http://127.0.0.1:8080';

const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const tauriBaseCsp = "default-src 'self'; connect-src ipc: http://ipc.localhost";
const tauriStyleCsp = "; style-src 'self' 'unsafe-inline'";

export function parseServiceUrl(value, key, requireHttps = false) {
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
    const parsed = parseServiceUrl(value, label + '.' + key, key === 'beta' || key === 'release');
    if (parsed) result[key] = parsed;
  }
  return result;
}

function isFile(file) {
  return Boolean(fs.lstatSync(file, { throwIfNoEntry: false })?.isFile());
}

function isDirectory(dir) {
  return Boolean(fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory());
}

function readJsonIfExists(file) {
  if (!isFile(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function isGoServerMember(memberRoot) {
  const capabilities = readJsonIfExists(path.join(memberRoot, '.harness/bifang/capabilities.json'));
  if (capabilities?.selected?.includes('go-server.adapter')) return true;
  const creation = readJsonIfExists(path.join(memberRoot, '.harness/creation.json'));
  if (creation?.initialized?.some(item => item.capability === 'go-server.adapter') ||
      creation?.verified?.some(item => item.capability === 'go-server.adapter')) return true;
  const candidates = [memberRoot, path.join(memberRoot, path.basename(memberRoot) + '_server')];
  return candidates.some(dir =>
    isFile(path.join(dir, 'go.mod')) &&
    isFile(path.join(dir, 'cmd/server/main.go')) &&
    isFile(path.join(dir, 'configs/config.yaml')));
}

function creationServerMode(memberRoot) {
  const creation = readJsonIfExists(path.join(memberRoot, '.harness/creation.json'));
  const entry = creation?.initialized?.find(item => typeof item?.serverMode === 'string');
  return entry?.serverMode;
}

function readEnvStageUrls(dir, prefix) {
  const urls = {};
  const sources = {};
  const pattern = new RegExp('^' + prefix + '_API_BASE_URL=(.*)$', 'mu');
  for (const stage of serviceStages) {
    const file = path.join(dir, '.env.' + stage);
    if (!isFile(file)) continue;
    const match = pattern.exec(fs.readFileSync(file, 'utf8'));
    const raw = match?.[1]?.trim();
    if (!raw) continue;
    try {
      const parsed = parseServiceUrl(raw, stageOptionKeys[stage], stage === 'beta' || stage === 'release');
      if (parsed) {
        urls[stage] = parsed;
        sources[stage] = file;
      }
    } catch {
      // 忽略无法解析的非标准本地占位值
    }
  }
  return { urls, sources };
}

function readJsonStageUrls(file) {
  const data = readJsonIfExists(file);
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { urls: {}, sources: {} };
  const urls = {};
  const sources = {};
  for (const stage of serviceStages) {
    const raw = data[stage];
    if (!raw) continue;
    try {
      const parsed = parseServiceUrl(raw, stageOptionKeys[stage], stage === 'beta' || stage === 'release');
      if (parsed) {
        urls[stage] = parsed;
        sources[stage] = file;
      }
    } catch {
      // 忽略无效条目
    }
  }
  return { urls, sources };
}

function findDirectChild(parent, predicate) {
  if (!isDirectory(parent)) return null;
  for (const name of fs.readdirSync(parent)) {
    if (name.startsWith('.')) continue;
    const candidate = path.join(parent, name);
    if (isDirectory(candidate) && predicate(candidate, name)) return candidate;
  }
  return null;
}

function inspectMemberBackend(workspaceRoot, project) {
  const memberRoot = path.join(workspaceRoot, project.directory);
  if (!isDirectory(memberRoot)) return null;
  if (isGoServerMember(memberRoot)) {
    return { id: project.id, directory: project.directory, kind: 'go-server', connected: false, baseUrls: {}, sources: {} };
  }
  const serverMode = creationServerMode(memberRoot);

  // 1. React Web / Plasmo Extension
  for (const [kind, suffix, prefix, marker] of [
    ['react-web', '_web', 'VITE', 'vite.config.ts'],
    ['plasmo-extension', '_extension', 'PLASMO_PUBLIC', 'src/popup.tsx'],
  ]) {
    const nested = path.join(memberRoot, project.directory + suffix);
    const appDir = isFile(path.join(nested, marker)) ? nested : isFile(path.join(memberRoot, marker)) ? memberRoot : null;
    if (!appDir) continue;
    const { urls, sources } = readEnvStageUrls(appDir, prefix);
    const connected = serverMode ? serverMode !== 'none' : Object.keys(urls).length > 0;
    return {
      id: project.id, directory: project.directory, kind, appDir, prefix, connected,
      baseUrls: urls,
      sources: Object.fromEntries(Object.entries(sources).map(([stage, file]) => [stage, path.relative(workspaceRoot, file).split(path.sep).join('/')])),
    };
  }

  // 2. Tauri
  const tauriGui = findDirectChild(memberRoot, dir => isFile(path.join(dir, 'src-tauri/tauri.conf.json')));
  if (tauriGui) {
    const configFile = path.join(tauriGui, 'backend.config.json');
    const { urls, sources } = readJsonStageUrls(configFile);
    const connected = isFile(configFile) || (serverMode !== undefined && serverMode !== 'none');
    return {
      id: project.id, directory: project.directory, kind: 'tauri', appDir: tauriGui, configFile,
      tauriConfigFile: path.join(tauriGui, 'src-tauri/tauri.conf.json'),
      connected,
      baseUrls: urls,
      sources: Object.fromEntries(Object.entries(sources).map(([stage, file]) => [stage, path.relative(workspaceRoot, file).split(path.sep).join('/')])),
    };
  }

  // 3. NSH
  const nshApp = findDirectChild(memberRoot, dir => isFile(path.join(dir, 'nsh.json')));
  if (nshApp) {
    const configFile = path.join(nshApp, 'backend.config.json');
    const backendTs = path.join(nshApp, 'backend.ts');
    let { urls, sources } = readJsonStageUrls(configFile);
    if (!Object.keys(urls).length && isFile(backendTs)) {
      const text = fs.readFileSync(backendTs, 'utf8');
      const legacy = /export\s+const\s+backendBaseUrl\s*:\s*string\s*=\s*"([^"]+)"/u.exec(text);
      if (legacy) {
        try {
          const parsed = parseServiceUrl(legacy[1], 'devBaseUrl', false);
          if (parsed) {
            urls = { dev: parsed };
            sources = { dev: backendTs };
          }
        } catch {
          // ignore
        }
      }
    }
    const connected = isFile(configFile) || isFile(backendTs) || (serverMode !== undefined && serverMode !== 'none');
    return {
      id: project.id, directory: project.directory, kind: 'nsh', appDir: nshApp, configFile, backendTs,
      nshConfigFile: path.join(nshApp, 'nsh.json'),
      connected,
      baseUrls: urls,
      sources: Object.fromEntries(Object.entries(sources).map(([stage, file]) => [stage, path.relative(workspaceRoot, file).split(path.sep).join('/')])),
    };
  }

  return null;
}

export function inspectWorkspaceBackend(workspaceRoot) {
  const workspace = workspaceAt(workspaceRoot);
  if (!workspace) return null;
  const { manifest } = workspace;
  const members = manifest.projects.map(project => inspectMemberBackend(workspace.root, project)).filter(Boolean);
  const projectIds = new Set(manifest.projects.map(project => project.id));
  const recordedMember = manifest.backend?.member && projectIds.has(manifest.backend.member) ? manifest.backend.member : undefined;
  const detectedServer = members.find(item => item.kind === 'go-server')?.id;
  const member = recordedMember ?? detectedServer ?? null;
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

  const connectedClients = members.filter(item => item.kind !== 'go-server' && item.connected);
  for (const stage of serviceStages) {
    if (baseUrls[stage]) continue;
    const found = connectedClients
      .filter(client => client.baseUrls[stage])
      .map(client => ({ url: client.baseUrls[stage], source: client.sources[stage] }));
    const unique = new Set(found.map(item => item.url));
    if (unique.size === 1) {
      baseUrls[stage] = found[0].url;
      sources[stage] = found[0].source;
    }
  }

  if (!baseUrls.dev && member) {
    baseUrls.dev = defaultWorkspaceGoDevUrl;
    sources.dev = 'workspace-default';
  }

  return {
    workspaceRoot: workspace.root,
    hasServer: Boolean(member),
    member,
    recordedMember: recordedMember ?? null,
    recordedBaseUrls,
    baseUrls,
    sources,
    members: members.map(({ id, directory, kind, connected, baseUrls: urls, sources: memberSources }) =>
      ({ id, directory, kind, connected, baseUrls: urls, sources: memberSources })),
    _detailedMembers: members,
  };
}

export function resolveBatchBackendOptions({ members, adapterOptions = {}, serviceUrls, existingBackend, batchServer, serverMemberId }) {
  const explicitShared = validateServiceUrls(serviceUrls);
  const hasWorkspaceServer = Boolean(batchServer || existingBackend?.hasServer);
  const clientInfo = members
    .filter(({ adapter }) => acceptsWorkspaceGo(adapter))
    .map(({ adapter }) => {
      const option = adapterOptions[adapter.pack] ?? {};
      const explicitMode = option.serverMode;
      const preferGo = Boolean(adapter.creationForm?.sharedFields?.backend?.preferWorkspaceGo);
      const effectiveMode = explicitMode ?? (hasWorkspaceServer && preferGo ? 'create' : 'none');
      return { adapter, pack: adapter.pack, option, explicitMode, effectiveMode };
    });

  const sharedUrls = { ...(existingBackend?.baseUrls ?? {}), ...explicitShared };
  const connected = clientInfo.filter(client => client.effectiveMode !== 'none');

  for (const stage of serviceStages) {
    if (sharedUrls[stage]) continue;
    const key = stageOptionKeys[stage];
    const candidates = new Set();
    let sawValue = false;
    for (const { option } of connected) {
      const raw = option[key] ?? (stage === 'dev' ? option.developmentBaseUrl : undefined);
      if (raw === undefined || raw === '') continue;
      sawValue = true;
      try {
        const parsed = parseServiceUrl(raw, key, stage === 'beta' || stage === 'release');
        if (parsed) candidates.add(parsed);
      } catch {
        // 保留原始值，由具体适配器在 preview 阶段抛出预期校验错误
      }
    }
    if (sawValue && candidates.size === 1) {
      sharedUrls[stage] = [...candidates][0];
    }
  }

  if (!sharedUrls.dev && hasWorkspaceServer && (batchServer || connected.some(client => client.effectiveMode === 'create'))) {
    sharedUrls.dev = defaultWorkspaceGoDevUrl;
  }

  const resolvedAdapterOptions = { ...adapterOptions };
  for (const { pack, option, explicitMode, effectiveMode } of clientInfo) {
    if (effectiveMode === 'none') continue;
    const next = { ...option };
    let mutated = false;
    for (const stage of serviceStages) {
      const key = stageOptionKeys[stage];
      const alreadySet = next[key] !== undefined || (stage === 'dev' && next.developmentBaseUrl !== undefined);
      if (!alreadySet && sharedUrls[stage]) {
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

  const member = existingBackend?.member ?? (batchServer ? serverMemberId : undefined);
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

  return { adapterOptions: resolvedAdapterOptions, sharedUrls, backend };
}

function tauriCsp(...addresses) {
  const origins = new Set(addresses.filter(Boolean).map(address => new URL(address).origin));
  return [tauriBaseCsp, ...origins].join(' ') + tauriStyleCsp;
}

function nshHttpGrants(baseUrls) {
  const grants = [];
  const seen = new Set();
  for (const stage of serviceStages) {
    const href = baseUrls[stage];
    if (!href) continue;
    const url = new URL(href);
    const host = url.hostname.replace(/\.+$/u, '');
    const scheme = url.protocol.slice(0, -1);
    const grant = {
      host,
      schemes: [scheme],
      port: Number(url.port || (scheme === 'https' ? 443 : 80)),
      pathPrefix: url.pathname.replace(/\/+$/u, '') || '/',
    };
    const key = JSON.stringify(grant);
    if (!seen.has(key)) {
      seen.add(key);
      grants.push(grant);
    }
  }
  return grants;
}

function renderUpdatedEnv(content, prefix, url) {
  const key = prefix + '_API_BASE_URL=';
  const pattern = new RegExp('^' + prefix + '_API_BASE_URL=.*$', 'mu');
  if (pattern.test(content)) return content.replace(pattern, () => key + url);
  const suffix = content.endsWith('\n') || !content ? '' : '\n';
  return content + suffix + key + url + '\n';
}

function renderUpdatedNshBackendTs(content, baseUrls, stage, url) {
  const mapPattern = /(export\s+const\s+backendBaseUrls\b[^=]*=\s*Object\.freeze\()([\s\S]*?)(\);)/u;
  if (mapPattern.test(content)) {
    return content.replace(mapPattern, (_, head, _body, tail) => head + JSON.stringify(baseUrls, null, 2) + tail);
  }
  const legacyPattern = /(export\s+const\s+backendBaseUrl\s*:\s*string\s*=\s*)"[^"]*"(;)/u;
  if (stage === 'dev' && legacyPattern.test(content)) {
    return content.replace(legacyPattern, (_, head, tail) => head + JSON.stringify(url) + tail);
  }
  return content;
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

export function syncWorkspaceBackend({ root, stage, url, projects, apply = false }) {
  if (!root) throw new Error('需要 --root <Workspace>');
  const workspaceRoot = projectRoot(root);
  if (!workspaceAt(workspaceRoot)) throw new Error('--root 必须为 Harness Workspace 根');
  const info = inspectWorkspaceBackend(workspaceRoot);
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
  const normalizedUrl = parseServiceUrl(url, stageOptionKeys[stage], stage === 'beta' || stage === 'release');
  const workspaceWide = !projects?.length;
  const selectedIds = projects?.length
    ? new Set(resolveWorkspaceProjects(workspaceRoot, projects).map(item => item.id))
    : null;

  const edits = [];
  const skippedMembers = [];
  let nextBackend = info.member || Object.keys(info.baseUrls).length
    ? { ...(info.member ? { member: info.member } : {}), baseUrls: { ...info.baseUrls } }
    : undefined;

  if (workspaceWide) {
    const current = readWorkspace(workspaceRoot);
    const mergedBaseUrls = { ...info.baseUrls, [stage]: normalizedUrl };
    nextBackend = { ...(info.member ? { member: info.member } : {}), baseUrls: mergedBaseUrls };
    const nextManifest = validateWorkspace({ ...current.manifest, backend: nextBackend });
    edits.push({
      file: current.file,
      relative: workspaceManifest,
      bytes: jsonBytes(nextManifest),
    });
  }

  const targetMembers = workspaceWide
    ? info._detailedMembers.filter(item => item.kind !== 'go-server')
    : info._detailedMembers.filter(item => selectedIds.has(item.id));

  for (const member of targetMembers) {
    if (member.kind === 'go-server') {
      if (!workspaceWide) throw new Error(member.id + ' 是服务端成员，无需同步客户端服务地址');
      continue;
    }
    if (!member.connected) {
      if (!workspaceWide) throw new Error(member.id + ' 尚未启用后端接线，无法同步服务地址');
      skippedMembers.push({ id: member.id, reason: '未启用后端接线（serverMode=none）' });
      continue;
    }
    if (member.kind === 'react-web' || member.kind === 'plasmo-extension') {
      const envFile = path.join(member.appDir, '.env.' + stage);
      const before = isFile(envFile) ? fs.readFileSync(envFile, 'utf8') : '';
      const after = renderUpdatedEnv(before, member.prefix, normalizedUrl);
      if (after !== before) {
        edits.push({
          file: envFile,
          relative: path.relative(workspaceRoot, envFile).split(path.sep).join('/'),
          bytes: Buffer.from(after),
        });
      }
    } else if (member.kind === 'tauri') {
      const nextUrls = { ...member.baseUrls, [stage]: normalizedUrl };
      const configBytes = jsonBytes(nextUrls);
      edits.push({
        file: member.configFile,
        relative: path.relative(workspaceRoot, member.configFile).split(path.sep).join('/'),
        bytes: configBytes,
      });
      if (isFile(member.tauriConfigFile)) {
        const tauriConf = JSON.parse(fs.readFileSync(member.tauriConfigFile, 'utf8'));
        const nextConf = {
          ...tauriConf,
          app: {
            ...tauriConf.app,
            security: {
              ...(tauriConf.app?.security ?? {}),
              csp: tauriCsp(nextUrls.beta, nextUrls.release),
              ...(nextUrls.dev ? { devCsp: tauriCsp(nextUrls.dev, nextUrls.test, nextUrls.beta, nextUrls.release) } : {}),
            },
          },
        };
        edits.push({
          file: member.tauriConfigFile,
          relative: path.relative(workspaceRoot, member.tauriConfigFile).split(path.sep).join('/'),
          bytes: jsonBytes(nextConf),
        });
      }
    } else if (member.kind === 'nsh') {
      const nextUrls = { ...member.baseUrls, [stage]: normalizedUrl };
      edits.push({
        file: member.configFile,
        relative: path.relative(workspaceRoot, member.configFile).split(path.sep).join('/'),
        bytes: jsonBytes(nextUrls),
      });
      if (isFile(member.backendTs)) {
        const beforeTs = fs.readFileSync(member.backendTs, 'utf8');
        const afterTs = renderUpdatedNshBackendTs(beforeTs, nextUrls, stage, normalizedUrl);
        if (afterTs !== beforeTs) {
          edits.push({
            file: member.backendTs,
            relative: path.relative(workspaceRoot, member.backendTs).split(path.sep).join('/'),
            bytes: Buffer.from(afterTs),
          });
        }
      }
      if (isFile(member.nshConfigFile)) {
        const nshConf = JSON.parse(fs.readFileSync(member.nshConfigFile, 'utf8'));
        const grants = nshHttpGrants(nextUrls);
        const nextNshConf = {
          ...nshConf,
          capabilities: {
            ...(nshConf.capabilities ?? {}),
            network: {
              ...(nshConf.capabilities?.network ?? {}),
              http: grants,
            },
          },
        };
        edits.push({
          file: member.nshConfigFile,
          relative: path.relative(workspaceRoot, member.nshConfigFile).split(path.sep).join('/'),
          bytes: jsonBytes(nextNshConf),
        });
      }
    }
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
