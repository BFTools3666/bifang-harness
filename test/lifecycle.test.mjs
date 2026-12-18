import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildProject, prepareRelease, releaseStateHost, shipRelease } from '../scripts/release-lifecycle.mjs';
import { generateIconSet } from '../.agents/skills/bifang-ui-identity/scripts/icons.mjs';
import { engineArgs, engineFile as harness, packRoot, resource, testCatalog } from './workspace.mjs';
import { createLogoFixture } from './logo-fixture.mjs';

const brandSupportRoot = fileURLToPath(new URL('../.agents/skills/bifang-ui-brand-support/assets/brand-support/', import.meta.url));
const managed = '.harness/bifang';
const selections = (...ids) => ids.flatMap(id => ['--select', id]);
const deslopUrl = 'https://github.com/deterministic-machines/deslop-please';

function assertRustAgents(root, relative = 'AGENTS.md') {
  const instructions = fs.readFileSync(path.join(root, relative), 'utf8');
  assert.equal(instructions.split(deslopUrl).length, 2);
  assert.match(instructions, /SeaORM.*Entity.*SeaQuery.*SQLx.*Rustls/su);
  for (const requirement of ['cargo install deslop-please', 'deslop-please --lang rust',
    'module-cycle', 'tangle', 'field-leak', 'shallow-module']) {
    assert.ok(instructions.includes(requirement), requirement);
  }
  return instructions;
}

function invoke(root, command, args, options = {}) {
  if (args[0] === harness) args = [harness, ...engineArgs(args.slice(1))];
  return spawnSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, ...options });
}

function command(root, tool, args) {
  const result = invoke(root, tool, args);
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return result.stdout.trim();
}

function engine(root, operation, ...args) {
  return JSON.parse(command(path.dirname(root), process.execPath, [harness, operation, '--root', root, ...args]));
}

function failed(root, operation, pattern, ...args) {
  const result = invoke(path.dirname(root), process.execPath, [harness, operation, '--root', root, ...args]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, pattern);
}

const skipGates = { e2e: { enabled: false }, semanticReview: { enabled: false } };

function registerFixtureUnit(root) {
  const file = path.join(root, '.harness/stages.json');
  const stages = JSON.parse(fs.readFileSync(file, 'utf8'));
  stages.test.unit = stages.test.unit.map(({ capability }) => ({ capability, cwd: '.', command: 'node',
    args: ['--test', '--test-isolation=none', '--test-reporter=tap', '.harness/phase.unit.mjs'], reporter: 'tap' }));
  fs.writeFileSync(path.join(root, '.harness/phase.unit.mjs'), 'import assert from "node:assert/strict";\n' +
    'import test from "node:test";\ntest("unit receives stage", () => assert.equal(process.env.BIFANG_STAGE, "test"));\n');
  fs.writeFileSync(file, JSON.stringify(stages));
  return { file, stages };
}

function fixture(t, id, ...chosen) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-lifecycle-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, id);
  const request = path.join(scratch, 'request.json');
  const logo = createLogoFixture(scratch);
  fs.writeFileSync(request, JSON.stringify({
    projectId: id, nameZh: '中性流程夹具', nameEn: 'Lifecycle Fixture', owner: 'Test Owner',
    targetPlatforms: ['macos'], ...logo,
  }));
  return { root, scratch, request, logo, createArgs: ['--request', request, ...selections(...chosen)] };
}

function standalonePacks(scratch, ...ids) {
  const directory = path.join(scratch, 'packs');
  for (const id of ['git', 'qa', 'release', 'version', ...ids]) {
    const folder = 'bifang-skills-for-' + id;
    const source = packRoot(id);
    fs.cpSync(source, path.join(directory, folder), {
      recursive: true,
      filter: file => path.basename(file) !== '.git',
    });
  }
  const args = ['--packs-dir', directory];
  const validation = JSON.parse(command(scratch, process.execPath, [harness, 'validate', ...args]));
  assert.equal(validation.valid, true);
  return args;
}

test('React Web, Plasmo Extension and Go Server can be created independently', t => {
  const cases = [
    ['react-web', 'web', ['web'], 'package.json', 'bifang-react-web-app'],
    ['plasmo-extension', 'extension', ['firefox-mv2'], 'package.json', 'bifang-plasmo-extension-app'],
    ['go-server', 'server', ['server'], 'go.mod'],
  ];
  for (const [pack, member, targetPlatforms, file, hostSkill] of cases) {
    const adapter = pack + '.adapter';
    const projectId = 'fixture_' + member;
    const { root, scratch, request, logo, createArgs } = fixture(t, projectId, adapter);
    fs.writeFileSync(request, JSON.stringify({
      projectId, nameZh: '毕方验收', nameEn: 'Web & $ Extension', owner: 'Test Owner', targetPlatforms, ...logo,
    }));
    const packs = standalonePacks(scratch, pack, ...(hostSkill ? ['react'] : []));
    const result = engine(root, 'create', ...packs, ...createArgs, '--apply');
    const selectedIcons = generateIconSet(fs.readFileSync(logo.logoMaster));
    const createdMaster = path.join(root, result.identityResources.logo.master);
    assert.deepEqual(fs.readFileSync(createdMaster), selectedIcons.get('logo-master.png'));
    const id = projectId + '_' + member;
    assert.deepEqual(result.initialized.map(item => item.member), [id]);
    assert.equal(engine(root, 'verify', ...packs).evidence[0].capability, adapter);
    const { active } = JSON.parse(fs.readFileSync(path.join(root, managed, 'inventory.json')));
    for (const id of ['workflow.forms', 'qa.verify', 'version.project', 'git.commits', 'git.release', 'release.workflow', 'ui.identity']) {
      assert.ok(active.includes(id));
    }
    for (const entry of ['WORKFLOWS.md', 'skills/bifang-workflow-forms/SKILL.md']) {
      const guidance = fs.readFileSync(path.join(root, managed, entry), 'utf8');
      assert.match(guidance, /每轮只问一个/u, entry);
      assert.match(guidance, /您要创建的项目名称叫什么？/u, entry);
    }
    assert.equal(active.includes('react.foundation'), Boolean(hostSkill));
    const map = fs.readFileSync(path.join(root, managed, 'SKILLS.md'), 'utf8');
    assert.match(map, /skills\/bifang-ui-identity\/SKILL\.md/u);
    const sharedIdentity = path.join(root, managed, 'skills/bifang-ui-identity');
    const form = map.match(/\[表单\]\(([^)]+)\)/u)?.[1];
    assert.ok(form);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, managed, form), 'utf8')).schemaVersion, 1);
    const contents = fs.readFileSync(path.join(root, id, file), 'utf8');
    if (member === 'server') {
      assert.match(contents, new RegExp('^module ' + id, 'u'));
      assert.match(contents, /^go 1\.27\.0$/mu);
      assert.equal(fs.existsSync(path.join(root, id, 'internal/platform/push')), false);
      assert.ok(!fs.readdirSync(path.join(root, id), { recursive: true }).some(file => /\.(png|ico|icns)$/u.test(file)));
      const output = path.join(scratch, 'client-icons');
      const script = path.join(sharedIdentity, 'scripts/generate-icons.mjs');
      const args = [script, '--source', createdMaster, '--out', output];
      const generated = JSON.parse(command(root, process.execPath, args));
      assert.equal(generated.artifacts.length, 7);
      for (const [file, bytes] of selectedIcons) assert.deepEqual(fs.readFileSync(path.join(output, file)), bytes);
      assert.match(invoke(root, process.execPath, args).stderr, /输出目录已存在/u);
    } else {
      const skill = path.join(root, managed, 'skills', hostSkill, 'SKILL.md');
      assert.match(fs.readFileSync(skill, 'utf8'), /\]\(\.\.\/bifang-react-foundation\/SKILL\.md\)/u);
      assert.ok(fs.existsSync(path.resolve(path.dirname(skill), '../bifang-react-foundation/SKILL.md')));
      assert.equal(JSON.parse(contents).name, id);
      assert.equal(result.initialized[0].serverMode, 'none');
      assert.equal(fs.existsSync(path.join(root, id, 'src/data/api/system.ts')), false);
    }
    if (member === 'web') {
      assert.match(fs.readFileSync(path.join(root, id, 'index.html'), 'utf8'), /<title>Web &amp; \$ Extension<\/title>/u);
      for (const file of ['logo.png', 'favicon.png']) {
        assert.deepEqual(fs.readFileSync(path.join(root, id, 'public', file)), selectedIcons.get(file));
      }
    }
    if (member === 'extension') {
      assert.deepEqual(result.initialized[0].targets, ['firefox-mv2']);
      const readForm = (stage, scope) => JSON.parse(command(scratch, process.execPath, [harness, 'form', stage, ...packs, ...scope]));
      const [form] = readForm('package', ['--root', root]).forms;
      assert.deepEqual(form.targets.map(target => target.value), ['firefox-mv2']);
      const release = readForm('release', ['--selection', path.join(root, managed, 'capabilities.json')]);
      assert.equal(release.packageTargets, undefined);
      assert.deepEqual(fs.readFileSync(path.join(root, id, 'assets/icon.png')), selectedIcons.get('icon.png'));
      const locale = JSON.parse(fs.readFileSync(path.join(root, id, 'locales/en/messages.json'), 'utf8'));
      assert.equal(locale.projectName.message, 'Web & $$ Extension');
    }
  }
});

