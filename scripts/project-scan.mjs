import fs from 'node:fs';
import path from 'node:path';
import { assertFields, assertIds } from './catalog.mjs';
import { byCodeUnit, hook, projectStatePath, sha256 } from './lifecycle-io.mjs';
import { packOf } from './pack-dependencies.mjs';

const ignored = new Set([
  'node_modules', 'vendor', 'target', 'dist', 'build', 'coverage', 'out',
  'assets', 'docs', 'public', 'examples', 'fixtures', 'test', 'tests', '__tests__', '__fixtures__',
]);
const locks = new Map([
  ['pnpm-lock.yaml', 'pnpm'], ['package-lock.json', 'npm'], ['npm-shrinkwrap.json', 'npm'],
  ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'],
]);
const otherManifests = new Map([
  ['pyproject.toml', 'Python'], ['requirements.txt', 'Python'], ['pom.xml', 'Maven'],
  ['build.gradle', 'Gradle'], ['build.gradle.kts', 'Gradle'], ['Package.swift', 'Swift'],
  ['Gemfile', 'Ruby'], ['composer.json', 'PHP'], ['CMakeLists.txt', 'CMake'],
]);
const tauriConfigs = ['tauri.conf.json', 'tauri.conf.json5', 'Tauri.toml'];
const rustFiles = ['Cargo.lock', 'rust-toolchain.toml', 'rust-toolchain', '.cargo/config', '.cargo/config.toml'];
// 扫描线索及其额外读取的配置。各能力包在 pack.json 的 scanProbes 中声明需要哪些线索。
const probeFiles = {
  node: ['package.json', 'pnpm-workspace.yaml', ...locks.keys()],
  rust: rustFiles,
  go: ['go.work', 'go.sum'],
  tauri: [],
  nsh: [],
  axum: [],
  plasmo: [],
};

/**
 * 已选成员只启用所用能力包声明的线索。未选栈的首次接入，或所用能力包均未声明线索（旧版锁定）时读取全部线索。
 */
export function scanProbesFor(catalog, activeIds) {
  if (!activeIds) return undefined;
  const packs = new Set([...activeIds].map(packOf));
  const declared = catalog.packs.filter(pack => packs.has(pack.id) && pack.scanProbes);
  if (!declared.length) return undefined;
  const probes = new Set(declared.flatMap(pack => pack.scanProbes));
  for (const probe of probes) {
    if (!Object.hasOwn(probeFiles, probe)) throw new Error('未知扫描线索 ' + probe + '，可用：' + Object.keys(probeFiles).join('、'));
  }
  return probes;
}
const projectManifests = ['package.json', 'tsconfig.json', 'pnpm-workspace.yaml', 'go.mod', 'go.work',
  'Cargo.toml', 'nsh.json', ...tauriConfigs, ...otherManifests.keys()];
const manifestNames = new Set([...projectManifests, ...locks.keys()]);

export const projectRootMarkers = [...projectManifests, ...tauriConfigs.map(name => 'src-tauri/' + name)];

function projectFiles(root, stageRelative) {
  const evidence = new Map();
  const warnings = [];
  function file(relative) {
    if (relative === stageRelative) {
      const stage = path.resolve(root, stageRelative);
      return fs.lstatSync(stage, { throwIfNoEntry: false })?.isFile() ? stage : null;
    }
    let current = root;
    if (typeof relative !== 'string' || /[\\:\u0000-\u001f]/u.test(relative)) return null;
    const segments = relative.split('/');
    if (segments.some(segment => !segment || segment === '.' || segment === '..')) return null;
    for (const [index, segment] of segments.entries()) {
      current = path.join(current, segment);
      const entry = fs.lstatSync(current, { throwIfNoEntry: false });
      if (!(index === segments.length - 1 ? entry?.isFile() : entry?.isDirectory())) return null;
    }
    return current;
  }
  function mark(relative) {
    if (!file(relative)) return false;
    if (!evidence.has(relative)) evidence.set(relative, { path: relative });
    return true;
  }
  function read(relative) {
    const target = file(relative);
    if (!target) return null;
    const bytes = fs.readFileSync(target);
    evidence.set(relative, { path: relative, sha256: sha256(bytes) });
    return bytes;
  }
  function readText(relative) {
    return read(relative)?.toString('utf8') ?? null;
  }
  function readJson(relative) {
    const contents = readText(relative);
    if (contents === null) return null;
    try { return JSON.parse(contents); }
    catch {
      warnings.push('JSON 配置无法解析：' + relative);
      return null;
    }
  }
  return { mark, read, readText, readJson, evidence, warnings };
}

