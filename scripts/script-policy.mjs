import fs from 'node:fs';
import path from 'node:path';

const excludedDirectories = new Set(['.git', '.deja', 'node_modules']);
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

export function* findPythonUsage(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!excludedDirectories.has(entry.name)) yield* findPythonUsage(file);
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