test('frontend service composition installs optional guidance on demand without replacing its selection', t => {
  const adapters = ['go-server.adapter', 'plasmo-extension.adapter', 'react-web.adapter'];
  const { root, scratch, request, logo, createArgs } = fixture(t, 'web_workspace', ...adapters);
  const input = {
    projectId: 'web_workspace', nameZh: '组合工程', nameEn: 'Combined Workspace', owner: 'Test Owner',
    targetPlatforms: ['web', 'chrome-mv3', 'firefox-mv2', 'server'],
    adapterOptions: { 'go-server': { serverPush: 'sse' } }, ...logo,
  };
  fs.writeFileSync(request, JSON.stringify(input));
  const result = engine(root, 'create', ...createArgs, '--apply');
  assert.deepEqual(result.verified.map(item => item.capability), adapters);
  let memberRoot = root;
  const index = () => fs.readFileSync(path.join(memberRoot, managed, 'SKILLS.md'), 'utf8');
  assert.doesNotMatch(index(), /`react-web\.list-view`/u);
  assert.ok(!fs.existsSync(path.join(root, managed, 'skills/web-implement-list-view')));
  assert.match(index(), /`ui\.foundation`/u);
  for (const [member, prefix] of [['web', 'VITE'], ['extension', 'PLASMO_PUBLIC']]) {
    const directory = path.join(root, 'web_workspace_' + member);
    assert.match(fs.readFileSync(path.join(directory, '.env.dev'), 'utf8'),
      new RegExp(prefix + '_API_BASE_URL=http://127\\.0\\.0\\.1:8080', 'u'));
    assert.ok(fs.existsSync(path.join(directory, 'src/data/api/system.ts')));
  }
  const server = path.join(root, 'web_workspace_server');
  assert.ok(fs.existsSync(path.join(server, 'internal/platform/push/provider.go')));
  const config = path.join(server, 'configs/config.yaml');
  const before = fs.readFileSync(config);
  const corsHeaders = before.toString('utf8').match(/^  allow_headers:\n((?:    - [^\n]+\n)+)/mu)?.[1];
  assert.match(corsHeaders ?? '', /^    - X-Request-Id$/mu);
  assert.match(corsHeaders ?? '', /^    - X-Lang$/mu);
  const extras = path.join(scratch, 'skills.json');
  fs.writeFileSync(extras, JSON.stringify({ schemaVersion: 1, selected: ['react-web.list-view'] }));
  const args = ['--selection', extras];
  const preview = engine(root, 'upgrade', ...args);
  assert.deepEqual(preview.addedCapabilities, ['react-web.list-view', 'workflow.records']);
  assert.deepEqual(preview.selection, [...adapters, 'react-web.list-view', 'workflow.records']);
  assert.ok(preview.operations.some(item => item.path.includes('web-implement-list-view') && item.action === 'add'));
  assert.ok(preview.operations.every(item => item.action !== 'remove'));
  const applied = engine(root, 'upgrade', ...args, '--apply', preview.sha256);
  memberRoot = applied.root;
  assert.deepEqual(applied.verification.adapters.map(item => item.capability), adapters);
  assert.equal(applied.verification.inventorySha256, preview.after);
  assert.match(index(), /`react-web\.list-view`[^\n]+skills\/web-implement-list-view\/SKILL\.md/u);
  assert.deepEqual(fs.readFileSync(path.join(memberRoot, path.relative(root, config))), before);
  const unchanged = engine(memberRoot, 'upgrade', ...args);
  assert.deepEqual(unchanged.operations, []);
  const rechecked = engine(memberRoot, 'upgrade', ...args, '--apply', unchanged.sha256);
  assert.equal(rechecked.verification.inventorySha256, preview.after);
  assert.deepEqual(rechecked.verification.adapters, applied.verification.adapters);
  const loaded = engine(memberRoot, 'load', '--role', 'tester', '--task', '旧数据又回来了 交互验收');
  for (const file of ['async-consistency.md', 'interaction-and-motion.md', 'interaction-continuity.md']) {
    const guide = loaded.taskGuides.find(item => path.basename(item.file) === file);
    assert.ok(guide?.file.startsWith(path.join(memberRoot, managed) + path.sep), file);
    assert.equal(guide.content, fs.readFileSync(guide.file, 'utf8'));
  }
});

