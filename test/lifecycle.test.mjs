import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readCatalog } from '../scripts/catalog.mjs';
import { shipRelease } from '../scripts/release-lifecycle.mjs';

const harness = fileURLToPath(new URL('../scripts/harness.mjs', import.meta.url));
const brandSupportRoot = fileURLToPath(new URL('../.agents/skills/bifang-ui-brand-support/assets/brand-support/', import.meta.url));
const managed = '.harness/bifang';
const selections = (...ids) => ids.flatMap(id => ['--select', id]);

function invoke(root, command, args, options = {}) {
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

function fixture(t, id, ...chosen) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-lifecycle-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, id);
  const request = path.join(scratch, 'request.json');
  fs.writeFileSync(request, JSON.stringify({
    projectId: id, nameZh: '中性流程夹具', nameEn: 'Lifecycle Fixture', owner: 'Test Owner',
    targetPlatforms: ['macos'],
  }));
  return { root, scratch, request, createArgs: ['--request', request, ...selections(...chosen)] };
}

function standalonePacks(scratch, ...ids) {
  const directory = path.join(scratch, 'packs');
  for (const id of ids) {
    const folder = 'bifang-skills-for-' + id;
    const source = fileURLToPath(new URL('../../' + folder, import.meta.url));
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
    const { root, scratch, request, createArgs } = fixture(t, projectId, adapter);
    fs.writeFileSync(request, JSON.stringify({
      projectId, nameZh: '毕方验收', nameEn: 'Web & $ Extension', owner: 'Test Owner', targetPlatforms,
    }));
    const packs = standalonePacks(scratch, pack, ...(hostSkill ? ['react'] : []));
    const result = engine(root, 'create', ...packs, ...createArgs, '--apply');
    const id = projectId + '_' + member;
    assert.deepEqual(result.initialized.map(item => item.member), [id]);
    assert.equal(engine(root, 'verify', ...packs).evidence[0].capability, adapter);
    const { active } = JSON.parse(fs.readFileSync(path.join(root, managed, 'inventory.json')));
    assert.ok(active.includes('git.commits') && active.includes('git.release') && active.includes('ui.identity'));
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
      const source = path.join(sharedIdentity, 'assets/defaults/logo.png');
      const output = path.join(scratch, 'client-icons');
      const script = path.join(sharedIdentity, 'scripts/generate-icons.mjs');
      const args = [script, '--source', source, '--out', output];
      const generated = JSON.parse(command(root, process.execPath, args));
      assert.equal(generated.artifacts.length, 7);
      assert.deepEqual(fs.readFileSync(path.join(output, 'logo-master.png')), fs.readFileSync(source));
      assert.match(invoke(root, process.execPath, args).stderr, /输出目录已存在/u);
    } else {
      const skill = path.join(root, managed, 'skills', hostSkill, 'SKILL.md');
      assert.match(fs.readFileSync(skill, 'utf8'), /\]\(\.\.\/bifang-react-foundation\/SKILL\.md\)/u);
      assert.ok(fs.existsSync(path.resolve(path.dirname(skill), '../bifang-react-foundation/SKILL.md')));
      assert.equal(JSON.parse(contents).name, id);
      assert.equal(result.initialized[0].serverMode, 'none');
      assert.equal(fs.existsSync(path.join(root, id, 'src/data/api/client/goTransport.ts')), false);
    }
    if (member === 'web') {
      assert.match(fs.readFileSync(path.join(root, id, 'index.html'), 'utf8'), /<title>Web &amp; \$ Extension<\/title>/u);
      for (const file of ['logo.png', 'favicon.png']) {
        assert.deepEqual(fs.readFileSync(path.join(root, id, 'public', file)),
          fs.readFileSync(path.join(sharedIdentity, 'assets/defaults', file)));
      }
    }
    if (member === 'extension') {
      assert.deepEqual(result.initialized[0].targets, ['firefox-mv2']);
      assert.deepEqual(fs.readFileSync(path.join(root, id, 'assets/icon.png')),
        fs.readFileSync(path.join(sharedIdentity, 'assets/defaults/icon.png')));
      const locale = JSON.parse(fs.readFileSync(path.join(root, id, 'locales/en/messages.json'), 'utf8'));
      assert.equal(locale.projectName.message, 'Web & $$ Extension');
    }
  }
});

