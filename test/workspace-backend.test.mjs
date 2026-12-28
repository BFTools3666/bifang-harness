import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { inspectWorkspaceBackend } from '../scripts/workspace-backend.mjs';
import { workspaceRegistry } from '../scripts/workspace-cargo.mjs';
import { createLogoFixture } from './logo-fixture.mjs';
import { engineArgs, engineFile as engine } from './workspace.mjs';

function fixture(t) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-backend-test-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'suite-workspace');
  const logo = createLogoFixture(scratch);
  const run = (...args) => spawnSync(process.execPath, [engine, ...engineArgs(args)], {
    encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  });
  const harness = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return JSON.parse(result.stdout);
  };
  let seq = 0;
  const writeRequest = body => {
    const file = path.join(scratch, `request-${++seq}.json`);
    fs.writeFileSync(file, JSON.stringify({
      projectId: 'suite', nameZh: '套件应用', nameEn: 'Suite App', owner: 'Suite Team',
      ...logo, ...body,
    }, null, 2));
    return file;
  };
  return { scratch, root, run, harness, writeRequest };
}

test('workspace backend URLs configured once for dev/test/beta/release are inherited by newly added NSH, Tauri, Web and Extension members', t => {
  const { root, run, harness, writeRequest } = fixture(t);

  // 1. Create Workspace with Go Server + React Web (dev defaults to http://127.0.0.1:8080).
  const initialRequest = writeRequest({
    adapterPlatforms: { 'go-server': ['server'], 'react-web': ['web'] },
    adapterOptions: { 'react-web': { serverMode: 'create' } },
  });
  const created = harness('create', '--workspace-members', '--root', root, '--request', initialRequest,
    '--select', 'go-server.adapter', '--select', 'react-web.adapter', '--apply');
  assert.equal(created.status, 'created');

  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'workspace.json'), 'utf8'));
  assert.deepEqual(manifest.backend, {
    member: 'suite_server',
    baseUrls: { dev: 'http://127.0.0.1:8080' },
  });
  assert.ok(fs.existsSync(path.join(root, 'suite_web/src/data/api/system.ts')));
  assert.match(fs.readFileSync(path.join(root, 'suite_web/.env.dev'), 'utf8'), /^VITE_WORKSPACE_API_PROXY=1$/mu);

  // 2. Reject insecure remote release URL.
  const insecure = run('backend', '--root', root, '--stage', 'release', '--url', 'http://api.example.test', '--apply');
  assert.equal(insecure.status, 1);
  assert.match(insecure.stderr, /HTTPS/u);

  // 3. Configure test, beta, release URLs once at workspace level.
  for (const [stage, url] of [
    ['test', 'http://127.0.0.1:18080/'],
    ['beta', 'https://beta.api.example.test/v1/'],
    ['release', 'https://api.example.test/v1'],
  ]) {
    const preview = harness('backend', '--root', root, '--stage', stage, '--url', url);
    assert.equal(preview.status, 'preview');
    assert.ok(preview.updatedFiles.includes('workspace.json'));
    assert.ok(preview.updatedFiles.includes(`suite_web/.env.${stage}`));
    const applied = harness('backend', '--root', root, '--stage', stage, '--url', url, '--apply');
    assert.equal(applied.status, 'applied');
  }

  assert.match(fs.readFileSync(path.join(root, 'suite_web/.env.test'), 'utf8'), /^VITE_API_BASE_URL=http:\/\/127\.0\.0\.1:18080$/mu);
  assert.match(fs.readFileSync(path.join(root, 'suite_web/.env.beta'), 'utf8'), /^VITE_API_BASE_URL=https:\/\/beta\.api\.example\.test\/v1$/mu);
  assert.match(fs.readFileSync(path.join(root, 'suite_web/.env.release'), 'utf8'), /^VITE_API_BASE_URL=https:\/\/api\.example\.test\/v1$/mu);

  // 4. Form add inspects existing workspace backend and does not require re-entering URLs.
  const addForm = harness('form', 'add', '--workspace-members', '--root', root, '--phase', 'details',
    '--select', 'nsh.desktop', '--select', 'tauri.adapter', '--select', 'plasmo-extension.adapter');
  assert.deepEqual(addForm.workspaceBackend.member, 'suite_server');
  assert.deepEqual(addForm.workspaceBackend.baseUrls, {
    dev: 'http://127.0.0.1:8080',
    test: 'http://127.0.0.1:18080',
    beta: 'https://beta.api.example.test/v1',
    release: 'https://api.example.test/v1',
  });
  for (const pack of ['nsh', 'tauri', 'plasmo-extension']) {
    const fields = addForm.forms.find(form => form.pack === pack).fields;
    const mode = fields.find(field => field.id === 'serverMode');
    assert.ok(mode.options.some(option => option.value === 'create' && option.label.includes('suite_server')));
    const devField = fields.find(field => field.id === 'devBaseUrl');
    assert.equal(devField.default, 'http://127.0.0.1:8080');
    assert.equal(devField.inherited, true);
    assert.equal(devField.requiredWhen, undefined);
  }

  // 5. Add NSH, Tauri, and Plasmo Extension without passing any URLs at all.
  const addRequest = writeRequest({
    adapterPlatforms: { nsh: ['macos'], tauri: ['macos'], 'plasmo-extension': ['chrome-mv3'] },
    adapterOptions: { nsh: { serverMode: 'create' }, tauri: { serverMode: 'create' } },
  });
  const added = harness('add', '--workspace-members', '--root', root, '--request', addRequest,
    '--select', 'nsh.desktop', '--select', 'tauri.adapter', '--select', 'plasmo-extension.adapter', '--apply');
  assert.equal(added.status, 'added');

  const expectedUrls = {
    dev: 'http://127.0.0.1:8080',
    test: 'http://127.0.0.1:18080',
    beta: 'https://beta.api.example.test/v1',
    release: 'https://api.example.test/v1',
  };

  // Verify NSH inherited all 4 stage URLs & grants.
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'suite_nsh/suite_nsh/backend.config.json'), 'utf8')), expectedUrls);
  const nshConf = JSON.parse(fs.readFileSync(path.join(root, 'suite_nsh/suite_nsh/nsh.json'), 'utf8'));
  assert.equal(nshConf.capabilities.network.http.length, 4);

  // Verify Tauri inherited all 4 stage URLs & CSP.
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'suite_tauri/suite_tauri_gui/backend.config.json'), 'utf8')), expectedUrls);
  const tauriConf = JSON.parse(fs.readFileSync(path.join(root, 'suite_tauri/suite_tauri_gui/src-tauri/tauri.conf.json'), 'utf8'));
  assert.match(tauriConf.app.security.csp, /https:\/\/beta\.api\.example\.test/u);
  assert.match(tauriConf.app.security.csp, /https:\/\/api\.example\.test/u);
  assert.doesNotMatch(tauriConf.app.security.csp, /127\.0\.0\.1:8080/u);
  assert.match(tauriConf.app.security.devCsp, /http:\/\/127\.0\.0\.1:8080/u);
  assert.match(tauriConf.app.security.devCsp, /http:\/\/127\.0\.0\.1:18080/u);

  // Verify Extension inherited all 4 stage URLs automatically (preferWorkspaceBackend).
  assert.match(fs.readFileSync(path.join(root, 'suite_extension/.env.dev'), 'utf8'), /^PLASMO_PUBLIC_API_BASE_URL=http:\/\/127\.0\.0\.1:8080$/mu);
  assert.match(fs.readFileSync(path.join(root, 'suite_extension/.env.test'), 'utf8'), /^PLASMO_PUBLIC_API_BASE_URL=http:\/\/127\.0\.0\.1:18080$/mu);
  assert.match(fs.readFileSync(path.join(root, 'suite_extension/.env.beta'), 'utf8'), /^PLASMO_PUBLIC_API_BASE_URL=https:\/\/beta\.api\.example\.test\/v1$/mu);
  assert.match(fs.readFileSync(path.join(root, 'suite_extension/.env.release'), 'utf8'), /^PLASMO_PUBLIC_API_BASE_URL=https:\/\/api\.example\.test\/v1$/mu);

  // 6. Release and package forms surface workspaceBackend so release/package never re-ask configured stages.
  const releaseForm = harness('form', 'release', '--root', root, '--project', 'suite_tauri');
  assert.deepEqual(releaseForm.workspaceBackend.baseUrls, expectedUrls);
  const packageForm = harness('form', 'package', '--root', root, '--project', 'suite_nsh');
  assert.deepEqual(packageForm.workspaceBackend.baseUrls, expectedUrls);
  const scopedBackend = harness('backend', '--root', root, '--project', 'suite_web');
  assert.deepEqual(scopedBackend.members.map(item => item.id), ['suite_web']);
  assert.deepEqual(scopedBackend.baseUrls, expectedUrls);

  // 7. Changing beta URL once syncs across ALL connected clients (Web, NSH, Tauri, Extension).
  const synced = harness('backend', '--root', root, '--stage', 'beta', '--url', 'https://beta2.api.example.test', '--apply');
  assert.equal(synced.status, 'applied');
  assert.match(fs.readFileSync(path.join(root, 'suite_web/.env.beta'), 'utf8'), /^VITE_API_BASE_URL=https:\/\/beta2\.api\.example\.test$/mu);
  assert.match(fs.readFileSync(path.join(root, 'suite_extension/.env.beta'), 'utf8'), /^PLASMO_PUBLIC_API_BASE_URL=https:\/\/beta2\.api\.example\.test$/mu);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'suite_tauri/suite_tauri_gui/backend.config.json'), 'utf8')).beta, 'https://beta2.api.example.test');
  assert.match(JSON.parse(fs.readFileSync(path.join(root, 'suite_tauri/suite_tauri_gui/src-tauri/tauri.conf.json'), 'utf8')).app.security.csp, /https:\/\/beta2\.api\.example\.test/u);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'suite_nsh/suite_nsh/backend.config.json'), 'utf8')).beta, 'https://beta2.api.example.test');
  assert.match(fs.readFileSync(path.join(root, 'suite_nsh/suite_nsh/backend.ts'), 'utf8'), /https:\/\/beta2\.api\.example\.test/u);
  assert.ok(JSON.parse(fs.readFileSync(path.join(root, 'suite_nsh/suite_nsh/nsh.json'), 'utf8')).capabilities.network.http
    .some(grant => grant.host === 'beta2.api.example.test'));

  // 8. Per-member override (--project) only modifies the chosen member, leaving workspace default intact.
  const memberOverride = harness('backend', '--root', root, '--project', 'suite_web', '--stage', 'dev', '--url', 'http://127.0.0.1:9090', '--apply');
  assert.equal(memberOverride.scope, 'members');
  assert.match(fs.readFileSync(path.join(root, 'suite_web/.env.dev'), 'utf8'), /^VITE_API_BASE_URL=http:\/\/127\.0\.0\.1:9090$/mu);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'workspace.json'), 'utf8')).backend.baseUrls.dev, 'http://127.0.0.1:8080');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'suite_tauri/suite_tauri_gui/backend.config.json'), 'utf8')).dev, 'http://127.0.0.1:8080');
});

