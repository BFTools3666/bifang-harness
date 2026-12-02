import fs from 'node:fs';
import path from 'node:path';

const excludedDirectories = new Set(['.git', '.deja', 'node_modules']);
const complianceExcludedDirectories = new Set(['.git', '.deja', 'node_modules', 'dist', 'build', '.nsh']);
const scriptFile = /\.py(?:[ciowz]|zw)?(?:\.(?:in|tmpl|template|txt))?$/iu;
const manifestFile = /^(?:pyproject\.toml|requirements(?:[-.][\w.-]+)?\.txt|Pipfile(?:\.lock)?|(?:poetry|uv|pdm)\.lock|\.python-version)$/iu;
const tool = String.raw`(?:(?:pythonw?|pypy|pip)(?:[23](?:\.\d+)*)?|pytest|pyinstaller|tox)(?:\.exe)?`;
const executable = String.raw`(?:[\w./:\\-]*[/\\])?` + tool;
const quote = "[`'\"]";
const command = new RegExp(
  String.raw`(?:#![^\n]*?[ /]|&&\s*|\|\s*|;\s*|\$\(\s*|\b(?:if|exec|env|RUN|run:|shell:|command -v|which)\s+)` +
  executable + String.raw`(?=\s|$)`, 'mu');
const commandValue = new RegExp(
  String.raw`(?:\b(?:spawn(?:Sync)?|exec(?:File)?(?:Sync)?|Command::new|exec\.Command)\s*\(\s*|\bcommand["']?\s*:\s*)` +
  quote + executable + `(?=\\s|${quote})`, 'iu');
