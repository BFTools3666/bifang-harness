import fs from 'node:fs';
import path from 'node:path';
import { assertFields, readJson } from './catalog.mjs';
import { digest, fileRecords, jsonBytes, ordinaryPath, projectRoot, readEntry, sha256 } from './lifecycle-io.mjs';
import { readLayer } from './managed-layer.mjs';
import { checkProject, readCreation } from './project-lifecycle.mjs';
import { planSelection } from './selection.mjs';
import { stageEnvironment } from './stage-runner.mjs';
import { git } from '../.agents/skills/bifang-git-release/scripts/repository.mjs';

const verificationPath = '.harness/verification.json';

function state(catalog, root) {
  readCreation(root);
  const layer = readLayer(root);
  if (!layer) throw new Error('需要通过创建复核的受管层');
  const driver = git({ root, initialization: true, env: stageEnvironment('dev') });
  const paths = driver.files();
  const sourceSha256 = digest(fileRecords(new Map(paths.map(name => [name, readEntry(ordinaryPath(root, name))]))));
  const plan = planSelection(catalog, layer.selection.selected);
  return { driver, layer, paths, sourceSha256, plan };
}

export async function verificationSnapshot({ catalog, values }) {
  const root = projectRoot(values.root);
  const prepared = state(catalog, root);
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
  const prepared = state(catalog, root);
  const checks = values.evidence ? evidenceFiles(readJson(values.evidence), prepared) : [];
  await checkProject(root, prepared.plan);
  const record = { schemaVersion: 1, stage: 'dev', sourceSha256: prepared.sourceSha256,
    inventorySha256: prepared.layer.sha256, evidence: values.evidence ? 'recorded' : 'deferred', checks };
  const expected = digest(record);
  if (values.apply === undefined) return { status: 'preview', root, sha256: expected, ...record };
  if (values.apply !== expected || state(catalog, root).sourceSha256 !== prepared.sourceSha256) {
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