test('React Web uses the selected Rust backend even when an additional Go backend is created later', async t => {
  const { root, harness, writeRequest } = fixture(t);
  const created = writeRequest({
    adapterPlatforms: { 'rust-server': ['server'], 'react-web': ['web'] },
    adapterOptions: { 'rust-server': { serverDatabase: 'none', serverCache: 'none', serverStorage: 'none', serverLog: 'console' } },
  });
  harness('create', '--workspace-members', '--root', root, '--request', created,
    '--select', 'rust-server.adapter', '--select', 'react-web.adapter', '--apply');

  const getRuntime = id => fs.readFileSync(path.join(root, id, 'src/data/api/client/httpRuntime.ts'), 'utf8');
  assert.doesNotMatch(getRuntime('suite_web'), /fetch:/u);
  assert.match(fs.readFileSync(path.join(root, 'suite_web/.env.dev'), 'utf8'), /^VITE_WORKSPACE_API_PROXY=1$/mu);
  const defaultServerCargo = fs.readFileSync(path.join(root, 'suite_server/server/Cargo.toml'), 'utf8');
  assert.match(defaultServerCargo, /^default = \["graphql"\]$/mu);
  assert.doesNotMatch(defaultServerCargo, /^sea-orm\b/mu);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8'), /^(?:sea-orm|krafka|rdkafka|rocketmq-|opendal|mongodb|redis)\b/mu);
  assert.equal(fs.existsSync(path.join(root, 'suite_server/server/src/sqlite.rs')), false);

  const selection = ['--select', 'go-server.adapter', '--select', 'react-web.adapter'];
  const details = harness('form', 'add', '--workspace-members', '--root', root, '--phase', 'details', ...selection);
  const modes = details.forms.find(form => form.pack === 'react-web').fields.find(field => field.id === 'serverMode');
  assert.match(modes.options.find(mode => mode.value === 'create').label, /suite_server/u);

  const added = writeRequest({ projectId: 'extra', adapterPlatforms: { 'go-server': ['server'], 'react-web': ['web'] } });
  harness('add', '--workspace-members', '--root', root, '--request', added, ...selection, '--apply');
  const saved = JSON.parse(fs.readFileSync(path.join(root, 'workspace.json'), 'utf8'));
  assert.equal(saved.backend.member, 'suite_server');
  const shared = await inspectWorkspaceBackend(root, () => assert.fail('adding members must not open any existing pack'));
  assert.equal(shared.adapterId, 'rust-server.adapter');
  assert.deepEqual(shared.baseUrls, saved.backend.baseUrls);
  const scoped = harness('backend', '--root', root, '--project', 'suite_web', '--project', 'suite_server');
  assert.deepEqual(scoped.members.map(item => item.id).sort(), ['suite_server', 'suite_web']);
  assert.doesNotMatch(getRuntime('extra_web'), /fetch:/u);
  assert.match(fs.readFileSync(path.join(root, 'extra_web/.env.dev'), 'utf8'), /^VITE_WORKSPACE_API_PROXY=1$/mu);
});

