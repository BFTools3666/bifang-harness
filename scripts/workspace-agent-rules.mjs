import fs from 'node:fs';
import path from 'node:path';
import { assertFields } from './catalog.mjs';
import { appendBlock, byCodeUnit, sha256 } from './lifecycle-io.mjs';
import { appendRustAgentInstructions } from './rust-project-agents.mjs';

export const agentsPath = 'AGENTS.md';
export const workspaceAgentEntry = '[Workspace 入口](../AGENTS.md)';

const ignored = new Set(['.git', '.harness', '.deja', '.nsh', '.next', '.gradle', 'node_modules', 'vendor']);
const buildOutputs = new Set(['target', 'dist', 'build', 'out', 'coverage']);
const projectManifests = new Set(['Cargo.toml', 'go.mod', 'package.json', 'pyproject.toml']);
const section = '<!-- bifang:workspace-agent-rules -->';
const heading = '## 项目专属 Agent 规则\n\n通用规则适用于整个 Workspace。下列规则各自适用于列出的目录及其子目录，相对路径按原文件所在目录解释，随共享库迁移的路径对应到库的新位置。';
export const agentRulesReceiptName = 'agent-rules-baseline.json';

export function isAgentRulePath(relative) {
  return typeof relative === 'string' && path.posix.basename(relative).toLowerCase() === 'agents.md';
}

export function agentRulesHash(content) {
  return content === null ? null : sha256(content.toString('utf8').replace(/^\uFEFF/u, '').replaceAll('\r\n', '\n'));
}

export function agentRulesReceipt(edits, memberFiles = []) {
  const rootChanges = edits.filter(({ relative }) => isAgentRulePath(relative))
    .map(({ relative, before, after }) => ({ path: relative, before: agentRulesHash(before), after: agentRulesHash(after) }));
  const memberRemovals = memberFiles.map(rule => rule.relative);
  if (rootChanges.length || memberRemovals.length) return { schemaVersion: 1, rootChanges, memberRemovals };
}

export function parseAgentRulesReceipt(file, bytes) {
  const receipt = JSON.parse(bytes.toString('utf8'));
  assertFields(receipt, ['schemaVersion', 'rootChanges', 'memberRemovals'], 'Agent 规则基线记录');
  if (receipt.schemaVersion !== 1 || !Array.isArray(receipt.rootChanges) || !Array.isArray(receipt.memberRemovals)) {
    throw new Error('Agent 规则基线记录格式不正确：' + file);
  }
  const hash = value => value === null || (typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value));
  for (const change of receipt.rootChanges) {
    assertFields(change, ['path', 'before', 'after'], 'Workspace Agent 规则基线改动');
    if (!isAgentRulePath(change.path) || /[\\/:]/u.test(change.path) || !hash(change.before) || !hash(change.after)) {
      throw new Error('Workspace Agent 规则基线改动无效：' + file);
    }
  }
  for (const relative of receipt.memberRemovals) {
    if (!isAgentRulePath(relative) ||
        relative.split('/').some(part => !part || part === '.' || part === '..' || /[\\:]/u.test(part))) {
      throw new Error('成员 Agent 规则基线路径无效：' + file);
    }
  }
  return receipt;
}

function readRuleFile(root, relative) {
  const file = path.join(root, relative);
  const stat = fs.lstatSync(file);
  if (!stat.isFile()) throw new Error('Agent 规则应为普通文件：' + file);
  const bytes = fs.readFileSync(file);
  // Fail before deleting a rule file whose characters cannot be preserved in the Workspace Markdown.
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('Agent 规则文件须为 UTF-8：' + file);
  }
  return { relative, file, bytes, mode: stat.mode };
}

/** Root-level rule files of a Workspace, canonical name or case variants. */
export function rootAgentRuleEntries(root) {
  return fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => isAgentRulePath(entry.name)).sort((left, right) => byCodeUnit(left.name, right.name));
}

/** Rule file paths within the selected member. Dependency trees and other Git repositories have separate owners. */
export function memberAgentRulePaths(root) {
  const rules = [];
  function visit(directory) {
    const entries = fs.readdirSync(path.join(root, directory), { withFileTypes: true })
      .sort((left, right) => byCodeUnit(left.name, right.name));
    if (directory && entries.some(entry => entry.name === '.git')) return;
    // Names such as src/build can be source directories. Treat outputs as such only beside a project manifest.
    const projectRoot = !directory || entries.some(entry => entry.isFile() && projectManifests.has(entry.name));
    for (const entry of entries) {
      const relative = path.posix.join(directory, entry.name);
      const name = entry.name.toLowerCase();
      if (isAgentRulePath(relative)) rules.push(relative);
      else if (entry.isDirectory() && !ignored.has(name) && !(projectRoot && buildOutputs.has(name)) &&
          relative !== 'release/artifacts') visit(relative);
    }
  }
  visit('');
  return rules;
}

export function memberAgentRuleFiles(root) {
  return memberAgentRulePaths(root).map(relative => readRuleFile(root, relative));
}

