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
  for (const id of ['git', 'release', 'version', ...ids]) {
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
    for (const id of ['workflow.forms', 'version.project', 'git.commits', 'git.release', 'release.workflow', 'ui.identity']) {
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
      assert.match(fs.readFileSync(skill, 'utf8'), /https:\/\/github\.com\/BFTools3666\/bifang-skills-for-react\/blob\/(?:main|[a-f0-9]{40})\/\.agents\/skills\/bifang-react-foundation\/SKILL\.md/u);
      assert.ok(fs.existsSync(path.resolve(path.dirname(skill), '../bifang-react-foundation/SKILL.md')));
      assert.equal(JSON.parse(contents).name, id);
      assert.equal(result.initialized[0].serverMode, 'none');
      assert.equal(fs.existsSync(path.join(root, id, 'src/data/api/client/goTransport.ts')), false);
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
      assert.deepEqual(release.packageTargets, [{ capability: form.capability, targets: form.targets }]);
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
    assert.match(fs.readFileSync(path.join(directory, 'src/data/api/client/httpRuntime.ts'), 'utf8'), /fetch: requestGoTransport/u);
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
    /VITE_APP_ENV=beta\nVITE_API_BASE_URL=https:\/\/beta-api\.example\.invalid\/v1/u);
});

test('a combined release uses each adapter version and operations runs the selected packaging route', async t => {
  const { root, scratch, request, logo, createArgs } = fixture(t, 'combined_release', 'react-web.adapter', 'plasmo-extension.adapter');
  fs.writeFileSync(request, JSON.stringify({
    projectId: 'combined_release', nameZh: '组合发布', nameEn: 'Combined Release', owner: 'Test Owner',
    targetPlatforms: ['web', 'chrome-mv3', 'firefox-mv2'], ...logo,
  }));
  engine(root, 'create', ...createArgs, '--apply');
  const readForm = stage => JSON.parse(command(root, process.execPath, [harness, 'form', stage, '--root', root]));
  assert.deepEqual(readForm('package').forms.map(form => form.capability), ['plasmo-extension.package', 'react-web.build']);
  assert.deepEqual(readForm('release').selection, ['react-web.adapter', 'plasmo-extension.adapter']);
  assert.deepEqual(engine(root, 'version', '--expect', '0.1.0').sources, [
    { capability: 'plasmo-extension.adapter', version: '0.1.0' },
    { capability: 'react-web.adapter', version: '0.1.0' },
  ]);
  failed(root, 'version', /目标版本 0\.2\.0 不一致/u, '--expect', '0.2.0');
  assert.ok(!fs.existsSync(path.join(root, '.git')));
  const git = (...args) => command(root, 'git', args);
  fs.copyFileSync(resource('rust.core', 'assets/core-workspace/.gitignore'), path.join(root, '.gitignore'));
  git('init', '--template=', '--initial-branch=main');
  git('config', '--local', 'user.name', 'Lifecycle Fixture');
  git('config', '--local', 'user.email', 'fixture@example.invalid');
  git('config', '--local', 'commit.gpgSign', 'false');
  git('config', '--local', 'core.hooksPath', path.join(scratch, 'unused-hooks'));
  const release = path.join(scratch, 'release.json');
  const releaseRequest = {
    branch: 'main', channel: 'release', version: '0.1.0', date: '2026-11-29',
    notes: { featureOptimizations: [{ 'zh-CN': '增加 Web 页面', 'en-US': 'Added a web page' }] },
    gates: { ...skipGates, e2e: { enabled: true } },
    after: { action: 'package', capability: 'react-web.build', target: 'web' },
  };
  fs.writeFileSync(release, JSON.stringify(releaseRequest));
  const manifest = path.join(root, 'combined_release_extension/package.json');
  const original = fs.readFileSync(manifest);
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(original), version: '0.2.0' }));
  failed(root, 'version', /plasmo-extension\.adapter=0\.2\.0、react-web\.adapter=0\.1\.0/u);
  failed(root, 'release', /需要干净的工作区/u, '--request', release);
  git('add', '--all');
  git('commit', '-m', 'test: 记录适配器版本不一致的组合工程');
  failed(root, 'release', /发布版本须一致/u, '--request', release);
  fs.writeFileSync(manifest, original);
  const { file: stageFile, stages } = registerFixtureUnit(root);
  git('add', '--all');
  git('commit', '-m', 'chore: 初始化组合夹具');
  for (const member of ['combined_release_web', 'combined_release_extension']) {
    for (const stage of ['dev', 'test', 'beta', 'release']) {
      assert.match(git('show', 'HEAD:' + member + '/.env.' + stage), new RegExp('_APP_ENV=' + stage + '\\b', 'u'));
    }
  }

  fs.writeFileSync(release, JSON.stringify({ ...releaseRequest, after: { ...releaseRequest.after, target: 'linux' } }));
  failed(root, 'release', /打包表单未提供此 ship 目标：linux/u, '--request', release);
  assert.equal(git('tag', '--list'), '');
  assert.ok(!fs.existsSync(path.join(root, '.harness/release-context.json')));
  fs.writeFileSync(release, JSON.stringify(releaseRequest));
  failed(root, 'release', /登记 release\.e2e 命令/u, '--request', release);
  stages.release.e2e.push({ cwd: '.', command: 'node', args: ['.harness/phase.e2e.mjs'] });
  fs.writeFileSync(stageFile, JSON.stringify(stages));
  fs.writeFileSync(path.join(root, '.harness/phase.e2e.mjs'),
    'import assert from "node:assert/strict";\nimport fs from "node:fs";\n' +
    'assert.equal(process.env.BIFANG_STAGE, "release");\n' +
    'const [artifact] = JSON.parse(process.env.BIFANG_ARTIFACTS);\n' +
    'assert.ok(artifact.includes(".pending-"));\n' +
    'assert.equal(fs.readFileSync(artifact, "utf8"), "<h1>Fixture</h1>");\n');
  git('add', '--all');
  git('commit', '-m', 'test: 登记组合夹具验收');

  const preview = engine(root, 'release', '--request', release);
  assert.equal(preview.nextRole, undefined);
  const released = engine(root, 'release', '--request', release, '--apply', preview.sha256);
  assert.equal(released.status, 'released');
  assert.equal(released.nextRole, 'operations');
  const ship = engine(root, 'ship');
  assert.deepEqual(engine(root, 'build'), ship);
  assert.equal(ship.route.cwd, path.join(root, 'combined_release_web'));
  assert.deepEqual(ship.route.args, ['run', 'build']);
  assert.equal(ship.route.target, 'web');
  assert.equal(path.basename(ship.route.skill), 'SKILL.md');
  assert.equal(path.basename(ship.route.form), 'package-form.json');
  assert.equal(ship.nextRole, undefined);
  assert.ok(!fs.existsSync(ship.route.artifact));

  const catalog = testCatalog();
  const script = path.join(scratch, 'package.cjs');
  const artifact = path.join(scratch, 'index.html');
  const hook = path.join(scratch, 'ship.mjs');
  fs.writeFileSync(hook, 'export function ship({ root }) {\n' +
    '  return { cwd: root, command: process.execPath, args: ' + JSON.stringify([script, artifact]) + ' };\n}\n' +
    'export function collectArtifacts({ stdout }) { return [stdout.split("\\n")[0]]; }\n');
  catalog.capabilities.get('react-web.build').hooks.ship = hook;
  const planned = await shipRelease({ catalog, values: { root } });
  const values = { root, apply: planned.sha256 };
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
  assert.equal(path.dirname(shipped.manifest), path.dirname(path.dirname(shipped.artifacts[0])));
  const collected = JSON.parse(fs.readFileSync(shipped.manifest));
  assert.equal(collected.releaseHead, released.head);
  assert.equal(collected.tag, released.release.tag);
  assert.equal(collected.artifacts[0].source, artifact);
  assert.equal(collected.artifacts[0].sha256, createHash('sha256').update('<h1>Fixture</h1>').digest('hex'));
  assert.deepEqual(collected.verification, shipped.verification);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(shipped.output.length, 8000);
  assert.equal(fs.readFileSync(shipped.artifacts[0], 'utf8'), '<h1>Fixture</h1>');

  // An older release pack offers the same validated preview, but owned its build step.
  const releaseSkill = catalog.capabilities.get('release.workflow');
  const oldSkill = path.join(scratch, 'old-release');
  fs.mkdirSync(path.join(oldSkill, 'scripts'), { recursive: true });
  const workflow = pathToFileURL(path.join(path.dirname(releaseSkill.skill), 'scripts/release-workflow.mjs')).href;
  fs.writeFileSync(path.join(oldSkill, 'scripts/release-workflow.mjs'),
    'import { createReleaseWorkflow as current } from ' + JSON.stringify(workflow) + ';\n' +
    'export function createReleaseWorkflow(host) { const api = current(host); return {\n' +
    '  shipRelease(input) { if (input.values.apply) throw Error("legacy pack executed the build");\n' +
    '    return api.shipRelease(input); } }; }\n');
  releaseSkill.skill = path.join(oldSkill, 'SKILL.md');
  await assert.rejects(prepareRelease({ catalog, values: { root, request: release } }), /工程记录归档.*upgrade/u);
  const legacy = await shipRelease({ catalog, values });
  assert.equal(legacy.status, 'package-command-completed');
  assert.notEqual(legacy.manifest, shipped.manifest);
  assert.equal(JSON.parse(fs.readFileSync(legacy.manifest)).artifacts[0].sha256, collected.artifacts[0].sha256);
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
    'rust.core', 'rust.dependency-review', 'react.foundation']) {
    assert.ok(preview.retainedSkills.includes(capability));
  }
  assert.ok(!preview.retainedSkills.includes('rust.migration'));
  assert.ok(!fs.existsSync(root));
  const result = engine(root, 'create', ...packs, ...createArgs, '--apply');
  assert.equal(result.status, 'created');
  assert.equal(engine(root, 'verify', ...packs).inventorySha256, preview.inventorySha256);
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
  assert.match(cargoManifest, /^tauri = "~2\.13\.0"$/mu);
  assert.match(cargoManifest, /^tauri-plugin-dialog = \{ version = "2\.8\.4", default-features = false, features = \["xdg-portal"\] \}$/mu);
  assert.equal(frontendManifest.dependencies['@tauri-apps/api'], '>=2.13.0 <2.14.0');
  assert.equal(frontendManifest.devDependencies['@tauri-apps/cli'], '>=2.13.0 <2.14.0');
  assert.deepEqual(tauriConfig.bundle.linux.deb.depends, ['xdg-desktop-portal', 'zenity']);
  assert.match(fs.readFileSync(path.join(root, 'docs/GUI_APP_PROFILE.md'), 'utf8'), /^deep_link: enabled$/mu);
  const native = fs.readFileSync(path.join(root, 'sample_tauri_gui/src-tauri/src/lib.rs'), 'utf8');
  assert.match(native, /sample_tauri_core::scaffold_status\(\)/u);
  assert.match(native, /tauri_plugin_single_instance::init[\s\S]+tauri_plugin_deep_link::init/u);
  assert.ok(!fs.existsSync(path.join(root, managed, 'skills/desktop-add-nsh-adapter')));
  assert.ok(!fs.existsSync(path.join(root, managed, 'skills/desktop-add-gui-adapter/assets/workspace')));
  const index = fs.readFileSync(path.join(root, managed, 'SKILLS.md'), 'utf8');
  assert.match(index, /`tauri\.list-view`[^\n]+skills\/desktop-implement-list-view\/SKILL\.md/u);
  const tauriSkill = fs.readFileSync(path.join(root, managed, 'skills/desktop-add-gui-adapter/SKILL.md'), 'utf8');
  assert.match(tauriSkill, /https:\/\/github\.com\/BFTools3666\/bifang-skills-for-react\/blob\/(?:main|[a-f0-9]{40})\/\.agents\/skills\/bifang-react-foundation\/SKILL\.md/u);
  assert.match(tauriSkill, /https:\/\/github\.com\/BFTools3666\/bifang-skills-for-rust\/blob\/(?:main|[a-f0-9]{40})\/\.agents\/skills\/bifang-rust-core\/SKILL\.md/u);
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
  assert.match(fs.readFileSync(path.join(root, 'docs/GUI_APP_PROFILE.md'), 'utf8'), /^deep_link: enabled$/mu);
  failed(root, 'create', /目标必须为空/u, ...packs, ...createArgs, '--apply');
});

