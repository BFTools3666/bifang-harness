import fs from 'node:fs';
import path from 'node:path';
import { assertFields, readJson } from './catalog.mjs';
import { ordinaryPath, projectRoot } from './lifecycle-io.mjs';

const ruleNames = ['backup', 'rehearsal', 'dialect', 'version', 'isolation', 'location', 'authorization'];
const rehearsalRules = ['rehearsal', 'dialect', 'version', 'isolation', 'location'];
const authorizationRule = { scope: 'harness', file: 'WORKFLOWS.md', anchor: '数据库迁移' };
const hasText = value => typeof value === 'string' && value.trim().length > 0;
const validLocation = value => value === 'local' || value === 'remote';

function readRuleSource(root, source, name) {
  assertFields(source, ['file', 'line', 'text'], name + ' 的规则出处');
  const { file, line, text } = source;
  if (!hasText(file) || path.isAbsolute(file) || file.split('/').some(part => !part || part === '.' || part === '..') ||
      /[\\:\u0000-\u001f]/u.test(file) || !Number.isSafeInteger(line) || line < 1 || !hasText(text) || /[\r\n]/u.test(text)) {
    throw new Error(name + ' 需要规则出处 file、line 和对应的单行原文 text');
  }
  const resolved = ordinaryPath(root, file);
  const entry = fs.lstatSync(resolved, { throwIfNoEntry: false });
  if (!entry?.isFile() || fs.readFileSync(resolved, 'utf8').split(/\r?\n/u)[line - 1]?.trim() !== text.trim()) {
    throw new Error(name + ' 的规则出处无法核对：' + file + ':' + line);
  }
  return { file, line, text: text.trim() };
}

function readRules(root, input) {
  assertFields(input, ruleNames, 'rules');
  const rules = {};
  for (const [name, value] of Object.entries(input)) {
    const label = 'rules.' + name;
    if (name === 'version') {
      assertFields(value, ['mode', 'source'], label);
      if (value.mode !== 'exact' && value.mode !== 'compatible') throw new Error(label + '.mode 应为 exact 或 compatible');
      rules[name] = { mode: value.mode, source: readRuleSource(root, value.source, label) };
    } else if (name === 'location') {
      assertFields(value, ['value', 'source'], label);
      if (!validLocation(value.value)) throw new Error(label + '.value 应为 local 或 remote');
      rules[name] = { value: value.value, source: readRuleSource(root, value.source, label) };
    } else {
      rules[name] = readRuleSource(root, value, label);
    }
  }
  return rules;
}

function checkBackup(input, target) {
  assertFields(input, ['instance', 'pointInTime', 'recoverability'], 'backup');
  const missing = [];
  if (input.instance !== target.instance) missing.push('备份未关联目标实例 ' + target.instance);
  if (typeof input.pointInTime !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/u.test(input.pointInTime) ||
      !Number.isFinite(Date.parse(input.pointInTime))) {
    missing.push('缺少带时区的备份时间点');
  }
  if (!hasText(input.recoverability)) missing.push('缺少可恢复性证据');
  return missing.length ? { status: 'missing', missing } : { status: 'verified', missing, evidence: input };
}

function compatibilityIssue(candidate, target, rule) {
  const { version, compatibility } = candidate;
  if (!hasText(version)) return '缺少副本数据库版本';
  if (rule?.mode === 'exact' && version !== target.version) {
    return '规则要求版本 ' + target.version + '，副本为 ' + version;
  }
  const matches = compatibility?.migration === target.migration &&
    compatibility?.targetVersion === target.version && compatibility?.environmentVersion === version;
  if (matches && ['incompatible', 'unknown'].includes(compatibility.status)) {
    return '目标版本 ' + target.version + ' 与副本版本 ' + version + ' 的 SQL 兼容性未通过：' + compatibility.detail;
  }
  if (version !== target.version && !(matches && compatibility.status === 'compatible')) {
    return '缺少本次迁移在目标版本 ' + target.version + ' 与副本版本 ' + version + ' 间的 SQL 兼容性证据';
  }
}