test('existing frontend service requires a URL and never scaffolds a server', t => {
  const { root, request, logo, createArgs } = fixture(t, 'external_web', 'react-web.adapter');
  const options = { serverMode: 'existing' };
  const data = {
    projectId: 'external_web', nameZh: '独立前端', nameEn: 'Standalone Web', owner: 'Test Owner',
    targetPlatforms: ['web'], adapterOptions: { 'react-web': options }, ...logo,
  };
  fs.writeFileSync(request, JSON.stringify(data));
  failed(root, 'create', /需要 devBaseUrl/u, ...createArgs, '--apply');
  assert.equal(fs.existsSync(root), false);
  options.developmentBaseUrl = 'https://api.example.invalid/v1';
  fs.writeFileSync(request, JSON.stringify(data));
  failed(root, 'create', /需要 devBaseUrl/u, ...createArgs, '--apply');
  delete options.developmentBaseUrl;
  options.devBaseUrl = 'https://api.example.invalid/v1';
  options.betaBaseUrl = 'https://beta-api.example.invalid/v1';
  fs.writeFileSync(request, JSON.stringify(data));
  const result = engine(root, 'create', ...createArgs, '--apply');
  assert.deepEqual(result.initialized.map(item => item.serverMode), ['existing']);
  assert.equal(fs.existsSync(path.join(root, 'external_web_server')), false);
  assert.match(fs.readFileSync(path.join(root, 'external_web_web/.env.dev'), 'utf8'),
    /VITE_API_BASE_URL=https:\/\/api\.example\.invalid\/v1/u);
  assert.match(fs.readFileSync(path.join(root, 'external_web_web/.env.beta'), 'utf8'),
    /VITE_APP_ENV=beta\r?\nVITE_API_BASE_URL=https:\/\/beta-api\.example\.invalid\/v1/u);
});

