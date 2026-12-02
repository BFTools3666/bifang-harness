import { digest, importCapabilityScript } from './lifecycle-io.mjs';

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

export async function syncDevelopmentBranch({ root, catalog, remote, base }) {
  const driver = await gitDriver({ steps: [catalog?.capabilities.get('git.release')] }, { root });
  if (typeof driver.syncPrimary !== 'function') {
    throw new Error('当前 Git 能力包缺少 branch sync，请运行 packs sync --pack git');
  }
  const result = await driver.withLock(() => driver.syncPrimary({ remote, base }));
  return { root, ...result };
}

export async function manageDevelopmentBranch({ root, plan, action, values }) {
  const driver = await gitDriver(plan, { root });
  const start = action === 'start';
  if (typeof driver[start ? 'planBranch' : 'planCleanup'] !== 'function') {
    throw new Error('请升级成员的 git.release 能力以使用 branch ' + action);
  }
  if (!start && values.base !== undefined) throw new Error('--base 仅适用于 branch start');
  const remote = driver.resolveRemote ? driver.resolveRemote(values.remote) : values.remote ?? 'origin';
  const inspect = () => start
    ? driver.planBranch({ type: values.type, summary: values.summary, date: values.date, remote, base: values.base })
    : driver.planCleanup(remote);
  const execute = () => {
    const current = inspect();
    const preview = { root, action, ...current };
    const sha256 = digest(preview);
    if (values.apply === undefined) return { status: 'preview', sha256, ...preview };
    if (values.apply !== sha256) throw new Error('分支预览已变化，请重新预览');
    const result = start ? driver.createBranch(current) : driver.cleanBranches(current);
    return { ...preview, ...result, sha256, status: start ? 'created' : 'cleaned' };
  };
  return values.apply === undefined ? execute() : driver.withLock(execute);
}