test('frontend service selection builds a checked composition and allows pruning optional guidance', t => {
  const adapters = ['go-server.adapter', 'plasmo-extension.adapter', 'react-web.adapter'];
  const { root, request, createArgs } = fixture(t, 'web_workspace', ...adapters, 'react-web.list-view');
  const input = {
    projectId: 'web_workspace', nameZh: '组合工程', nameEn: 'Combined Workspace', owner: 'Test Owner',
    targetPlatforms: ['web', 'extension', 'server'],
    adapterOptions: { 'go-server': { serverPush: 'sse' } },
  };
  fs.writeFileSync(request, JSON.stringify(input));
  const result = engine(root, 'create', ...createArgs, '--apply');
  assert.deepEqual(result.verified.map(item => item.capability), adapters);
  const index = fs.readFileSync(path.join(root, managed, 'SKILLS.md'), 'utf8');
  assert.match(index, /`react-web\.list-view`[^\n]+skills\/web-implement-list-view\/SKILL\.md/u);
  assert.match(index, /`ui\.foundation`/u);
  for (const [member, prefix] of [['web', 'VITE'], ['extension', 'PLASMO_PUBLIC']]) {
    const directory = path.join(root, 'web_workspace_' + member);
    assert.match(fs.readFileSync(path.join(directory, '.env.development'), 'utf8'),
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
  const prune = engine(root, 'prune', ...selections(...adapters));
  assert.ok(prune.operations.some(item => item.path.includes('web-implement-list-view') && item.action === 'remove'));
  engine(root, 'prune', ...selections(...adapters), '--apply', prune.sha256);
  assert.deepEqual(fs.readFileSync(config), before);
  assert.deepEqual(engine(root, 'upgrade').operations, []);
});

test('existing frontend service requires a URL and never scaffolds a server', t => {
  const { root, request, createArgs } = fixture(t, 'external_web', 'react-web.adapter');
  const options = { serverMode: 'existing' };
  const data = {
    projectId: 'external_web', nameZh: '独立前端', nameEn: 'Standalone Web', owner: 'Test Owner',
    targetPlatforms: ['web'], adapterOptions: { 'react-web': options },
  };
  fs.writeFileSync(request, JSON.stringify(data));
  failed(root, 'create', /需要 developmentBaseUrl/u, ...createArgs, '--apply');
  assert.equal(fs.existsSync(root), false);
  options.developmentBaseUrl = 'https://api.example.invalid/v1';
  fs.writeFileSync(request, JSON.stringify(data));
  const result = engine(root, 'create', ...createArgs, '--apply');
  assert.deepEqual(result.initialized.map(item => item.serverMode), ['existing']);
  assert.equal(fs.existsSync(path.join(root, 'external_web_server')), false);
  assert.match(fs.readFileSync(path.join(root, 'external_web_web/.env.development'), 'utf8'),
    /VITE_API_BASE_URL=https:\/\/api\.example\.invalid\/v1/u);
});

test('a combined release uses each adapter version and operations runs the selected packaging route', async t => {
  const { root, scratch, request, createArgs } = fixture(t, 'combined_release', 'react-web.adapter', 'plasmo-extension.adapter');
  fs.writeFileSync(request, JSON.stringify({
    projectId: 'combined_release', nameZh: '组合发布', nameEn: 'Combined Release', owner: 'Test Owner',
    targetPlatforms: ['web', 'extension'],
  }));
  engine(root, 'create', ...createArgs, '--apply');
  const git = (...args) => command(root, 'git', args);
  git('init', '--template=', '--initial-branch=main');
  git('config', '--local', 'user.name', 'Lifecycle Fixture');
  git('config', '--local', 'user.email', 'fixture@example.invalid');
  git('config', '--local', 'commit.gpgSign', 'false');
  git('config', '--local', 'core.hooksPath', path.join(scratch, 'unused-hooks'));
  const release = path.join(scratch, 'release.json');
  const releaseRequest = {
    branch: 'main', channel: 'release', version: '0.1.0', date: '2026-11-29',
    notes: { featureOptimizations: [{ 'zh-CN': '增加 Web 页面', 'en-US': 'Added a web page' }] },
    after: { action: 'package', capability: 'react-web.build', target: 'web' },
  };
  fs.writeFileSync(release, JSON.stringify(releaseRequest));
  const manifest = path.join(root, 'combined_release_extension/package.json');
  const original = fs.readFileSync(manifest);
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(original), version: '0.2.0' }));
  failed(root, 'release', /发布版本须一致/u, '--request', release);
  fs.writeFileSync(manifest, original);
  git('add', '--all');
  git('commit', '-m', 'chore: 初始化组合夹具');

  fs.writeFileSync(release, JSON.stringify({ ...releaseRequest, after: { ...releaseRequest.after, target: 'linux' } }));
  failed(root, 'release', /打包表单未提供此 ship 目标：linux/u, '--request', release);
  assert.equal(git('tag', '--list'), '');
  assert.ok(!fs.existsSync(path.join(root, '.harness/release-context.json')));
  fs.writeFileSync(release, JSON.stringify(releaseRequest));

  const preview = engine(root, 'release', '--request', release);
  assert.equal(preview.nextRole, undefined);
  const released = engine(root, 'release', '--request', release, '--apply', preview.sha256);
  assert.equal(released.status, 'released');
  assert.equal(released.nextRole, 'operations');
  const ship = engine(root, 'ship');
  assert.equal(ship.route.cwd, path.join(root, 'combined_release_web'));
  assert.deepEqual(ship.route.args, ['run', 'build']);
  assert.equal(ship.route.target, 'web');
  assert.equal(path.basename(ship.route.skill), 'SKILL.md');
  assert.equal(path.basename(ship.route.form), 'package-form.json');
  assert.equal(ship.nextRole, undefined);
  assert.ok(!fs.existsSync(ship.route.artifact));

  const catalog = readCatalog(fileURLToPath(new URL('../../', import.meta.url)));
  const script = path.join(scratch, 'package.cjs');
  const artifact = path.join(scratch, 'index.html');
  const hook = path.join(scratch, 'ship.mjs');
  fs.writeFileSync(hook, 'export function ship({ root }) {\n' +
    '  return { cwd: root, command: process.execPath, args: ' + JSON.stringify([script, artifact]) +
    ', artifact: ' + JSON.stringify(artifact) + ' };\n}\n');
  catalog.capabilities.get('react-web.build').hooks.ship = hook;
  const planned = await shipRelease({ catalog, values: { root } });
  const values = { root, apply: planned.sha256 };
  fs.writeFileSync(script, 'process.exit(1);\n');
  await assert.rejects(shipRelease({ catalog, values }), /能力包打包失败/u);
  assert.equal(fs.existsSync(artifact), false);

  fs.writeFileSync(script, 'require("node:fs").writeFileSync(process.argv[2], "<h1>Fixture</h1>");\n');
  const shipped = await shipRelease({ catalog, values });
  assert.equal(shipped.status, 'package-command-completed');
  assert.equal(shipped.nextRole, 'operations');
  assert.equal(fs.readFileSync(shipped.route.artifact, 'utf8'), '<h1>Fixture</h1>');
});