test('default Rust Server SQLite keeps React Web blank and connects its development proxy', t => {
  const { root, run, harness, writeRequest } = fixture(t);
  const selection = ['--select', 'rust-server.adapter', '--select', 'react-web.adapter'];
  const details = harness('form', 'create', '--workspace-members', '--phase', 'details', ...selection);
  const database = details.forms.find(form => form.pack === 'rust-server').fields.find(field => field.id === 'serverDatabase');
  assert.equal(database.default, 'sqlite');
  assert.deepEqual(database.options.map(option => option.value).sort(), ['mongo', 'mysql', 'none', 'postgres', 'sqlite']);
  const webFeatures = details.forms.find(form => form.pack === 'react-web').fields.find(field => field.id === 'webFeatures');
  assert.deepEqual(webFeatures.default, []);

  const request = writeRequest({
    adapterPlatforms: { 'rust-server': ['server'], 'react-web': ['web'] },
    adapterOptions: { 'react-web': { serverMode: 'create' } },
  });
  const created = harness('create', '--workspace-members', '--root', root, '--request', request, ...selection, '--apply');
  assert.equal(created.status, 'created');

  const read = file => fs.readFileSync(path.join(root, file), 'utf8');
  const unrelated = /\bGo\b|go-server|go-json|GOTRACEBACK/u;
  for (const file of ['AGENTS.md', 'suite_web/docs/DATA_ACCESS.md', 'workspace.json']) {
    assert.doesNotMatch(read(file), unrelated, file);
  }
  const members = ['--root', root, '--project', 'suite_web', '--project', 'suite_server'];
  const knowledge = harness('load', ...members, '--role', 'developer', '--task', '团队权限 数据库迁移 验收用例 Go Server');
  assert.equal(knowledge.projects.length, 2);
  for (const { id, result } of knowledge.projects) {
    const own = id === 'suite_web' ? 'react-web' : 'rust-server';
    const other = id === 'suite_web' ? 'rust-server' : 'react-web';
    assert.ok(result.steps.some(s => s.pack === own));
    assert.ok(!result.steps.some(s => s.pack === other));
    assert.doesNotMatch(JSON.stringify(result), unrelated);
    for (const file of ['stages.json', 'bifang/inventory.json', 'bifang/SKILLS.md']) {
      assert.doesNotMatch(read(id + '/.harness/' + file), unrelated);
    }
  }
  assert.ok(knowledge.projects[1].result.taskGuides.some(g => path.basename(g.file) === 'account-and-team.md'));
  assert.doesNotMatch(JSON.stringify(harness('form', 'package', ...members)), unrelated);
  assert.deepEqual(harness('discover', ...members, '--query', 'go-server').projects.map(p => p.result.matches), [[], []]);
  const cargo = read('Cargo.toml');
  assert.match(cargo, /^sea-orm-migration = /mu);
  const serverCargo = read('suite_server/server/Cargo.toml');
  assert.match(serverCargo, /^sea-orm-migration = .*"sqlx-sqlite"/mu);
  const defaultFeatures = JSON.parse(serverCargo.match(/^default = (\[.*\])$/mu)?.[1] ?? 'null');
  assert.deepEqual(defaultFeatures?.sort(), ['cache-memory', 'graphql', 'log-file', 'storage-local']);
  assert.match(read('suite_server/server/src/http_baseline.rs'), /const LOG_OUTPUT: &str = "both";/u);
  const defaultExample = read('suite_server/server/server.env.example');
  assert.match(defaultExample, /^BIFANG_STORAGE_LOCAL_DIR=data\/storage$/mu);
  assert.doesNotMatch(defaultExample, /\bBIFANG_(?:REDIS_|GRPC_|MQ_|STORAGE_ENDPOINT|DATABASE_URL)/u);
  assert.match(read('suite_server/server/src/main.rs'), /^mod sqlite;$/mu);
  assert.match(read('suite_server/server/src/sqlite/migration.rs'), /impl MigratorTrait/u);
  assert.equal(fs.existsSync(path.join(root, 'suite_server/server/data')), false);
  const state = 'suite_server/.harness/bifang/';
  const inventory = JSON.parse(read(state + 'inventory.json'));
  const map = read(state + 'SKILLS.md');
  const standards = harness('load', '--root', root, '--project', 'suite_server', '--role', 'developer',
    '--task', 'Rust 技术标准 Jiff');
  const generalStandard = state + 'skills/bifang-rust-dependency-review/references/technology-standards.md';
  const serverStandard = state + 'skills/rust-server-adapter/references/tokio-axum-ecosystem.md';
  for (const file of [generalStandard, serverStandard]) {
    assert.ok(standards.taskGuides.some(guide => guide.file === path.join(root, file)), file);
  }
  assert.match(read(generalStandard), /\bJiff\b/u);
  const databaseGuides = harness('load', '--root', root, '--project', 'suite_server', '--role', 'developer',
    '--task', 'SeaORM Entity SeaQuery SQLx Rustls');
  for (const file of [generalStandard, serverStandard]) {
    assert.ok(databaseGuides.taskGuides.some(guide => guide.file === path.join(root, file)), file);
    assert.match(read(file), /SeaORM.*Entity.*SeaQuery.*SQLx.*Rustls/su);
  }
  const standardLink = path.relative(path.dirname(serverStandard), generalStandard).split(path.sep).join('/');
  assert.ok(read(serverStandard).includes('](' + standardLink + ')'));
  const authStandard = harness('load', '--root', root, '--project', 'suite_server', '--role', 'developer',
    '--task', '访问令牌');
  const reference = name => item => item.file.endsWith(path.join(path.sep, 'references', name + '.md'));
  assert.ok(authStandard.taskGuides.some(reference('authentication-and-authorization')));
  for (const [skill, service, query] of [
    ['cache', 'redis', '用 Docker 搭建本地 Redis'],
    ['object-storage', 'oss', '启动本地 OSS 模拟器'],
  ]) {
    const loaded = harness('load', '--root', root, '--project', 'suite_server', '--role', 'developer',
      '--focus', 'rust-server.' + skill, '--task', query);
    const installed = state + 'skills/rust-server-' + skill;
    const guide = installed + '/references/local-' + service + '.md';
    const script = 'setup-local-' + service + '.mjs';
    assert.ok(loaded.taskGuides.some(item => item.file === path.join(root, guide)), query);
    assert.ok(read(guide).includes('](../scripts/' + script + ')'));
    assert.ok(fs.existsSync(path.join(root, installed, 'scripts', script)));
  }
  const guide = 'references/infrastructure.md';
  assert.ok(fs.existsSync(path.join(root, state, 'skills/rust-server-adapter/', guide)));
  for (const name of ['persistence', 'mongodb', 'cache', 'message-queue', 'object-storage', 'grpc', 'logging', 'http-middleware']) {
    const skill = 'skills/rust-server-' + name + '/SKILL.md';
    assert.ok(inventory.active.includes('rust-server.' + name));
    assert.ok(map.includes('](' + skill + ')'));
    const links = [...read(state + skill).matchAll(/\]\(([^)\s]+)\)/gu)].map(([, link]) => link.split('#')[0]);
    assert.ok(links.includes('../rust-server-adapter/' + guide), name + ' should link to the local guide');
  }

  const adapter = state + 'skills/rust-server-adapter/';
  const scenarioGuide = adapter + 'references/business-scenarios.md';
  assert.ok(read(adapter + 'SKILL.md').includes('](./references/business-scenarios.md)'));
  assert.ok(read(state + 'skills/rust-server-test/SKILL.md').includes('](../rust-server-adapter/references/business-scenarios.md)'));
  const scenarioLinks = [...read(scenarioGuide).matchAll(/\]\(([^)\s]+)\)/gu)].map(([, link]) => link);
  assert.ok(scenarioLinks.length > 8, 'the guide should include scenarios beyond the first batch');
  assert.ok(scenarioLinks.includes('./http-protocols.md#api-契约与客户端兼容'));
  for (const link of scenarioLinks) {
    if (link.startsWith('https://')) {
      assert.match(link, /^https:\/\/github\.com\/BFTools3666\/bifang-skills-for-rust-server\/blob\/[^/]+\/\.agents\/skills\/rust-server-file-operations\/references\/batch-file-workflows\.md$/u);
      continue;
    }
    assert.match(link, /^\.\.?\//u);
    const target = path.resolve(root, path.dirname(scenarioGuide), link.split('#')[0]);
    assert.ok(fs.existsSync(target), link + ' should resolve within the managed skills');
  }

  const taskArgs = ['load', '--root', root, '--project', 'suite_server', '--role', 'tester'];
  const ongoing = harness(...taskArgs, '--task', '单体服务定时对账');
  const expanded = harness(...taskArgs, '--task', '微服务独立部署并接入 OTLP');
  const incidents = harness(...taskArgs, '--task', '数据库备份还原，接收第三方 Webhook');
  assert.equal(expanded.role.id, 'tester');
  assert.deepEqual(ongoing.selected, expanded.selected);
  assert.ok(ongoing.taskGuides.some(reference('task-scheduling')));
  assert.ok(!expanded.taskGuides.some(reference('task-scheduling')));
  assert.ok(expanded.taskGuides.some(reference('telemetry-export')));
  assert.ok(incidents.taskGuides.some(reference('data-recovery')));
  assert.ok(incidents.taskGuides.some(reference('webhook-ingress')));
  for (const item of [...ongoing.taskGuides, ...expanded.taskGuides, ...incidents.taskGuides]) {
    assert.ok(item.file.startsWith(path.join(root, state, 'skills') + path.sep), item.file);
  }
  assert.deepEqual(JSON.parse(read(state + 'inventory.json')), inventory);
  const wrongMember = run('load', '--root', path.join(root, 'suite_web'), '--select', 'rust-server.adapter', '--task', '定时对账');
  assert.equal(wrongMember.status, 1);
  assert.match(wrongMember.stderr, /请沿用该成员的受管选择/u);

  assert.equal(JSON.parse(read('workspace.json')).backend.member, 'suite_server');
  assert.match(read('suite_web/.env.dev'), /^VITE_WORKSPACE_API_PROXY=1$/mu);
  assert.match(read('suite_web/src/routes/index.tsx'), /createFileRoute\("\/"\)\(\{\}\)/u);
});

