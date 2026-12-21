import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readPackRegistry } from '../scripts/catalog.mjs';
import { inspectGitRepo } from '../scripts/self-update.mjs';
import { createLogoFixture } from './logo-fixture.mjs';

const harnessRoot = fileURLToPath(new URL('../', import.meta.url));
const governance = ['git', 'qa', 'release', 'version'];
const governanceRemotes = governance.map(id => ({ id, url: 'https://github.com/fixture/bifang-skills-for-' + id, branch: 'main' }));
const harnessUpstreamUrl = 'https://github.com/fixture/bifang-harness';
const fixtureRegistry = [...readPackRegistry().filter(source => !governance.includes(source.id)), ...governanceRemotes];
const reactEntries = ['http-service', 'api-contract', 'api-documentation', 'i18n', 'auth-session',
  'access-control', 'write-recovery', 'event-stream'];

function write(root, relative, bytes) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}

test('self-update respects a CRLF checkout and reports actual dirty paths', async t => {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-self-update-eol-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const config = path.join(scratch, 'gitconfig');
  fs.writeFileSync(config, '');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' };
  function git(...args) {
    const result = spawnSync('git', args, { cwd: scratch, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }

  const upstream = path.join(scratch, 'upstream');
  git('init', '--quiet', '--initial-branch=main', upstream);
  write(upstream, 'product.md', 'Product\n');
  git('-C', upstream, 'add', 'product.md');
  const commit = (...args) => git('-C', upstream, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--quiet', ...args);
  commit('-m', 'Initial');
  const local = path.join(scratch, 'checkout');
  git('clone', '--quiet', '-c', 'core.autocrlf=true', upstream, local);
  const file = path.join(local, 'product.md');
  assert.equal(fs.readFileSync(file, 'utf8'), 'Product\r\n');
  fs.utimesSync(file, new Date(0), new Date(0));
  commit('--allow-empty', '-m', 'Upstream advance');

  const repository = { url: upstream, branch: 'main' };
  assert.equal((await inspectGitRepo(local, repository)).status, 'update-available');
  fs.appendFileSync(file, 'Local edit\r\n');
  const inspection = await inspectGitRepo(local, repository);
  assert.equal(inspection.status, 'dirty');
  assert.deepEqual(inspection.dirtyFiles, ['product.md']);
});

function createFixture(t, { realRustPack = false } = {}) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-self-update-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const config = path.join(scratch, 'gitconfig');
  const cache = path.join(scratch, 'cache');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' };

  function run(bin, args, settings = {}) {
    return spawnSync(bin, args, { cwd: scratch, env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, ...settings });
  }
  function git(...args) {
    const result = run('git', args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  function commit(directory, message = 'Fixture snapshot') {
    git('-C', directory, 'add', '--all');
    git('-C', directory, '-c', 'user.name=SelfUpdate Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '--quiet', '-m', message);
    return git('-C', directory, 'rev-parse', 'HEAD');
  }

  // 建立上游 Harness 远端仓库和本地检出副本。
  const harnessRemote = path.join(scratch, 'remotes', 'harness');
  const harnessLocal = path.join(scratch, 'local-harness');
  git('init', '--quiet', '--initial-branch=main', harnessRemote);
  for (const name of ['scripts', '.agents', 'AGENTS.md', 'CAPABILITIES.md', 'README.md', 'WORKFLOWS.md']) {
    fs.cpSync(path.join(harnessRoot, name), path.join(harnessRemote, name), { recursive: true });
  }
  const catalog = JSON.parse(fs.readFileSync(path.join(harnessRemote, 'scripts/catalog.json'), 'utf8'));
  catalog.harnessRepository = { url: harnessUpstreamUrl, branch: 'main' };
  for (const { id, ...repository } of governanceRemotes) Object.assign(catalog.externalPacks[id], repository);
  write(harnessRemote, 'scripts/catalog.json', JSON.stringify(catalog, null, 2) + '\n');
  const harnessInitial = commit(harnessRemote, 'Initial harness');
  git('config', '--file', config, '--add', 'url.' + pathToFileURL(harnessRemote).href + '.insteadOf', harnessUpstreamUrl);
  git('clone', '--quiet', '--branch', 'main', harnessUpstreamUrl, harnessLocal);

  function goHook(directory, version) {
    write(directory, 'workspace.mjs',
      "import fs from 'node:fs';\n" +
      "import path from 'node:path';\n" +
      "export function initialize({root}) { fs.writeFileSync(path.join(root, 'product.txt'), 'product'); return { member: '.' }; }\n" +
      "export function version() { return '0.1.0'; }\n" +
      "export function detect() { return null; }\n" +
      "export function check() { return { status: " + JSON.stringify(version) + ", member: '.', " +
      "workspace: { technologies: ['Go'], development: [{ id: 'server', cwd: '.', command: 'node', args: ['-e', ''] }] }, " +
      "unit: { cwd: '.', command: 'node', args: ['--test'], reporter: 'tap' } }; }\n");
  }

  const packRemotes = new Map();
  const initialPacks = new Map();
  for (const { id, url, branch } of fixtureRegistry) {
    const directory = path.join(scratch, 'remotes', 'pack-' + id);
    packRemotes.set(id, directory);
    git('init', '--quiet', '--initial-branch=' + branch, directory);
    git('config', '--file', config, '--add', 'url.' + pathToFileURL(directory).href + '.insteadOf', url);
    if (governance.includes(id) || (realRustPack && id === 'rust')) {
      const parent = process.env.BIFANG_TEST_PACKS_DIR ?? path.join(harnessRoot, '..');
      const source = path.resolve(parent, 'bifang-skills-for-' + id);
      fs.cpSync(path.join(source, '.agents'), path.join(directory, '.agents'), { recursive: true });
      if (id === 'rust') write(directory, 'test/cargo-regression.mjs', fs.readFileSync(path.join(source, 'test/cargo-regression.mjs')));
      const manifest = JSON.parse(fs.readFileSync(path.join(source, 'pack.json'), 'utf8'));
      write(directory, 'pack.json', JSON.stringify({ ...manifest, repository: { url, branch } }));
      initialPacks.set(id, commit(directory));
      continue;
    }
    const entries = id === 'react' ? reactEntries : [id === 'go-server' ? 'adapter' : id === 'rust' ? 'core' : 'demo'];
    const capabilities = entries.map(name => {
      const slug = id + '-' + name;
      const skill = '.agents/skills/' + slug + '/SKILL.md';
      write(directory, skill, '---\nname: ' + slug + '\ndescription: Use ' + slug + ' for this fixture.\n---\n# Skill ' + slug + '\n');
      return {
        id: id + '.' + name,
        title: slug,
        phase: id === 'rust' ? 'prepare' : 'implement',
        skill,
        ...(id === 'go-server' ? {
          projectEntry: true,
          memberSuffix: 'server',
          workspaceLayout: 'flat',
          requires: ['rust.core'],
          hooks: { initialize: 'workspace.mjs', check: 'workspace.mjs', detect: 'workspace.mjs', version: 'workspace.mjs' },
        } : {}),
      };
    });
    write(directory, 'pack.json', JSON.stringify({ schemaVersion: 1, id, title: id, repository: { url, branch }, capabilities }));
    if (id === 'go-server') goHook(directory, 'initial');
    initialPacks.set(id, commit(directory));
  }

  const engine = path.join(harnessLocal, 'scripts/harness.mjs');
  function engineRun(args, settings) {
    const withCache = args.includes('--cache-dir') || args.includes('--packs-dir') ? args : [...args, '--cache-dir', cache];
    return run(process.execPath, [engine, ...withCache], settings);
  }
  function harness(...args) {
    const result = engineRun(args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }

  return {
    scratch, cache, env, git, commit, goHook, harnessRemote, harnessLocal, harnessInitial,
    packRemotes, initialPacks, engineRun, harness,
  };
}

test('self-update centralizes legacy Rust project guidance with current Harness and Skills', t => {
  const f = createFixture(t, { realRustPack: true });
  const { cache } = f.harness('packs', 'sync', '--pack', 'rust', '--pack', 'git', '--pack', 'qa');
  const root = path.join(f.scratch, 'cargo_project');
  write(root, 'Cargo.toml', '[package]\nname = "cargo_project"\nversion = "0.1.0"\n');
  write(root, 'src/lib.rs', '');
  const adoption = ['upgrade', '--root', root, '--adopt', '--cache-dir', cache];
  const planned = f.harness(...adoption);
  const { root: member } = f.harness(...adoption, '--apply', planned.sha256);
  const agents = path.join(root, 'AGENTS.md');
  fs.appendFileSync(agents, '\nKeep this Workspace guidance as written.\n');
  const originalWorkspaceRules = fs.readFileSync(agents, 'utf8');
  const local = '# Local Rust review rules\n';
  const relative = 'src/Agents.md';
  write(member, relative, local);

  const update = ['self-update', '--root', member];
  const preview = f.harness(...update);
  assert.equal(preview.harness.status, 'current');
  assert.ok(preview.packs.packs.every(pack => pack.status === 'current'));
  const [project] = preview.targets[0].projects;
  assert.equal(project.status, 'update-available');
  assert.equal(project.before, project.after);
  assert.deepEqual(project.operations, []);
  assert.equal(project.projectFiles.find(item => item.path === relative)?.after, null);
  assert.ok(project.workspaceFiles.some(item => item.path === 'AGENTS.md'));
  assert.ok(preview.targets[0].compliance.structureIssues.some(issue => issue.relative === relative));
  assert.equal(fs.readFileSync(path.join(member, relative), 'utf8'), local);
  assert.equal(fs.readFileSync(agents, 'utf8'), originalWorkspaceRules);

  const applied = f.harness(...update, '--apply', preview.sha256);
  assert.equal(applied.upgradeComplete, true);
  assert.equal(applied.targets[0].projects[0].status, 'updated');
  assert.ok(!applied.targets[0].compliance.structureIssues.some(issue => issue.relative === relative));
  assert.equal(fs.existsSync(path.join(member, relative)), false);
  const contents = fs.readFileSync(agents, 'utf8');
  assert.ok(contents.startsWith(originalWorkspaceRules));
  assert.ok(contents.includes(path.basename(member) + '/' + relative));
  assert.ok(contents.includes(local));
  assert.match(contents, /https:\/\/github\.com\/deterministic-machines\/deslop-please/u);
  assert.equal(f.harness(...update).hasUpdates, false);
});

test('self-update replaces upstream Harness and remote cache Skills, then checks and updates existing Workspace', t => {
  const f = createFixture(t);
  // 离线 discover 可直接检索「更新Harness」「更新 Harness」与「检查更新」命中 workflow.self-update。
  for (const query of ['更新Harness', '更新 Harness', '检查更新']) {
    const discovered = f.harness('discover', '--query', query, '--cache-dir', path.join(f.scratch, 'cold-cache'));
    assert.deepEqual(discovered.matches.map(item => item.id), ['workflow.self-update'], query);
  }

  // 初始同步并创建一个 Workspace 成员。
  const synced = f.harness('packs', 'sync', '--pack', 'go-server');
  const ws = path.join(f.scratch, 'demo-ws');
  const request = path.join(f.scratch, 'request.json');
  write(f.scratch, 'request.json', JSON.stringify({
    projectId: 'demo',
    nameZh: '自检演示',
    nameEn: 'Self Check Demo',
    owner: 'Tester',
    adapterPlatforms: { 'go-server': ['server'] },
    ...createLogoFixture(f.scratch),
  }));
  f.harness('create', '--workspace-members', '--root', ws, '--request', request,
    '--select', 'go-server.adapter', '--cache-dir', synced.cache, '--apply');

  // 全部最新时，自检报告无更新且项目已是最新。
  const cleanPreview = f.harness('self-update', '--root', ws);
  assert.equal(cleanPreview.hasUpdates, false);
  assert.equal(cleanPreview.harness.status, 'current');
  assert.equal(cleanPreview.packs.scope, 'scoped');
  assert.ok(cleanPreview.packs.packs.every(pack => pack.status === 'current'));
  assert.equal(cleanPreview.targets[0].status, 'current');
  assert.equal(cleanPreview.targets[0].projects[0].status, 'current');

  // 上游 Harness 与 go-server 能力包同时推送新提交。
  const upstreamWorkflow = fs.readFileSync(path.join(f.harnessRemote, 'WORKFLOWS.md'), 'utf8');
  write(f.harnessRemote, 'WORKFLOWS.md', upstreamWorkflow + '\n<!-- upstream-harness-v2 -->\n');
  const upstreamRunner = fs.readFileSync(path.join(f.harnessRemote, 'scripts/workspace-runner.mjs'), 'utf8');
  write(f.harnessRemote, 'scripts/workspace-runner.mjs', '// upstream-runner-v2\n' + upstreamRunner);
  const harnessV2 = f.commit(f.harnessRemote, 'Upstream harness v2');

  const goRemote = f.packRemotes.get('go-server');
  f.goHook(goRemote, 'v2-updated');
  const goSkill = path.join(goRemote, '.agents/skills/go-server-adapter/SKILL.md');
  fs.writeFileSync(goSkill, fs.readFileSync(goSkill, 'utf8') + '\nUpdated go-server guidance v2.\n');
  const goV2 = f.commit(goRemote, 'Upstream go-server v2');

  // 预览只读：发现 Harness、go-server 与现有项目均需更新，且不修改本地文件。
  const preview = f.harness('self-update', '--root', ws);
  assert.equal(preview.hasUpdates, true);
  assert.deepEqual(preview.blockers, []);
  assert.equal(preview.harness.status, 'update-available');
  assert.equal(preview.harness.installed, f.harnessInitial);
  assert.equal(preview.harness.latest, harnessV2);
  assert.equal(preview.packs.packs.find(pack => pack.id === 'go-server').status, 'update-available');
  assert.equal(preview.targets[0].projects[0].status, 'update-available');
  assert.equal(f.git('-C', f.harnessLocal, 'rev-parse', 'HEAD'), f.harnessInitial);

  // Markdown 报告与摘要校验。
  const md = f.engineRun(['self-update', '--root', ws, '--format', 'markdown']);
  assert.equal(md.status, 0, md.stderr);
  assert.match(md.stdout, /Harness 与 Skills 自检更新预览/u);
  assert.ok(md.stdout.includes(preview.sha256));
  const wrongApply = f.engineRun(['self-update', '--root', ws, '--apply', '0'.repeat(64)]);
  assert.equal(wrongApply.status, 1);
  assert.match(wrongApply.stderr, /预览摘要不匹配/u);

  // 应用替换：Harness 快进替换 → 新进程同步 Skills → 自动升级并验证现有 Workspace 成员与运行脚本 → 新版 Skill 二次复检。
  const applied = f.harness('self-update', '--root', ws, '--apply', preview.sha256);
  assert.equal(applied.status, 'applied');
  assert.equal(applied.upgradeComplete, true);
  assert.equal(applied.compliancePassed, true);
  assert.equal(applied.recheck.passed, true);
  assert.equal(applied.recheck.skill.id, 'workflow.self-update');
  assert.equal(applied.harness.status, 'updated');
  assert.equal(applied.harness.before, f.harnessInitial);
  assert.equal(applied.harness.after, harnessV2);
  assert.equal(f.git('-C', f.harnessLocal, 'rev-parse', 'HEAD'), harnessV2);
  assert.equal(f.git('-C', f.harnessLocal, 'rev-parse', 'refs/remotes/origin/main'), harnessV2);

  const memberResult = applied.targets[0].projects[0];
  assert.equal(memberResult.id, 'demo_server');
  assert.equal(memberResult.status, 'updated');
  assert.equal(memberResult.verification.evidence[0].status, 'v2-updated');
  assert.deepEqual(memberResult.packUpdates.map(item => [item.id, item.after]), [['go-server', goV2]]);

  // 确认上游 Harness 与上游 Skills 的内容均已落入下游受管层与 Workspace 运行脚本。
  const memberDir = path.join(ws, 'demo_server');
  assert.match(fs.readFileSync(path.join(memberDir, '.harness/bifang/WORKFLOWS.md'), 'utf8'), /upstream-harness-v2/u);
  assert.match(fs.readFileSync(path.join(memberDir, '.harness/bifang/skills/go-server-adapter/SKILL.md'), 'utf8'),
    /Updated go-server guidance v2/u);
  assert.match(fs.readFileSync(path.join(ws, '.harness/run-workspace.mjs'), 'utf8'), /upstream-runner-v2/u);

  // 再次自检应全部为最新。
  const after = f.harness('self-update', '--root', ws);
  assert.equal(after.hasUpdates, false);
  assert.equal(after.harness.status, 'current');
  assert.equal(after.targets[0].status, 'current');
  assert.equal(after.targets[0].projects[0].status, 'current');
});

test('self-update with --packs-dir fast-forwards local pack repos, clones missing packs, validates catalog, and updates projects', t => {
  const f = createFixture(t);
  const localPacks = path.join(f.scratch, 'local-packs');
  fs.mkdirSync(localPacks, { recursive: true });
  for (const { id, url, branch } of fixtureRegistry) {
    if (id === 'tauri') continue; // 模拟缺少一个已登记的本地能力包
    const checkout = id === 'go-server' ? ['-c', 'core.autocrlf=true'] : [];
    f.git('clone', '--quiet', ...checkout, '--branch', branch, url, path.join(localPacks, 'bifang-skills-for-' + id));
  }

  // 先补齐 tauri 以便创建 Workspace（创建完后再删除 tauri 测试缺失补齐）。
  const tauriUrl = fixtureRegistry.find(item => item.id === 'tauri').url;
  f.git('clone', '--quiet', '--branch', 'main', tauriUrl, path.join(localPacks, 'bifang-skills-for-tauri'));
  const ws = path.join(f.scratch, 'local-packs-ws');
  const request = path.join(f.scratch, 'request.json');
  write(f.scratch, 'request.json', JSON.stringify({
    projectId: 'local_demo',
    nameZh: '本地包演示',
    nameEn: 'Local Pack Demo',
    owner: 'Tester',
    adapterPlatforms: { 'go-server': ['server'] },
    ...createLogoFixture(f.scratch),
  }));
  f.harness('create', '--workspace-members', '--root', ws, '--request', request,
    '--select', 'go-server.adapter', '--packs-dir', localPacks, '--apply');
  fs.rmSync(path.join(localPacks, 'bifang-skills-for-tauri'), { recursive: true, force: true });

  // 推进上游 go-server。
  const goRemote = f.packRemotes.get('go-server');
  f.goHook(goRemote, 'local-packs-v2');
  const goV2 = f.commit(goRemote, 'Local pack upstream v2');
  const goHook = path.join(localPacks, 'bifang-skills-for-go-server', 'workspace.mjs');
  assert.match(fs.readFileSync(goHook, 'utf8'), /\r\n/u);
  fs.utimesSync(goHook, new Date(0), new Date(0));

  const preview = f.harness('self-update', '--packs-dir', localPacks, '--root', ws);
  assert.equal(preview.hasUpdates, true);
  assert.equal(preview.packs.mode, 'packs-dir');
  assert.equal(preview.packs.packs.find(pack => pack.id === 'go-server').status, 'update-available');
  assert.equal(preview.packs.packs.find(pack => pack.id === 'tauri').status, 'missing');

  const applied = f.harness('self-update', '--packs-dir', localPacks, '--root', ws, '--apply', preview.sha256);
  assert.equal(applied.status, 'applied');
  assert.equal(applied.packs.validated, true);
  assert.equal(applied.packs.packs.find(pack => pack.id === 'go-server').status, 'updated');
  assert.equal(applied.packs.packs.find(pack => pack.id === 'go-server').after, goV2);
  assert.equal(applied.packs.packs.find(pack => pack.id === 'tauri').status, 'cloned');
  assert.ok(fs.existsSync(path.join(localPacks, 'bifang-skills-for-tauri', 'pack.json')));
  assert.match(fs.readFileSync(goHook, 'utf8'), /local-packs-v2[^\r\n]*\r\n/u);
  assert.equal(applied.targets[0].projects[0].verification.evidence[0].status, 'local-packs-v2');
});

test('self-update refuses dirty, wrong-branch, or diverged repos and protects modified managed layers', t => {
  const f = createFixture(t);
  const synced = f.harness('packs', 'sync', '--pack', 'go-server');
  const ws = path.join(f.scratch, 'guard-ws');
  const request = path.join(f.scratch, 'request.json');
  write(f.scratch, 'request.json', JSON.stringify({
    projectId: 'guard',
    nameZh: '安全守卫',
    nameEn: 'Guard Demo',
    owner: 'Tester',
    adapterPlatforms: { 'go-server': ['server'] },
    ...createLogoFixture(f.scratch),
  }));
  f.harness('create', '--workspace-members', '--root', ws, '--request', request,
    '--select', 'go-server.adapter', '--cache-dir', synced.cache, '--apply');

  // 1. 离线不可达返回退出码 1 并报告 unreachable。
  const offline = f.engineRun(['self-update', '--root', ws], { env: { ...f.env, GIT_ALLOW_PROTOCOL: '' } });
  assert.equal(offline.status, 1);
  assert.equal(JSON.parse(offline.stdout).harness.status, 'unreachable');

  // 2. 上游有新提交但本地 Harness 有未提交修改（dirty）时阻断替换。
  write(f.harnessRemote, 'README.md', fs.readFileSync(path.join(f.harnessRemote, 'README.md'), 'utf8') + '\nremote change\n');
  f.commit(f.harnessRemote, 'Remote advance');
  const dirtyFile = path.join(f.harnessLocal, 'UNTRACKED.txt');
  fs.writeFileSync(dirtyFile, 'local wip\n');

  const dirtyPreview = f.harness('self-update', '--root', ws);
  assert.equal(dirtyPreview.harness.status, 'dirty');
  assert.ok(dirtyPreview.blockers.some(item => item.scope === 'harness' && item.status === 'dirty'));
  const blockedApply = f.engineRun(['self-update', '--root', ws, '--apply', dirtyPreview.sha256]);
  assert.equal(blockedApply.status, 1);
  assert.match(blockedApply.stderr, /存在阻塞项/u);
  assert.equal(fs.readFileSync(dirtyFile, 'utf8'), 'local wip\n');
  fs.unlinkSync(dirtyFile);

  // 3. 本地 Harness 切到非登记分支（branch-mismatch）时阻断替换。
  f.git('-C', f.harnessLocal, 'checkout', '--quiet', '-b', 'feature/custom');
  const branchPreview = f.harness('self-update', '--root', ws);
  assert.equal(branchPreview.harness.status, 'branch-mismatch');
  assert.ok(branchPreview.blockers.some(item => item.status === 'branch-mismatch'));
  f.git('-C', f.harnessLocal, 'checkout', '--quiet', 'main');
  f.git('-C', f.harnessLocal, 'branch', '-D', 'feature/custom');

  // 4. 本地与上游分叉时，apply 检测到非快进并安全中止，不改变 HEAD。
  write(f.harnessLocal, 'LOCAL_ONLY.md', 'diverged commit\n');
  const localCommit = f.commit(f.harnessLocal, 'Local diverged commit');
  const divergedPreview = f.harness('self-update', '--root', ws);
  const divergedApply = f.engineRun(['self-update', '--root', ws, '--apply', divergedPreview.sha256]);
  assert.equal(divergedApply.status, 1);
  assert.match(divergedApply.stderr, /本地分支与上游分叉/u);
  assert.equal(f.git('-C', f.harnessLocal, 'rev-parse', 'HEAD'), localCommit);

  // 回到与上游同步并再加本地领先提交（ahead）时，不视为阻塞也不覆盖本地提交。
  f.git('-C', f.harnessLocal, 'reset', '--hard', f.harnessInitial);
  const syncHarness = f.harness('self-update');
  f.harness('self-update', '--apply', syncHarness.sha256);
  write(f.harnessLocal, 'LOCAL_AHEAD.md', 'ahead commit\n');
  const aheadCommit = f.commit(f.harnessLocal, 'Local ahead commit');
  const aheadPreview = f.harness('self-update', '--root', ws);
  assert.equal(aheadPreview.harness.status, 'ahead');
  assert.deepEqual(aheadPreview.blockers, []);

  // 5. 下游受管层被手动修改时，保护原文件不覆盖并报告 layer-modified。
  const tampered = path.join(ws, 'guard_server', '.harness/bifang/WORKFLOWS.md');
  fs.appendFileSync(tampered, '\nmanual edit\n');
  const tamperedPreview = f.harness('self-update', '--root', ws);
  assert.equal(tamperedPreview.targets[0].projects[0].status, 'layer-modified');
  const tamperedApply = f.harness('self-update', '--root', ws, '--apply', tamperedPreview.sha256);
  assert.equal(tamperedApply.targets[0].projects[0].status, 'layer-modified');
  assert.match(fs.readFileSync(tampered, 'utf8'), /manual edit/u);
  assert.equal(f.git('-C', f.harnessLocal, 'rev-parse', 'HEAD'), aheadCommit);
});

test('self-update refreshes empty Workspace runtime files when Harness updates', t => {
  const f = createFixture(t);
  const emptyWs = path.join(f.scratch, 'empty-ws');
  const synced = f.harness('packs', 'sync', '--pack', 'git');
  f.harness('create', '--empty-workspace', '--root', emptyWs, '--cache-dir', synced.cache, '--apply');

  const runner = fs.readFileSync(path.join(f.harnessRemote, 'scripts/workspace-runner.mjs'), 'utf8');
  write(f.harnessRemote, 'scripts/workspace-runner.mjs', '// empty-ws-runner-v2\n' + runner);
  f.commit(f.harnessRemote, 'Update workspace runner');

  const preview = f.harness('self-update', '--root', emptyWs);
  assert.equal(preview.hasUpdates, true);
  assert.equal(preview.targets[0].status, 'pending-recheck');

  const applied = f.harness('self-update', '--root', emptyWs, '--apply', preview.sha256);
  assert.equal(applied.status, 'applied');
  assert.equal(applied.upgradeComplete, true);
  assert.equal(applied.recheck.passed, true);
  assert.equal(applied.targets[0].status, 'updated');
  assert.ok(applied.targets[0].workspaceRuntimeUpdates.some(item => item.path === '.harness/run-workspace.mjs'));
  assert.match(fs.readFileSync(path.join(emptyWs, '.harness/run-workspace.mjs'), 'utf8'), /empty-ws-runner-v2/u);
});

test('self-update warns on Python and blocks completion on Rust target overrides and broken refs', t => {
  const f = createFixture(t);
  const synced = f.harness('packs', 'sync', '--pack', 'go-server');
  const ws = path.join(f.scratch, 'compliance-ws');
  const request = path.join(f.scratch, 'request.json');
  write(f.scratch, 'request.json', JSON.stringify({
    projectId: 'audit',
    nameZh: '合规复检',
    nameEn: 'Compliance Recheck',
    owner: 'Tester',
    adapterPlatforms: { 'go-server': ['server'] },
    ...createLogoFixture(f.scratch),
  }));
  f.harness('create', '--workspace-members', '--root', ws, '--request', request,
    '--select', 'go-server.adapter', '--cache-dir', synced.cache, '--apply');

  // 项目保留 Python 用法，并引入两种阻断合规的错误。
  const memberDir = path.join(ws, 'audit_server');
  write(memberDir, 'scripts/legacy.py', 'print("legacy")\n');
  write(memberDir, 'scripts/override-rust.mjs', "process.env.CARGO_TARGET_DIR = './target';\n");
  write(ws, '.cargo/config.toml', '[build]\ntarget-dir = "local-target"\n');
  write(memberDir, 'package.json', JSON.stringify({
    name: 'audit_server',
    scripts: { check: 'node scripts/missing-helper.mjs', legacy: 'py' + 'thon3 scripts/legacy.py' },
  }, null, 2) + '\n');

  const skillRel = '.agents/skills/bifang-workflow-self-update/SKILL.md';
  const updatedSkill = fs.readFileSync(path.join(f.harnessRemote, skillRel), 'utf8') + '\n<!-- recheck-skill-v2 -->\n';
  write(f.harnessRemote, skillRel, updatedSkill);
  write(f.harnessRemote, 'scripts/source-advisory.py', 'print("harness")\n');
  const harnessV2 = f.commit(f.harnessRemote, 'Update self-update skill v2');
  const goRemote = f.packRemotes.get('go-server');
  f.goHook(goRemote, 'v2-compliance');
  write(goRemote, 'requirements.txt', '# Optional local integration tools\n');
  f.commit(goRemote, 'Update go-server v2');

  // 从 Harness 外使用相对路径调用，验证切换子进程时相对 --root 和 --cache-dir 不丢失。
  const relWs = path.relative(f.scratch, ws);
  const relCache = path.relative(f.scratch, f.cache);
  const previewRun = f.engineRun(['self-update', '--root', relWs, '--cache-dir', relCache], { cwd: f.scratch });
  assert.equal(previewRun.status, 0, previewRun.stderr);
  const preview = JSON.parse(previewRun.stdout);
  assert.equal(preview.hasUpdates, true);
  assert.equal(preview.compliancePassed, false);
  assert.equal(preview.targets[0].compliance.passed, false);
  assert.ok(preview.targets[0].compliance.pythonWarnings.some(item => item.relative.endsWith('legacy.py')));
  assert.ok(preview.targets[0].compliance.cargoTargetOverrides.some(item => item.relative.endsWith('override-rust.mjs')));
  assert.ok(preview.targets[0].compliance.cargoTargetOverrides.some(item => item.relative === '.cargo/config.toml'));
  assert.ok(preview.targets[0].compliance.brokenReferences.some(item => item.reference === 'scripts/missing-helper.mjs'));

  const applyRun = f.engineRun(['self-update', '--root', relWs, '--cache-dir', relCache, '--apply', preview.sha256], { cwd: f.scratch });
  assert.equal(applyRun.status, 0, applyRun.stderr);
  const applied = JSON.parse(applyRun.stdout);
  assert.equal(applied.harness.after, harnessV2);
  assert.equal(applied.upgradeComplete, false);
  assert.equal(applied.compliancePassed, false);
  assert.equal(applied.recheck.passed, false);
  assert.deepEqual(applied.targets[0].compliance.nonCompliantScripts, []);
  assert.match(fs.readFileSync(path.join(f.harnessLocal, skillRel), 'utf8'), /recheck-skill-v2/u);

  // 未整改前直接执行 --recheck 返回非零退出码并列出所有未通过项。
  const failedRecheck = f.engineRun(['self-update', '--recheck', '--root', ws, '--format', 'markdown']);
  assert.equal(failedRecheck.status, 1);
  assert.match(failedRecheck.stdout, /Harness 与 Skills 升级二次复检报告/u);
  assert.match(failedRecheck.stdout, /升级完成状态：未完成/u);
  assert.match(failedRecheck.stdout, /Python 警告（不阻断）/u);
  assert.match(failedRecheck.stdout, /Harness 与能力包的 Python 警告/u);
  assert.match(failedRecheck.stdout, /source-advisory\.py/u);
  assert.doesNotMatch(failedRecheck.stdout, /未通过项：.*Python/u);

  // 移除 Rust 构建目录覆盖，修复失效引用，保留可用的 Python 脚本。
  fs.unlinkSync(path.join(memberDir, 'scripts/override-rust.mjs'));
  fs.rmSync(path.join(ws, '.cargo'), { recursive: true, force: true });
  write(memberDir, 'scripts/helper.mjs', "console.log('compliant');\n");
  write(memberDir, 'package.json', JSON.stringify({
    name: 'audit_server',
    scripts: { check: 'node scripts/helper.mjs', legacy: 'py' + 'thon3 scripts/legacy.py' },
  }, null, 2) + '\n');

  // 整改完成后，由新版升级 Skill 执行二次复检全部通过，方算升级完成。
  const passedRecheck = f.harness('self-update', '--recheck', '--root', ws);
  assert.equal(passedRecheck.status, 'recheck');
  assert.equal(passedRecheck.passed, true);
  assert.equal(passedRecheck.upgradeComplete, true);
  assert.equal(passedRecheck.compliancePassed, true);
  assert.deepEqual(passedRecheck.issues, []);
  assert.equal(passedRecheck.targets[0].compliance.totalIssues, 0);
  assert.ok(passedRecheck.targets[0].compliance.pythonWarnings.some(item => item.relative.endsWith('legacy.py')));
  assert.ok(passedRecheck.harnessPythonUsage.some(item => item.file.endsWith('source-advisory.py')));
  assert.ok(passedRecheck.harnessPythonUsage.some(item => item.file.endsWith('requirements.txt')));
  assert.equal(passedRecheck.skill.sha256, applied.recheck.skill.sha256);

  // 被忽略的 .bifang-skill-sources 与未追踪的 release/ 日志不触发误报；
  // 但如果将 release/ 下的文件提交到 Git，会被结构检查拦截。
  write(ws, '.bifang-skill-sources/ext-skill/tools/helper.py', 'print("ignored")\n');
  write(ws, 'release/audit/test-0.log', '+ py' + 'thon3 -m unittest\n');
  const ignoredRecheck = f.harness('self-update', '--recheck', '--root', ws);
  assert.equal(ignoredRecheck.passed, true);
  assert.equal(ignoredRecheck.compliancePassed, true);

  f.git('-C', ws, 'add', '-f', 'release/audit/test-0.log');
  const trackedReleaseRecheck = f.engineRun(['self-update', '--recheck', '--root', ws]);
  assert.equal(trackedReleaseRecheck.status, 1);
  const trackedReport = JSON.parse(trackedReleaseRecheck.stdout);
  assert.ok(trackedReport.targets[0].compliance.structureIssues.some(item => item.relative === 'release'));
  f.git('-C', ws, 'rm', '--cached', '--quiet', 'release/audit/test-0.log');

  // 根 Cargo.toml + Git 追踪的 Cargo.lock 时，根 .gitignore 只需包含 /target/ 而无需忽略 /Cargo.lock。
  write(ws, 'Cargo.toml', '[workspace]\nmembers = []\n');
  write(ws, 'Cargo.lock', '# tracked workspace lock\nversion = 4\n');
  write(ws, '.gitignore', '/target/\n/release/\n/.bifang-skill-sources/\n');
  f.git('-C', ws, 'add', 'Cargo.toml', 'Cargo.lock', '.gitignore');
  const trackedLockRecheck = f.harness('self-update', '--recheck', '--root', ws);
  assert.equal(trackedLockRecheck.passed, true);
  assert.equal(trackedLockRecheck.compliancePassed, true);
});
