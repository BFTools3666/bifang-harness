import fs from 'node:fs';
import path from 'node:path';
import { assertFields } from './catalog.mjs';
import { sha256 } from './lifecycle-io.mjs';
import { defaultStageConfiguration, runE2E, runUnitTests, stageConfigPath, stageConfiguration } from './stage-runner.mjs';

export function testProjectUnits(root, reports, config = stageConfiguration(root, defaultStageConfiguration(reports)), cargoConfigFile) {
  return runUnitTests(root, config, reports.map(item => item.capability), { cargoConfigFile });
}

export function readReleaseGates(gates) {
  assertFields(gates, ['e2e', 'semanticReview'], 'gates');
  return {
    e2e: gateChoice(gates.e2e, 'gates.e2e'),
    semanticReview: gateChoice(gates.semanticReview, 'gates.semanticReview', true),
  };
}

function gateChoice(input, name, review = false) {
  assertFields(input, ['enabled', 'reason', 'risk', ...(review && input?.enabled ? ['evidence'] : [])], name);
  if (typeof input.enabled !== 'boolean') throw new Error(name + '.enabled 需要本次发布的明确选择');
  const choice = { enabled: input.enabled };
  for (const key of ['reason', 'risk']) {
    if (Object.hasOwn(input, key)) {
      if (typeof input[key] !== 'string' || !input[key].trim()) throw new Error(name + '.' + key + ' 需要说明');
      choice[key] = input[key].trim();
    }
  }
  if (choice.enabled && review) choice.evidence = reviewEvidence(input.evidence);
  return choice;
}

function reviewEvidence(input) {
  assertFields(input, ['file', 'sha256', 'sourceHead', 'summary'], '语义审查证据');
  const { file, sourceHead, summary } = input;
  if (typeof file !== 'string' || !path.isAbsolute(file) || typeof sourceHead !== 'string' ||
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(sourceHead) ||
      typeof summary !== 'string' || !summary.trim()) throw new Error('语义审查需要证据、完整的 sourceHead 和摘要');
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!entry?.isFile() || !entry.size || entry.size > 16 * 1024 * 1024 || sha256(fs.readFileSync(file)) !== input.sha256) {
    throw new Error('语义审查证据文件缺失、为空或摘要不匹配');
  }
  return { sourceHead, sha256: input.sha256, summary: summary.trim() };
}

export function releaseGateConfiguration(root, reports, release) {
  const config = stageConfiguration(root, defaultStageConfiguration(reports));
  if (release.gates?.semanticReview?.enabled && release.gates.semanticReview.evidence.sourceHead !== release.sourceHead) {
    throw new Error('语义审查证据未绑定本次发布的源码提交');
  }
  if (release.gates?.e2e.enabled && !config[release.channel]?.length) {
    throw new Error('已选择 E2E，需要在 ' + stageConfigPath + ' 登记 ' + release.channel + '.e2e 命令');
  }
  return config;
}

export function releaseGateResults(root, config, release, unit, artifacts, cargoConfigFile) {
  const { e2e, semanticReview } = release.gates ?? {};
  return {
    unit,
    e2e: e2e?.enabled ? runE2E(root, config, release.channel, artifacts, { cargoConfigFile }) : { status: e2e ? 'skipped' : 'unrecorded' },
    semanticReview: { status: semanticReview ? semanticReview.enabled ? 'recorded' : 'skipped' : 'unrecorded' },
  };
}