export function verifyMemberAgentRules(root, before) {
  const source = files => JSON.stringify(files.map(rule => [rule.relative, sha256(rule.bytes)]));
  if (source(memberAgentRuleFiles(root)) !== source(before)) {
    throw new Error('项目 Agent 规则文件已变化，请重新预览：' + root);
  }
}

function literal(value) {
  return /\x60/u.test(value) ? '<code>' + value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '</code>'
    : '\x60' + value + '\x60';
}

const normalized = text => text.replace(/^\uFEFF/u, '').replace(/\r\n/gu, '\n').trimEnd();

function scopedRule(rule, directory, moves) {
  const source = path.posix.join(directory, rule.relative);
  const move = moves.find(item => rule.relative.startsWith(item.from + '/'));
  const destination = move ? path.posix.join(move.to, rule.relative.slice(move.from.length + 1)) : source;
  return { source, scope: path.posix.dirname(destination), text: normalized(rule.bytes.toString('utf8')) };
}

function existingGroup(content, opener, closer, newline) {
  const start = content.indexOf(opener + newline);
  if (start < 0) return null;
  const end = content.indexOf(newline + closer, start);
  const separator = content.indexOf(newline.repeat(2), start);
  if (end < 0 || separator < 0 || separator >= end) {
    throw new Error('Workspace AGENTS.md 的项目规则区已改动，请先核对：' + opener);
  }
  return { start, end, separator };
}

function mergeScopedRules(content, rules, rustInstructions) {
  const newline = content.match(/\r?\n/u)?.[0] ?? '\n';
  const start = content.indexOf(section);
  const shared = start < 0 ? content : content.slice(0, start);
  content = appendRustAgentInstructions(shared, rustInstructions, newline) + (start < 0 ? '' : content.slice(start));
  const commonRust = normalized(rustInstructions ?? '');
  for (const { source, scope, text } of rules) {
    let body = text;
    if (commonRust && normalized(content.split(section, 1)[0]).includes(commonRust) && body.endsWith(commonRust)) {
      body = body.slice(0, -commonRust.length).trimEnd();
    }
    if (!body || body === normalized(shared)) continue;
    if (!content.includes(section)) content = appendBlock(content, section + '\n' + heading);
    const key = sha256(Buffer.from(body));
    const opener = '<!-- bifang:project-agent-rules:' + key + ' -->';
    const closer = '<!-- /bifang:project-agent-rules:' + key + ' -->';
    const scopeLine = '- 目录 ' + literal(scope) + '，来源 ' + literal(source);
    const group = existingGroup(content, opener, closer, newline);
    if (group) {
      if (normalized(content.slice(group.separator + newline.length * 2, group.end)) !== body) {
        throw new Error('Workspace AGENTS.md 已编辑此迁移段落，请先核对：' + source);
      }
      if (!content.slice(group.start, group.separator).split(newline).includes(scopeLine)) {
        content = content.slice(0, group.separator) + newline + scopeLine + content.slice(group.separator);
      }
    } else {
      content = appendBlock(content, [opener, '### 适用目录', scopeLine, '', body, closer].join('\n'));
    }
  }
  return Buffer.from(content);
}

export function planWorkspaceAgentRules(root, { initial, moving, directory, memberFiles, moves, rustInstructions }) {
  const files = moving ? [] : rootAgentRuleEntries(root).map(entry => readRuleFile(root, entry.name));
  const canonical = files.find(rule => rule.relative === agentsPath);
  const common = canonical ?? files[0];
  const variants = files.filter(rule => rule !== canonical);
  const rules = [...variants.filter(rule => rule !== common).map(rule => scopedRule(rule, '.', [])),
    ...memberFiles.map(rule => scopedRule(rule, directory, moves))];
  const after = mergeScopedRules((common?.bytes ?? initial).toString('utf8'), rules, rustInstructions);
  const edits = variants.map(rule => ({ file: rule.file, relative: rule.relative, before: rule.bytes, after: null, mode: rule.mode }));
  if (!canonical?.bytes.equals(after)) edits.push({ file: path.join(root, agentsPath), relative: agentsPath,
    before: canonical?.bytes ?? null, after, mode: common?.mode });
  return { after, edits };
}

/** Preview records for planned Workspace file edits. */
export function workspaceEditRecords(edits) {
  return edits.map(({ relative, before, after }) => ({
    path: relative, action: after === null ? 'remove' : before === null ? 'add' : 'update',
    before: before === null ? null : sha256(before), sha256: after === null ? null : sha256(after),
  }));
}

/** Refresh links previously generated by Harness when the member still had its own AGENTS.md. */
export function legacyAgentReadmeEdit(root) {
  const file = path.join(root, 'README.md');
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return [];
  const before = fs.readFileSync(file, 'utf8');
  const after = before.replace('开发入口见 [AGENTS.md](AGENTS.md)。', '开发入口见 ' + workspaceAgentEntry + '。');
  return before === after ? [] : [{ path: 'README.md', content: after }];
}