function* directories(root, nested) {
  const queue = ['.'];
  for (const directory of queue) {
    const children = fs.readdirSync(path.join(root, directory), { withFileTypes: true });
    if (directory !== '.' && children.some(entry => entry.name === '.git')) {
      nested.push(directory);
      continue;
    }
    const folders = children.filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
    yield [directory, new Set(children.filter(entry => entry.isFile()).map(entry => entry.name)), folders.includes('src-tauri')];
    for (const child of folders) {
      if (!child.startsWith('.') && !ignored.has(child)) queue.push(path.posix.join(directory, child));
    }
  }
}

// These fields provide hints. The adapter remains authoritative for Cargo and desktop configuration.
function cargoFacts(contents = '') {
  const fields = contents.match(/^\[workspace\.metadata\.bifang-harness\][ \t]*\r?\n([\s\S]*?)(?=^\s*\[|$(?![\s\S]))/mu)?.[1] ?? '';
  const fieldsWithoutComments = fields.replace(/#[^\r\n]*/gu, '');
  const list = key => {
    const body = new RegExp('^' + key + '\\s*=\\s*\\[([^\\]]*)\\]', 'mu').exec(fieldsWithoutComments)?.[1] ?? '';
    return [...body.matchAll(/["']([a-z0-9_-]+)["']/gu)].map(match => match[1]);
  };
  const projectId = /^project-id\s*=\s*["']([a-z0-9_]+)["']/mu.exec(fieldsWithoutComments)?.[1];
  return { interfaces: list('interfaces'), platforms: list('target-platforms'), projectId, list };
}

function nodeManager(manifest, entries, inherited) {
  const packageManager = manifest?.packageManager;
  const declared = typeof packageManager === 'string' ? /^(pnpm|npm|yarn|bun)@/u.exec(packageManager)?.[1] : undefined;
  const local = [...new Set([...locks].filter(([name]) => entries.has(name)).map(([, manager]) => manager))];
  if (entries.has('pnpm-workspace.yaml') && !local.includes('pnpm')) local.push('pnpm');
  if (local.length > 1 || declared && local.length && declared !== local[0]) return 'ambiguous';
  return declared ?? local[0] ?? (manifest?.engines?.pnpm ? 'pnpm' : inherited);
}

function scriptsFrom(manifest, manager) {
  return Object.entries(manifest?.scripts ?? {})
    .filter(([name, command]) => /^(?:dev|start|test|check|build|package|tauri)(?:[:\w-]*)$/u.test(name) &&
      typeof command === 'string' && command.trim())
    .map(([name, command]) => ({
      name,
      ...(manager && manager !== 'ambiguous' ? { command: manager, args: ['run', name] } : {}),
      ...(name === 'test' && /(?:^|[\s/])vitest(?:\s|$)/u.test(command) ? { reporter: 'vitest-json' } : {}),
    }))
    .sort((left, right) => byCodeUnit(left.name, right.name));
}

/** 声明 supersedes 的宿主先检测，被其覆盖的适配器在同一目录不再检测。 */
export async function loadProjectDetectors(catalog, selected) {
  const steps = [...catalog.capabilities.values()].filter(step => step.hooks.detect && (!selected || selected.has(step.id)))
    .sort((left, right) => Number(Boolean(right.supersedes?.length)) - Number(Boolean(left.supersedes?.length)) ||
      byCodeUnit(left.id, right.id));
  const detectors = new Map();
  for (const step of steps) detectors.set(step.id, { step, detect: await hook(step, 'detect'), supersedes: step.supersedes ?? [] });
  return detectors;
}

export function scanProject(root, detectors = new Map(), probes) {
  const scan = Object.fromEntries(Object.keys(probeFiles).map(id => [id, !probes || probes.has(id)]));
  const tracked = Object.entries(probeFiles).filter(([id]) => scan[id]).flatMap(([, files]) => files);
  const stageRelative = path.relative(root, projectStatePath(root, 'stages.json')).split(path.sep).join('/');
  const files = projectFiles(root, stageRelative);
  const projects = [];
  const nested = [];
  const absorbed = new Set();
  const workspace = files.readJson('workspace.json');
  const members = workspace?.schemaVersion === 1 && Array.isArray(workspace.projects) &&
    files.mark('.harness/run-workspace.mjs')
    ? workspace.projects.map(project => project?.directory).filter(directory => typeof directory === 'string') : null;
  const facts = scan.rust ? cargoFacts(files.readText('Cargo.toml') ?? '') : undefined;
  const configuredStages = files.readJson(stageRelative);
  const unitCapabilities = configuredStages?.schemaVersion === 1 && Array.isArray(configuredStages.test?.unit)
    ? configuredStages.test.unit.filter(item => typeof item?.capability === 'string').map(item => item.capability) : [];
  const supportedStages = files.evidence.has(stageRelative)
    ? { source: stageRelative, unitCapabilities } : null;
  const managers = new Map();
  let hasProjectFiles = false;

  for (const [directory, entries, hasNative] of members === null ? directories(root, nested) : []) {
    if ([...entries].some(entry => !entry.startsWith('.'))) hasProjectFiles = true;
    if (absorbed.has(directory)) continue;
    const inherited = managers.get(path.posix.dirname(directory));
    if (directory !== '.' && !hasNative && ![...entries].some(entry => manifestNames.has(entry))) {
      managers.set(directory, inherited);
      continue;
    }
    const relative = name => path.posix.join(directory, name);
    const seen = new Set();
    const technologies = new Set();
    const observed = name => {
      const file = relative(name);
      if (!files.mark(file)) return false;
      seen.add(file);
      return true;
    };
    const node = scan.node && entries.has('package.json');
    const manifest = node ? files.readJson(relative('package.json')) : null;
    const dependencies = new Set(['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
      .flatMap(key => Object.keys(manifest?.[key] ?? {})));
    const effectiveManager = scan.node ? nodeManager(manifest, entries, inherited) : undefined;
    managers.set(directory, effectiveManager);
    for (const filename of tracked) {
      if ((entries.has(filename) || filename.startsWith('.cargo/')) && observed(filename)) files.read(relative(filename));
    }
    if (node) technologies.add('Node.js');
    if (scan.node && (dependencies.has('typescript') || observed('tsconfig.json'))) technologies.add('TypeScript');
    if (dependencies.has('react')) technologies.add('React');
    if (dependencies.has('vite')) technologies.add('Vite');
    const nestedTauri = scan.tauri && hasNative ? tauriConfigs.find(name => observed('src-tauri/' + name)) : undefined;
    const rootTauri = scan.tauri && tauriConfigs.find(name => entries.has(name) && observed(name));
    const tauriConfig = nestedTauri ?? rootTauri;
    if (tauriConfig) files.read(relative(nestedTauri ? 'src-tauri/' + tauriConfig : tauriConfig));
    if (nestedTauri) absorbed.add(relative('src-tauri'));
    const nativeCargo = nestedTauri ? 'src-tauri/Cargo.toml' : 'Cargo.toml';
    const cargo = [scan.rust && observed('Cargo.toml') ? files.readText(relative('Cargo.toml')) : null,
      nestedTauri && observed(nativeCargo) ? files.readText(relative(nativeCargo)) : null].filter(Boolean).join('\n');
    if (cargo || seen.has(relative('Cargo.toml')) || seen.has(relative(nativeCargo))) technologies.add('Rust');
    if (nestedTauri) {
      for (const name of rustFiles) {
        if (observed('src-tauri/' + name)) files.read(relative('src-tauri/' + name));
      }
    }
    const nshConfig = scan.nsh && observed('nsh.json');
    const crate = /^\s*\[package\]\s*$/mu.test(cargo);
    const nsh = nshConfig || (scan.nsh && crate && /^\s*["']?nsh-(?:app|core)["']?\s*(?:\.workspace\s*)?=/mu.test(cargo));
    const tauri = tauriConfig || (scan.tauri && crate && /^\s*["']?tauri["']?\s*(?:\.workspace\s*)?=/mu.test(cargo));
    const axum = scan.axum && crate && /^\s*["']?axum["']?\s*(?:\.workspace\s*)?=/mu.test(cargo);
    const plasmo = scan.plasmo && dependencies.has('plasmo');
    const go = scan.go && observed('go.mod') ? files.readText(relative('go.mod')) : null;
    const gin = go !== null && /^\s*(?:require\s+)?github\.com\/gin-gonic\/gin\s+\S/mu.test(go);
    if (go !== null) technologies.add('Go');
    if (gin) technologies.add('Gin');
    if (axum) technologies.add('Axum');
    if (tauri) technologies.add('Tauri');
    if (nsh) technologies.add('NSH');
    if (plasmo) technologies.add('Plasmo');
    for (const [filename, technology] of probes ? [] : otherManifests) {
      if (entries.has(filename) && observed(filename)) {
        technologies.add(technology);
        files.read(relative(filename));
      }
    }
    if (!technologies.size) continue;
    const scripts = scriptsFrom(manifest, effectiveManager);
    let targets = [];
    const candidates = [];
    const mark = file => {
      if (!files.mark(file)) return false;
      seen.add(file);
      return true;
    };
    const detectorFiles = {
      mark,
      readText: file => mark(file) ? files.readText(file) : null,
      readJson: file => mark(file) ? files.readJson(file) : null,
    };
    const runDetector = (id, detect, context) => {
      const result = detect(context);
      if (result === null || result === undefined) return false;
      assertFields(result, ['selection', 'targets', 'reason'], id + ' detect');
      assertIds(result.selection, id + ' detect selection');
      if (!Array.isArray(result.targets) || result.targets.some(target => typeof target !== 'string') ||
          (result.reason !== undefined && (typeof result.reason !== 'string' || !result.reason.trim()))) {
        throw new Error(id + ' detect 应提供目标列表及适用的待接入原因');
      }
      const { selection, targets: detectedTargets, reason } = result;
      candidates.push({ id, selection, ...(reason ? { reason } : {}) });
      targets = [...new Set([...targets, ...detectedTargets])];
      return true;
    };
    const configPaths = {
      ...(tauriConfig ? { tauri: relative(nestedTauri ? 'src-tauri/' + tauriConfig : tauriConfig) } : {}),
      ...(nshConfig ? { nsh: relative('nsh.json') } : {}),
    };
    const context = { directory, technologies: new Set(technologies), configPaths, cargoFacts: facts, manifest, dependencies,
      goMod: go, files: detectorFiles };
    const superseded = new Set();
    for (const [id, { detect, supersedes }] of detectors) {
      if (superseded.has(id)) continue;
      if (runDetector(id, detect, context)) supersedes.forEach(other => superseded.add(other));
    }
    projects.push({ directory, technologies: [...technologies], evidence: [...seen].sort(),
      ...(node && effectiveManager ? { packageManager: effectiveManager } : {}), targets, scripts, candidates });
  }
  const existing = hasProjectFiles || projects.length > 0 || nested.length > 0 || members !== null ||
    fs.lstatSync(path.join(root, '.git'), { throwIfNoEntry: false }) !== undefined;
  return { projects, existing, workspaceMembers: members, nestedRepositories: nested,
    stages: supportedStages, warnings: files.warnings,
    evidence: [...files.evidence.values()].sort((left, right) => byCodeUnit(left.path, right.path)) };
}