const withArgument = new RegExp(String.raw`\b` + tool + String.raw`[ \t]+(?:-{1,2}\w|<<|["']?[\w./\\-]+\.py\b|install\b)`, 'iu');
const shellLine = new RegExp(String.raw`^[ \t]*` + executable + String.raw`(?=\s|$)`, 'mu');
const packageInstall = /\b(?:apt(?:-get)?|apk|brew|dnf|yum|choco|winget)\s+(?:install|add)\b[^\n;&|]*?\b(?:python[23]?|py3-pip)\b/iu;
const pythonImage = /(?:^\s*FROM\s+(?:--platform=\S+\s+)?|\bimage:\s*["']?)(?:docker\.io\/(?:library\/)?)?python(?=[:@\s"']|$)/imu;
const workflow = /\buses:\s*["']?actions\/setup-python@|^\s*(?:`{3,}|~{3,})(?:python[23]?|py)\b/imu;
const packageTool = /\b(?:uv\s+(?:run|sync|pip|tool)|pipx\s+(?:run|install)|poetry\s+(?:run|install)|pipenv\s+(?:run|install)|node-gyp\s+(?:configure|build|rebuild)|py(?:\.exe)?\s+-[23])\b/iu;
const generatedScript = /\bwriteFile(?:Sync)?\s*\(\s*(?:path\.(?:join|resolve)\([^()\n]*?,\s*)?["'`][^"'`\n]*\.pyw?["'`]/iu;
const rules = [command, commandValue, withArgument, packageInstall, pythonImage, workflow, packageTool, generatedScript];

const cargoTargetEnvName = String.raw`(?:CARGO_TARGET_DIR|CARGO_BUILD_TARGET_DIR|CARGO_BUILD_BUILD_DIR)`;
const cargoScriptExt = /\.(?:[cm]?[jt]s|tsx?|sh|bash|zsh|ps1|bat|cmd|py|rb)$/iu;
const cargoConfigExt = /\.(?:ya?ml)$/iu;
const cargoTestFile = /(?:\.(?:test|spec|fixture|test-cases)\.[cm]?[jt]sx?$|^test\/|\/test\/)/iu;
const cargoEnvAssignJs = new RegExp(
  String.raw`(?:(?:\.|\[\s*["'])${cargoTargetEnvName}(?:["']\s*\])?\s*=(?!=)|\b${cargoTargetEnvName}\s*:(?!\s*\}))`, 'u');
const cargoEnvAssignShell = new RegExp(
  String.raw`(?:^|[\s;&|(])(?:export\s+|set\s+|ENV\s+|\$env:)?${cargoTargetEnvName}\s*=(?!=)`, 'mu');
const cargoEnvAssignYaml = new RegExp(String.raw`^\s*${cargoTargetEnvName}\s*:\s*\S`, 'mu');
const cargoTargetDirFlag = /(?:["'`]\s*--target-dir(?:=[^"'`\s]*)?\s*["'`]|\bcargo\b[^\n;&|]*?\s--target-dir(?:=|\s|$))/u;
const cargoConfigTargetOverride = /--config(?:=|\s+)["']?\s*build\.(?:target-dir|build-dir)\s*=/u;

export const officialCargoGatePaths = new Set([
  'scripts/stage-runner.mjs',
  'scripts/script-policy.mjs',
  '.agents/skills/bifang-rust-core/scripts/cargo_device_config.mjs',
  '.agents/skills/desktop-add-nsh-adapter/scripts/nsh_runtime_policy.mjs',
]);

function usageIndex(name, text) {
  for (const rule of rules) {
    const index = text.search(rule);
    if (index !== -1) return index;
  }
  if (name === 'package.json') {
    // Templates need not be valid JSON before rendering; the text rules still apply.
    let manifest;
    try { manifest = JSON.parse(text); } catch {}
    for (const script of Object.values(manifest?.scripts ?? {})) {
      if (typeof script === 'string' && shellLine.test(script)) return Math.max(0, text.indexOf(JSON.stringify(script)));
    }
  }
  if (!name.endsWith('.md')) return text.search(shellLine);
  // A language name in prose is fine. Also check bare commands in Markdown code.
  for (const snippet of text.matchAll(/(`{3,}|~{3,})[^\n]*\n([\s\S]*?)^\1[ \t]*$|`([^`\n]+)`/gmu)) {
    const code = snippet[2] ?? snippet[3];
    const index = code.search(shellLine);
    if (index !== -1) return snippet.index + snippet[0].indexOf(code) + index;
  }
  return -1;
}

export function* findPythonUsage(directory, { excludeRelativePrefixes = [] } = {}) {
  const root = path.resolve(directory);
  const prefixes = excludeRelativePrefixes.map(prefix => prefix.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, ''));
  function* walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      const relative = path.relative(root, file).replace(/\\/gu, '/');
      if (prefixes.some(prefix => relative === prefix || relative.startsWith(prefix + '/'))) continue;
      if (entry.isDirectory()) {
        if (!excludedDirectories.has(entry.name)) yield* walk(file);
        continue;
      }
      if (scriptFile.test(entry.name) || manifestFile.test(entry.name)) {
        yield { file };
        continue;
      }
      // Check link names above, but never read a resource outside the source tree.
      if (!entry.isFile()) continue;
      const bytes = fs.readFileSync(file);
      if (bytes.includes(0)) continue;
      const text = bytes.toString('utf8');
      const index = usageIndex(entry.name, text);
      if (index !== -1) {
        const line = text.slice(0, index).split('\n').length;
        yield { file, line };
      }
    }
  }
  yield* walk(root);
}

function cargoConfigTargetOverrideLine(text) {
  let inBuild = false;
  const lines = text.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const clean = lines[index].replace(/#.*$/u, '').trim();
    if (!clean) continue;
    const section = /^\[([^\]]+)\]$/u.exec(clean);
    if (section) {
      inBuild = section[1].trim() === 'build';
      continue;
    }
    if (inBuild && /^(?:target-dir|build-dir)\s*=/u.test(clean)) return index + 1;
    if (/^build\.(?:target-dir|build-dir)\s*=/u.test(clean)) return index + 1;
    if (/^build\s*=\s*\{[^}]*\b(?:target-dir|build-dir)\s*=/u.test(clean)) return index + 1;
  }
  return -1;
}

function cargoOverrideInText(name, text, relative) {
  if (/(?:^|\/)\.cargo\/config(?:\.toml)?$/u.test(relative)) {
    const line = cargoConfigTargetOverrideLine(text);
    if (line !== -1) return { line, reason: '项目 .cargo 配置禁止覆盖 build.target-dir 或 build.build-dir' };
    return null;
  }
  if (name === 'package.json') {
    let manifest;
    try { manifest = JSON.parse(text); } catch { return null; }
    for (const [scriptName, script] of Object.entries(manifest?.scripts ?? {})) {
      if (typeof script !== 'string') continue;
      if (cargoEnvAssignShell.test(script) || cargoTargetDirFlag.test(script) || cargoConfigTargetOverride.test(script)) {
        const index = text.indexOf(JSON.stringify(script));
        const line = index >= 0 ? text.slice(0, index).split('\n').length : 1;
        return { line, reason: `package.json 脚本 ${scriptName} 禁止修改 Rust 构建目录` };
      }
    }
    return null;
  }
  const isScript = cargoScriptExt.test(name) || text.startsWith('#!');
  const isYaml = cargoConfigExt.test(name);
  const isBuildFile = /^(?:Dockerfile(?:\.[\w.-]+)?|Makefile(?:\.[\w.-]+)?)$/iu.test(name);
  if (!isScript && !isYaml && !isBuildFile) return null;
  const patterns = [
    ...(isScript ? [
      [cargoEnvAssignJs, '辅助脚本禁止赋值 CARGO_TARGET_DIR / CARGO_BUILD_TARGET_DIR / CARGO_BUILD_BUILD_DIR'],
      [cargoEnvAssignShell, '辅助脚本禁止设置 CARGO_TARGET_DIR / CARGO_BUILD_TARGET_DIR / CARGO_BUILD_BUILD_DIR'],
    ] : []),
    ...(isYaml ? [[cargoEnvAssignYaml, 'CI/配置文件禁止覆盖 CARGO_TARGET_DIR / CARGO_BUILD_TARGET_DIR / CARGO_BUILD_BUILD_DIR']] : []),
    ...(isBuildFile ? [[cargoEnvAssignShell, '构建文件禁止覆盖 CARGO_TARGET_DIR / CARGO_BUILD_TARGET_DIR / CARGO_BUILD_BUILD_DIR']] : []),
    [cargoTargetDirFlag, '禁止通过 --target-dir 修改 Rust 构建目录'],
    [cargoConfigTargetOverride, '禁止通过 --config build.target-dir/build.build-dir 修改 Rust 构建目录'],
  ];
  for (const [pattern, reason] of patterns) {
    const match = pattern.exec(text);
    if (match) {
      const line = text.slice(0, match.index).split('\n').length;
      return { line, reason };
    }
  }
  return null;
}

export function* findCargoTargetOverrides(directory, {
  skipTests = false,
  allowRelativePaths = new Set(),
  excludeRelativePrefixes = [],
} = {}) {
  const root = path.resolve(directory);
  const prefixes = excludeRelativePrefixes.map(prefix => prefix.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, ''));
  function* walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      const relative = path.relative(root, file).replace(/\\/gu, '/');
      if (prefixes.some(prefix => relative === prefix || relative.startsWith(prefix + '/'))) continue;
      if (entry.isDirectory()) {
        if (!complianceExcludedDirectories.has(entry.name)) yield* walk(file);
        continue;
      }
      if (!entry.isFile()) continue;
      if (allowRelativePaths.has(relative)) continue;
      if (skipTests && cargoTestFile.test(relative)) continue;
      const bytes = fs.readFileSync(file);
      if (bytes.includes(0)) continue;
      const text = bytes.toString('utf8');
      const hit = cargoOverrideInText(entry.name, text, relative);
      if (hit) yield { file, relative, line: hit.line, reason: hit.reason };
    }
  }
  yield* walk(root);
}