test('Rust Server and native members share the Cargo versions shipped in the Rust catalog', t => {
  const { root, harness, writeRequest } = fixture(t);
  const request = writeRequest({
    adapterPlatforms: { 'rust-server': ['server'], nsh: ['macos'], tauri: ['macos'], cli: ['macos'], mcp: ['macos'] },
    adapterOptions: {
      'rust-server': { serverDatabase: 'mongo', serverCache: 'redis', serverAdvanced: true, serverGrpc: true },
      nsh: { serverMode: 'create' }, tauri: { serverMode: 'create' },
    },
  });
  harness('create', '--workspace-members', '--root', root, '--request', request,
    '--select', 'rust-server.adapter', '--select', 'nsh.desktop', '--select', 'tauri.adapter',
    '--select', 'cli.adapter', '--select', 'mcp.adapter', '--apply');

  const registry = workspaceRegistry(fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8'));
  const catalog = 'suite_nsh/.harness/bifang/skills/bifang-rust-dependency-review/references/registry-candidates.json';
  const { crates } = JSON.parse(fs.readFileSync(path.join(root, catalog), 'utf8'));
  for (const name of ['tokio', 'serde', 'jiff', 'rmcp', 'mongodb', 'redis', 'opendal', 'tonic']) {
    assert.ok(registry.has(name) && Object.hasOwn(crates, name), name);
  }
  for (const [name, spec] of registry) {
    if (Object.hasOwn(crates, name)) {
      assert.equal((spec.version ?? spec).replace(/^=/u, ''), crates[name].version, name);
    }
  }
});

test('Rust Server form gates push and infrastructure options and generates the selected configuration', t => {
  const { root, run, harness, writeRequest } = fixture(t);
  const selection = ['--select', 'rust-server.adapter'];
  const details = harness('form', 'create', '--workspace-members', '--phase', 'details', ...selection);
  const [form] = details.forms;
  const fields = new Map(form.fields.map(field => [field.id, field]));
  const fieldOptions = id => fields.get(id).options.map(option => option.value);
  const when = id => fields.get(id).when.answers;
  assert.deepEqual(form.targetPlatforms.options.map(option => option.value), ['server']);
  assert.deepEqual(form.fields.filter(field => !field.when).map(field => field.id),
    ['serverDatabase', 'serverProtocols', 'serverCache', 'serverStorage', 'serverAdvanced']);
  assert.equal(fields.get('serverProtocols').type, 'list');
  assert.deepEqual(fields.get('serverProtocols').default, []);
  assert.deepEqual(fieldOptions('serverProtocols'), ['websocket', 'sse', 'graphql-subscription']);
  assert.equal(fields.get('serverCache').default, 'memory');
  assert.deepEqual(fieldOptions('serverCache'), ['memory', 'redis']);
  assert.deepEqual(when('redisUrl').serverCache, ['redis']);
  assert.deepEqual(when('redisKeyPrefix').serverCache, ['redis']);
  assert.equal(fields.get('serverStorage').default, 'local');
  assert.deepEqual(fieldOptions('serverStorage'), ['local', 's3', 'aliyun', 'cos']);
  assert.equal(fields.get('serverAdvanced').default, false);
  assert.equal(fields.get('serverGrpc').default, false);
  assert.equal(fields.get('serverMq').default, 'none');
  assert.deepEqual(when('serverGrpc').serverAdvanced, [true]);
  assert.deepEqual(when('grpcListenAddr').serverGrpc, [true]);
  assert.deepEqual(when('serverMq').serverAdvanced, [true]);
  assert.deepEqual(when('mqAddress').serverMq, ['rabbitmq', 'kafka', 'nats', 'rocketmq']);
  assert.deepEqual(when('mqTopic').serverMq, when('mqAddress').serverMq);
  assert.deepEqual(when('mqGroup').serverMq, ['kafka', 'nats', 'rocketmq']);
  assert.deepEqual(when('mqStream').serverMq, ['nats']);
  assert.deepEqual(when('mqProducerGroup').serverMq, ['rocketmq']);
  assert.deepEqual(when('mqTls').serverMq, ['kafka', 'rocketmq']);
  assert.equal(fields.get('mqTls').type, 'boolean');

  const create = (...args) => ['create', '--workspace-members', '--root', root, ...selection, ...args];
  const request = settings => writeRequest({
    adapterPlatforms: { 'rust-server': ['server'] },
    adapterOptions: { 'rust-server': settings },
  });
  for (const [settings, error] of [
    [{ serverProtocols: ['sse', 'sse'] }, /serverProtocols/u],
    [{ serverCache: 'memory', redisUrl: 'redis://127.0.0.1:6379' }, /redisUrl/u],
    [{ serverCache: 'redis', redisUrl: 'redis://user:fixture-secret@127.0.0.1:6379' }, /redisUrl/u],
    [{ serverCache: 'redis', redisKeyPrefix: 'suite:' }, /redisKeyPrefix/u],
    [{ serverAdvanced: false, serverGrpc: true }, /serverGrpc|serverAdvanced/u],
    [{ serverAdvanced: true, serverMq: 'rabbitmq', mqGroup: 'orders_worker' }, /mqGroup/u],
    [{ serverAdvanced: true, serverMq: 'rabbitmq', mqAddress: 'amqp://user:fixture-secret@127.0.0.1:5672' }, /mqAddress/u],
    [{ serverAdvanced: true, serverMq: 'kafka', mqPassword: 'fixture-secret' }, /mqPassword/u],
  ]) {
    const rejected = run(...create('--request', request(settings), '--apply'));
    assert.equal(rejected.status, 1, rejected.stdout);
    assert.match(rejected.stderr, error);
    assert.doesNotMatch(rejected.stderr + rejected.stdout, /fixture-secret/u);
    assert.equal(fs.existsSync(root), false);
  }

  const configured = request({
    serverProtocols: ['websocket', 'sse', 'graphql-subscription'],
    serverCache: 'redis', redisUrl: 'redis://127.0.0.1:6379', redisKeyPrefix: 'suite-cache',
    serverAdvanced: true, serverGrpc: true, grpcListenAddr: '127.0.0.1:51051',
    serverMq: 'nats', mqAddress: 'nats://127.0.0.1:4222', mqTopic: 'orders.created',
    mqGroup: 'orders_worker', mqStream: 'ORDERS',
  });
  assert.equal(harness(...create('--request', configured, '--apply')).status, 'created');
  const readServer = file => fs.readFileSync(path.join(root, 'suite_server', 'server', file), 'utf8');
  const features = JSON.parse(readServer('Cargo.toml').match(/^default = (\[.*\])$/mu)?.[1] ?? 'null');
  assert.deepEqual(features?.sort(),
    ['cache-redis', 'graphql', 'graphql-subscription', 'grpc', 'log-file', 'mq-nats', 'sse', 'storage-local', 'websocket']);
  const example = readServer('server.env.example');
  for (const [name, value] of Object.entries({
    BIFANG_REDIS_URL: 'redis://127.0.0.1:6379',
    BIFANG_REDIS_KEY_PREFIX: 'suite-cache',
    BIFANG_GRPC_LISTEN_ADDR: '127.0.0.1:51051',
    BIFANG_MQ_ADDRESS: 'nats://127.0.0.1:4222',
    BIFANG_MQ_TOPIC: 'orders.created',
    BIFANG_MQ_GROUP: 'orders_worker',
    BIFANG_MQ_STREAM: 'ORDERS',
  })) {
    const line = example.split(/\r?\n/u).find(line => line.startsWith(name + '='));
    assert.equal(line?.slice(name.length + 1).replace(/^(['"])(.*)\1$/u, '$2'), value, name);
  }
  assert.doesNotMatch(example, /\bBIFANG_MQ_(?:PRODUCER_GROUP|TLS|USERNAME|PASSWORD)\b/u);
});

test('same-batch existing backend shares URL across clients while respecting explicit overrides and offline members', t => {
  const { scratch, root, harness, writeRequest } = fixture(t);

  // 1. Configuring dev + release once on one client propagates to sibling clients without re-entering URLs.
  const req = writeRequest({
    adapterPlatforms: { 'react-web': ['web'], tauri: ['macos'], nsh: ['macos'], 'plasmo-extension': ['chrome-mv3'] },
    adapterOptions: {
      'react-web': { serverMode: 'existing', devBaseUrl: 'https://dev.api.example.test', releaseBaseUrl: 'https://api.example.test' },
      tauri: { serverMode: 'existing' },
      nsh: { serverMode: 'existing' },
      'plasmo-extension': { serverMode: 'none' },
    },
  });
  harness('create', '--workspace-members', '--root', root, '--request', req,
    '--select', 'react-web.adapter', '--select', 'tauri.adapter', '--select', 'nsh.desktop', '--select', 'plasmo-extension.adapter', '--apply');

  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'suite_tauri/suite_tauri_gui/backend.config.json'), 'utf8')), {
    dev: 'https://dev.api.example.test',
    release: 'https://api.example.test',
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'suite_nsh/suite_nsh/backend.config.json'), 'utf8')), {
    dev: 'https://dev.api.example.test',
    release: 'https://api.example.test',
  });
  assert.match(fs.readFileSync(path.join(root, 'suite_extension/.env.dev'), 'utf8'), /^PLASMO_PUBLIC_API_BASE_URL=$/mu);

  // Direct edit to one member's .env.beta is automatically discovered when inspecting workspace backend.
  fs.writeFileSync(path.join(root, 'suite_web/.env.beta'), 'VITE_API_BASE_URL=https://direct-beta.example.test\n');
  const inspected = harness('backend', '--root', root);
  assert.equal(inspected.baseUrls.beta, 'https://direct-beta.example.test');
  assert.equal(inspected.sources.beta, 'suite_web/.env.beta');

  // 2. Top-level serviceUrls sets the shared default while allowing an explicit per-member override.
  const overrideRoot = path.join(scratch, 'override-workspace');
  const overrideReq = writeRequest({
    adapterPlatforms: { 'react-web': ['web'], tauri: ['macos'], nsh: ['macos'] },
    serviceUrls: { dev: 'https://dev.api.example.test', release: 'https://api.example.test' },
    adapterOptions: {
      'react-web': { serverMode: 'existing' },
      tauri: { serverMode: 'existing' },
      nsh: { serverMode: 'existing', devBaseUrl: 'https://custom-nsh.example.test' },
    },
  });
  harness('create', '--workspace-members', '--root', overrideRoot, '--request', overrideReq,
    '--select', 'react-web.adapter', '--select', 'tauri.adapter', '--select', 'nsh.desktop', '--apply');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(overrideRoot, 'suite_tauri/suite_tauri_gui/backend.config.json'), 'utf8')), {
    dev: 'https://dev.api.example.test',
    release: 'https://api.example.test',
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(overrideRoot, 'suite_nsh/suite_nsh/backend.config.json'), 'utf8')), {
    dev: 'https://custom-nsh.example.test',
    release: 'https://api.example.test',
  });
});