test('independent package builds verify a clean release tag and run requested artifact E2E', async t => {
  const { root, scratch, request, logo, createArgs } = fixture(t, 'combined_release', 'react-web.adapter', 'plasmo-extension.adapter');
  fs.writeFileSync(request, JSON.stringify({
    projectId: 'combined_release', nameZh: '组合发布', nameEn: 'Combined Release', owner: 'Test Owner',
    targetPlatforms: ['web', 'chrome-mv3', 'firefox-mv2'], ...logo,
  }));
  engine(root, 'create', ...createArgs, '--apply');
  const packageForm = JSON.parse(command(scratch, process.execPath, [harness, 'form', 'package', '--root', root]));
  assert.deepEqual(packageForm.forms.map(form => form.capability),
    ['plasmo-extension.package', 'react-web.build']);
  const git = (...args) => command(root, 'git', args);
  fs.copyFileSync(resource('rust.core', 'assets/core-workspace/.gitignore'), path.join(root, '.gitignore'));
  git('init', '--template=', '--initial-branch=main');
  git('config', 'user.name', 'Lifecycle Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', path.join(scratch, 'unused-hooks'));
  const { file, stages } = registerFixtureUnit(root);
  stages.release.e2e.push({ cwd: '.', command: 'node', args: ['.harness/artifact.e2e.mjs'] });
  fs.writeFileSync(file, JSON.stringify(stages));
  fs.writeFileSync(path.join(root, '.harness/artifact.e2e.mjs'), [
    'import assert from "node:assert/strict";',
    'import fs from "node:fs";',
    'assert.equal(process.env.BIFANG_STAGE, "release");',
    'const [artifact] = JSON.parse(process.env.BIFANG_ARTIFACTS);',
    'assert.ok(artifact.includes(".pending-"));',
    'assert.equal(fs.readFileSync(artifact, "utf8"), "<h1>Fixture</h1>");',
  ].join('\n'));
  git('add', '--all');
  git('commit', '-m', 'chore: Initialize combined fixture');
  const remote = path.join(scratch, 'combined.git');
  git('init', '--bare', '--template=', '--initial-branch=main', remote);
  git('remote', 'add', 'origin', remote);
  git('push', 'origin', 'main');
  const release = path.join(scratch, 'release.json');
  fs.writeFileSync(release, JSON.stringify({ channel: 'release', date: '2026-11-29', gates: skipGates }));
  const preview = engine(root, 'release', '--request', release);
  const released = engine(root, 'release', '--request', release, '--apply', preview.sha256);
  assert.equal(released.status, 'released');
  assert.equal(released.nextRole, undefined);
  assert.ok(!fs.existsSync(path.join(root, '.harness/release-context.json')));
  assert.ok(!fs.existsSync(path.join(root, 'release/artifacts')));
  failed(root, 'build', /--tag/u);
  git('switch', '--detach', released.release.tag);
  const args = ['--tag', released.release.tag, '--stage', 'release', '--capability', 'react-web.build', '--target', 'web', '--e2e'];
  const ship = engine(root, 'ship', ...args);
  assert.deepEqual(engine(root, 'build', ...args), ship);
  assert.equal(ship.route.cwd, path.join(root, 'combined_release_web'));
  assert.deepEqual(ship.route.args, ['run', 'build']);
  assert.equal(ship.releaseHead, released.head);
  failed(root, 'build', /未提供此 ship 目标：linux/u, ...args.slice(0, 6), '--target', 'linux');

  const catalog = testCatalog();
  const script = path.join(scratch, 'package.cjs');
  const artifact = path.join(scratch, 'index.html');
  const options = { root, tag: released.release.tag, stage: 'release', capability: 'react-web.build', target: 'web', e2e: true };
  const notesHook = path.join(scratch, 'notes-ship.mjs');
  fs.writeFileSync(notesHook, 'export const ship = () => ({ requiresReleaseNotes: true });\n');
  catalog.capabilities.get('react-web.build').hooks.ship = notesHook;
  await assert.rejects(buildProject({ catalog, values: options }), /标签中已提交的 release-notes\.json/u);
  const hook = path.join(scratch, 'ship.mjs');
  fs.writeFileSync(hook, [
    'export function ship({ root }) {',
    '  return { cwd: root, command: process.execPath, args: ' + JSON.stringify([script, artifact]) + ' };',
    '}',
    'export function collectArtifacts({ stdout }) { return [stdout.split("\\n")[0]]; }',
  ].join('\n'));
  catalog.capabilities.get('react-web.build').hooks.ship = hook;
  const planned = await shipRelease({ catalog, values: options });
  const values = { ...options, apply: planned.sha256 };
  fs.writeFileSync(script, 'process.exit(1);\n');
  await assert.rejects(shipRelease({ catalog, values }), /能力包打包失败/u);
  assert.equal(fs.existsSync(artifact), false);
  const packagingScript = contents => 'require("node:assert/strict").equal(process.env.BIFANG_STAGE, "release");\n' +
    'require("node:fs").writeFileSync(process.argv[2], ' + JSON.stringify(contents) + ');\n' +
    'console.log(process.argv[2]);\nconsole.log("x".repeat(9000));\n';
  fs.writeFileSync(script, packagingScript('Bad package'));
  await assert.rejects(shipRelease({ catalog, values }), /release 阶段命令失败/u);
  fs.writeFileSync(script, packagingScript('<h1>Fixture</h1>'));
  const shipped = await buildProject({ catalog, values });
  assert.equal(shipped.status, 'package-command-completed');
  assert.equal(shipped.nextRole, 'operations');
  assert.deepEqual(shipped.verification.e2e, { status: 'passed', commands: 1 });
  assert.equal(shipped.verification.unit.results.length, 2);
  assert.notEqual(shipped.artifacts[0], artifact);
  const collected = JSON.parse(fs.readFileSync(shipped.manifest));
  assert.equal(collected.releaseHead, released.head);
  assert.equal(collected.tag, released.release.tag);
  assert.equal(collected.artifacts[0].sha256, createHash('sha256').update('<h1>Fixture</h1>').digest('hex'));
  assert.deepEqual(collected.verification, shipped.verification);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(shipped.output.length, 8000);
  assert.equal(fs.readFileSync(shipped.artifacts[0], 'utf8'), '<h1>Fixture</h1>');

  const oldSkill = path.join(scratch, 'old-release');
  fs.mkdirSync(path.join(oldSkill, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(oldSkill, 'scripts/release-workflow.mjs'),
    'export function createReleaseWorkflow() { return {}; }\n');
  catalog.capabilities.get('release.workflow').skill = path.join(oldSkill, 'SKILL.md');
  await assert.rejects(prepareRelease({ catalog, values: { root, request: release } }), /版本过旧.*upgrade/u);
});

test('Tauri creation materializes only applicable skills and preserves opt-in plugin order', t => {
  const plugins = ['tauri.single-instance', 'tauri.deep-link'];
  const { root, scratch, request, logo, createArgs } = fixture(t, 'sample_tauri', ...plugins, 'tauri.list-view', 'ui.visual-design');
  const project = JSON.parse(fs.readFileSync(request, 'utf8'));
  fs.writeFileSync(request, JSON.stringify({ ...project, targetPlatforms: ['macos', 'linux'] }));
  const packs = standalonePacks(scratch, 'tauri', 'rust', 'react');
  const preview = engine(root, 'create', ...packs, ...createArgs);
  assert.equal(preview.status, 'preview');
  assert.deepEqual(preview.initializers, ['tauri.rust-core', 'tauri.adapter']);
  assert.deepEqual(preview.selection, [...plugins, 'tauri.list-view', 'ui.visual-design']);
  for (const capability of ['git.release', 'ui.foundation', 'ui.visual-design', 'rust.best-practices',
    'rust.core', 'rust.dependency-review', 'react.foundation', 'tauri.app-update']) {
    assert.ok(preview.retainedSkills.includes(capability));
  }
  assert.ok(!preview.retainedSkills.includes('rust.migration'));
  assert.ok(!fs.existsSync(root));
  const result = engine(root, 'create', ...packs, ...createArgs, '--apply');
  assert.equal(result.status, 'created');
  assert.equal(engine(root, 'verify', ...packs).inventorySha256, preview.inventorySha256);
  assert.equal(fs.existsSync(path.join(root, 'AGENTS.md')), false);
  assert.match(fs.readFileSync(path.join(root, 'README.md'), 'utf8'), /\]\((?:\.\/)?docs\/AGENT_POLICY\.md\)/u);
  assertRustAgents(root, 'docs/AGENT_POLICY.md');
  const cargoManifest = fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8');
  const frontendManifest = JSON.parse(fs.readFileSync(path.join(root, 'sample_tauri_gui/package.json'), 'utf8'));
  const tauriConfig = JSON.parse(fs.readFileSync(path.join(root, 'sample_tauri_gui/src-tauri/tauri.conf.json'), 'utf8'));
  const nativeDirectory = path.join(root, 'sample_tauri_gui/src-tauri');
  const selectedIcons = generateIconSet(fs.readFileSync(logo.logoMaster));
  assert.deepEqual(tauriConfig.bundle.icon, ['icons/32x32.png', 'icons/icon.icns', 'icons/icon.ico']);
  for (const relative of tauriConfig.bundle.icon) {
    assert.deepEqual(fs.readFileSync(path.join(nativeDirectory, relative)), selectedIcons.get(path.basename(relative)));
  }
  assert.match(cargoManifest, /^rust-version = "1\.100\.0"$/mu);
  assert.match(cargoManifest, /^tauri = "~2\.13\.1"$/mu);
  assert.match(cargoManifest, /^tauri-build = "2\.8\.1"$/mu);
  assert.doesNotMatch(cargoManifest, /tauri-plugin-updater/u);
  assert.equal(tauriConfig.plugins?.updater, undefined);
  assert.match(cargoManifest, /^tauri-plugin-dialog = \{ version = "2\.9\.0", default-features = false, features = \["xdg-portal"\] \}$/mu);
  assert.equal(frontendManifest.dependencies['@tauri-apps/api'], '>=2.13.0 <2.14.0');
  assert.equal(frontendManifest.devDependencies['@tauri-apps/cli'], '>=2.13.1 <2.14.0');
  assert.deepEqual(tauriConfig.bundle.linux.deb.depends, ['xdg-desktop-portal', 'zenity']);
  assert.match(fs.readFileSync(path.join(root, 'docs/GUI_APP_PROFILE.md'), 'utf8'), /^deep_link = enabled$/mu);
  const native = fs.readFileSync(path.join(root, 'sample_tauri_gui/src-tauri/src/lib.rs'), 'utf8');
  assert.match(native, /sample_tauri_core::scaffold_status\(\)/u);
  assert.match(native, /tauri_plugin_single_instance::init[\s\S]+tauri_plugin_deep_link::init/u);
  assert.ok(!fs.existsSync(path.join(root, managed, 'skills/desktop-add-nsh-adapter')));
  assert.ok(!fs.existsSync(path.join(root, managed, 'skills/desktop-add-gui-adapter/assets/workspace')));
  const index = fs.readFileSync(path.join(root, managed, 'SKILLS.md'), 'utf8');
  assert.match(index, /`tauri\.list-view`[^\n]+skills\/desktop-implement-list-view\/SKILL\.md/u);
  assert.match(index, /`tauri\.app-update`[^\n]+skills\/bifang-tauri-app-update\/SKILL\.md/u);
  assert.ok(fs.existsSync(path.join(root, managed, 'skills/bifang-tauri-app-update/references/task-guides.json')));
  const tauriSkill = fs.readFileSync(path.join(root, managed, 'skills/desktop-add-gui-adapter/SKILL.md'), 'utf8');
  assert.match(tauriSkill, /\]\(\.\.\/bifang-react-foundation\/SKILL\.md\)/u);
  assert.match(tauriSkill, /\]\(\.\.\/bifang-rust-core\/SKILL\.md\)/u);
  // Tauri keeps the desktop guidance; the shared React pack ships the list page templates.
  assert.ok(fs.existsSync(path.join(root, managed, 'skills/desktop-implement-list-view/references/checklist.md')));
  assert.match(index, /`react\.list-page`[^\n]+skills\/bifang-react-list-page\/SKILL\.md/u);
  const lists = path.join(root, managed, 'skills/bifang-react-list-page');
  for (const relative of ['assets/ListPage.template.tsx', 'assets/ListGrid.test.tsx', 'assets/listPageState.ts']) {
    assert.ok(fs.existsSync(path.join(lists, relative)));
  }
  assert.ok(fs.existsSync(path.join(root, managed, 'skills/bifang-ui-visual-design/SKILL.md')));
  assert.ok(!fs.existsSync(path.join(root, managed, 'skills/bifang-rust-migration')));
  assert.ok(fs.existsSync(path.join(root, managed, 'skills/bifang-rust-best-practices/SKILL.md')));
  assert.match(fs.readFileSync(path.join(root, 'docs/GUI_APP_PROFILE.md'), 'utf8'), /^deep_link = enabled$/mu);
  failed(root, 'create', /目标必须为空/u, ...packs, ...createArgs, '--apply');
});

test('an unsupported initialization leaves the destination untouched', t => {
  const { root, createArgs } = fixture(t, 'unsupported_tauri', 'tauri.autostart');
  failed(root, 'create', /补齐自动接线：autostart/u, ...createArgs, '--apply');
  assert.ok(!fs.existsSync(root));
});

