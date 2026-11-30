import { hook, importCapabilityScript } from './lifecycle-io.mjs';

function versionPolicy(plan) {
  return importCapabilityScript(plan?.steps ?? [], 'version.project', 'scripts/project-version.mjs',
    '项目缺少 version.project，请核对能力计划');
}

export async function verifyReleaseVersion(value, plan) {
  return (await versionPolicy(plan)).verifyReleaseVersion(value);
}

export async function readProjectVersion(root, plan, stage = 'release') {
  const { summarizeProjectVersions } = await versionPolicy(plan);
  const readers = plan.steps.filter(step => step.hooks.version);
  const sources = await Promise.all(readers.map(async step => ({
    capability: step.id, version: await (await hook(step, 'version'))({ root, plan, stage }),
  })));
  return summarizeProjectVersions(sources);
}