test('finalize allows additive workspace backend metadata when adding server and client to a committed workspace', t => {
  const { root, harness, writeRequest } = fixture(t);

  const webReq = writeRequest({
    adapterPlatforms: { 'react-web': ['web'] },
    adapterOptions: { 'react-web': { serverMode: 'none' } },
  });
  harness('create', '--workspace-members', '--root', root, '--request', webReq, '--select', 'react-web.adapter', '--apply');
  const firstPreview = harness('finalize', '--root', root, '--project', 'suite_web', '--fallback-username', 'tester');
  harness('finalize', '--root', root, '--project', 'suite_web', '--fallback-username', 'tester', '--apply', firstPreview.sha256);

  const nextReq = writeRequest({
    adapterPlatforms: { 'go-server': ['server'], nsh: ['macos'] },
    adapterOptions: { nsh: { serverMode: 'create' } },
  });
  harness('add', '--workspace-members', '--root', root, '--request', nextReq,
    '--select', 'go-server.adapter', '--select', 'nsh.desktop', '--apply');

  const secondPreview = harness('finalize', '--root', root, '--project', 'suite_server', '--project', 'suite_nsh', '--fallback-username', 'tester');
  const finalized = harness('finalize', '--root', root, '--project', 'suite_server', '--project', 'suite_nsh',
    '--fallback-username', 'tester', '--apply', secondPreview.sha256);
  assert.equal(finalized.status, 'finalized');
});

