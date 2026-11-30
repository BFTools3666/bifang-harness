import { importCapabilityScript } from './lifecycle-io.mjs';

const repository = steps => importCapabilityScript(steps, 'git.release', 'scripts/repository.mjs',
  '缺少 Git 能力 git.release，请先运行 packs sync --pack git');

export async function gitDriver(plan, options) {
  const { git } = await repository(plan.steps);
  return git(options);
}

export async function initializeGitWorkspace(plan, root) {
  const { initializeWorkspaceRepository } = await repository(plan.steps);
  initializeWorkspaceRepository(root);
}

export async function initializeGitWorkspaceFromCatalog(catalog, root) {
  return initializeGitWorkspace({ steps: [catalog?.capabilities?.get('git.release')] }, root);
}

export async function workspaceGitDriver(plans, options) {
  if (!plans.length) throw new Error('Workspace Git 操作需要已指定的项目');
  // The Workspace has one repository. Member checks still use their own plans.
  return gitDriver(plans[0], options);
}
