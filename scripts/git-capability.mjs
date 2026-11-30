import { skillResourceFor } from './lifecycle-io.mjs';

const repositoryPath = 'scripts/repository.mjs';

function gitResource(plan) {
  const release = plan.steps.find(step => step.id === 'git.release');
  if (!release) throw new Error('项目的能力计划缺少 git.release');
  return skillResourceFor(release, plan);
}

export async function gitDriver(plan, options) {
  const file = gitResource(plan)('git.release', repositoryPath);
  const { git } = await import(file.href);
  return git(options);
}

export async function initializeGitWorkspace(plan, root) {
  const file = gitResource(plan)('git.release', repositoryPath);
  const { initializeWorkspaceRepository } = await import(file.href);
  initializeWorkspaceRepository(root);
}

export async function initializeGitWorkspaceFromCatalog(catalog, root) {
  const release = catalog?.capabilities?.get('git.release');
  if (!release) throw new Error('缺少 Git 能力 git.release，请先运行 packs sync --pack git');
  return initializeGitWorkspace({ steps: [release] }, root);
}

export async function workspaceGitDriver(plans, options) {
  if (!plans.length) throw new Error('Workspace Git 操作需要已指定的项目');
  // The Workspace has one repository. Member checks still use their own plans.
  return gitDriver(plans[0], options);
}