test('Plasmo Extension with Rust Server skips Go transport, dual Tauri members merge cleanly, and backend sync preserves custom policies', t => {
  const { root, harness, writeRequest } = fixture(t);

  // 1. Create Workspace with Rust Server + Plasmo Extension (firefox first) + Tauri (without deep-link) + NSH.
  const firstReq = writeRequest({
    adapterPlatforms: {
      'rust-server': ['server'],
      'plasmo-extension': ['firefox-mv2', 'chrome-mv3'],
      tauri: ['macos'],
      nsh: ['macos', 'web'],
    },
    adapterOptions: {
      'plasmo-extension': { serverMode: 'create' },
      tauri: { serverMode: 'create' },
      nsh: { serverMode: 'create' },
    },
  });
  const created = harness('create', '--workspace-members', '--root', root, '--request', firstReq,
    '--select', 'rust-server.adapter', '--select', 'plasmo-extension.adapter',
    '--select', 'tauri.adapter', '--select', 'nsh.desktop', '--select', 'nsh.web', '--apply');
  assert.equal(created.status, 'created');

  // Plasmo Extension connected to Rust Server uses the shared Bearer / X-Lang service transport.
  const extRuntime = fs.readFileSync(path.join(root, 'suite_extension/src/data/api/client/httpRuntime.ts'), 'utf8');
  assert.doesNotMatch(extRuntime, /fetch:/u);
  assert.equal(fs.existsSync(path.join(root, 'suite_extension/src/data/api/system.ts')), true);
  // Plasmo Extension exposes unique dev entries regardless of extension-targets.json ordering.
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'workspace.json'), 'utf8'));
  const extEntry = manifest.projects.find(p => p.id === 'suite_extension');
  assert.deepEqual(extEntry.development.map(d => d.id), ['chrome-mv3', 'firefox-mv2']);
  const extTargetsPath = path.join(root, 'suite_extension/extension-targets.json');
  const extPkgPath = path.join(root, 'suite_extension/package.json');
  fs.writeFileSync(extTargetsPath, JSON.stringify(['firefox-mv2', 'chrome-mv3'], null, 2) + '\n');
  const extPkg = JSON.parse(fs.readFileSync(extPkgPath, 'utf8'));
  extPkg.scripts['dev:chrome'] = 'node scripts/build.mjs dev chrome-mv3';
  fs.writeFileSync(extPkgPath, JSON.stringify(extPkg, null, 2) + '\n');
  const reorderedVerify = harness('verify', '--root', root, '--project', 'suite_extension');
  const checkedExt = reorderedVerify.evidence.find(item => item.workspace?.development);
  assert.deepEqual(checkedExt.workspace.development.map(d => d.id), ['firefox-mv2', 'chrome-mv3']);
  // Rust Server should include Tauri & NSH Web dev CORS origins and only enable used integrations.
  const rustHttp = fs.readFileSync(path.join(root, 'suite_server/server/src/http_baseline.rs'), 'utf8');
  assert.match(rustHttp, /http:\/\/localhost:1420/u);
  assert.match(rustHttp, /http:\/\/127\.0\.0\.1:8790/u);
  const rootCargo = fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8');
  assert.doesNotMatch(rootCargo, /^(?:krafka|rdkafka|rocketmq-|mongodb|redis)\b/mu);
  const serverCargo = fs.readFileSync(path.join(root, 'suite_server/server/Cargo.toml'), 'utf8');
  assert.doesNotMatch(serverCargo, /opendal\/services-(?:s3|oss|cos)\b/u);

  // 2. Append a second Tauri member WITH single-instance + deep-link in the same Workspace (no Cargo conflict).
  const secondReq = writeRequest({
    projectId: 'suite_deep',
    adapterPlatforms: { tauri: ['macos'] },
    adapterOptions: { tauri: { serverMode: 'create' } },
  });
  const added = harness('add', '--workspace-members', '--root', root, '--request', secondReq,
    '--select', 'tauri.adapter', '--select', 'tauri.single-instance', '--select', 'tauri.deep-link', '--apply');
  assert.equal(added.status, 'added');
  const deepCargo = fs.readFileSync(path.join(root, 'suite_deep_tauri/suite_deep_tauri_gui/src-tauri/Cargo.toml'), 'utf8');
  assert.match(deepCargo, /^tauri-plugin-single-instance = \{ workspace = true, features = \["deep-link"\] \}$/mu);

  // 3. Custom Tauri CSP img-src, NSH custom HTTP grant, and duplicate .env keys are preserved/cleaned on backend sync.
  const tauriConfPath = path.join(root, 'suite_tauri/suite_tauri_gui/src-tauri/tauri.conf.json');
  const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
  tauriConf.app.security.csp += '; img-src \'self\' https://cdn.images.test';
  fs.writeFileSync(tauriConfPath, JSON.stringify(tauriConf, null, 2) + '\n');

  const nshConfPath = path.join(root, 'suite_nsh/suite_nsh/nsh.json');
  const nshConf = JSON.parse(fs.readFileSync(nshConfPath, 'utf8'));
  const customGrant = { host: 'cdn.images.test', schemes: ['https'], port: 443, pathPrefix: '/' };
  nshConf.capabilities.network.http.push(customGrant);
  fs.writeFileSync(nshConfPath, JSON.stringify(nshConf, null, 2) + '\n');

  const extBetaPath = path.join(root, 'suite_extension/.env.beta');
  fs.writeFileSync(extBetaPath, 'PLASMO_PUBLIC_API_BASE_URL=https://stale.example.test\nPLASMO_PUBLIC_API_BASE_URL=https://old.example.test\n');

  harness('backend', '--root', root, '--stage', 'beta', '--url', 'https://beta.new.test', '--apply');

  const updatedTauri = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
  assert.match(updatedTauri.app.security.csp, /img-src 'self' https:\/\/cdn\.images\.test/u);
  assert.match(updatedTauri.app.security.csp, /https:\/\/beta\.new\.test/u);

  const updatedNsh = JSON.parse(fs.readFileSync(nshConfPath, 'utf8'));
  assert.ok(updatedNsh.capabilities.network.http.some(g => g.host === 'cdn.images.test'));
  assert.ok(updatedNsh.capabilities.network.http.some(g => g.host === 'beta.new.test'));

  const updatedEnvLines = fs.readFileSync(extBetaPath, 'utf8').trim().split('\n')
    .filter(line => line.startsWith('PLASMO_PUBLIC_API_BASE_URL='));
  assert.deepEqual(updatedEnvLines, ['PLASMO_PUBLIC_API_BASE_URL=https://beta.new.test']);
});