test('NSH upgrades preserve prior choices and verify the adapters and installed runtime', async t => {
  const { root, scratch, createArgs } = fixture(t, 'sample_nsh',
    'nsh.desktop', 'nsh.single-instance', 'nsh.deep-link', 'nsh.package', 'nsh.file-operations');
  const packs = standalonePacks(scratch, 'nsh', 'rust');
  const nshPack = path.join(packs[1], 'bifang-skills-for-nsh');
  const manifest = path.join(nshPack, 'pack.json');
  const currentManifest = fs.readFileSync(manifest, 'utf8');
  const oldManifest = JSON.parse(currentManifest);
  oldManifest.capabilities = oldManifest.capabilities.filter(item => item.id !== 'nsh.app-update');
  const oldAdapter = oldManifest.capabilities.find(item => item.id === 'nsh.adapter');
  oldAdapter.includes = oldAdapter.includes.filter(id => id !== 'nsh.app-update');
  fs.writeFileSync(manifest, JSON.stringify(oldManifest));
  const appUpdateSkill = 'skills/bifang-nsh-app-update';
  const packSkill = path.join(nshPack, '.agents', appUpdateSkill);
  const skillBackup = path.join(scratch, 'backup-nsh-app-update');
  fs.renameSync(packSkill, skillBackup);
  const created = engine(root, 'create', ...packs, ...createArgs, '--apply');
  assert.equal(created.status, 'created');
  assert.deepEqual(created.initialized.map(item => item.capability), ['nsh.rust-core', 'nsh.adapter']);
  assertRustAgents(root, 'docs/AGENT_POLICY.md');
  const agents = path.join(root, 'AGENTS.md');
  const localRules = '# Local NSH review rules\n';
  assert.equal(fs.existsSync(agents), false);
  fs.writeFileSync(agents, localRules);
  const runner = path.join(root, managed, 'skills/desktop-add-nsh-adapter/assets/runtime/run_scoped_tests.mjs');
  assert.match(invoke(root, process.execPath, [runner, 'rust']).stderr, /Rust 定向测试要求/u);
  const nshSkill = fs.readFileSync(path.join(root, managed, 'skills/desktop-add-nsh-adapter/SKILL.md'), 'utf8');
  assert.match(nshSkill, /\]\(\.\.\/bifang-rust-core\/SKILL\.md\)/u);
  assert.ok(!fs.existsSync(path.join(root, managed, 'skills/bifang-react-foundation')));
  assert.ok(!fs.existsSync(path.join(root, managed, appUpdateSkill)));
  fs.writeFileSync(manifest, currentManifest);
  fs.renameSync(skillBackup, packSkill);
  let product = path.join(root, 'Cargo.toml');
  const original = fs.readFileSync(product);
  failed(root, 'upgrade', /选择与现有 NSH 设置不同/u, ...packs, '--select', 'nsh.tray');
  const args = [...packs, '--select', 'nsh.core-review'];
  const upgrade = engine(root, 'upgrade', ...args);
  assert.deepEqual(upgrade.addedCapabilities, ['nsh.core-review', 'workflow.records']);
  assert.ok(upgrade.operations.some(item => item.path === appUpdateSkill + '/SKILL.md' && item.action === 'add'));
  assert.ok(upgrade.framework.files.some(item => item.path === 'AGENTS.md' && item.after === null));
  assert.ok(upgrade.operations.some(item => item.path.endsWith('/check_core_first.mjs') && item.action === 'add'));
  assert.ok(upgrade.operations.every(item => item.action !== 'remove'));
  failed(root, 'upgrade', /摘要不匹配/u, ...args, '--apply', 'wrong');
  assert.equal(fs.readFileSync(agents, 'utf8'), localRules);
  const applied = engine(root, 'upgrade', ...args, '--apply', upgrade.sha256);
  const member = applied.root;
  assert.equal(fs.existsSync(path.join(member, 'AGENTS.md')), false);
  assert.ok(assertRustAgents(root).includes(localRules));
  product = path.join(member, 'Cargo.toml');
  assert.equal(applied.verification.inventorySha256, upgrade.after);
  const patchHook = path.join(member, managed, 'skills/bifang-package-nsh/try-patches.mjs');
  const { patchFramework } = await import(pathToFileURL(patchHook));
  const series = path.join(scratch, 'framework-patches.json');
  fs.writeFileSync(path.join(scratch, 'source.patch'), 'metadata fixture');
  fs.writeFileSync(series, JSON.stringify({ schemaVersion: 1, patches: [{
    id: 'sample', component: 'fixture', sourceRevision: patchFramework.revision,
    supportedVersions: [patchFramework.version], file: 'source.patch', dependsOn: [],
    sha256: createHash('sha256').update('metadata fixture').digest('hex'), targets: ['macos', 'android'],
    verification: 'check', reason: 'test', retirementCondition: 'fixed',
  }] }));
  const inspect = [harness, 'patch', 'check', '--root', member, ...packs,
    '--capability', 'nsh.package', '--request', series, '--target'];
  const checked = JSON.parse(command(scratch, process.execPath, [...inspect, 'macos']));
  assert.equal(checked.status, 'metadata-only');
  const unsupported = invoke(scratch, process.execPath, [...inspect, 'android']);
  assert.notEqual(unsupported.status, 0);
  assert.match(unsupported.stderr, /项目未启用该补丁目标/u);
  assert.ok(applied.verification.skills.includes('nsh.app-update'));
  assert.ok(applied.verification.skills.includes('rust.core-review'));
  assert.ok(applied.verification.adapters.some(item => item.capability === 'nsh.adapter' && item.status === 'structure-verified'));
  assert.ok(applied.verification.managedScripts.some(item => item.script === 'dev:desktop' &&
    item.entry.endsWith('check_nsh_toolchain.mjs')));
  for (const filename of ['bifang-nsh-file-operations/SKILL.md', 'bifang-rust-file-operations/SKILL.md',
    'bifang-package-nsh/references/package-form.json', 'desktop-configure-git-commits/SKILL.md']) {
    assert.ok(fs.existsSync(path.join(member, managed, 'skills', filename)), filename);
  }
  const updateMap = fs.readFileSync(path.join(member, managed, 'SKILLS.md'), 'utf8');
  assert.match(updateMap, /`nsh\.app-update`[^\n]+skills\/bifang-nsh-app-update\/SKILL\.md/u);
  assert.ok(fs.existsSync(path.join(member, managed, appUpdateSkill, 'references/task-guides.json')));
  assert.equal(engine(member, 'verify', ...packs).inventorySha256, upgrade.after);
  // 迁入 framework 的共享库登记在工作区依赖表，core 门面只以 `.workspace = true` 引用。
  const migratedProduct = original.toString().replace('[workspace.dependencies]\n',
    '[workspace.dependencies]\nsample_nsh_domain = { path = "../framework/sample_nsh_domain" }\n');
  assert.equal(fs.readFileSync(product, 'utf8'), migratedProduct);
  assert.match(fs.readFileSync(path.join(member, 'sample_nsh_core/Cargo.toml'), 'utf8'), /^sample_nsh_domain\.workspace = true$/mu);

  const runtime = 'skills/desktop-add-nsh-adapter/assets/runtime/check_nsh_toolchain.mjs';
  const sourceRuntime = path.join(packs[1], 'bifang-skills-for-nsh', '.agents', runtime);
  const backup = path.join(scratch, 'removed-runtime.mjs');
  fs.renameSync(sourceRuntime, backup);
  const broken = engine(member, 'upgrade', ...packs);
  assert.ok(broken.operations.some(item => item.path === runtime && item.action === 'remove'));
  failed(member, 'upgrade', /已恢复原受管层[\s\S]+缺失的受管脚本/u, ...packs, '--apply', broken.sha256);
  assert.equal(engine(member, 'verify', ...packs).inventorySha256, upgrade.after);
  assert.equal(fs.existsSync(path.join(member, '.harness/bifang', runtime)), true);
  assert.ok(!fs.existsSync(path.join(member, '.harness/.bifang-write-lock')));
  assert.equal(fs.readFileSync(product, 'utf8'), migratedProduct);
  fs.renameSync(backup, sourceRuntime);

  const edited = path.join(member, managed, 'SKILLS.md');
  fs.appendFileSync(edited, '\nLocal edit.\n');
  failed(member, 'upgrade', /受管层存在本地修改/u, ...packs);
  assert.match(fs.readFileSync(edited, 'utf8'), /Local edit/u);
});