function checkCandidate(candidate, target, rules) {
  assertFields(candidate, ['id', 'location', 'authorized', 'available', 'instance', 'dialect', 'version',
    'isolation', 'compatibility', 'rehearsal'], 'candidates 条目');
  const { id, location, authorized, available, instance, dialect, version, isolation, compatibility, rehearsal } = candidate;
  if (!hasText(id) || !validLocation(location) || typeof authorized !== 'boolean' || typeof available !== 'boolean') {
    throw new Error('candidates 条目需要 id、location 和 authorized/available 布尔值');
  }
  if (compatibility !== undefined) {
    const fields = ['status', 'detail', 'migration', 'targetVersion', 'environmentVersion'];
    assertFields(compatibility, fields, 'compatibility');
    if (!['compatible', 'incompatible', 'unknown'].includes(compatibility.status) ||
        fields.some(field => !hasText(compatibility[field]))) {
      throw new Error('compatibility 需要状态、SQL 依据、本次迁移和两端版本');
    }
  }
  if (rehearsal !== undefined) assertFields(rehearsal, ['migration', 'reference', 'assertions', 'history'], 'rehearsal');

  const issues = [];
  if (!authorized) issues.push('未获得使用该副本演练的授权');
  if (!available) issues.push('该副本当前不可用');
  if (rules.location && rules.location.value !== location) issues.push('执行地点与 rules.location 引用的规则不符');
  if (!hasText(instance) || instance.trim() === target.instance.trim() || !hasText(isolation)) {
    issues.push('缺少与目标实例隔离的证据');
  }
  if (!hasText(dialect) || dialect.toLowerCase() !== target.dialect.toLowerCase()) {
    issues.push('需要与目标相同的数据库方言 ' + target.dialect);
  }
  const versionIssue = compatibilityIssue(candidate, target, rules.version);
  if (versionIssue) issues.push(versionIssue);
  const result = { id, location, instance, dialect, version, status: 'ineligible', issues };
  if (issues.length) return result;

  if (rehearsal?.migration !== target.migration) issues.push('缺少本次待发布迁移的演练记录');
  if (!hasText(rehearsal?.reference)) issues.push('缺少本次演练的证据位置');
  if (!Array.isArray(rehearsal?.assertions) || !rehearsal.assertions.length || !rehearsal.assertions.every(hasText)) {
    issues.push('缺少通过的迁移后结构或数据断言');
  }
  if (target.historyRequired && !hasText(rehearsal?.history)) issues.push('缺少适用的历史迁移记录核对结果');
  if (issues.length) return { ...result, status: 'ready' };
  return { ...result, status: 'verified', evidence: rehearsal };
}

function checkAuthorization(input, target) {
  assertFields(input, ['instance', 'migration', 'reference'], 'authorization');
  return input.instance === target.instance && input.migration === target.migration && hasText(input.reference)
    ? { status: 'verified', evidence: input }
    : { status: 'missing' };
}

export function inspectDatabaseMigration(directory, request) {
  const root = projectRoot(directory);
  if (!hasText(request)) throw new Error('migration check 需要 --request <证据 JSON 文件>');
  const model = readJson(request);
  assertFields(model, ['target', 'rules', 'backup', 'candidates', 'inventoryComplete', 'authorization'], '迁移检查请求');
  const { target, candidates = [], inventoryComplete = false } = model;
  const identity = ['instance', 'dialect', 'version', 'migration'];
  assertFields(target, [...identity, 'historyRequired'], 'target');
  if (identity.some(field => !hasText(target[field])) ||
      (target.historyRequired !== undefined && typeof target.historyRequired !== 'boolean')) {
    throw new Error('target 需要 instance、dialect、version、migration 和可选的 historyRequired 布尔值');
  }
  if (!Array.isArray(candidates) || typeof inventoryComplete !== 'boolean') {
    throw new Error('candidates 应为数组，inventoryComplete 应为布尔值');
  }
  const rules = readRules(root, model.rules);
  const { backup: backupInput = {}, authorization: authorizationInput = {} } = model;
  const backup = checkBackup(backupInput, target);
  const authorization = { ...checkAuthorization(authorizationInput, target), source: rules.authorization ?? authorizationRule };
  const checked = candidates.map(candidate => checkCandidate(candidate, target, rules));
  if (new Set(checked.map(item => item.id)).size !== checked.length) throw new Error('candidates 包含重复的 id');
  const selected = checked.find(item => item.status === 'verified') ?? checked.find(item => item.status === 'ready');
  const rehearsal = {
    status: selected?.status === 'verified' ? 'verified' : selected || !inventoryComplete ? 'pending' : 'blocked',
    ...(selected && { candidate: selected.id }),
    inventoryComplete,
    candidates: checked,
  };

  const blocking = [];
  if (rules.backup && backup.status !== 'verified') {
    blocking.push({ condition: 'backup', source: rules.backup, minimum: backup.missing.join('；') });
  }
  const rehearsalSources = rehearsalRules.filter(name => Object.hasOwn(rules, name))
    .map(name => rules[name].source ?? rules[name]);
  if (rehearsalSources.length && rehearsal.status !== 'verified') {
    const version = rules.version?.mode === 'exact' ? '版本为 ' + target.version : '能验证目标版本 ' + target.version + ' 所用的迁移 SQL';
    const location = rules.location ? (rules.location.value === 'local' ? '本机' : '远程') : '';
    const minimum = selected ? selected.id + '：' + selected.issues.join('；')
      : '提供经授权且可用的' + location + ' ' + target.dialect + ' 隔离副本，' + version + '，再完成本次迁移演练';
    const [source, ...related] = rehearsalSources;
    blocking.push({ condition: 'rehearsal', source, ...(related.length && { related }), minimum });
  }
  if (authorization.status !== 'verified') {
    blocking.push({ condition: 'authorization', source: authorization.source,
      minimum: '提供覆盖目标实例与本次迁移的生产执行授权记录' });
  }
  return { target, rules, backup, rehearsal, authorization, production: { status: blocking.length ? 'hold' : 'ready', blocking } };
}