test('Tauri creation materializes only applicable skills and preserves opt-in plugin order', t => {
  const plugins = ['tauri.single-instance', 'tauri.deep-link'];
  const { root, scratch, request, createArgs } = fixture(t, 'sample_tauri', ...plugins, 'tauri.list-view');
  const project = JSON.parse(fs.readFileSync(request, 'utf8'));
  fs.writeFileSync(request, JSON.stringify({ ...project, targetPlatforms: ['macos', 'linux'] }));
  const packs = standalonePacks(scratch, 'tauri', 'rust', 'react');
  const preview = engine(root, 'create', ...packs, ...createArgs);
  assert.equal(preview.status, 'preview');
  assert.deepEqual(preview.initializers, ['tauri.rust-core', 'tauri.adapter']);
  assert.deepEqual(preview.selection, [...plugins, 'tauri.list-view']);
  for (const capability of ['git.release', 'ui.foundation', 'rust.core', 'rust.dependency-review', 'react.foundation']) {
    assert.ok(preview.retainedSkills.includes(capability));
  }
  assert.ok(!fs.existsSync(root));
  const result = engine(root, 'create', ...packs, ...createArgs, '--apply');
  assert.equal(result.status, 'created');
  assert.equal(engine(root, 'verify', ...packs).inventorySha256, preview.inventorySha256);
  const cargoManifest = fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8');
  const frontendManifest = JSON.parse(fs.readFileSync(path.join(root, 'sample_tauri_gui/package.json'), 'utf8'));
  const tauriConfig = JSON.parse(fs.readFileSync(path.join(root, 'sample_tauri_gui/src-tauri/tauri.conf.json'), 'utf8'));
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
  assert.match(tauriSkill, /\]\(\.\.\/bifang-react-foundation\/SKILL\.md\)/u);
  assert.match(tauriSkill, /\]\(\.\.\/bifang-rust-core\/SKILL\.md\)/u);
  const lists = path.join(root, managed, 'skills/desktop-implement-list-view');
  for (const relative of ['references/checklist.md', 'assets/ListPage.template.tsx', 'assets/ListGrid.test.tsx']) {
    assert.ok(fs.existsSync(path.join(lists, relative)));
  }
  const prune = engine(root, 'prune', ...packs, ...selections(...plugins));
  engine(root, 'prune', ...packs, ...selections(...plugins), '--apply', prune.sha256);
  assert.ok(!fs.existsSync(lists));
  assert.match(fs.readFileSync(path.join(root, 'docs/GUI_APP_PROFILE.md'), 'utf8'), /^deep_link: enabled$/mu);
  failed(root, 'create', /目标必须为空/u, ...packs, ...createArgs, '--apply');
});

