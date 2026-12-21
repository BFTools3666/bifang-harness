import fs from 'node:fs';
import path from 'node:path';
import { digest, importCapabilityScript, skillResourceFor } from './lifecycle-io.mjs';
import { managedRustMembers, rustQuality } from './deslop.mjs';
import { readHarnessRepository, readPackRegistry } from './catalog.mjs';
import { packOrigins, seedKnowledgeCache, sourceMatches } from './nsh-precommit.mjs';
import { cargoBuildResource } from './stage-runner.mjs';

const repository = steps => importCapabilityScript(steps, 'git.release', 'scripts/repository.mjs',
  '缺少 Git 能力 git.release，请先运行 packs sync --pack git');

export async function gitDriver(plan, options) {
  const { git } = await repository(plan.steps);
  return git(options);
}

// Only active upstream checkouts participate. Pack caches and generated projects never install this hook.
export function nshSources(harnessRoot, packsDir, target) {
  const harness = fs.realpathSync(harnessRoot);
  const current = fs.realpathSync(target);
  if (current !== harness && !/^bifang-skills-for-(?:nsh|rust)$/u.test(path.basename(current))) return;
  if (!sourceMatches(harness, readHarnessRepository().url)) return;
  const packs = fs.realpathSync(packsDir ?? path.dirname(current));
  const roots = { harness };
  for (const { id, url } of readPackRegistry()) {
    if (id !== 'nsh' && id !== 'rust') continue;
    const root = path.join(packs, 'bifang-skills-for-' + id);
    if (sourceMatches(root, url)) roots[id] = root;
  }
  if (Object.values(roots).includes(current)) return { harness, packs, roots };
}

export async function installNshChecks({ harness, packs, roots }, catalog) {
  const scripts = Object.fromEntries(['nsh-precommit.mjs', 'nsh-pack-files.mjs', 'lifecycle-io.mjs']
    .map(file => [file, fs.readFileSync(new URL(file, import.meta.url))]));
  const state = path.join(harness, '.git/bifang-nsh-check');
  const origins = await packOrigins(packs, readPackRegistry(), state);
  for (const [id, root] of Object.entries(roots)) {
    const driver = await gitDriver({ steps: [catalog.capabilities.get('git.release')] }, { root });
    if (!driver.nshHookFiles?.includes('nsh-pack-files.mjs')) throw new Error('Git 能力包缺少 NSH 能力包校验脚本');
    driver.installNshHook({ ...scripts, 'sources.json': Buffer.from(JSON.stringify({ id, harness, packs, origins })) });
  }
  await seedKnowledgeCache(state, origins, harness, readHarnessRepository());
}

export function rustCommitScripts(plan, cargoConfigFile) {
  if (plan && !cargoConfigFile && !plan.steps.some(step => step.id === rustQuality)) return;
  const rust = plan?.steps.find(step => step?.id === 'rust.core');
  const gate = rust ? skillResourceFor(rust, plan)('rust.core', cargoBuildResource) : cargoConfigFile?.();
  if (!gate) throw new Error('安装 deslop-please 提交检查需要 rust.core，请运行 packs sync --pack rust');
  return {
    'deslop.mjs': fs.readFileSync(new URL('./deslop.mjs', import.meta.url)),
    'lifecycle-io.mjs': fs.readFileSync(new URL('./lifecycle-io.mjs', import.meta.url)),
    'cargo_device_config.mjs': fs.readFileSync(gate),
  };
}

export async function installRustCommitCheck(root, plan, catalog) {
  if (!plan.steps.some(step => step?.id === rustQuality) || !fs.existsSync(path.join(root, '.git'))) return;
  const driver = await gitDriver(plan, { root });
  installCheck(driver, rustCommitScripts(plan, () => {
    const rust = catalog?.capabilities.get('rust.core');
    return rust && path.join(path.dirname(rust.skill), cargoBuildResource);
  }));
}

function installCheck(driver, scripts) {
  if (!driver.installRustHook) throw new Error('Git 能力包缺少 Rust 提交检查，请运行 packs sync --pack git');
  driver.installRustHook(scripts);
}

export async function initializeGitWorkspace(plan, root) {
  const { initializeWorkspaceRepository } = await repository(plan.steps);
  initializeWorkspaceRepository(root);
  await installRustCommitCheck(root, plan);
}

export async function initializeGitWorkspaceFromCatalog(catalog, root) {
  return initializeGitWorkspace({ steps: [catalog?.capabilities?.get('git.release')] }, root);
}

export async function workspaceGitDriver(plans, options) {
  if (!plans.length) throw new Error('Workspace Git 操作需要已指定的项目');
  // The Workspace has one repository. Member checks still use their own plans.
  return gitDriver(plans[0], options);
}

export async function syncDevelopmentBranch({ root, catalog, remote, base, cargoConfigFile }) {
  const driver = await gitDriver({ steps: [catalog?.capabilities.get('git.release')] }, { root });
  if (typeof driver.syncPrimary !== 'function') {
    throw new Error('当前 Git 能力包缺少 branch sync，请运行 packs sync --pack git');
  }
  const result = await driver.withLock(() => {
    const sync = driver.syncPrimary({ remote, base });
    if (managedRustMembers(root).length) installCheck(driver, rustCommitScripts(undefined, cargoConfigFile));
    return sync;
  });
  return { root, ...result };
}

export async function manageDevelopmentBranch({ root, plan, action, values, cargoConfigFile, currentGit }) {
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
  const execute = async () => {
    const current = inspect();
    const preview = { root, action, ...current };
    const sha256 = digest(preview);
    if (values.apply === undefined) return { status: 'preview', sha256, ...preview };
    if (values.apply !== sha256) throw new Error('分支预览已变化，请重新预览');
    if (start && managedRustMembers(root).length) {
      // 老项目建分支仍沿用锁定版本，仅本地钩子可用 branch sync 对应的当前 Git 包补装。
      const hooks = driver.installRustHook ? driver :
        await gitDriver({ steps: [currentGit()?.capabilities.get('git.release')] }, { root });
      installCheck(hooks, rustCommitScripts(plan, cargoConfigFile));
    }
    const result = start ? driver.createBranch(current) : driver.cleanBranches(current);
    return { ...preview, ...result, sha256, status: start ? 'created' : 'cleaned' };
  };
  return values.apply === undefined ? execute() : driver.withLock(execute);
}