test('legacy Rust adoption adds structure review instructions and preserves the project entry', t => {
  const { root, scratch, createArgs } = fixture(t, 'adoption_sample', 'nsh.desktop');
  const creation = engine(root, 'create', ...createArgs);
  engine(root, 'create', ...createArgs, '--apply');
  fs.renameSync(path.join(root, managed), path.join(scratch, 'prior-layer'));
  const agents = path.join(root, 'AGENTS.md');
  const localRules = 'Legacy entry with local rules.\n\nFollow the local review conventions.\n';
  fs.writeFileSync(agents, 'Legacy entry with local rules.\n');
  const argv = ['--adopt', '--select', 'nsh.desktop'];
  const stale = engine(root, 'upgrade', ...argv);
  fs.writeFileSync(agents, localRules);
  failed(root, 'upgrade', /摘要不匹配/u, ...argv, '--apply', stale.sha256);
  const preview = engine(root, 'upgrade', ...argv);
  assert.equal(preview.before, null);
  assert.ok(preview.framework.files.some(item => item.path === 'AGENTS.md' && item.after === null));
  assert.equal(fs.readFileSync(agents, 'utf8'), localRules);
  const applied = engine(root, 'upgrade', ...argv, '--apply', preview.sha256);
  assert.equal(fs.existsSync(path.join(applied.root, 'AGENTS.md')), false);
  const instructions = assertRustAgents(root);
  assert.ok(instructions.includes(localRules));
  assert.ok(instructions.includes(path.basename(applied.root) + '/AGENTS.md'));
  const repeat = engine(applied.root, 'upgrade');
  engine(applied.root, 'upgrade', '--apply', repeat.sha256);
  assert.equal(assertRustAgents(root), instructions);
  const localRoot = path.join(applied.root, managed);
  const index = fs.readFileSync(path.join(localRoot, 'SKILLS.md'), 'utf8');
  const workflow = fs.readFileSync(path.join(localRoot, 'WORKFLOWS.md'), 'utf8');
  for (const role of creation.retainedRoles) {
    const entry = `skills/bifang-role-${role}/SKILL.md`;
    assert.ok(index.includes(`](${entry})`));
    assert.ok(workflow.includes(`](./${entry})`));
    const skill = path.join(localRoot, entry);
    for (const [, link] of fs.readFileSync(skill, 'utf8').matchAll(/\]\(([^()\s]+)\)/gu)) {
      assert.ok(fs.existsSync(path.resolve(path.dirname(skill), link.split('#')[0])), link);
    }
  }
  assert.match(fs.readFileSync(path.join(localRoot, 'skills/bifang-role-developer/SKILL.md'), 'utf8'), /\]\(\.\.\/\.\.\/SKILLS\.md\)/u);
});