test('an unsupported initialization leaves the destination untouched', t => {
  const { root, createArgs } = fixture(t, 'unsupported_tauri', 'tauri.autostart');
  failed(root, 'create', /补齐自动接线：autostart/u, ...createArgs, '--apply');
  assert.ok(!fs.existsSync(root));
});

test('NSH upgrades preserve prior choices and verify the adapters and installed runtime', t => {
  const { root, scratch, createArgs } = fixture(t, 'sample_nsh',
    'nsh.desktop', 'nsh.single-instance', 'nsh.deep-link', 'nsh.package', 'nsh.file-operations');
  const packs = standalonePacks(scratch, 'nsh', 'rust');
  const created = engine(root, 'create', ...packs, ...createArgs, '--apply');
  assert.equal(created.status, 'created');
  assert.deepEqual(created.initialized.map(item => item.capability), ['nsh.rust-core', 'nsh.adapter']);
  const runner = path.join(root, managed, 'skills/desktop-add-nsh-adapter/assets/runtime/run_scoped_tests.mjs');
  assert.match(invoke(root, process.execPath, [runner, 'rust']).stderr, /Rust 定向测试要求/u);
  const nshSkill = fs.readFileSync(path.join(root, managed, 'skills/desktop-add-nsh-adapter/SKILL.md'), 'utf8');
  assert.match(nshSkill, /https:\/\/github\.com\/BFTools3666\/bifang-skills-for-rust\/blob\/(?:main|[a-f0-9]{40})\/\.agents\/skills\/bifang-rust-core\/SKILL\.md/u);
  assert.ok(!fs.existsSync(path.join(root, managed, 'skills/bifang-react-foundation')));
  let product = path.join(root, 'Cargo.toml');
  const original = fs.readFileSync(product);
  failed(root, 'upgrade', /选择与现有 NSH 设置不同/u, ...packs, '--select', 'nsh.tray');
  const args = [...packs, '--select', 'nsh.core-review'];
  const upgrade = engine(root, 'upgrade', ...args);
  assert.deepEqual(upgrade.addedCapabilities, ['nsh.core-review', 'workflow.records']);
  assert.ok(upgrade.operations.some(item => item.path.endsWith('/check_core_first.mjs') && item.action === 'add'));
  assert.ok(upgrade.operations.every(item => item.action !== 'remove'));
  failed(root, 'upgrade', /摘要不匹配/u, ...args, '--apply', 'wrong');
  const applied = engine(root, 'upgrade', ...args, '--apply', upgrade.sha256);
  const member = applied.root;
  product = path.join(member, 'Cargo.toml');
  assert.equal(applied.verification.inventorySha256, upgrade.after);
  assert.ok(applied.verification.skills.includes('rust.core-review'));
  assert.ok(applied.verification.adapters.some(item => item.capability === 'nsh.adapter' && item.status === 'structure-verified'));
  assert.ok(applied.verification.managedScripts.some(item => item.script === 'dev:desktop' &&
    item.entry.endsWith('check_nsh_toolchain.mjs')));
  for (const filename of ['bifang-nsh-file-operations/SKILL.md', 'bifang-rust-file-operations/SKILL.md',
    'bifang-package-nsh/references/package-form.json', 'desktop-configure-git-commits/SKILL.md']) {
    assert.ok(fs.existsSync(path.join(member, managed, 'skills', filename)), filename);
  }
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

test('legacy adoption installs locally linked roles and preserves the project entry', t => {
  const { root, scratch, createArgs } = fixture(t, 'adoption_sample', 'nsh.desktop');
  const creation = engine(root, 'create', ...createArgs);
  engine(root, 'create', ...createArgs, '--apply');
  fs.renameSync(path.join(root, managed), path.join(scratch, 'prior-layer'));
  const agents = path.join(root, 'AGENTS.md');
  fs.writeFileSync(agents, 'Legacy entry with local rules.\n');
  const argv = ['--adopt', '--select', 'nsh.desktop'];
  const preview = engine(root, 'upgrade', ...argv);
  assert.equal(preview.before, null);
  const applied = engine(root, 'upgrade', ...argv, '--apply', preview.sha256);
  assert.equal(fs.readFileSync(path.join(applied.root, 'AGENTS.md'), 'utf8'), 'Legacy entry with local rules.\n');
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
    projectId, nameZh: '支持页示例', nameEn: 'Support Pages', owner: 'Test Owner', targetPlatforms: ['macos'],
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
  assert.equal(content['about.owner'], 'Test Owner');
  for (const key of ['contact', 'contactDetail', 'releaseNotes']) assert.equal(typeof content['about.' + key], 'string');
  assert.equal(Object.keys(content).filter(key => key.startsWith('about.disclaimerItems.')).length, 3);
  assert.match(about, /tr\(props\.language, "about\.releaseNotes"\)/u);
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

test('release binds notes to a local source commit and independently verifies pushed refs', t => {
  const { root, scratch, createArgs } = fixture(t, 'release_sample', 'tauri.adapter');
  engine(root, 'create', ...createArgs, '--apply');
  const git = (...args) => command(root, 'git', args);
  git('init', '--template=', '--initial-branch=main');
  git('config', '--local', 'user.name', 'Lifecycle Fixture');
  git('config', '--local', 'user.email', 'fixture@example.invalid');
  git('config', '--local', 'commit.gpgSign', 'false');
  git('config', '--local', 'core.hooksPath', path.join(scratch, 'unused-hooks'));
  registerFixtureUnit(root);
  git('add', '--all');
  git('commit', '-m', 'chore: 初始化隔离夹具');
  const remote = path.join(scratch, 'remote.git');
  git('init', '--bare', '--template=', '--initial-branch=main', remote);
  git('remote', 'add', 'fixture', remote);
  const request = path.join(scratch, 'release.json');
  const data = {
    version: '9.0.0', branch: 'main', date: '2026-11-29', channel: 'release',
    notes: { featureOptimizations: [{ 'zh-CN': '增加工作区状态', 'en-US': 'Added workspace status' }] },
    gates: skipGates,
    after: { action: 'push', remote: 'fixture' },
  };
  fs.writeFileSync(request, JSON.stringify(data));
  failed(root, 'release', /先更新项目版本/u, '--request', request);
  data.version = '0.1.0';
  fs.writeFileSync(request, JSON.stringify(data));
  const first = engine(root, 'release', '--request', request);
  fs.writeFileSync(path.join(root, 'product.txt'), 'Source commit after first preview\n');
  git('add', 'product.txt');
  git('commit', '-m', 'feat: 更新测试源');
  failed(root, 'release', /发布预览摘要不匹配/u, '--request', request, '--apply', first.sha256);
  assert.ok(!fs.existsSync(path.join(root, 'release-notes.json')));
  const preview = engine(root, 'release', '--request', request);
  const released = engine(root, 'release', '--request', request, '--apply', preview.sha256);
  assert.equal(released.status, 'released');
  assert.equal(git('rev-parse', 'HEAD'), released.head);
  assert.equal(git('rev-parse', released.release.tag), released.head);
  assert.equal(git('ls-remote', 'fixture'), '');
  assert.equal(engine(root, 'release', '--request', request, '--apply', preview.sha256).head, released.head);

  const ship = engine(root, 'ship');
  const shipped = engine(root, 'ship', '--apply', ship.sha256);
  assert.equal(shipped.status, 'refs-verified');
  assert.equal(shipped.nextRole, undefined);
  assert.equal(shipped.verification.unit.results[0].passed, 1);
  assert.deepEqual(shipped.verification.e2e, { status: 'skipped' });
  assert.deepEqual(shipped.refs.map(item => item.ref), ['refs/heads/release', 'refs/tags/v0.1.0-20261129']);
  assert.equal(git('ls-remote', 'fixture', 'refs/heads/main'), '');
  assert.equal(git('rev-parse', 'refs/heads/release'), released.head);
  assert.ok(shipped.refs.every(item => item.actual === released.head));
  assert.equal(git('status', '--porcelain'), '');
  const context = path.join(root, '.harness/release-context.json');
  for (const obsolete of [{ branch: 'topic' }, { channelRef: 'main' }, { channelRef: 'portal/release' }]) {
    fs.writeFileSync(context, JSON.stringify({ ...released.release, ...obsolete }));
    failed(root, 'ship', /必须从 main 或 master 到/u);
  }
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
  const blocked = engine(root, 'push', '--remote', 'fixture');
  failed(root, 'push', /单元测试未报告非空通过结果/u, '--remote', 'fixture', '--apply', blocked.sha256);
  assert.equal(git('ls-remote', 'fixture'), '');
  fs.writeFileSync(unit, goodUnit);
  git('add', '--all');
  git('commit', '-m', 'test: 添加通过的单元测试');
  assert.equal(engine(root, 'test').results[0].passed, 1);
  git('config', '--local', 'push.followTags', 'true');
  git('tag', '--no-sign', '-a', 'fixture-unreleased-tag', '-m', 'Fixture tag');
  const push = engine(root, 'push', '--remote', 'fixture');
  assert.equal(push.stage, 'test');
  const pushed = engine(root, 'push', '--remote', 'fixture', '--apply', push.sha256);
  assert.deepEqual(pushed.refs.map(item => item.ref), ['refs/heads/work/unit']);
  assert.equal(git('ls-remote', 'fixture'), pushed.head + '\trefs/heads/work/unit');
  for (const channel of ['test', 'beta', 'release']) {
    git('switch', '-c', channel);
    failed(root, 'push', /渠道从 release 与 ship 发布/u, '--remote', 'fixture');
  }
});

test('local beta requires explicit gate choices and validates semantic evidence against source', t => {
  const { root, scratch, createArgs } = fixture(t, 'beta_sample', 'tauri.adapter');
  engine(root, 'create', ...createArgs, '--apply');
  registerFixtureUnit(root);
  const git = (...args) => command(root, 'git', args);
  git('init', '--template=', '--initial-branch=dev');
  git('config', 'user.name', 'Lifecycle Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'commit.gpgSign', 'false');
  git('config', 'tag.gpgSign', 'false');
  git('config', 'core.hooksPath', path.join(scratch, 'unused-hooks'));
  git('add', '--all');
  git('commit', '-m', 'chore: 初始化 beta 夹具');
  const head = git('rev-parse', 'HEAD');
  const request = path.join(scratch, 'beta.json');
  const data = { branch: 'dev', channel: 'beta', version: '0.1.0', date: '2026-11-29',
    notes: { bugFixes: [{ 'zh-CN': '修复示例', 'en-US': 'Fixed the fixture' }] }, after: { action: 'none' } };
  fs.writeFileSync(request, JSON.stringify(data));
  failed(root, 'release', /main 或 master/u, '--request', request);
  data.branch = 'master';
  fs.writeFileSync(request, JSON.stringify({ ...data, gates: skipGates }));
  failed(root, 'release', /切换到本次已确认的分支/u, '--request', request);
  git('switch', '--detach', 'HEAD');
  failed(root, 'release', /切换到 Git 工作分支/u, '--request', request);
  git('switch', '-c', 'master');
  for (const targetBranch of ['main', 'qa', 'portal/beta', 'release']) {
    fs.writeFileSync(request, JSON.stringify({ ...data, targetBranch, gates: skipGates }));
    failed(root, 'release', /targetBranch/u, '--request', request);
  }
  fs.writeFileSync(request, JSON.stringify(data));
  failed(root, 'release', /gates 应为 JSON 对象/u, '--request', request);
  const file = path.join(scratch, 'review.md');
  fs.writeFileSync(file, 'Reviewed changed behavior against the fixture contract.\n');
  const evidence = { file, sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
    sourceHead: '0'.repeat(head.length), summary: 'Fixture semantic review' };
  const gates = { e2e: { enabled: false, reason: 'Fixture', risk: 'Native UI unverified' },
    semanticReview: { enabled: true, evidence } };
  fs.writeFileSync(request, JSON.stringify({ ...data, gates }));
  failed(root, 'release', /语义审查证据未绑定/u, '--request', request);
  evidence.sourceHead = head;
  fs.writeFileSync(request, JSON.stringify({ ...data, gates }));
  git('switch', '-c', 'beta');
  git('commit', '--allow-empty', '-m', 'test: 渠道独立提交');
  const divergent = git('rev-parse', 'HEAD');
  git('switch', 'master');
  failed(root, 'release', /渠道分支无法快进/u, '--request', request);
  assert.equal(git('rev-parse', 'refs/heads/beta'), divergent);
  assert.equal(git('tag', '--list'), '');
  git('branch', '-D', 'beta');
  const preview = engine(root, 'release', '--request', request);
  const previous = fs.readFileSync(file);
  fs.appendFileSync(file, '\nEdited\n');
  failed(root, 'release', /语义审查证据文件缺失、为空或摘要不匹配/u, '--request', request, '--apply', preview.sha256);
  assert.equal(git('tag', '--list'), '');
  fs.writeFileSync(file, previous);
  const released = engine(root, 'release', '--request', request, '--apply', preview.sha256);
  assert.equal(released.release.channel, 'beta');
  assert.equal(released.release.tag, 'v0.1.0-beta.20261129');
  assert.equal(released.verification.unit.results[0].passed, 1);
  assert.deepEqual(released.verification.semanticReview, { status: 'recorded' });
  assert.equal(released.release.gates.e2e.risk, 'Native UI unverified');
  assert.equal(released.release.gates.semanticReview.evidence.file, undefined);
  assert.equal(git('rev-parse', 'refs/heads/beta'), released.head);
  fs.writeFileSync(request, JSON.stringify({ ...data, channel: 'test', targetBranch: 'test', gates: skipGates }));
  const testPreview = engine(root, 'release', '--request', request);
  const testRelease = engine(root, 'release', '--request', request, '--apply', testPreview.sha256);
  assert.equal(testRelease.release.tag, 'v0.1.0-test.20261129');
  assert.equal(git('rev-parse', 'refs/heads/test'), testRelease.head);
  fs.writeFileSync(request, JSON.stringify({ ...data, channel: 'release', gates: skipGates }));
  const promoted = engine(root, 'release', '--request', request);
  assert.equal(engine(root, 'release', '--request', request, '--apply', promoted.sha256).release.tag, 'v0.1.0-20261129');
});

test('version bump is tested before commit, rolls back failed gates, and replays the same release', t => {
  const { root, scratch, request, createArgs } = fixture(t, 'versioned_web', 'react-web.adapter');
  const web = JSON.parse(fs.readFileSync(request));
  web.targetPlatforms = ['web'];
  web.adapterOptions = { 'react-web': { serverMode: 'none' } };
  fs.writeFileSync(request, JSON.stringify(web));
  engine(root, 'create', ...createArgs, '--apply');
  const git = (...args) => command(root, 'git', args);
  git('init', '--template=', '--initial-branch=main');
  git('config', 'user.name', '版本回归');
  git('config', 'user.email', 'release@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'tag.gpgsign', 'false');
  git('config', 'core.hooksPath', path.join(scratch, 'unused-hooks'));
  registerFixtureUnit(root);
  const blocked = path.join(scratch, 'gate-failed');
  fs.writeFileSync(path.join(root, '.harness/phase.unit.mjs'), [
    'import assert from "node:assert/strict";',
    'import test from "node:test";',
    'import fs from "node:fs";',
    'test("units see the new version before commit", () => {',
    '  assert.equal(JSON.parse(fs.readFileSync("versioned_web_web/package.json")).version, "0.1.1");',
    '  assert.equal(fs.existsSync(' + JSON.stringify(blocked) + '), false);',
    '});',
  ].join('\n'));
  git('add', '--all'); git('commit', '-m', 'chore: 建立基线');
  git('tag', 'v0.1.0');
  fs.writeFileSync(path.join(root, 'bug.txt'), '修正');
  git('add', 'bug.txt'); git('commit', '-m', 'fix: 修正结果');
  const source = git('rev-parse', 'HEAD');
  const releaseRequest = path.join(scratch, 'release.json');
  fs.writeFileSync(releaseRequest, JSON.stringify({ branch: 'main', channel: 'release', date: '2026-12-01',
    notes: { bugFixes: [{ 'zh-CN': '修正结果', 'en-US': 'Corrected results' }] }, gates: skipGates, after: { action: 'none' } }));
  const args = ['--request', releaseRequest];
  const preview = engine(root, 'release', ...args);
  assert.equal(preview.versionPlan.expectedVersion, '0.1.1');
  assert.ok(preview.release.versionFiles.some(item => item.path === 'versioned_web_web/package.json'));
  const product = () => JSON.parse(fs.readFileSync(path.join(root, 'versioned_web_web/package.json'))).version;
  assert.equal(product(), '0.1.0');
  fs.writeFileSync(blocked, '');
  const result = invoke(scratch, process.execPath, [harness, 'release', '--root', root, ...args, '--apply', preview.sha256]);
  assert.notEqual(result.status, 0);
  assert.equal(git('rev-parse', 'HEAD'), source);
  assert.equal(git('tag', '--list'), 'v0.1.0');
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(product(), '0.1.0');
  fs.unlinkSync(blocked);
  const released = engine(root, 'release', ...args, '--apply', preview.sha256);
  assert.equal(product(), '0.1.1');
  assert.equal(released.status, 'released');
  assert.equal(git('rev-parse', 'HEAD^'), source);
  const replay = engine(root, 'release', ...args, '--apply', preview.sha256);
  assert.equal(replay.head, released.head);
  assert.equal(git('status', '--porcelain'), '');
});
