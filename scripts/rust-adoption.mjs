import fs from 'node:fs';
import path from 'node:path';
import { readJson } from './catalog.mjs';
import { byCodeUnit, hasRustStdioDependency, jsonBytes, readCargoPackageMetadata, readRustAdapterBindings, relativeInside,
  resolveRustAdapterBinding, rustAdapterBindingsName, rustBinarySource, sha256, validateRustAdapterBindings } from './lifecycle-io.mjs';

const adapters = ['cli.adapter', 'mcp.adapter'];
const platforms = ['macos', 'windows', 'linux'];
const nativePlatform = { darwin: 'macos', win32: 'windows', linux: 'linux' }[process.platform];
const manifestFor = directory => path.posix.join(directory, 'Cargo.toml');
const fromRoot = (root, file) => path.relative(root, file).split(path.sep).join('/');

export function rustAdapterBindingEdit(bindings) {
  return bindings && { path: '.harness/' + rustAdapterBindingsName, content: jsonBytes(bindings).toString('utf8') };
}

function cargoBinaries(root, projects) {
  const manifests = projects.filter(project => project.technologies.includes('Rust') &&
    project.evidence.includes(manifestFor(project.directory))).map(project => manifestFor(project.directory));
  const visited = new Set();
  const binaries = [];
  const warnings = [];
  for (const manifest of manifests) {
    if (visited.has(manifest)) continue;
    let data;
    try {
      data = readCargoPackageMetadata(root, manifest);
    } catch (error) {
      warnings.push(manifest + ' 无法读取 Cargo 元数据：' + error.message);
      continue;
    }
    for (const member of data.packages) {
      if (!data.workspace_members.includes(member.id) || !relativeInside(root, member.manifest_path)) continue;
      const manifestPath = fromRoot(root, member.manifest_path);
      if (!manifests.includes(manifestPath) || visited.has(manifestPath)) continue;
      visited.add(manifestPath);
      const dependencies = new Map(member.dependencies.filter(dep => dep.kind === null).map(dep => [dep.name, dep]));
      const rmcp = dependencies.get('rmcp');
      const stdioFeature = hasRustStdioDependency(member);
      const declared = member.metadata?.['bifang-harness']?.['target-platforms'] ?? data.metadata?.['bifang-harness']?.['target-platforms'];
      const targetPlatforms = Array.isArray(declared) && declared.length && declared.every(platform => platforms.includes(platform))
        ? [...new Set(declared)] : nativePlatform ? [nativePlatform] : [];
      for (const target of member.targets) {
        if (!target.kind.includes('bin')) continue;
        const file = rustBinarySource(root, target);
        if (!file) continue;
        const source = fs.readFileSync(file);
        const text = source.toString('utf8');
        const stdio = stdioFeature && /\b(?:stdio\s*\(|rmcp\s*::\s*transport\s*::[^;]*\bstdio\b)/u.test(text);
        const clap = dependencies.has('clap') && (!rmcp || /\bclap\s*::/u.test(text));
        const adapter = stdio ? 'mcp.adapter' : clap ? 'cli.adapter' : null;
        binaries.push({ adapter, directory: path.posix.dirname(manifestPath), stdioFeature,
          path: fromRoot(root, file), sha256: sha256(source), requiresFeatures: Boolean(target['required-features']?.length),
          binding: { manifestPath, package: member.name, binary: target.name, targetPlatforms } });
      }
    }
  }
  return { binaries, warnings };
}

function addCandidate(projects, record, id, reason) {
  const { directory, binding } = record;
  const project = projects.find(item => item.directory === directory);
  const existing = project.candidates.find(candidate => candidate.id === id);
  if (existing) existing.bindings.push(binding);
  else project.candidates.push({ id, selection: [id], bindings: [binding], ...(reason ? { reason } : {}) });
  if (!reason) project.targets = [...new Set([...project.targets, ...binding.targetPlatforms])];
}

export function inspectRustAdoption({ root, scan, detectors, selection, requestPath }) {
  const request = requestPath === undefined ? undefined : validateRustAdapterBindings(readJson(requestPath));
  const current = readRustAdapterBindings(root);
  const requested = Object.keys(request?.adapters ?? {});
  const allowed = adapters.filter(id => detectors.has(id) && (selection === undefined || selection.includes(id)));
  const issues = [];
  const unknownRequest = requested.filter(id => !allowed.includes(id));
  if (unknownRequest.length) {
    return { scan, issues: ['映射使用了未加载或未选择的 Rust 适配器：' + unknownRequest.join('、')] };
  }
  const candidatesToInspect = allowed.filter(id => requested.includes(id) || !current?.adapters[id] &&
    !scan.projects.some(project => project.candidates.some(candidate => candidate.id === id)));
  if (!candidatesToInspect.length) return { scan, issues };

  const projects = scan.projects.map(project => ({ ...project, candidates: [...project.candidates] }));
  const evidence = new Map(scan.evidence.map(item => [item.path, item]));
  const mapped = { ...current?.adapters };
  const { binaries, warnings } = cargoBinaries(root, projects);
  const markSource = record => evidence.set(record.path, { path: record.path, sha256: record.sha256 });

  for (const id of candidatesToInspect) {
    const override = request?.adapters[id];
    if (override) {
      const match = binaries.find(({ binding }) => binding.manifestPath === override.manifestPath &&
        binding.package === override.package && binding.binary === override.binary);
      if (match && id === 'mcp.adapter' && !match.stdioFeature) {
        issues.push('MCP 二进制的 rmcp 依赖必须声明 transport-io：' + override.manifestPath);
        continue;
      }
      if (!match || match.requiresFeatures || (id === 'cli.adapter' && match.adapter === 'mcp.adapter')) {
        issues.push('Rust 适配器映射无可用二进制：' + id + ' ' + override.manifestPath + ' ' + override.binary);
        continue;
      }
      const project = projects.find(item => item.directory === match.directory);
      for (const item of projects) item.candidates = item.candidates.filter(candidate => candidate.id !== id);
      if (!project) throw new Error('映射未位于已扫描目录：' + override.manifestPath);
      mapped[id] = { manifestPath: override.manifestPath, package: override.package, binary: override.binary,
        targetPlatforms: override.targetPlatforms };
      addCandidate(projects, { ...match, binding: mapped[id] }, id);
      markSource(match);
      continue;
    }

    const matches = binaries.filter(record => record.adapter === id);
    if (!matches.length) {
      if (selection?.includes(id)) issues.push('缺少可自动识别的 Rust 二进制：' + id + '。请用 --adoption-bindings 指定。');
      continue;
    }
    const unavailable = matches.length !== 1 || matches[0].requiresFeatures || !matches[0].binding.targetPlatforms.length;
    const reason = matches.length > 1 ? '发现多个二进制，请用 --adoption-bindings 选择' : matches[0].requiresFeatures
      ? '二进制要求额外 Cargo features，请核对项目构建入口' : unavailable ? '缺少目标平台，请用 --adoption-bindings 指定' : undefined;
    for (const match of matches) {
      addCandidate(projects, match, id, reason);
      markSource(match);
    }
    if (unavailable) issues.push(id + '：' + reason);
    else mapped[id] = matches[0].binding;
  }

  const bindings = Object.keys(mapped).length ? validateRustAdapterBindings({ schemaVersion: 1, adapters: mapped }) : undefined;
  if (bindings && !issues.length) {
    for (const id of candidatesToInspect.filter(id => mapped[id])) {
      resolveRustAdapterBinding(root, id, bindings);
    }
    const cli = mapped['cli.adapter'];
    const mcp = mapped['mcp.adapter'];
    if (cli && mcp && cli.manifestPath === mcp.manifestPath && cli.binary === mcp.binary) {
      issues.push('同一二进制不能同时映射到 CLI 与 MCP');
    }
  }
  return { scan: { ...scan, projects, warnings: [...scan.warnings, ...warnings],
    evidence: [...evidence.values()].sort((left, right) => byCodeUnit(left.path, right.path)) }, bindings, issues };
}