test('NSH support pages use the shared brand assets through project creation', t => {
  const projectId = 'nsh_support_sample';
  const { root, request, logo, createArgs } = fixture(t, projectId, 'nsh.desktop', 'nsh.about', 'nsh.sponsor');
  fs.writeFileSync(request, JSON.stringify({
    projectId, nameZh: '支持页示例', nameEn: 'Support Pages', owner: 'Test %{owner}', targetPlatforms: ['macos'],
    brandSupportRoot, ...logo,
  }));
  assert.equal(engine(root, 'create', ...createArgs, '--apply').status, 'created');
  assert.equal(engine(root, 'verify').evidence[0].capability, 'nsh.adapter');
  const installedBrand = path.join(managed, 'skills/bifang-ui-brand-support/assets/brand-support/media-manifest.json');
  assert.ok(fs.existsSync(path.join(root, installedBrand)));

  const read = name => fs.readFileSync(path.join(root, projectId + '_nsh', name), 'utf8');
  const app = read('App.tsx');
  const about = read('about.tsx');
  const sponsor = read('sponsor.tsx');
  const content = JSON.parse(read('locales/en.json'));
  assert.match(app, /\{page\(\) === "settings" &&/u);
  assert.match(app, /SponsorPage language=\{language\(\)\} availableWidth=\{Math\.max\(0, windowSize\(\)\.width - \(narrow\(\) \? 0 : Number\(sidebarWidth\(\)\)\)/u);
  assert.equal(content['about.owner'], undefined);
  assert.match(about, /const owner = "Test %\{owner\}"/u);
  for (const key of ['contact', 'contactDetail', 'releaseNotes']) assert.equal(typeof content['about.' + key], 'string');
  assert.equal(Object.keys(content).filter(key => key.startsWith('about.disclaimerItems.')).length, 3);
  assert.match(about, /"about\.releaseNotes"/u);
  assert.equal(typeof JSON.parse(read('locales/zh.json'))['about.releaseNotes'], 'string');
  assert.doesNotMatch(about, /CONTENT_ZH|CONTENT_EN/u);
  assert.doesNotMatch(sponsor, /const copy|\[props\.language\]/u);
  assert.match(about, /labels\(\)\.disclaimerItems\.map/u);
  assert.match(sponsor, /props\.availableWidth|tokens\.sponsorCardMinWidth \* 3|backgroundImage|paymentImageSize/u);
  assert.doesNotMatch(read('desktop.tsx'), /__AUTOSTART_IMPORT__|__[A-Z][A-Z_]+__/u);
});

test('dev may record source-bound evidence when it is supplied for the Git baseline', t => {
  const { root, scratch, createArgs } = fixture(t, 'sealed_sample', 'tauri.adapter');
  engine(root, 'create', ...createArgs, '--apply');
  const snapshot = engine(root, 'verify', '--snapshot');
  const file = path.join(scratch, 'evidence.txt');
  fs.writeFileSync(file, 'Test fixture to exercise the evidence gate.\n');
  const sha256 = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const request = path.join(scratch, 'evidence.json');
  const checks = [{ capability: 'tauri.adapter', kind: 'tests', file, sha256, summary: 'Fixture tests' }];
  fs.writeFileSync(request, JSON.stringify({ sourceSha256: snapshot.sourceSha256, checks }));
  failed(root, 'finalize', /缺少初始化证据：tauri\.adapter:native/u, '--evidence', request);
  assert.ok(!fs.existsSync(path.join(root, '.git')));
  checks.push({ ...checks[0], kind: 'native', summary: 'Fixture host observation' });
  fs.writeFileSync(request, JSON.stringify({ sourceSha256: snapshot.sourceSha256, checks }));
  const preview = engine(root, 'finalize', '--evidence', request);
  assert.equal(preview.status, 'preview');
  const readme = path.join(root, 'README.md');
  const source = fs.readFileSync(readme);
  fs.appendFileSync(readme, '\nChanged after evidence.\n');
  failed(root, 'finalize', /未绑定当前源码/u, '--evidence', request, '--apply', preview.sha256);
  assert.ok(!fs.existsSync(path.join(root, '.git')));

  fs.writeFileSync(readme, source);
  const config = path.join(scratch, 'git-config');
  fs.writeFileSync(config, '[commit]\n\tgpgsign = false\n');
  const args = [harness, 'finalize', '--root', root, '--evidence', request, '--apply', preview.sha256,
    '--fallback-username', 'lifecycle-fixture'];
  const result = invoke(scratch, process.execPath, args, {
    env: { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' },
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  const finalized = JSON.parse(result.stdout);
  assert.equal(finalized.status, 'finalized');
  assert.equal(finalized.evidence, 'recorded');
  assert.equal(command(root, 'git', ['rev-parse', 'HEAD']), finalized.head);
  assert.equal(command(root, 'git', ['rev-list', '--count', 'HEAD']), '1');
  assert.equal(command(root, 'git', ['config', '--local', 'commit.template']),
    path.join(root, '.git/harness/meaningful-commit-template.txt'));
  assert.equal(command(root, 'git', ['status', '--porcelain']), '');
});

test('a pinned release workflow can publish only its channel and its tag', async () => {
  const calls = [];
  const host = releaseStateHost(() => ({ publish: (...args) => calls.push(args) }));
  const driver = await host.releaseGit({}, '/unused', 'test');
  driver.publish('origin', 'master', 'test', 'v1.0.0-test', 'head', { includeBranch: true });
  assert.deepEqual(calls, [['origin', 'master', 'test', 'v1.0.0-test', 'head', { includeBranch: false }]]);
  for (const [branch, channel] of [['topic', 'test'], ['main', 'master'], ['main', 'member/test'], ['master', 'beta']]) {
    assert.throws(() => driver.publish('origin', branch, channel, 'v1.0.0-test', 'head'), /必须从 main 或 master/u);
  }
  assert.equal(calls.length, 1);
});

test('release binds to the latest remote primary commit and synchronizes every release ref', t => {
  const { root, scratch, createArgs } = fixture(t, 'release_sample', 'tauri.adapter');
  engine(root, 'create', ...createArgs, '--apply');
  const git = (...args) => command(root, 'git', args);
  git('init', '--template=', '--initial-branch=main');
  git('config', 'user.name', 'Lifecycle Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  registerFixtureUnit(root);
  git('add', '--all');
  git('commit', '-m', 'chore: Initialize release fixture');
  const local = git('rev-parse', 'HEAD');
  const remote = path.join(scratch, 'remote.git');
  git('init', '--bare', '--template=', '--initial-branch=main', remote);
  git('remote', 'add', 'fixture', remote);
  const request = path.join(scratch, 'release.json');
  fs.writeFileSync(request, JSON.stringify({ remote: 'fixture', channel: 'release', date: '2026-11-29', gates: skipGates }));
  const args = ['--request', request];
  failed(root, 'release', /main 或 master/u, ...args);
  git('push', 'fixture', 'main');
  const first = engine(root, 'release', ...args);
  const peer = path.join(scratch, 'peer');
  git('clone', '--template=', remote, peer);
  fs.writeFileSync(path.join(peer, 'product.txt'), 'Remote source\n');
  git('-C', peer, 'add', 'product.txt');
  git('-C', peer, '-c', 'user.name=Peer', '-c', 'user.email=peer@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '-m', 'feat: Update remote source');
  git('-C', peer, 'push', 'origin', 'main');
  const changed = git('-C', peer, 'rev-parse', 'HEAD');
  git('switch', '-c', 'work/local');
  git('commit', '--allow-empty', '-m', 'Local-only work');
  const unpublished = git('rev-parse', 'HEAD');
  failed(root, 'release', /发布预览摘要不匹配/u, ...args, '--apply', first.sha256);
  assert.equal(git('rev-parse', 'main'), local);
  assert.equal(git('tag', '--list'), '');
  const preview = engine(root, 'release', ...args);
  const released = engine(root, 'release', ...args, '--apply', preview.sha256);
  assert.equal(released.status, 'released');
  assert.equal(released.release.sourceHead, changed);
  assert.equal(released.head, changed);
  assert.equal(released.release.tag, 'v0.1.0-20261129');
  assert.equal(released.verification.unit.results[0].passed, 1);
  for (const ref of ['refs/heads/main', 'refs/heads/release', 'refs/tags/v0.1.0-20261129']) {
    assert.equal(git('rev-parse', ref + '^{commit}'), changed);
    assert.equal(git('--git-dir', remote, 'rev-parse', ref + '^{commit}'), changed);
  }
  assert.equal(git('rev-parse', 'work/local'), unpublished);
  assert.equal(git('rev-parse', 'refs/remotes/fixture/main'), changed);
  assert.equal(git('status', '--porcelain'), '');
  assert.ok(!fs.existsSync(path.join(root, 'release-notes.json')));
  const replay = engine(root, 'release', ...args);
  assert.equal(engine(root, 'release', ...args, '--apply', replay.sha256).head, changed);
});

test('dev establishes a local baseline while test and push require nonempty unit passes', t => {
  const { root, scratch, createArgs } = fixture(t, 'staged_sample', 'tauri.adapter');
  engine(root, 'create', ...createArgs, '--apply');
  registerFixtureUnit(root);
  const unit = path.join(root, '.harness/phase.unit.mjs');
  const goodUnit = fs.readFileSync(unit);
  fs.writeFileSync(unit, 'import "node:test";\n');
  const gitConfig = path.join(scratch, 'git-config');
  fs.writeFileSync(gitConfig, '[commit]\n\tgpgsign = false\n');
  const baseline = engine(root, 'finalize');
  assert.equal(baseline.stage, 'dev');
  assert.equal(baseline.evidence, 'deferred');
  assert.equal(engine(root, 'verify').stage, 'dev');
  const applied = invoke(scratch, process.execPath, [harness, 'finalize', '--root', root, '--apply', baseline.sha256,
    '--fallback-username', 'lifecycle-fixture'], {
    env: { ...process.env, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1' },
  });
  assert.equal(applied.status, 0, applied.stderr);
  const git = (...args) => command(root, 'git', args);
  git('config', '--local', 'commit.gpgSign', 'false');
  git('init', '--bare', '--template=', path.join(scratch, 'remote.git'));
  git('remote', 'add', 'fixture', path.join(scratch, 'remote.git'));
  git('switch', '-c', 'work/unit');
  failed(root, 'test', /单元测试未报告非空通过结果/u);
  failed(root, 'push', /单元测试未报告非空通过结果/u, '--remote', 'fixture');
  assert.equal(git('ls-remote', 'fixture'), '');
  fs.writeFileSync(unit, goodUnit);
  git('add', '--all');
  git('commit', '-m', 'test: 添加通过的单元测试');
  assert.equal(engine(root, 'test').results[0].passed, 1);
  git('config', '--local', 'push.followTags', 'true');
  git('tag', '--no-sign', '-a', 'fixture-unreleased-tag', '-m', 'Fixture tag');
  // 提交前的 Rust 结构检查：用 deslop-please 替身覆盖新增问题阻断与存量基线放行。
  const tools = path.join(scratch, 'deslop-bin');
  fs.mkdirSync(tools);
  fs.writeFileSync(path.join(tools, 'deslop-please'), '#!/usr/bin/env node\nconst args = process.argv.slice(2);\n' +
    'if (args[0] === "--help") { console.log("usage: deslop-please [crate_or_mod] [--allow <path>]"); process.exit(0); }\n' +
    'if (process.env.DESLOP_FIXTURE_DEBT && !args.includes("--allow")) { console.error("error[module-cycle]: fixture"); process.exit(1); }\n' +
    'console.error("deslop-please: ok");\n', { mode: 0o755 });
  const deslop = extra => ({ env: { ...process.env, PATH: tools + path.delimiter + process.env.PATH, ...extra } });
  const pushArgs = [harness, ...engineArgs(['push', '--root', root, '--remote', 'fixture'])];
  if (process.platform === 'win32') {
    // Windows 不按 shebang 启动替身，避免调用本机工具而提前推送到空仓库。
    const preload = path.join(tools, 'deslop.cjs');
    fs.writeFileSync(preload, [
      "const child = require('node:child_process');",
      "const fixture = require('node:path').join(__dirname, 'deslop-please');",
      'const spawn = child.spawnSync;',
      "child.spawnSync = (file, args, options) => file === 'deslop-please'",
      '  ? spawn(process.execPath, [fixture, ...args], options) : spawn(file, args, options);',
      "require('node:module').syncBuiltinESMExports();",
    ].join('\n'));
    pushArgs.unshift('--require', preload);
  }
  const structural = invoke(path.dirname(root), process.execPath, pushArgs, deslop({ DESLOP_FIXTURE_DEBT: '1' }));
  assert.notEqual(structural.status, 0);
  assert.match(structural.stderr, /Rust 代码结构检查未通过[\s\S]*--update-allow deslop-allow\.txt[\s\S]*module-cycle/u);
  assert.equal(git('ls-remote', 'fixture'), '');
  fs.writeFileSync(path.join(root, 'deslop-allow.txt'), 'module-cycle fixture\n');
  git('add', 'deslop-allow.txt');
  git('commit', '-m', 'chore: 记录 Rust 结构存量基线');
  const pushedRun = invoke(path.dirname(root), process.execPath, pushArgs, deslop({ DESLOP_FIXTURE_DEBT: '1' }));
  assert.equal(pushedRun.status, 0, pushedRun.stderr);
  const pushed = JSON.parse(pushedRun.stdout);
  assert.deepEqual(pushed.structure, [{ directory: '.', command: 'deslop-please --allow deslop-allow.txt', allow: true, status: 'passed' }]);
  assert.equal(pushed.stage, 'test');
  assert.deepEqual(pushed.refs.map(item => item.ref), ['refs/heads/work/unit']);
  assert.equal(git('ls-remote', 'fixture'), pushed.head + '\trefs/heads/work/unit');
  for (const channel of ['test', 'beta', 'release']) {
    git('switch', '-c', channel);
    failed(root, 'push', /渠道通过 release 发布/u, '--remote', 'fixture');
  }
});

test('master-based beta validates review evidence bound to the release source', t => {
  const { root, scratch, createArgs } = fixture(t, 'beta_sample', 'tauri.adapter');
  engine(root, 'create', ...createArgs, '--apply');
  const { file: stageFile, stages } = registerFixtureUnit(root);
  stages.beta.e2e.push({ cwd: '.', command: 'node', args: ['.harness/source.e2e.mjs'] });
  fs.writeFileSync(stageFile, JSON.stringify(stages));
  fs.writeFileSync(path.join(root, '.harness/source.e2e.mjs'), 'import assert from "node:assert/strict";\n' +
    'assert.equal(process.env.BIFANG_STAGE, "beta");\nassert.deepEqual(JSON.parse(process.env.BIFANG_ARTIFACTS), []);\n');
  const git = (...args) => command(root, 'git', args);
  git('init', '--template=', '--initial-branch=master');
  git('config', 'user.name', 'Lifecycle Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('add', '--all');
  git('commit', '-m', 'chore: Initialize beta fixture');
  const head = git('rev-parse', 'HEAD');
  const remote = path.join(scratch, 'remote.git');
  git('init', '--bare', '--template=', '--initial-branch=master', remote);
  git('remote', 'add', 'origin', remote);
  git('push', 'origin', 'master');
  const request = path.join(scratch, 'beta.json');
  const args = ['--request', request];
  const data = { channel: 'beta', date: '2026-11-29', gates: skipGates };
  fs.writeFileSync(request, JSON.stringify({ ...data, branch: 'dev' }));
  failed(root, 'release', /main 或 master/u, ...args);
  for (const targetBranch of ['main', 'qa', 'portal/beta', 'release']) {
    fs.writeFileSync(request, JSON.stringify({ ...data, targetBranch }));
    failed(root, 'release', /targetBranch/u, ...args);
  }
  const file = path.join(scratch, 'review.md');
  const text = 'Reviewed changed behavior against the fixture contract.\n';
  fs.writeFileSync(file, text);
  const evidence = { file, sha256: createHash('sha256').update(text).digest('hex'),
    sourceHead: '0'.repeat(head.length), summary: 'Fixture semantic review' };
  const gates = { e2e: { enabled: true },
    semanticReview: { enabled: true, evidence } };
  fs.writeFileSync(request, JSON.stringify({ ...data, gates }));
  failed(root, 'release', /语义审查证据未绑定/u, ...args);
  evidence.sourceHead = head;
  fs.writeFileSync(request, JSON.stringify({ ...data, gates }));
  const preview = engine(root, 'release', ...args);
  fs.appendFileSync(file, 'Edited\n');
  failed(root, 'release', /语义审查证据文件缺失、为空或摘要不匹配/u, ...args, '--apply', preview.sha256);
  assert.equal(git('tag', '--list'), '');
  fs.writeFileSync(file, text);
  const released = engine(root, 'release', ...args, '--apply', preview.sha256);
  assert.equal(released.release.branch, 'master');
  assert.equal(released.release.channel, 'beta');
  assert.equal(released.release.tag, 'v0.1.0-beta.20261129');
  assert.equal(released.verification.unit.results[0].passed, 1);
  assert.deepEqual(released.verification.e2e, { status: 'passed', commands: 1 });
  assert.deepEqual(released.verification.semanticReview, { status: 'recorded' });
  assert.equal(released.release.gates.semanticReview.evidence.file, undefined);
  assert.equal(git('rev-parse', 'refs/heads/beta'), released.head);
});
