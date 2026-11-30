import fs from 'node:fs';
import path from 'node:path';
import { assertFields, assertIds } from './catalog.mjs';
import { hook, sha256 } from './lifecycle-io.mjs';
import { legacyDesktopDetectors } from './legacy-desktop-scan.mjs';
import { stageConfigPath } from './stage-runner.mjs';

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
const projectManifests = ['package.json', 'tsconfig.json', 'pnpm-workspace.yaml', 'go.mod', 'go.work',
  'Cargo.toml', 'nsh.json', ...tauriConfigs, ...otherManifests.keys()];
const manifestNames = new Set([...projectManifests, ...locks.keys()]);

export const projectRootMarkers = [...projectManifests, ...tauriConfigs.map(name => 'src-tauri/' + name)];

function projectFiles(root) {
  const evidence = new Map();
  const warnings = [];
  function file(relative) {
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
  const fields = contents.match(/^\[workspace\.metadata\.agent-first-harness\][ \t]*\r?\n([\s\S]*?)(?=^\s*\[|$(?![\s\S]))/mu)?.[1] ?? '';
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
    .sort((left, right) => left.name.localeCompare(right.name));
}

export async function loadProjectDetectors(catalog) {
  const detectors = new Map();
  for (const step of catalog.capabilities.values()) {
    if (step.hooks.detect) detectors.set(step.id, await hook(step, 'detect'));
  }
  return detectors;
}

export function scanProject(root, detectors) {
  const files = projectFiles(root);
  const projects = [];
  const nested = [];
  const absorbed = new Set();
  const workspace = files.readJson('workspace.json');
  const members = workspace?.schemaVersion === 1 && Array.isArray(workspace.projects) &&
    files.mark('.harness/run-workspace.mjs')
    ? workspace.projects.map(project => project?.directory).filter(directory => typeof directory === 'string') : null;
  const facts = cargoFacts(files.readText('Cargo.toml') ?? '');
  const configuredStages = files.readJson(stageConfigPath);
  const unitCapabilities = configuredStages?.schemaVersion === 1 && Array.isArray(configuredStages.test?.unit)
    ? configuredStages.test.unit.filter(item => typeof item?.capability === 'string').map(item => item.capability) : [];
  const supportedStages = files.evidence.has(stageConfigPath)
    ? { source: stageConfigPath, unitCapabilities } : null;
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
    const node = entries.has('package.json');
    const manifest = node ? files.readJson(relative('package.json')) : null;
    const dependencies = new Set(['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
      .flatMap(key => Object.keys(manifest?.[key] ?? {})));
    const effectiveManager = nodeManager(manifest, entries, inherited);
    managers.set(directory, effectiveManager);
    for (const filename of ['package.json', 'pnpm-workspace.yaml', 'go.work', 'rust-toolchain.toml', 'rust-toolchain',
      '.cargo/config', '.cargo/config.toml', 'Cargo.lock', 'go.sum', ...locks.keys()]) {
      if ((entries.has(filename) || filename.startsWith('.cargo/')) && observed(filename)) files.read(relative(filename));
    }
    if (node) technologies.add('Node.js');
    if (dependencies.has('typescript') || observed('tsconfig.json')) technologies.add('TypeScript');
    if (dependencies.has('react')) technologies.add('React');
    if (dependencies.has('vite')) technologies.add('Vite');
    const nestedTauri = hasNative ? tauriConfigs.find(name => observed('src-tauri/' + name)) : undefined;
    const rootTauri = tauriConfigs.find(name => entries.has(name) && observed(name));
    const tauriConfig = nestedTauri ?? rootTauri;
    if (tauriConfig) files.read(relative(nestedTauri ? 'src-tauri/' + tauriConfig : tauriConfig));
    if (nestedTauri) absorbed.add(relative('src-tauri'));
    const nativeCargo = nestedTauri ? 'src-tauri/Cargo.toml' : 'Cargo.toml';
    const cargo = [observed('Cargo.toml') ? files.readText(relative('Cargo.toml')) : null,
      nestedTauri && observed(nativeCargo) ? files.readText(relative(nativeCargo)) : null].filter(Boolean).join('\n');
    if (cargo || seen.has(relative('Cargo.toml')) || seen.has(relative(nativeCargo))) technologies.add('Rust');
    if (nestedTauri) {
      for (const name of ['Cargo.lock', 'rust-toolchain.toml', 'rust-toolchain', '.cargo/config', '.cargo/config.toml']) {
        if (observed('src-tauri/' + name)) files.read(relative('src-tauri/' + name));
      }
    }
    const nshConfig = observed('nsh.json');
    const crate = /^\s*\[package\]\s*$/mu.test(cargo);
    const nsh = nshConfig || (crate && /^\s*["']?nsh-(?:app|core)["']?\s*(?:\.workspace\s*)?=/mu.test(cargo));
    const tauri = tauriConfig || (crate && /^\s*["']?tauri["']?\s*(?:\.workspace\s*)?=/mu.test(cargo));
    const plasmo = dependencies.has('plasmo');
    const go = observed('go.mod') ? files.readText(relative('go.mod')) : null;
    const gin = go !== null && /^\s*(?:require\s+)?github\.com\/gin-gonic\/gin\s+\S/mu.test(go);
    if (go !== null) technologies.add('Go');
    if (gin) technologies.add('Gin');
    if (tauri) technologies.add('Tauri');
    if (nsh) technologies.add('NSH');
    if (plasmo) technologies.add('Plasmo');
    for (const [filename, technology] of otherManifests) {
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
    const desktopHosts = [...(tauri ? ['tauri'] : []), ...(nsh ? ['nsh'] : [])];
    const desktopIds = new Set(['tauri.adapter', 'nsh.adapter']);
    for (const host of desktopHosts) {
      if (files.evidence.has('Cargo.toml')) seen.add('Cargo.toml');
      const id = host + '.adapter';
      const configPath = host === 'tauri'
        ? tauriConfig && relative(nestedTauri ? 'src-tauri/' + tauriConfig : tauriConfig)
        : nshConfig ? relative('nsh.json') : undefined;
      const detect = detectors?.get(id) ?? legacyDesktopDetectors.get(id);
      runDetector(id, detect, { directory, configPath, cargoFacts: facts, manifest, dependencies, goMod: go, files: detectorFiles });
    }
    const handled = new Set(candidates.map(candidate => candidate.id));
    if (detectors) {
      for (const [id, detect] of detectors) {
        if (desktopIds.has(id) || handled.has(id)) continue;
        if (desktopHosts.length && ['plasmo-extension.adapter', 'react-web.adapter'].includes(id)) continue;
        if (runDetector(id, detect, { directory, cargoFacts: facts, manifest, dependencies, goMod: go, files: detectorFiles })) {
          handled.add(id);
        }
      }
    }
    // 兼容未提供 hooks.detect 的旧版远端缓存。
    if (!desktopHosts.length && plasmo && !handled.has('plasmo-extension.adapter')) {
      if (observed('extension-targets.json')) {
        const registered = files.readJson(relative('extension-targets.json'));
        if (Array.isArray(registered)) targets = registered.filter(target => typeof target === 'string');
      } else {
        targets = [...new Set(Object.values(manifest?.scripts ?? {}).filter(command => typeof command === 'string')
          .flatMap(command => command.match(/\b(?:chrome-mv3|firefox-mv2)\b/gu) ?? []))];
      }
      candidates.push({ id: 'plasmo-extension.adapter', selection: ['plasmo-extension.adapter'] });
    } else if (!desktopHosts.length && !plasmo && dependencies.has('react') && dependencies.has('vite') && !handled.has('react-web.adapter')) {
      targets = ['web'];
      candidates.push({ id: 'react-web.adapter', selection: ['react-web.adapter'] });
    }
    const goServer = go !== null && observed('cmd/server/main.go');
    const goReleaseHelpers = go === null ? [] : ['scripts/harness-release.mjs', 'cmd/harness-package/main.go'].filter(observed);
    for (const helper of goReleaseHelpers) files.read(relative(helper));
    const goPackaging = goReleaseHelpers.length > 0;
    if (gin && !handled.has('go-server.adapter')) candidates.push({ id: 'go-server.adapter', selection: ['go-server.adapter'] });
    if (nsh) observed('App.tsx');
    for (const name of ['about.tsx', 'sponsor.tsx']) if (nsh) observed(name);
    if (go !== null && !handled.has('go-server.adapter')) ['configs/config.yaml', 'internal/api/router.go'].forEach(observed);
    if (candidates.some(candidate => candidate.id === 'react-web.adapter') && !handled.has('react-web.adapter')) {
      ['index.html', 'vite.config.ts', 'src/main.tsx'].forEach(observed);
    }
    if (plasmo && !handled.has('plasmo-extension.adapter')) ['src/popup.tsx', 'src/options.tsx', 'locales/en/messages.json'].forEach(observed);
    projects.push({ directory, technologies: [...technologies], evidence: [...seen].sort(),
      ...(node && effectiveManager ? { packageManager: effectiveManager } : {}), targets, scripts,
      ...(go !== null ? { goServer, goPackaging } : {}), candidates });
  }
  const existing = hasProjectFiles || projects.length > 0 || nested.length > 0 || members !== null ||
    fs.lstatSync(path.join(root, '.git'), { throwIfNoEntry: false }) !== undefined;
  return { projects, existing, workspaceMembers: members, nestedRepositories: nested,
    stages: supportedStages, warnings: files.warnings,
    evidence: [...files.evidence.values()].sort((left, right) => left.path.localeCompare(right.path)) };
}