test('an unsupported initialization leaves the destination untouched', t => {
  const { root, createArgs } = fixture(t, 'unsupported_tauri', 'tauri.autostart');
  failed(root, 'create', /补齐自动接线：autostart/u, ...createArgs, '--apply');
  assert.ok(!fs.existsSync(root));
});

test('NSH creation, prune and upgrade share a checked inventory and protect product files', t => {
  const { root, scratch, createArgs } = fixture(t, 'sample_nsh',
    'nsh.desktop', 'nsh.single-instance', 'nsh.deep-link', 'nsh.package', 'nsh.file-operations');
  const packs = standalonePacks(scratch, 'nsh', 'rust');
  const created = engine(root, 'create', ...packs, ...createArgs, '--apply');
  assert.equal(created.status, 'created');
  assert.deepEqual(created.initialized.map(item => item.capability), ['nsh.rust-core', 'nsh.adapter']);
  const runner = path.join(root, managed, 'skills/desktop-add-nsh-adapter/assets/runtime/run_scoped_tests.mjs');
  assert.match(invoke(root, process.execPath, [runner, 'rust']).stderr, /Rust 定向测试要求/u);
  const nshSkill = fs.readFileSync(path.join(root, managed, 'skills/desktop-add-nsh-adapter/SKILL.md'), 'utf8');
  assert.match(nshSkill, /\]\(\.\.\/bifang-rust-core\/SKILL\.md\)/u);
  assert.ok(!fs.existsSync(path.join(root, managed, 'skills/bifang-react-foundation')));
  const product = path.join(root, 'Cargo.toml');
  const original = fs.readFileSync(product);
  const selected = selections('nsh.desktop', 'nsh.single-instance', 'nsh.deep-link');
  const prune = engine(root, 'prune', ...packs, ...selected);
  const packagingSkill = path.join(managed, 'skills/bifang-package-nsh');
  assert.ok(prune.operations.some(item => item.path.includes('bifang-nsh-file-operations') && item.action === 'remove'));
  assert.ok(prune.operations.some(item => item.path.includes('bifang-rust-file-operations') && item.action === 'remove'));
  assert.ok(prune.operations.every(item => !item.path.includes('bifang-package-nsh')));
  assert.ok(prune.operations.every(item => !item.path.includes('nsh_runtime_policy.mjs')));
  assert.ok(prune.operations.every(item => !item.path.includes('bifang-role-')));
  assert.ok(fs.existsSync(path.join(root, packagingSkill, 'SKILL.md')));
  failed(root, 'prune', /摘要不匹配/u, ...packs, ...selected, '--apply', 'wrong');
  engine(root, 'prune', ...packs, ...selected, '--apply', prune.sha256);
  assert.ok(fs.existsSync(path.join(root, packagingSkill, 'references/package-form.json')));
  assert.ok(fs.existsSync(path.join(root, managed, 'skills/desktop-configure-git-commits/SKILL.md')));
  assert.equal(engine(root, 'verify', ...packs).inventorySha256, prune.after);

  failed(root, 'upgrade', /选择与现有 NSH 设置不同/u, ...packs, ...selections('nsh.desktop'));
  const upgrade = engine(root, 'upgrade', ...packs, ...selected, '--select', 'nsh.core-review');
  assert.ok(upgrade.operations.some(item => item.path.endsWith('/check_core_first.mjs') && item.action === 'add'));
  engine(root, 'upgrade', ...packs, ...selected, '--select', 'nsh.core-review', '--apply', upgrade.sha256);
  assert.equal(engine(root, 'verify', ...packs).inventorySha256, upgrade.after);
  assert.deepEqual(fs.readFileSync(product), original);

  const edited = path.join(root, managed, 'SKILLS.md');
  fs.appendFileSync(edited, '\nLocal edit.\n');
  failed(root, 'upgrade', /受管层存在本地修改/u, ...packs);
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
  engine(root, 'upgrade', ...argv, '--apply', preview.sha256);
  assert.equal(fs.readFileSync(agents, 'utf8'), 'Legacy entry with local rules.\n');
  const localRoot = path.join(root, managed);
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
  const { root, request, createArgs } = fixture(t, projectId, 'nsh.desktop', 'nsh.about', 'nsh.sponsor');
  fs.writeFileSync(request, JSON.stringify({
    projectId, nameZh: '支持页示例', nameEn: 'Support Pages', owner: 'Test Owner', targetPlatforms: ['macos'],
    adapterOptions: { nsh: { brandSupportRoot } },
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

test('initial Git baseline needs two kinds of source-bound evidence', t => {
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
  assert.equal(command(root, 'git', ['rev-parse', 'HEAD']), finalized.head);
  assert.equal(command(root, 'git', ['rev-list', '--count', 'HEAD']), '1');
  assert.equal(command(root, 'git', ['config', '--local', 'commit.template']),
    path.join(root, '.git/harness/meaningful-commit-template.txt'));
  assert.equal(command(root, 'git', ['status', '--porcelain']), '');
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
  git('add', '--all');
  git('commit', '-m', 'chore: 初始化隔离夹具');
  const remote = path.join(scratch, 'remote.git');
  git('init', '--bare', '--template=', '--initial-branch=main', remote);
  git('remote', 'add', 'fixture', remote);
  const request = path.join(scratch, 'release.json');
  const data = {
    version: '9.0.0', branch: 'main', date: '2026-11-29', channel: 'release',
    notes: { featureOptimizations: [{ 'zh-CN': '增加工作区状态', 'en-US': 'Added workspace status' }] },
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
  assert.deepEqual(shipped.refs.map(item => item.ref), ['refs/heads/main', 'refs/heads/release', 'refs/tags/v0.1.0-20261129']);
  assert.ok(shipped.refs.every(item => item.actual === released.head));
  assert.equal(git('status', '--porcelain'), '');
});
