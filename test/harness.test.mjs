import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pinSourceLinks, readPackRegistry, sourceReference } from '../scripts/catalog.mjs';
import { projectStatePath } from '../scripts/lifecycle-io.mjs';
import { buildLayer } from '../scripts/managed-layer.mjs';
import { planSelection } from '../scripts/selection.mjs';
import { engineArgs, engineFile as engine, packRoot, resource, temporaryDirectory, testCatalog } from './workspace.mjs';
import { requireShipTarget } from '../scripts/workflow-forms.mjs';
import { acceptsWorkspaceBackend, describeAdapterCreationForm } from '../scripts/shared-creation-fields.mjs';
import { generateIconSet } from '../.agents/skills/bifang-ui-identity/scripts/icons.mjs';
import { createLogoFixture } from './logo-fixture.mjs';

const harnessRoot = path.dirname(path.dirname(engine));
const tauriProfile = resource('tauri.adapter', 'scripts/tauri_profile_from_plan.mjs');
const roleIds = ['product-manager', 'designer', 'project-manager', 'developer', 'tester', 'operations'];
const designerReference = 'references/frontend-design-direction';
const designerReferenceFiles = ['SKILL.md', 'LICENSE', 'README.md', 'package.json', 'scripts/check-evidence.js'];
const ponytailReference = 'references/ponytail';
const ponytailSkills = ['ponytail', 'ponytail-review', 'ponytail-audit'];

const temporary = t => temporaryDirectory(t, 'bifang-harness-test-');

function invoke(file, args, cwd) {
  if (file === engine) args = engineArgs(args);
  return spawnSync(process.execPath, [file, ...args], { cwd, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
}

function output(file, args, cwd) {
  const result = invoke(file, args, cwd);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function harness(...args) {
  return JSON.parse(output(engine, args));
}

function ids(plan) {
  return plan.steps.map(step => step.id);
}

test('load --summary lists every Skill and guide path without their content', () => {
  const args = ['load', '--role', 'developer', '--select', 'rust-server.adapter', '--task', '数据库查询'];
  const full = harness(...args);
  const brief = harness(...args, '--summary');
  assert.deepEqual(brief.steps.map(step => step.skill), full.steps.map(step => step.skill));
  assert.deepEqual(brief.taskGuides.map(guide => guide.file), full.taskGuides.map(guide => guide.file));
  assert.ok(brief.taskGuides.length && brief.role.skill && brief.steps.every(step => step.description));
  assert.ok(!JSON.stringify(brief).includes('"content"'));
});

test('published map includes the registered packs and their capability entries', () => {
  const result = harness('validate', '--check-map');
  assert.ok(result.valid && result.packs > 0 && result.capabilities > 0);
  const map = harness('map', '--format', 'json');
  assert.equal(map.capabilities.length, result.capabilities);
  assert.equal(map.packs.length, result.packs);
  assert.equal(map.roles.length, result.roles);
  assert.deepEqual(map.roles.map(role => role.id), roleIds);
  assert.deepEqual(map.packs.filter(pack => pack.root === harnessRoot).map(pack => pack.id), ['ui', 'workflow']);
  for (const id of ['git', 'qa', 'release', 'version']) assert.equal(map.packs.find(pack => pack.id === id).builtIn, false);
  for (const id of ['cli.adapter', 'cli.package', 'mcp.adapter', 'mcp.package', 'rust-server.adapter', 'rust-server.package']) {
    assert.ok(map.capabilities.some(item => item.id === id), id);
  }
  const markdown = output(engine, ['map', '--published', '--format', 'markdown']);
  for (const { id, url, branch } of readPackRegistry()) {
    const pack = map.packs.find(pack => pack.id === id);
    const repository = 'https://github.com/BFTools3666/bifang-skills-for-' + id;
    assert.equal(url, repository);
    assert.equal(branch, 'main');
    assert.deepEqual(pack.repository, { url: repository, branch: 'main' });
    assert.ok(markdown.includes('](' + repository + ')'));
    for (const step of map.capabilities.filter(item => item.pack === id)) {
      assert.ok(markdown.includes(repository + '/blob/main/' + path.relative(pack.root, step.skill).split(path.sep).join('/')));
      for (const form of [step.creationForm, step.packageForm].filter(Boolean)) {
        assert.ok(markdown.includes(repository + '/blob/main/' +
          path.relative(pack.root, form.file).split(path.sep).join('/')));
      }
    }
  }
});

test('downstream documentation uses installed references and keeps upstream links for optional material', () => {
  const catalog = testCatalog();
  const plan = planSelection(catalog, ['react.event-stream', 'rust-server.graphql', 'ui.brand-support']);
  const { files } = buildLayer(plan, catalog, harnessRoot);
  const read = name => files.get('skills/' + name + '/SKILL.md').bytes.toString('utf8');
  const apiContract = 'web-review-api-contract/references/data-access.md';
  assert.ok(files.has('skills/' + apiContract));
  assert.match(read('web-review-api-contract'), /\]\(\.\/references\/data-access\.md#列表查询协议强约定\)/u);
  assert.ok(read('web-implement-event-stream').includes('](../' + apiContract + ')'));
  assert.ok(read('rust-server-graphql').includes('](../' + apiContract + '#'));
  const brand = 'bifang-ui-brand-support/assets/brand-support';
  assert.ok([...files.keys()].some(file => file.startsWith('skills/' + brand + '/')));
  assert.match(read('bifang-ui-brand-support'), /\]\(\.\/assets\/brand-support\)/u);

  const standalone = buildLayer(planSelection(catalog, ['rust-server.graphql']), catalog, harnessRoot).files;
  assert.ok(!standalone.has('skills/' + apiContract));
  assert.match(standalone.get('skills/rust-server-graphql/SKILL.md').bytes.toString('utf8'),
    /https:\/\/github\.com\/BFTools3666\/bifang-skills-for-react\/blob\/[^/]+\/\.agents\/skills\/web-review-api-contract\/references\/data-access\.md#/u);
});

test('Rust Server infrastructure and business skills are discoverable and load through the adapter', () => {
  const cases = [
    ['PostgreSQL', 'persistence'],
    ['MongoDB', 'mongodb'],
    ['Redis', 'cache'],
    ['RocketMQ', 'message-queue'],
    ['MinIO', 'object-storage'],
    ['Tonic', 'grpc'],
    ['JSON 日志', 'logging'],
    ['CORS', 'http-middleware'],
    ['客户端兼容', 'adapter', 'http-protocols.md'],
    ['上游超时', 'http-middleware', 'request-resilience.md'],
    ['幂等性', 'persistence', 'write-consistency.md'],
    ['权限撤销', 'http-middleware', 'authentication-and-authorization.md'],
    ['在线迁移', 'persistence', 'query-and-migration.md'],
    ['事务发件箱', 'message-queue', 'reliable-delivery.md'],
    ['可观测性', 'logging', 'service-observability.md'],
    ['备份还原', 'persistence', 'data-recovery.md'],
    ['金额精度', 'persistence', 'business-data.md'],
    ['Webhook', 'http-middleware', 'webhook-ingress.md'],
    ['企业 SSO', 'http-middleware', 'identity-provider.md'],
    ['租户配额', 'http-middleware', 'tenant-quotas.md'],
    ['断点续传', 'object-storage', 'multipart-transfer.md'],
    ['批量 API', 'adapter', 'batch-api.md'],
    ['生产密钥轮换', 'adapter', 'runtime-configuration.md'],
  ];
  const { steps } = harness('load', '--select', 'rust-server.adapter');
  for (const [query, name, guide] of cases) {
    const id = 'rust-server.' + name;
    const { matches } = harness('discover', '--pack', 'rust-server', '--query', query);
    assert.ok(matches.some(match => match.id === id), id + ' should match ' + query);
    const step = steps.find(item => item.id === id);
    assert.ok(step?.content.includes('name: rust-server-' + name + '\n'), id + ' should load its own skill');
    if (guide) assert.ok(step.content.includes(guide), id + ' should link to ' + guide);
  }
});

test('Rust Server task guides follow business changes without activating runtime capabilities', () => {
  const args = ['load', '--select', 'rust-server.adapter'];
  const baseline = harness(...args);
  const profiles = [
    ['模块化单体要定时对账并在订单过期后自动取消', ['architecture-boundaries.md', 'task-scheduling.md'],
      ['service-topology.md', 'service-workflows.md', 'telemetry-export.md']],
    ['微服务独立部署，库存预留失败需要跨服务补偿，网关走服务发现并导出 OTLP',
      ['architecture-boundaries.md', 'service-contracts.md', 'service-workflows.md', 'service-topology.md', 'telemetry-export.md'],
      ['task-scheduling.md', 'cache-resilience.md']],
    ['员工调离部门后不能再看客户档案，定期任务继续处理已授权的数据',
      ['authentication-and-authorization.md', 'task-scheduling.md'], ['telemetry-export.md']],
    ['物流接口挂了，普通下单被拖慢，把失败通知重新发送',
      ['traffic-protection.md', 'write-consistency.md', 'reliable-delivery.md'], ['identity-provider.md']],
    ['支付成功回调要验签，重复通知不重复记账，同时补发漏单',
      ['webhook-ingress.md', 'write-consistency.md', 'reliable-delivery.md'], ['multipart-transfer.md']],
    ['数据库备份还原，误删除后恢复到昨天，给已上线订单表新增字段并分批导入历史数据',
      ['data-recovery.md', 'query-and-migration.md'], ['webhook-ingress.md']],
    ['大文件直传和断点续传，后台批量导出报表，部分失败后续跑',
      ['multipart-transfer.md', 'batch-file-workflows.md', 'reliable-delivery.md'], ['data-recovery.md']],
    ['跨时区结算，退款和金额舍入，账号注销后清理业务数据',
      ['business-data.md'], ['tenant-quotas.md']],
    ['企业单点登录接入 OIDC，租户配额用尽，套餐按月重置',
      ['identity-provider.md', 'tenant-quotas.md'], ['task-scheduling.md']],
    ['一次查询多个订单编号，只重试失败项，轮换生产密钥且旧连接可以平滑退出',
      ['batch-api.md', 'runtime-configuration.md'], ['multipart-transfer.md']],
    ['扣款成功后客户端没收到响应，刷新后继续付款，数据库连接池耗尽和 SQL 慢查询定位',
      ['write-consistency.md', 'request-resilience.md'], ['feature-rollout.md']],
    ['frontend assets and cost assessment', [], ['http-protocols.md', 'SKILL.md']],
  ];
  for (const [task, expected, excluded] of profiles) {
    const result = harness(...args, '--task', task);
    assert.deepEqual(ids(result), ids(baseline));
    assert.deepEqual(result.selected, baseline.selected);
    const files = result.taskGuides.map(guide => path.basename(guide.file));
    if (!expected.length) assert.deepEqual(files, []);
    for (const file of expected) assert.ok(files.includes(file), task + ' 应加载 ' + file);
    for (const file of excluded) assert.ok(!files.includes(file), task + ' 无需读取 ' + file);
    assert.ok(result.taskGuides.every(guide => guide.matched.length && guide.content.includes('# ')));
  }
  const email = harness(...args, '--task', '发送邮箱验证码');
  assert.ok(email.taskGuides.some(guide => guide.capability === 'rust-server.email-verification'));
  assert.ok(!ids(email).includes('rust-server.email-verification'));
  assert.ok(!ids(baseline).includes('rust-server.file-operations'));
});

function mapValidationFixture(t) {
  const copy = temporary(t);
  for (const name of ['scripts', '.agents', 'AGENTS.md', 'README.md', 'GUIDE.md', 'WORKFLOWS.md']) {
    fs.cpSync(path.join(harnessRoot, name), path.join(copy, name), { recursive: true });
  }
  const map = path.join(copy, 'CAPABILITIES.md');
  const validate = (...args) => invoke(path.join(copy, 'scripts', 'harness.mjs'), engineArgs(['validate', '--check-map', ...args]));
  return { map, validate };
}

test('map validation accepts CRLF and rejects outdated content', t => {
  const { map, validate } = mapValidationFixture(t);
  fs.writeFileSync(map, output(engine, ['map', '--published']).replaceAll('\n', '\r\n'));
  const current = validate();
  assert.equal(current.status, 0, current.stderr);

  fs.appendFileSync(map, 'outdated\r\n');
  const outdated = validate();
  assert.equal(outdated.status, 1, outdated.stderr);
  assert.match(outdated.stderr, /CAPABILITIES\.md 已过期/u);
});

test('host adapters expand the applicable shared language standards', () => {
  const { packSources } = testCatalog();
  const cases = [
    ['tauri.adapter', ['react.foundation', 'rust.best-practices', 'rust.core', 'rust.dependency-review']],
    ['nsh.web', ['rust.best-practices', 'rust.core', 'rust.dependency-review']],
    ['react-web.adapter', ['react.foundation']],
    ['plasmo-extension.adapter', ['react.foundation']],
    ['go-server.adapter', []],
    ['rust-server.adapter', ['rust.best-practices', 'rust.core', 'rust.dependency-review']],
    ['cli.adapter', ['rust.best-practices', 'rust.core', 'rust.dependency-review']],
    ['mcp.adapter', ['rust.best-practices', 'rust.core', 'rust.dependency-review']],
  ];
  for (const [adapter, expected] of cases) {
    const { steps } = harness('load', '--select', adapter);
    const shared = steps.filter(step => ['react', 'rust'].includes(step.pack));
    assert.deepEqual(shared.map(step => step.id).sort(), expected);
    for (const step of shared) {
      assert.equal(step.content, pinSourceLinks(fs.readFileSync(step.skill, 'utf8'), packSources));
      assert.ok(steps.indexOf(step) < steps.findIndex(item => item.id === adapter));
    }
  }
  const strings = ids(harness('load', '--select', 'tauri.i18n'));
  assert.ok(strings.indexOf('react.i18n') < strings.indexOf('tauri.i18n'));
});

test('Rust hosts load the shared database and TLS rules without a server dependency', () => {
  for (const term of ['SeaORM', 'SeaQuery', 'SQLx', 'Rustls']) {
    const { matches } = harness('discover', '--pack', 'rust', '--query', term);
    assert.ok(matches.some(step => step.id === 'rust.dependency-review'), term);
  }
  for (const adapter of ['nsh.desktop', 'tauri.adapter', 'cli.adapter', 'mcp.adapter', 'rust-server.adapter']) {
    const { steps, taskGuides } = harness('load', '--select', adapter, '--task', '本地数据库查询和 TLS');
    const standard = steps.find(step => step.id === 'rust.best-practices');
    assert.match(standard.content, /SeaORM.*Entity.*SeaQuery.*SQLx.*Rustls/su);
    assert.ok(taskGuides.some(guide => guide.file.endsWith('technology-standards.md')), adapter);
    assert.equal(steps.some(step => step.id === 'rust-server.persistence'), adapter === 'rust-server.adapter');
  }
});

test('Rust writing is shared while reviews and migration load on demand', () => {
  const core = harness('load', '--select', 'rust.core');
  assert.deepEqual(ids(core), ['rust.best-practices', 'rust.core']);
  assert.match(core.steps[0].content, /morganlinton\/BeautifulRust\/blob\/main\/skills\/rust-best-practices\/SKILL\.md/u);
  const review = harness('load', '--role', 'developer', '--select', 'rust.review');
  assert.deepEqual(ids(review), ['rust.best-practices', 'rust.review']);
  const migration = harness('discover', '--pack', 'rust', '--query', 'rust-anything').matches;
  assert.deepEqual(migration.map(item => item.id), ['rust.migration']);
  const port = harness('load', '--role', 'developer', '--select', migration[0].id);
  assert.deepEqual(ids(port), ['rust.best-practices', 'rust.migration']);
  assert.match(port.steps.at(-1).content, /erkamyaman\/rust-anything\/blob\/main\/skills\/rust-anything\/SKILL\.md/u);
  assert.match(port.steps.at(-1).content, /共享 Cargo 目标目录/u);
});

test('the tester role requires QA and QA resolves the bundled Ponytail review guide', t => {
  const cache = path.join(temporary(t), 'empty-cache');
  const cold = ['--cache-dir', cache];
  const developer = harness('load', '--role', 'developer', ...cold);
  const missing = invoke(engine, ['load', '--role', 'tester', ...cold]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /packs sync --pack qa/u);
  const discovery = harness('discover', '--query', '测试人员', '--pack', 'qa', ...cold);
  assert.equal(discovery.matches[0].syncCommand, 'node scripts/harness.mjs packs sync --pack qa');
  const tester = harness('load', '--role', 'tester', '--task', '应用更新和数据库迁移');
  assert.deepEqual(tester.selected, []);
  assert.deepEqual(ids(tester), ['qa.verify']);
  assert.equal(tester.steps[0].explicit, false);
  assert.ok(tester.role.resources.some(resource => resource.file === tester.steps[0].skill));
  assert.deepEqual(tester.taskGuides.map(guide => [guide.capability, path.basename(guide.file)]),
    [['qa.verify', 'app-update-check.md'], ['qa.verify', 'database-migration-check.md']]);
  assert.deepEqual(ids(developer), []);
  const source = path.dirname(developer.role.skill);
  for (const [entry, skills] of [[developer.role, ponytailSkills], [tester.steps[0], ['ponytail-review']]]) {
    for (const skill of skills) {
      const relative = `${ponytailReference}/${skill}/SKILL.md`;
      const url = new URL(relative, developer.role.source.url).href;
      const file = path.join(source, relative);
      assert.ok(entry.resources.some(resource => resource.url === url && resource.file === file), relative);
      assert.ok(fs.readFileSync(file, 'utf8').split(/\r?\n/u).includes(`name: ${skill}`), relative);
    }
  }
  for (const query of ponytailSkills) {
    const { matches } = harness('discover', '--pack', 'workflow', '--query', query, ...cold);
    assert.deepEqual(matches.map(item => item.id), ['workflow.stages'], query);
  }
  assert.ok(!fs.existsSync(cache));
});

test('a default Workspace member installs the Ponytail guides and resolves both role links', t => {
  const scratch = fs.realpathSync(temporary(t));
  const root = path.join(scratch, 'Ponytail Workspace');
  const request = path.join(scratch, 'create.json');
  fs.writeFileSync(request, JSON.stringify({ projectId: 'ponytail_fixture', nameZh: '开发验收', nameEn: 'Ponytail Fixture',
    owner: 'Tester', adapterPlatforms: { 'go-server': ['server'] }, ...createLogoFixture(scratch) }));
  const { status, projects: [{ id, directory }] } = JSON.parse(output(engine, ['create', '--root', root, '--workspace-members',
    '--select', 'go-server.adapter', '--request', request, '--apply'], scratch));
  assert.equal(status, 'created');
  const managed = projectStatePath(path.join(root, directory), 'bifang');
  const developer = 'skills/bifang-role-developer';
  const tester = 'skills/bifang-role-tester';
  const reference = path.join(managed, developer, ponytailReference);
  const source = path.join(harnessRoot, '.agents', developer, ponytailReference);
  const { active, files } = JSON.parse(fs.readFileSync(path.join(managed, 'inventory.json'), 'utf8'));
  assert.ok(!active.some(id => id.includes('ponytail')));
  for (const file of ['LICENSE', 'README.md', ...ponytailSkills.map(skill => `${skill}/SKILL.md`)]) {
    const relative = `${developer}/${ponytailReference}/${file}`;
    assert.ok(files.some(record => record.path === relative), relative);
    if (file !== 'README.md') {
      assert.deepEqual(fs.readFileSync(path.join(reference, file)), fs.readFileSync(path.join(source, file)), file);
    }
  }
  assert.match(fs.readFileSync(path.join(reference, 'README.md'), 'utf8'),
    /https:\/\/github\.com\/dietrichgebert\/ponytail\/(?:tree|blob)\/[a-f0-9]{40}/iu);
  const review = `${ponytailReference}/ponytail-review/SKILL.md`;
  const developerRole = fs.readFileSync(path.join(managed, developer, 'SKILL.md'), 'utf8');
  for (const skill of ponytailSkills) assert.ok(developerRole.includes(`](./${ponytailReference}/${skill}/SKILL.md)`), skill);
  const testerRole = fs.readFileSync(path.join(managed, tester, 'SKILL.md'), 'utf8');
  assert.ok(testerRole.includes('](../bifang-qa/SKILL.md)'));
  const qa = path.join(managed, 'skills/bifang-qa');
  assert.ok(fs.readFileSync(path.join(qa, 'SKILL.md'), 'utf8').includes(`](../bifang-role-developer/${review})`));
  assert.equal(active.filter(item => item === 'qa.verify').length, 1);
  const member = ['--root', root, '--project', id];
  const focused = harness('load', ...member, '--role', 'tester', '--focus', 'go-server.adapter', '--task', '专项回归和测试报告');
  assert.equal(ids(focused).filter(item => item === 'qa.verify').length, 1);
  assert.ok(ids(focused).includes('go-server.adapter'));
  const guides = focused.taskGuides.filter(guide => guide.capability === 'qa.verify');
  assert.deepEqual(guides.map(guide => guide.file), ['journeys', 'input'].map(name => path.join(qa, 'references', name + '.md')));
  const cli = path.join(qa, 'scripts/qa.mjs');
  const inventory = JSON.parse(output(cli, ['discover', ...member, '--mode', 'focus'], scratch));
  assert.deepEqual(inventory.projects.map(item => item.id), [id]);
  assert.ok(inventory.projects[0].capabilities.includes('qa.verify'));
  assert.ok(inventory.projects[0].stages.unit > 0);
  const demo = path.join(scratch, 'qa-demo');
  output(path.join(packRoot('qa'), 'scripts/demo.mjs'), ['--out', demo], scratch);
  const report = path.join(scratch, 'report');
  output(cli, ['evaluate', '--input', path.join(demo, 'input/passed'), '--out', report], scratch);
  assert.equal(JSON.parse(fs.readFileSync(path.join(report, 'decision.json'), 'utf8')).code, 0);
});

test('designer can find ECC and Taste Skill offline and combine them with native platform guidance', t => {
  const cold = ['--cache-dir', path.join(temporary(t), 'empty-cache')];
  for (const query of ['frontend-design-direction', 'taste-skill']) {
    const search = harness('discover', '--pack', 'ui', '--query', query, ...cold);
    assert.deepEqual(search.matches.map(item => item.id), ['ui.visual-design']);
  }
  const { role, steps } = harness('load', '--role', 'designer', ...cold);
  assert.deepEqual(steps, []);
  const reference = path.join(path.dirname(role.skill), designerReference);
  for (const file of ['SKILL.md', 'scripts/check-evidence.js']) {
    assert.ok(role.resources.some(item => item.file === path.join(reference, file)), file);
  }
  const designer = harness('load', '--role', 'designer', '--select', 'ui.visual-design', ...cold);
  assert.deepEqual(ids(designer), ['ui.foundation', 'ui.visual-design']);
  assert.match(designer.role.content, /load --role designer --select ui\.visual-design/u);
  assert.ok(designer.steps.at(-1).resources.some(item => item.file === path.join(reference, 'SKILL.md')));
  assert.match(designer.steps.at(-1).content, /Leonxlnx\/taste-skill\/blob\/main\/skills\/taste-skill\/SKILL\.md/u);
  const native = ids(harness('plan', '--role', 'designer', '--select', 'nsh.desktop', '--select', 'ui.visual-design'));
  assert.ok(native.includes('nsh.desktop') && native.includes('ui.visual-design'));
  assert.ok(!native.some(id => id.startsWith('react.')));
  assert.ok(!ids(harness('plan', '--role', 'designer', '--select', 'go-server.adapter')).includes('ui.visual-design'));
});

test('business page guides are discoverable offline and match each part of a design task', t => {
  const cold = ['--cache-dir', path.join(temporary(t), 'empty-cache')];
  for (const query of ['业务页面', '管理页', '管理页面', '配置页', '配置页面', '列表验收', '角色权限', '原型评审', '原型验收']) {
    const { matches } = harness('discover', '--pack', 'ui', '--query', query, ...cold);
    assert.ok(matches.some(item => item.id === 'ui.foundation'), query);
  }
  const args = ['load', '--select', 'ui.visual-design', '--role', 'designer', ...cold];
  const baseline = harness(...args);
  const pages = 'business-pages.md';
  const grid = 'data-grid.md';
  const form = 'configuration-pages.md';
  for (const [task, expected] of [
    ['评审管理后台的角色入口和可选范围', [pages]],
    ['角色权限', [pages]],
    ['原型验收', [pages]],
    ['新增列表筛选、分页、本页全选、行拖拽和详情下钻', [grid]],
    ['设置页的字段联动与保存后回读', [form]],
    ['业务原型评审，管理页要支持列表筛选和配置表单', [pages, grid, form]],
    ['更换应用图标', []],
  ]) {
    const { taskGuides, ...plan } = harness(...args, '--task', task);
    assert.deepEqual(plan, baseline);
    assert.deepEqual(taskGuides.map(guide => path.basename(guide.file)), expected, task);
    for (const guide of taskGuides) {
      assert.equal(guide.capability, 'ui.foundation');
      assert.ok(guide.matched.length && guide.content.startsWith('# '));
      for (const step of plan.steps) assert.ok(step.resources.some(item => item.file === guide.file), step.id);
    }
  }
});

test('page guidance requires the GUI foundation within the active focus', t => {
  const task = ['--task', '管理页的列表筛选和配置表单'];
  for (const id of ['react-web.adapter', 'plasmo-extension.adapter', 'tauri.adapter', 'nsh.mobile']) {
    const plan = harness('load', '--select', id, ...task);
    assert.ok(ids(plan).includes('ui.foundation'), id);
    assert.deepEqual(plan.taskGuides.map(item => path.basename(item.file)),
      ['business-pages.md', 'data-grid.md', 'configuration-pages.md'], id);
    assert.ok(!ids(plan).some(active => active.endsWith('.list-view')), id);
  }
  for (const id of ['ui.identity', 'go-server.adapter', 'rust-server.adapter', 'cli.adapter', 'mcp.adapter', 'nsh.tui']) {
    const plan = harness('load', '--select', id, ...task);
    assert.ok(ids(plan).includes('ui.identity'), id);
    assert.ok(!plan.taskGuides.some(item => item.capability === 'ui.foundation'), id);
  }
  const selection = path.join(temporary(t), 'selection.json');
  harness('select', '--select', 'ui.visual-design', '--select', 'go-server.adapter', '--out', selection);
  const focused = harness('load', '--selection', selection, '--focus', 'go-server.adapter', ...task);
  assert.ok(!focused.taskGuides.some(item => item.capability === 'ui.foundation'));
});

test('a created Web project can load its designer and run the installed ECC evidence check', t => {
  const scratch = fs.realpathSync(temporary(t));
  const root = path.join(scratch, 'Designer Workspace');
  const request = path.join(scratch, 'create.json');
  const logo = createLogoFixture(scratch);
  fs.writeFileSync(request, JSON.stringify({ projectId: 'designer_fixture', nameZh: '设计验收', nameEn: 'Designer Fixture',
    owner: 'Tester', adapterPlatforms: { 'react-web': ['web'] }, ...logo }));
  const created = JSON.parse(output(engine, ['create', '--root', root, '--workspace-members',
    '--select', 'react-web.adapter', '--request', request, '--apply'], scratch));
  assert.equal(created.status, 'created');
  const [{ id, directory }] = created.projects;
  const member = path.join(root, directory);
  const scoped = harness('load', '--root', root, '--project', id, '--role', 'designer',
    '--task', '评审管理页的列表筛选和配置表单 D01 D02 D03 D04 D05 D06 切换页面后旧数据又回来了');
  assert.ok(ids(scoped).includes('react-web.adapter'));
  assert.ok(scoped.role.resources.some(item => item.file.endsWith(path.join(designerReference, 'SKILL.md'))));

  const managed = projectStatePath(member, 'bifang');
  const designer = 'skills/bifang-role-designer';
  const installed = path.join(managed, designer, designerReference);
  const inventory = JSON.parse(fs.readFileSync(path.join(managed, 'inventory.json'), 'utf8'));
  const workflow = fs.readFileSync(path.join(managed, 'WORKFLOWS.md'), 'utf8');
  const ui = 'skills/bifang-ui-foundation';
  const foundation = fs.readFileSync(path.join(managed, ui, 'SKILL.md'), 'utf8');
  assert.ok(inventory.files.some(item => item.path === ui + '/references/task-guides.json'));
  assert.ok(workflow.includes('### 业务页面设计与验收'));
  for (const role of ['role-product-manager', 'role-designer', 'role-project-manager', 'role-developer', 'qa']) {
    const entry = fs.readFileSync(path.join(managed, 'skills/bifang-' + role, 'SKILL.md'), 'utf8');
    assert.ok(entry.includes('](../../WORKFLOWS.md#业务页面设计与验收)'), role);
  }
  for (const file of ['business-pages.md', 'data-grid.md', 'configuration-pages.md']) {
    const relative = ui + '/references/' + file;
    assert.ok(workflow.includes('](./' + relative + ')'), file);
    assert.ok(foundation.includes('](./references/' + file + ')'), file);
    const local = path.join(managed, relative);
    assert.equal(scoped.taskGuides.find(guide => guide.file === local)?.content, fs.readFileSync(local, 'utf8'), file);
  }
  for (const role of roleIds) {
    const entry = fs.readFileSync(path.join(managed, 'skills/bifang-role-' + role, 'SKILL.md'), 'utf8');
    assert.ok(entry.includes('](../../WORKFLOWS.md#工程与设计专项)'), role);
  }
  const guides = ['color-and-contrast', 'typography', 'icons-and-imagery', 'responsive-layout',
    'visual-composition', 'interaction-and-motion', 'async-consistency'];
  for (const name of guides) {
    const guide = scoped.taskGuides.find(item => path.basename(item.file) === name + '.md');
    assert.ok(guide?.file.startsWith(managed + path.sep), name);
    assert.equal(guide.content, fs.readFileSync(guide.file, 'utf8'));
    if (guide.capability === 'ui.foundation') {
      assert.ok(workflow.includes('](./' + ui + '/references/' + name + '.md)'), name);
      assert.ok(foundation.includes('](./references/' + name + '.md)'), name);
    }
  }
  const qaTool = path.join(managed, 'skills/bifang-qa/scripts/qa.mjs');
  const drafts = JSON.parse(output(qaTool, ['cases', '--topic', 'T01', '--topic', 'D06'], scratch));
  assert.deepEqual(drafts.cases.map(c => c.id), ['T01.late', 'T01.resume', 'D06.focus']);

  const installedRole = fs.readFileSync(path.join(managed, designer, 'SKILL.md'), 'utf8');
  for (const file of designerReferenceFiles) {
    const relative = designer + '/' + designerReference + '/' + file;
    assert.ok(inventory.files.some(entry => entry.path === relative), relative);
    assert.ok(fs.statSync(path.join(installed, file)).isFile(), relative);
  }
  assert.ok(installedRole.includes('](./' + designerReference + '/SKILL.md)'));
  assert.ok(installedRole.includes('](./' + designerReference + '/scripts/check-evidence.js)'));
  assert.match(fs.readFileSync(path.join(installed, 'README.md'), 'utf8'),
    /https:\/\/github\.com\/affaan-m\/ECC\/tree\/[a-f0-9]{40}\/skills\/frontend-design-direction/u);
  assert.equal(JSON.parse(fs.readFileSync(path.join(member, 'package.json'), 'utf8')).type, 'module');

  const reportFile = path.join(scratch, 'evidence.json');
  const check = path.join(installed, 'scripts/check-evidence.js');
  const observation = { status: 'pass', evidence: 'checked in the fixture' };
  const report = {
    contract: 'Primary action visible on desktop', targetViewports: ['1440x900'],
    accessibility: observation, responsive: observation,
    contentStates: Object.fromEntries(['loading', 'empty', 'error', 'partial', 'success', 'permission']
      .map(state => [state, observation])),
    renderedEvidence: [{ viewport: '1440x900', artifact: path.relative(scratch, logo.logoMaster), observation: 'sample artifact' }],
  };
  fs.writeFileSync(reportFile, JSON.stringify(report));
  assert.match(output(check, [reportFile], member), /Evidence record complete/u);
  fs.writeFileSync(reportFile, JSON.stringify({ ...report, targetViewports: ['1440x900', '390x844'] }));
  const incomplete = invoke(check, [reportFile], member);
  assert.equal(incomplete.status, 1);
  assert.match(incomplete.stderr, /missing target viewport 390x844/u);
});

test('roles load independently and can share the current capability plan', t => {
  const root = temporary(t);
  const selection = path.join(root, 'capabilities.json');
  const roles = harness('map', '--format', 'json', '--packs-dir', root).roles;
  // 使用已同步缓存时，角色正文中的能力包链接固定到缓存提交。
  const { packSources } = testCatalog();
  for (const entry of roles) {
    const loaded = harness('load', '--role', entry.id);
    assert.equal(loaded.role.content, pinSourceLinks(fs.readFileSync(entry.skill, 'utf8'), packSources));
    assert.deepEqual(loaded.selected, []);
    assert.deepEqual(ids(loaded), entry.capabilities ?? []);
  }
  const invalid = invoke(engine, ['load', '--packs-dir', root, '--role', 'unknown']);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /未知角色 unknown/u);

  harness('select', '--select', 'react-web.adapter', '--select', 'go-server.adapter', '--out', selection);
  const args = ['--selection', selection, '--focus', 'go-server.adapter'];
  const plan = harness('plan', ...args);
  const withRole = harness('plan', '--role', 'developer', ...args);
  assert.deepEqual(withRole, { ...plan, role: roles.find(role => role.id === 'developer') });
  const loaded = harness('load', '--role', 'developer', ...args);
  assert.deepEqual(ids(loaded), ids(plan));
  assert.ok(loaded.steps.every(step => step.content));
});

test('the operations role loads the packaging guide and form from each selected host pack', () => {
  const cases = [
    ['cli.adapter', 'cli.package', ['cli-macos', 'cli-windows', 'cli-linux']],
    ['mcp.adapter', 'mcp.package', ['mcp-macos', 'mcp-windows', 'mcp-linux']],
    ['react-web.adapter', 'react-web.build', ['web']],
    ['plasmo-extension.adapter', 'plasmo-extension.package', ['chrome-mv3', 'firefox-mv2']],
    ['go-server.adapter', 'go-server.package', ['darwin/amd64', 'darwin/arm64', 'linux/amd64', 'linux/arm64', 'windows/amd64', 'windows/arm64']],
    ['tauri.adapter', 'tauri.package', ['macos', 'windows', 'linux']],
    ['nsh.web', 'nsh.package', ['macos', 'windows', 'linux', 'android', 'ios-simulator', 'ios', 'web'], ['tui']],
  ];
  for (const [adapter, packaging, buildTargets, projectTargets = []] of cases) {
    const { role, steps } = harness('load', '--role', 'operations', '--select', adapter);
    assert.equal(role.id, 'operations');
    const delivery = steps.filter(step => step.packageForm);
    assert.deepEqual(delivery.map(step => step.id), [packaging]);
    const [{ skill, content, packageForm: { file, source, ...form } }] = delivery;
    assert.ok(content.includes('references/package-form.json'));
    assert.equal(path.dirname(skill), path.dirname(path.dirname(file)));
    assert.deepEqual(form, JSON.parse(fs.readFileSync(file, 'utf8')));
    assert.ok(source.url.endsWith('/references/package-form.json'));
    const targetsFor = workflow => form.targets.filter(target => target.workflow === workflow).map(target => target.value);
    assert.deepEqual(new Set(targetsFor('ship')), new Set(buildTargets));
    assert.deepEqual(new Set(targetsFor('project')), new Set(projectTargets));
  }
});

test('project intake offers development capabilities as one multi-select after basic information', t => {
  const cache = ['--cache-dir', path.join(temporary(t), 'empty-cache')];
  const choices = new Map([
    ['tauri.adapter', /Tauri.*桌面/u],
    ['nsh.adapter', /NSH.*全端/u],
    ['react-web.adapter', /React.*Web/u],
    ['plasmo-extension.adapter', /Plasmo.*扩展|扩展.*Plasmo/u],
    ['go-server.adapter', /Go.*(?:后端服务|服务端)/u],
    ['rust-server.adapter', /Rust.*(?:后端服务|服务端)/u],
    ['cli.adapter', /Rust CLI.*命令行/u],
    ['mcp.adapter', /Rust stdio MCP.*服务/u],
    ['web-portal.adapter', /门户网站.*Hugo.*纯静态/u],
  ]);
  const catalog = testCatalog();
  const registered = new Set(readPackRegistry().map(pack => pack.id));
  const adapters = [...catalog.capabilities.values()].filter(entry => entry.projectEntry && registered.has(entry.pack));
  assert.deepEqual(new Set(choices.keys()), new Set(adapters.map(entry => entry.id)));
  for (const { id } of adapters) {
    const plan = planSelection(catalog, [id]);
    assert.deepEqual(plan.selected, [id]);
    assert.deepEqual(plan.steps.filter(step => step.id === 'qa.verify').map(step => step.explicit), [false], id);
  }
  for (const stage of ['create', 'add']) {
    const scope = stage === 'add' ? ['--workspace-members'] : [];
    const base = harness('form', stage, ...scope, ...cache);
    assert.equal(base.phase, 'base');
    assert.deepEqual(base.fields.map(field => field.id), ['nameZh', 'root', 'projectId', 'nameEn', 'owner']);
    assert.deepEqual(base.adapterPacks, []);
    assert.deepEqual(base.forms, []);
    assert.match(base.interaction.instructions, /--phase capabilities/u);

    const capabilities = harness('form', stage, ...scope, '--phase', 'capabilities', ...cache);
    assert.equal(capabilities.phase, 'capabilities');
    assert.match(capabilities.interaction.instructions, /packs sync --pack/u);
    assert.match(capabilities.interaction.instructions, /value.*--select/u);
    assert.match(capabilities.interaction.instructions, /qa\.verify.*默认加载.*不询问/u);
    assert.equal(capabilities.fields.length, 1);
    const [field] = capabilities.fields;
    assert.equal(field.id, 'capabilities');
    assert.equal(field.type, 'list');
    assert.equal(field.required, true);
    assert.equal(field.options.length, choices.size);
    assert.deepEqual(new Set(field.options.map(option => option.value)), new Set(choices.keys()));
    for (const option of field.options) {
      const { value, label, description, pack } = option;
      assert.deepEqual(Object.keys(option), ['value', 'label', 'description', 'pack']);
      assert.match(label, choices.get(value));
      assert.ok(typeof description === 'string' && description.trim(), value);
      assert.equal(pack, adapters.find(entry => entry.id === value).pack);
    }
    const nsh = field.options.find(option => option.value === 'nsh.adapter');
    assert.match(nsh.description, /桌面.*移动.*Web.*(?:终端|TUI)/u);
  }
  assert.ok(!fs.existsSync(cache[1]), 'the initial capability choices must not require a pack cache');
  fs.mkdirSync(cache[1]);
  fs.writeFileSync(path.join(cache[1], 'current.json'), '{}');
  const proposedRoot = path.join(path.dirname(cache[1]), 'future_project');
  const base = harness('form', 'create', '--root', proposedRoot, ...cache);
  assert.equal(base.phase, 'base');
  assert.equal(base.title, '创建项目');
  assert.equal(base.fields.at(-1).id, 'owner');
  const homeRelativeRoot = '~/' + path.basename(path.dirname(proposedRoot));
  const grouped = harness('form', 'create', '--workspace-members', '--root', homeRelativeRoot, ...cache);
  assert.equal(grouped.phase, 'base');
  assert.equal(grouped.layout, 'workspace-members');
  assert.equal(harness('form', 'create', '--phase', 'capabilities', '--root', proposedRoot, ...cache).phase, 'capabilities');
  const details = harness('form', 'create', '--phase', 'details', '--root', proposedRoot, '--select', 'go-server.adapter');
  assert.deepEqual(details.forms.map(form => form.capability), ['go-server.adapter']);
  assert.ok(!fs.existsSync(proposedRoot));
});

test('local adapters appear in create and add forms without entering the published map', t => {
  const root = temporary(t);
  const pack = path.join(root, 'bifang-skills-for-local');
  const skill = '.agents/skills/local-adapter/SKILL.md';
  const runner = '.agents/skills/local-adapter/workspace.mjs';
  fs.mkdirSync(path.dirname(path.join(pack, skill)), { recursive: true });
  fs.writeFileSync(path.join(pack, skill), '---\nname: local-adapter\ndescription: Local development project.\n---\n');
  fs.writeFileSync(path.join(pack, runner), 'throw new Error("listing executed an adapter");\n');
  fs.writeFileSync(path.join(pack, 'pack.json'), JSON.stringify({
    schemaVersion: 1, id: 'local', title: 'Local Adapter',
    capabilities: [{ id: 'local.adapter', title: 'Local Adapter', phase: 'implement', skill,
      projectEntry: true, memberSuffix: 'local', workspaceLayout: 'nested',
      hooks: { initialize: runner, check: runner, detect: runner } }],
  }));
  const source = ['--packs-dir', root];
  for (const stage of ['create', 'add']) {
    const form = harness('form', stage, '--workspace-members', '--phase', 'capabilities', ...source);
    assert.deepEqual(form.fields[0].options, [
      { value: 'local.adapter', label: 'Local Adapter', description: 'Local development project.', pack: 'local' },
    ]);
    assert.match(form.interaction.instructions, /相同的 --packs-dir/u);
    assert.doesNotMatch(form.interaction.instructions, /packs sync/u);
  }
  assert.ok(harness('map', '--format', 'json', ...source).capabilities.some(item => item.id === 'local.adapter'));
  assert.ok(output(engine, ['map', ...source]).includes('`local.adapter`'));
  const published = output(engine, ['map', '--published', ...source]);
  assert.ok(!published.includes('`local.adapter`') && published.includes('`workflow.forms`'));
  assert.match(invoke(engine, ['map', '--published', '--format', 'json', ...source]).stderr, /仅用于 Markdown/u);
  const { map, validate } = mapValidationFixture(t);
  fs.writeFileSync(map, published);
  const checked = validate(...source);
  assert.equal(checked.status, 0, checked.stderr);
  fs.unlinkSync(path.join(pack, runner));
  assert.match(validate(...source).stderr, /workspace\.mjs/u);
});

test('creating and adding members keep QA out of user choices and request fields', () => {
  for (const stage of ['create', 'add']) {
    const args = ['form', stage, '--workspace-members', '--select', 'react-web.adapter', '--select', 'rust-server.adapter'];
    for (const phase of ['details', 'logo', 'review']) {
      const form = harness(...args, '--phase', phase);
      assert.deepEqual(form.selection, ['react-web.adapter', 'rust-server.adapter']);
      const fields = [...form.fields, ...form.forms.flatMap(adapter => adapter.fields), ...(form.request?.fields ?? [])];
      assert.doesNotMatch(JSON.stringify(fields), /\bqa\b|测试验收|语义审查|\be2e\b/iu);
      assert.match(form.interaction.instructions, /qa\.verify.*默认加载.*不询问/u);
    }
  }
});

test('Workspace creation rejects backend adapters with the same member suffix before preparing details', () => {
  const result = invoke(engine, ['form', 'create', '--workspace-members', '--phase', 'details',
    '--select', 'go-server.adapter', '--select', 'rust-server.adapter']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /go-server\.adapter.*rust-server\.adapter.*_server.*分批/u);
});

test('creation forms expose only the documented phases', t => {
  const cache = ['--cache-dir', path.join(temporary(t), 'empty-cache')];
  const help = output(engine, ['form', '--help', ...cache]);
  assert.match(help, /--phase <base\|capabilities>\]\n/u);
  assert.match(help, /--phase <details\|logo\|review>\] --select/u);
  for (const stage of ['create', 'add']) assert.equal(output(engine, ['form', stage, '--help', ...cache]), help);
  for (const phase of ['direction', 'framework']) {
    const result = invoke(engine, ['form', 'create', '--phase', phase, ...cache]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--phase 请选择 base、capabilities、details、logo、review/u);
  }
  const premature = invoke(engine, ['form', 'create', '--phase', 'logo', ...cache]);
  assert.equal(premature.status, 1);
  assert.match(premature.stderr, /--select <已确认的能力>/u);
  assert.ok(!fs.existsSync(cache[1]), 'common forms must not write an external pack cache');
});

test('release forms describe source publication and package forms expose adapter targets', t => {
  const cache = ['--cache-dir', path.join(temporary(t), 'empty-cache')];
  const search = harness('discover', '--pack', 'version', '--query', '版本管理', ...cache);
  assert.deepEqual(search.matches.map(({ id, synced, syncCommand }) => [id, synced, syncCommand]),
    [['version', false, 'node scripts/harness.mjs packs sync --pack version']]);
  assert.deepEqual(harness('discover', '--pack', 'version', '--query', '版本管理').matches.map(item => item.id),
    ['version.project']);
  assert.deepEqual(harness('discover', '--pack', 'workflow', '--query', 'Harness 升级', ...cache).matches.map(item => item.id),
    ['workflow.self-update', 'workflow.workspace']);
  assert.deepEqual(harness('discover', '--pack', 'workflow', '--query', '下游升级', ...cache).matches.map(item => item.id),
    ['workflow.workspace']);
  assert.deepEqual(harness('discover', '--pack', 'workflow', '--query', '更新Harness', ...cache).matches.map(item => item.id),
    ['workflow.self-update']);
  assert.deepEqual(harness('discover', '--pack', 'workflow', '--query', '创建项目', ...cache).matches.map(item => item.id),
    ['workflow.workspace']);
  const args = ['--select', 'tauri.adapter'];
  assert.deepEqual(harness('form', 'create', ...args).adapterPacks, ['tauri']);
  const release = harness('form', 'release', ...args);
  assert.deepEqual(release.fields.map(field => field.id),
    ['channel', 'remote', 'branch', 'targetBranch', 'tag', 'version', 'date', 'gates']);
  assert.deepEqual(release.fields.filter(({ required }) => required).map(({ id }) => id), ['channel']);
  assert.equal(release.packageTargets, undefined);
  assert.equal(release.forms, undefined);
  const gates = release.fields.find(field => field.id === 'gates');
  assert.deepEqual(gates.choices.map(choice => choice.id), ['e2e', 'semanticReview']);
  assert.match(gates.help, /一次回答/u);
  assert.deepEqual(harness('discover', '--pack', 'workflow', '--query', 'BIFANG_STAGE', ...cache).matches.map(item => item.id),
    ['workflow.stages']);
  const packageForm = harness('form', 'package', ...args);
  const [form] = packageForm.forms;
  assert.ok(packageForm.confirmations.some(item => item.includes('产品版本')));
  assert.ok(packageForm.confirmations.some(item => item.includes('release/artifacts/')));
  assert.equal(form.capability, 'tauri.package');
  assert.ok(form.targets.some(option => option.value === 'linux' && option.workflow === 'ship'));
  const localBuild = harness('form', 'package', '--select', 'go-server.local-build');
  assert.deepEqual(localBuild.localBuilds.map(({ capability, stage }) => [capability, stage]), [['go-server.local-build', 'dev']]);
  assert.equal(packageForm.localBuilds, undefined);
  const web = ['--select', 'nsh.web'];
  const webPackage = harness('form', 'package', ...web);
  const [webForm] = webPackage.forms;
  assert.deepEqual(webPackage.confirmations, packageForm.confirmations);
  assert.deepEqual(webForm.targets.map(target => target.value), ['web']);
  const webRelease = harness('form', 'release', ...web);
  const tuiRelease = harness('form', 'release', '--select', 'nsh.tui');
  for (const candidate of [webRelease, tuiRelease]) {
    assert.deepEqual(candidate.fields, release.fields);
    assert.equal(candidate.packageTargets, undefined);
    assert.equal(candidate.forms, undefined);
  }
  const webPlan = harness('plan', ...web);
  const nshPackage = webPlan.steps.find(step => step.id === 'nsh.package');
  assert.throws(() => requireShipTarget(nshPackage, 'macos', webPlan), /未提供此 ship 目标：macos/u);
});

test('every form asks one question per turn and creation requires a user-provided directory', () => {
  const selected = ['--select', 'tauri.adapter'];
  const forms = [
    harness('form', 'workspace'),
    harness('form', 'add', '--workspace-members'),
    harness('form', 'add', '--workspace-members', ...selected),
    harness('form', 'create'),
    harness('form', 'release', ...selected),
    harness('form', 'package', ...selected),
  ];
  for (const { stage, phase, interaction, fields, request } of forms) {
    assert.equal(interaction?.mode, 'one-question-per-turn', stage);
    assert.match(interaction.instructions, /每轮只问一个.*收到明确答复后再继续/u, stage);
    if (stage === 'workspace' || phase === 'base') {
      assert.equal(fields[0].id, 'nameZh', stage);
      assert.equal(fields[0].label, '您要创建的项目名称叫什么？', stage);
      assert.equal(fields[1].id, 'root', stage);
      assert.equal(fields[1].cliOption, '--root', stage);
      assert.equal(fields[1].required, true, stage);
      assert.ok(!Object.hasOwn(fields[1], 'default'), stage);
      assert.match(interaction.instructions, /保存位置由用户提供.*实际保存目录/u, stage);
      assert.ok(interaction.instructions.includes((stage === 'add' ? 'workspace' : 'root') + ' 作为 --root'), stage);
      assert.match(fields[1].help, stage === 'add' ? /已有下游 Workspace/u : /当前项目目录之外/u, stage);
      assert.match(fields[1].help, /不得含中文/u, stage);
      if (stage !== 'add') assert.match(interaction.instructions, /上级目录.*英文目录名.*--root.*最终路径/u, stage);
    }
    if (stage === 'workspace') {
      assert.deepEqual(fields.map(field => field.id), ['nameZh', 'root']);
      assert.equal(request.option, '--request');
      assert.deepEqual(request.fields.map(field => field.id), ['nameZh', 'nameEn']);
      assert.match(interaction.instructions, /主动译为英文.*bifang-test-project/u);
      assert.match(interaction.instructions, /明确要求创建空 Workspace.*create --empty-workspace/u);
      assert.match(interaction.instructions, /form create --workspace-members.*form add --workspace-members/u);
    } else if (phase === 'base') {
      assert.equal(fields.find(field => field.id === 'nameEn').required, false, stage);
      assert.equal(fields.find(field => field.id === 'projectId').required, false, stage);
      assert.match(interaction.instructions, /补译.*根据英文名拟定项目标识/u, stage);
    }
  }
});

test('grouped creation records each adapter platform without sharing compatible values across hosts', t => {
  const scratch = temporary(t);
  const root = path.join(fs.realpathSync(scratch), 'desktop-platforms');
  const request = path.join(scratch, 'request.json');
  const selection = ['--select', 'nsh.desktop', '--select', 'tauri.adapter'];
  const review = harness('form', 'create', '--workspace-members', '--phase', 'review', ...selection);
  assert.ok(review.request.fields.some(field => field.id === 'adapterPlatforms' && field.required));
  assert.ok(!review.request.fields.some(field => field.id === 'targetPlatforms'));

  const model = { projectId: 'desktop_platforms', nameZh: '桌面双端', nameEn: 'Desktop Platforms',
    owner: 'Fixture', purpose: '确认各端平台独立',
    adapterPlatforms: { nsh: ['macos'], tauri: ['linux'] }, ...createLogoFixture(scratch) };
  const args = ['create', '--workspace-members', '--root', root, '--request', request, ...selection];
  for (const [adapterPlatforms, targetPlatforms, error] of [
    [{ nsh: ['macos'] }, undefined, /adapterPlatforms\.tauri/u],
    [{ ...model.adapterPlatforms, 'react-web': ['web'] }, undefined, /react-web/u],
    [{ ...model.adapterPlatforms, tauri: ['linux', 'linux'] }, undefined, /不重复的目标平台/u],
    [model.adapterPlatforms, ['macos'], /无需 targetPlatforms/u],
  ]) {
    fs.writeFileSync(request, JSON.stringify({ ...model, adapterPlatforms, targetPlatforms }));
    const rejected = invoke(engine, args);
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, error);
    assert.ok(!fs.existsSync(root));
  }
  fs.writeFileSync(request, JSON.stringify(model));
  const expected = [['desktop_platforms_nsh', ['macos']], ['desktop_platforms_tauri', ['linux']]];
  const preview = harness(...args);
  assert.deepEqual(preview.projects.map(({ identity }) => [identity.projectId, identity.targetPlatforms]), expected);
  assert.equal(preview.projects.find(({ identity }) => identity.projectId === 'desktop_platforms_nsh').identityResources.brandSupport, undefined);
  assert.equal(preview.projects.find(({ identity }) => identity.projectId === 'desktop_platforms_tauri').identityResources.brandSupport.source, 'bifang');
  assert.ok(!fs.existsSync(root));
  const result = harness(...args, '--apply');
  assert.deepEqual(result.projects.map(project => [project.id, project.targetPlatforms]), expected);
  // Rust 成员并入 Workspace 根 Cargo 工作区，各自的平台记录在 projects.<目录> 元数据表。
  const cargo = fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8');
  for (const [id, platforms] of expected) {
    assert.ok(!fs.existsSync(path.join(root, id, 'Cargo.toml')));
    const table = cargo.split('[workspace.metadata.bifang-harness.projects.' + id + ']')[1]?.split(/^\[/mu)[0] ?? '';
    assert.match(table, new RegExp('^target-platforms = \\[' + JSON.stringify(platforms[0]) + '\\]$', 'mu'));
  }
});

test('framework details precede the Logo step and the final creation request', t => {
  for (const id of ['go-server', 'nsh', 'plasmo-extension', 'react-web', 'tauri']) {
    const capability = id + '.adapter';
    const selected = harness('form', 'add', '--workspace-members', '--select', capability);
    assert.equal(selected.phase, 'details');
    assert.deepEqual(selected.fields, []);
    if (id === 'tauri') assert.match(selected.interaction.instructions, /内置毕方预设/u);
    assert.deepEqual(selected.forms.map(form => form.capability), [capability]);
    const [{ pack, file, source, capability: _, ...form }] = selected.forms;
    assert.equal(pack, id);
    const { sharedFields, fields: owned, targetPlatforms, requirePlatformsFor, ...definition } = JSON.parse(fs.readFileSync(file, 'utf8'));
    const { fields, targetPlatforms: targets, ...metadata } = form;
    assert.deepEqual(metadata, definition);
    assert.deepEqual(targets.options, targetPlatforms.options);
    assert.deepEqual(fields.slice(0, owned.length), owned);
    assert.equal(new Set(fields.map(field => field.id)).size, fields.length);
    if (sharedFields?.backend) {
      const serviceMode = fields.find(field => field.id === 'serverMode');
      assert.deepEqual(serviceMode.options.map(option => option.value), ['none', 'existing']);
      assert.equal(serviceMode.default, 'none');
      assert.ok(serviceMode.required);
      assert.deepEqual(fields.find(field => field.id === 'devBaseUrl').when.answers.serverMode, ['existing']);
    }
    assert.ok(source.url.endsWith('/references/creation-form.json'));
    if (id === 'react-web') {
      const features = form.fields[0];
      assert.equal(features.id, 'webFeatures');
      assert.match(features.label, /空白页面/u);
      assert.deepEqual(features.default, []);
      assert.deepEqual(features.options.map(option => option.value), ['react-web.identity-session', 'react-web.list-view']);
    }
    if (id === 'nsh') {
      const nshTargets = form.fields.find(field => field.id === 'targets');
      assert.equal(nshTargets.type, 'capabilities');
      assert.equal(nshTargets.required, true);
      assert.deepEqual(nshTargets.options.map(option => option.value), ['nsh.desktop', 'nsh.mobile', 'nsh.web', 'nsh.tui']);
      assert.ok(!Object.hasOwn(selected, 'requirePlatformsFor'));
      const desktop = form.fields.find(field => field.options?.some(option => option.value === 'nsh.tray'));
      assert.deepEqual(desktop.when.capabilities, ['nsh.desktop']);
      assert.ok(form.notes.some(note => /开机启动/u.test(note)));
      assert.deepEqual(fields.find(field => field.id === 'sidebarMode').when.capabilities, ['nsh.desktop']);
    }
  }
  const selection = ['--select', 'nsh.desktop'];
  const details = harness('form', 'create', ...selection);
  assert.deepEqual(details.fields, []);
  assert.deepEqual(details.requirePlatformsFor, ['nsh.desktop']);
  for (const stage of ['create', 'add']) {
    const scope = stage === 'add' ? ['--workspace-members'] : [];
    const logo = harness('form', stage, ...scope, '--phase', 'logo', ...selection);
    assert.equal(logo.phase, 'logo');
    assert.equal(logo.skill, 'ui.identity');
    assert.deepEqual(logo.fields.map(field => [field.id, field.required]), [['logoCandidates', true], ['logoMaster', true]]);
    assert.deepEqual(logo.logo, { candidateIds: ['candidate-1', 'candidate-2', 'candidate-3'], selectionRequired: true });
    const review = harness('form', stage, ...scope, '--phase', 'review', ...selection);
    assert.equal(review.phase, 'review');
    assert.equal(review.title, '创建项目');
    assert.equal(review.review.title, review.title);
    assert.deepEqual(review.fields, []);
    const fields = review.request.fields.map(field => field.id);
    const platforms = stage === 'add' ? 'adapterPlatforms' : 'targetPlatforms';
    for (const id of ['projectId', 'nameZh', 'nameEn', 'owner', platforms, 'adapterOptions', 'logoCandidates', 'logoMaster']) {
      assert.ok(fields.includes(id), id);
    }
    for (const id of ['logoCandidates', 'logoMaster']) assert.equal(review.request.fields.find(field => field.id === id).required, true);
    assert.equal(fields.includes('purpose'), stage === 'add');
    assert.equal(review.request.fields.find(field => field.id === 'purpose')?.required, stage === 'add' ? false : undefined);
    assert.equal(review.request.fields.find(field => field.id === 'requirements').required, false);
    for (const id of ['root', 'direction', 'selection', 'framework', 'frameworks']) assert.ok(!fields.includes(id), id);
  }
  const scratch = temporary(t);
  const request = path.join(scratch, 'request.json');
  fs.writeFileSync(request, JSON.stringify({ projectId: 'form_fixture', nameZh: '表单验收',
    nameEn: 'Form Fixture', owner: 'Tester', targetPlatforms: ['macos', 'web'],
    ...createLogoFixture(scratch) }));
  const args = ['create', '--root', path.join(scratch, 'form_fixture'), '--request', request, '--select', 'nsh.web'];
  const unavailable = invoke(engine, args);
  assert.notEqual(unavailable.status, 0);
  assert.match(unavailable.stderr, /创建表单未提供目标平台：macos/u);
  assert.equal(harness(...args, '--select', 'nsh.desktop').status, 'preview');
});

test('project creation requires three distinct valid PNG candidates and a selection before writing', t => {
  const scratch = temporary(t);
  const root = path.join(scratch, 'logo_selection');
  const request = path.join(scratch, 'request.json');
  const { logoCandidates, logoMaster } = createLogoFixture(scratch);
  const model = { projectId: 'logo_selection', nameZh: '标识验收', nameEn: 'Logo Selection', owner: 'Tester',
    targetPlatforms: ['web'], logoCandidates, logoMaster };
  const invalidPng = path.join(scratch, 'invalid.png');
  const duplicatePng = path.join(scratch, 'duplicate.png');
  fs.writeFileSync(invalidPng, 'invalid PNG');
  fs.copyFileSync(logoMaster, duplicatePng);
  const { 'candidate-3': unused, ...incomplete } = logoCandidates;
  const args = ['create', '--root', root, '--request', request, '--select', 'react-web.adapter'];
  for (const [change, pattern] of [
    [{ logoCandidates: undefined }, /logoCandidates/u],
    [{ logoCandidates: incomplete }, /logoCandidates|candidate-3/u],
    [{ logoCandidates: { ...logoCandidates, 'candidate-3': logoMaster } }, /logoCandidates|candidate-3/u],
    [{ logoCandidates: { ...logoCandidates, 'candidate-3': duplicatePng } }, /logoCandidates|candidate-3/u],
    [{ logoCandidates: { ...logoCandidates, 'candidate-3': invalidPng } }, /PNG/u],
    [{ logoMaster: undefined }, /logoMaster/u],
    [{ logoMaster: duplicatePng }, /logoMaster|候选/u],
  ]) {
    fs.writeFileSync(request, JSON.stringify({ ...model, ...change }));
    for (const mode of [[], ['--apply']]) {
      const result = invoke(engine, [...args, ...mode]);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, pattern);
      assert.ok(!fs.existsSync(root));
    }
  }
});

test('shared backend prompts are scoped per member for both current and cached adapter forms', () => {
  const args = ['form', 'create', '--workspace-members', '--phase', 'details'];
  const adapters = ['go-server.adapter', 'nsh.mobile', 'tauri.adapter', 'react-web.adapter', 'plasmo-extension.adapter'];
  const current = harness(...args, ...adapters.flatMap(id => ['--select', id]));
  const form = new Map(current.forms.map(item => [item.pack, item.fields]));
  const field = (pack, id) => form.get(pack).find(item => item.id === id);
  assert.equal(field('go-server', 'serverMode'), undefined);

  const clients = ['nsh', 'tauri', 'react-web', 'plasmo-extension'];
  for (const pack of clients) {
    assert.deepEqual(field(pack, 'serverMode').options, field('nsh', 'serverMode').options);
    assert.equal(field(pack, 'serverMode').default, ['nsh', 'tauri'].includes(pack) ? 'none' : 'create');
    assert.deepEqual(field(pack, 'devBaseUrl').when, { answers: { serverMode: ['existing'] } });
    assert.deepEqual(field(pack, 'devBaseUrl').requiredWhen, [{ answers: { serverMode: ['existing'] } }]);
    for (const stage of ['testBaseUrl', 'betaBaseUrl', 'releaseBaseUrl']) {
      assert.equal(field(pack, stage), undefined);
    }
  }
  assert.deepEqual(field('react-web', 'primaryColor'), field('plasmo-extension', 'primaryColor'));

  const step = testCatalog().capabilities.get('plasmo-extension.adapter');
  const { sharedFields, ...ownForm } = step.creationForm;
  const unshared = { ...step, creationForm: ownForm };
  assert.ok(acceptsWorkspaceBackend(step) && !acceptsWorkspaceBackend(unshared));
  assert.deepEqual(describeAdapterCreationForm(unshared).fields, []);
});

test('NSH creation preview requires a platform for every selected target and defaults brand data to bifang preset', t => {
  const selected = ['--select', 'nsh.desktop', '--select', 'nsh.mobile', '--select', 'nsh.about'];
  const details = harness('form', 'create', ...selected);
  assert.deepEqual(details.requirePlatformsFor, ['nsh.desktop', 'nsh.mobile']);
  assert.deepEqual(details.fields, []);
  assert.match(details.interaction.instructions, /内置毕方预设/u);
  const review = harness('form', 'create', '--phase', 'review', ...selected);
  assert.equal(review.request.fields.find(field => field.id === 'brandSupportRoot').required, false);

  const scratch = temporary(t);
  const destination = path.join(scratch, 'nsh_preview');
  const request = path.join(scratch, 'request.json');
  const model = { projectId: 'nsh_preview', nameZh: '多端预览', nameEn: 'Preview', owner: 'Fixture',
    targetPlatforms: ['macos'], ...createLogoFixture(scratch) };
  const args = ['create', '--root', destination, '--request', request, ...selected];
  const missing = pattern => {
    fs.writeFileSync(request, JSON.stringify(model));
    const result = invoke(engine, args);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, pattern);
    assert.equal(fs.existsSync(destination), false);
  };
  missing(/nsh\.mobile 缺少适用的目标平台/u);
  model.targetPlatforms.push('android');
  fs.writeFileSync(request, JSON.stringify(model));
  assert.equal(harness(...args).identityResources.brandSupport.source, 'bifang');

  model.brandSupportRoot = 'bifang';
  fs.writeFileSync(request, JSON.stringify(model));
  assert.equal(harness(...args).identityResources.brandSupport.source, 'bifang');
  delete model.brandSupportRoot;
  model.adapterOptions = { nsh: { brandSupportRoot: 'bifang' } };
  missing(/未知 NSH 初始化参数：brandSupportRoot/u);
});

test('selected desktop, web and server capabilities can create one combined project', t => {
  const scratch = temporary(t);
  const cache = ['--cache-dir', path.join(scratch, 'empty-cache')];
  const routes = harness('form', 'create', '--phase', 'capabilities', ...cache);
  const adapters = ['tauri.adapter', 'react-web.adapter', 'go-server.adapter'];
  const options = routes.fields[0].options;
  const chosen = adapters.map(id => options.find(option => option.value === id));
  assert.ok(chosen.every(option => option && !Object.hasOwn(option, 'framework') && !Object.hasOwn(option, 'selection')));
  const selection = chosen.flatMap(option => ['--select', option.value]);
  const details = harness('form', 'create', ...selection);
  assert.deepEqual(details.forms.map(form => form.capability).sort(), [...adapters].sort());
  const serviceMode = details.forms.find(form => form.capability === 'react-web.adapter').fields
    .find(field => field.id === 'serverMode');
  assert.match(serviceMode.options.find(option => option.value === 'create').label, /本次创建的后端/u);
  const review = harness('form', 'create', '--phase', 'review', ...selection);
  assert.ok(!review.request.fields.some(field => ['framework', 'frameworks'].includes(field.id)));

  const projectId = 'form_composition';
  const request = path.join(scratch, 'request.json');
  const root = path.join(fs.realpathSync(scratch), projectId);
  const logo = createLogoFixture(scratch);
  const input = {
    projectId, nameZh: '组合验收', nameEn: 'Composition Fixture', owner: 'Tester',
    targetPlatforms: ['macos', 'web', 'server'], ...logo,
  };
  const args = ['create', '--root', root, '--request', request, ...selection];
  fs.writeFileSync(request, JSON.stringify({ ...input, frameworks: adapters }));
  const derivedFrameworks = invoke(engine, args);
  assert.equal(derivedFrameworks.status, 1);
  assert.match(derivedFrameworks.stderr, /未知字段 frameworks/u);
  fs.writeFileSync(request, JSON.stringify({ ...input, targetPlatforms: ['web', 'server'] }));
  const incompletePlatforms = invoke(engine, args);
  assert.equal(incompletePlatforms.status, 1);
  assert.match(incompletePlatforms.stderr, /tauri\.adapter.*目标平台|目标平台.*tauri\.adapter/u);
  fs.writeFileSync(request, JSON.stringify(input));
  const preview = harness(...args);
  assert.equal(preview.status, 'preview');
  assert.equal(preview.title, '创建项目');
  assert.equal(preview.root, root);
  assert.deepEqual(preview.initializers.slice().sort(), [...adapters, 'tauri.rust-core'].sort());
  assert.deepEqual(preview.identity.targetPlatforms, input.targetPlatforms);
  const candidates = Object.fromEntries(Object.entries(logo.logoCandidates).map(([id, file]) =>
    [id, createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));
  assert.deepEqual(preview.identityResources.logo, { master: '.harness/identity/logo-master.png',
    sha256: candidates['candidate-2'], selectedCandidate: 'candidate-2', candidates });
  assert.ok(!fs.existsSync(root));
  const result = harness(...args, '--apply');
  assert.equal(result.status, 'created');
  assert.equal(result.title, preview.title);
  assert.deepEqual(result.verified.map(entry => entry.capability).sort(), [...adapters].sort());
  assert.deepEqual(result.verified.find(entry => entry.capability === 'tauri.adapter').platforms, ['macos']);
  assert.match(fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8'), /^target-platforms = \["macos"\]$/mu);
  assert.deepEqual(result.identityResources, preview.identityResources);
  const selectedIcons = generateIconSet(fs.readFileSync(logo.logoMaster));
  assert.deepEqual(fs.readFileSync(path.join(root, result.identityResources.logo.master)), selectedIcons.get('logo-master.png'));
  const desktopLogo = fs.readFileSync(path.join(root, projectId + '_gui/public/app-identity/logo.png'));
  const webLogo = fs.readFileSync(path.join(root, projectId + '_web/public/logo.png'));
  assert.deepEqual(desktopLogo, selectedIcons.get('logo.png'));
  assert.deepEqual(webLogo, selectedIcons.get('logo.png'));
  assert.equal(result.initialized.find(entry => entry.capability === 'react-web.adapter').serverMode, 'create');
});

test('Git, version and release load from independent directories without an adapter', t => {
  const root = temporary(t);
  for (const id of ['ui', 'workflow']) fs.mkdirSync(path.join(root, 'bifang-skills-for-' + id));
  for (const id of ['git', 'qa', 'release', 'version']) fs.cpSync(packRoot(id), path.join(root, 'bifang-skills-for-' + id), {
    recursive: true,
    filter: file => path.basename(file) !== '.git',
  });
  const args = ['--packs-dir', root, '--select', 'git.release', '--select', 'ui.foundation'];
  const plan = harness('plan', ...args);
  assert.deepEqual(ids(plan), ['git.commits', 'workflow.forms', 'workflow.stages', 'version.project', 'ui.foundation', 'git.cleanup', 'git.release']);
  assert.deepEqual(harness('plan', '--packs-dir', root, '--select', 'version.project').selected, ['version.project']);
  assert.deepEqual(ids(harness('load', '--packs-dir', root, '--select', 'version.project')), ['version.project']);
  const loaded = harness('load', ...args);
  assert.deepEqual(ids(loaded), ids(plan));
  const git = loaded.steps.find(step => step.id === 'git.commits');
  assert.ok(git.resources.some(item => item.file === path.join(path.dirname(git.skill), 'references/commit-convention.md')));
  for (const step of loaded.steps) {
    assert.equal(step.content, fs.readFileSync(step.skill, 'utf8'));
    assert.equal(step.name, path.basename(path.dirname(step.skill)));
  }
  const release = harness('load', '--packs-dir', root, '--select', 'release.workflow').steps.at(-1);
  assert.equal(release.id, 'release.workflow');
  assert.deepEqual(release.resources.map(item => item.url).sort(),
    ['https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md#应用更新与整包升级',
      'https://github.com/BFTools3666/bifang-skills-for-version/blob/main/.agents/skills/bifang-workflow-version/SKILL.md#同步外部版本与构建号',
      'scripts/release-forms.mjs', 'scripts/release-notes.mjs', 'scripts/release-records.mjs', 'scripts/release-workflow.mjs']);
  for (const id of ['workflow.version', 'cli.adapter', 'cli.package', 'mcp.adapter']) {
    const excluded = invoke(engine, ['plan', '--packs-dir', root, '--select', id]);
    assert.notEqual(excluded.status, 0);
    assert.ok(excluded.stderr.includes('未知能力 ' + id));
  }
});

test('Mantine list skills load from their selected host pack', () => {
  const cases = [['react-web', 'tauri'], ['tauri', 'react-web']];
  for (const [host, other] of cases) {
    const id = host + '.list-view';
    const { steps } = harness('load', '--select', id);
    const list = steps.find(step => step.id === id);
    assert.equal(list.pack, host);
    assert.ok(list.skill.startsWith(path.join(packRoot(host), '.agents', 'skills') + path.sep));
    assert.ok(steps.some(step => step.id === 'ui.foundation'));
    assert.ok(!steps.some(step => step.pack === other));
  }
});

test('Tauri expands its fixed baseline and leaves optional capabilities off', () => {
  const plan = harness('plan', '--select', 'tauri.adapter');
  const selected = ids(plan);
  assert.deepEqual(plan.selected, ['tauri.adapter']);
  for (const required of ['git.commits', 'git.release', 'ui.foundation', 'ui.identity', 'ui.brand-support',
    'tauri.rust-core', 'tauri.dependency-review', 'tauri.system-locale', 'tauri.window-state',
    'tauri.dialog', 'tauri.support-surfaces']) {
    assert.ok(selected.includes(required));
  }
  for (const optional of ['tauri.single-instance', 'tauri.deep-link', 'tauri.system-tray', 'tauri.list-view']) {
    assert.ok(!selected.includes(optional));
  }
});

test('explicit opt-in and prerequisite order hold through Tauri configuration', t => {
  const root = temporary(t);
  const failed = invoke(engine, ['select', '--select', 'tauri.deep-link', '--out', path.join(root, 'missing.json')], root);
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /tauri\.deep-link 要求显式同选 tauri\.single-instance/u);
  assert.ok(!fs.existsSync(path.join(root, 'missing.json')));

  const requested = ['plan', '--select', 'tauri.verify', '--select', 'tauri.deep-link',
    '--select', 'tauri.single-instance', '--select', 'tauri.global-shortcut'];
  const plan = JSON.parse(output(engine, requested, root));
  const steps = ids(plan);
  assert.ok(steps.indexOf('tauri.single-instance') < steps.indexOf('tauri.deep-link'));
  assert.ok(steps.indexOf('tauri.deep-link') < steps.indexOf('tauri.verify'));
  assert.ok(steps.indexOf('tauri.verify') < steps.indexOf('git.release'));
  const file = path.join(root, 'plan.json');
  fs.writeFileSync(file, JSON.stringify(plan));
  const profile = output(tauriProfile, ['--plan', file, '--sidebar-mode', 'compact']);
  assert.match(profile, /^single_instance: enabled$/mu);
  assert.match(profile, /^deep_link: enabled$/mu);
  assert.match(profile, /^system_tray: disabled$/mu);
  assert.match(profile, /^sidebar_mode: compact$/mu);
  assert.match(profile, /gui-global-shortcut-contract\n\{\n {2}"schemaVersion": 1,\n {2}"actions": \[\]/u);
});

test('saved NSH selection works from a different cwd and focus preserves required opt-ins', t => {
  const root = temporary(t);
  const file = path.join(root, 'capabilities.json');
  const args = ['select', '--select', 'nsh.desktop', '--select', 'nsh.web',
    '--select', 'nsh.single-instance', '--select', 'nsh.deep-link', '--out', file];
  const serialized = output(engine, args, root);
  assert.equal(fs.readFileSync(file, 'utf8'), serialized);
  const duplicate = invoke(engine, args, root);
  assert.notEqual(duplicate.status, 0);
  assert.match(duplicate.stderr, /选择文件已存在/u);
  assert.equal(fs.readFileSync(file, 'utf8'), serialized);
  assert.deepEqual(fs.readdirSync(root), ['capabilities.json']);

  const web = harness('load', '--selection', file, '--focus', 'nsh.web');
  assert.ok(ids(web).includes('ui.foundation') && ids(web).includes('nsh.web'));
  assert.ok(!ids(web).includes('nsh.desktop') && !ids(web).includes('nsh.deep-link') && !ids(web).includes('git.release'));
  assert.deepEqual(ids(harness('load', '--selection', file, '--focus', 'git.release')),
    ['git.commits', 'workflow.forms', 'workflow.stages', 'version.project', 'git.cleanup', 'git.release']);
  const deepLink = ids(harness('plan', '--selection', file, '--focus', 'nsh.deep-link'));
  assert.ok(deepLink.indexOf('nsh.desktop') < deepLink.indexOf('nsh.single-instance'));
  assert.ok(deepLink.indexOf('nsh.single-instance') < deepLink.indexOf('nsh.deep-link'));
});

test('invalid NSH combinations fail with no inferred host or opt-in', () => {
  const incompatible = invoke(engine, ['plan', '--select', 'nsh.tui', '--select', 'tauri.adapter']);
  assert.notEqual(incompatible.status, 0);
  assert.match(incompatible.stderr, /nsh\.adapter 与 tauri\.adapter 互斥/u);
  const twoInitializers = invoke(engine, ['plan', '--select', 'nsh.core-review', '--select', 'tauri.adapter']);
  assert.notEqual(twoInitializers.status, 0);
  assert.match(twoInitializers.stderr, /nsh\.rust-core 与 tauri\.rust-core 互斥/u);
  const lacksDesktop = invoke(engine, ['plan', '--select', 'nsh.single-instance']);
  assert.notEqual(lacksDesktop.status, 0);
  assert.match(lacksDesktop.stderr, /显式同选 nsh\.desktop/u);
  const terminal = ids(harness('plan', '--select', 'nsh.tui'));
  assert.ok(!terminal.includes('ui.foundation'));
});

test('a sibling pack loads by its manifest and reports a missing prerequisite', t => {
  const root = temporary(t);
  const pack = path.join(root, 'bifang-skills-for-demo');
  const relative = '.agents/skills/demo-entry/SKILL.md';
  const file = path.join(pack, relative);
  const manifest = {
    schemaVersion: 1, id: 'demo', title: 'Demo',
    capabilities: [{ id: 'demo.entry', title: 'Demo entry', phase: 'implement', skill: relative }],
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '---\nname: demo-entry\ndescription: A local portability fixture.\n---\n\n# Demo\n');
  const manifestFile = path.join(pack, 'pack.json');
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  const loaded = harness('load', '--packs-dir', root, '--select', 'demo.entry');
  assert.equal(loaded.steps[0].name, 'demo-entry');
  assert.equal(fs.realpathSync(loaded.steps[0].skill), fs.realpathSync(file));

  manifest.capabilities[0].requires = ['demo.missing'];
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  assert.match(output(engine, ['map', '--packs-dir', root]), /demo\.missing/u);
  const invalid = invoke(engine, ['plan', '--packs-dir', root, '--select', 'demo.entry']);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /demo\.entry 需要缺失的能力 demo\.missing/u);
});

test('shipping capability validation requires a locally retained form with unique targets', t => {
  const root = temporary(t);
  const pack = path.join(root, 'bifang-skills-for-demo');
  const relative = '.agents/skills/demo-package';
  const directory = path.join(pack, relative);
  fs.mkdirSync(path.join(directory, 'references'), { recursive: true });
  fs.writeFileSync(path.join(directory, 'SKILL.md'), '---\nname: demo-package\ndescription: Local packaging fixture.\n---\n');
  fs.writeFileSync(path.join(directory, 'ship.mjs'), 'throw new Error("validation executed the hook");\n');
  const capability = { id: 'demo.package', title: 'Demo package', phase: 'deliver', skill: relative + '/SKILL.md',
    hooks: { ship: relative + '/ship.mjs' } };
  const saveManifest = () => fs.writeFileSync(path.join(pack, 'pack.json'),
    JSON.stringify({ schemaVersion: 1, id: 'demo', title: 'Demo', capabilities: [capability] }));
  const validate = () => invoke(engine, ['validate', '--packs-dir', root]);
  saveManifest();
  assert.match(validate().stderr, /缺少打包指引表单/u);

  capability.packageForm = 'references/package-form.json';
  saveManifest();
  const target = { value: 'web', label: 'Web', workflow: 'ship', guidance: 'Static files.' };
  const form = { schemaVersion: 1, title: 'Package', targetPrompt: 'Select a target.',
    targets: [target, target], confirmations: ['Confirm the output path.'] };
  const file = path.join(directory, capability.packageForm);
  fs.writeFileSync(file, JSON.stringify(form));
  assert.match(validate().stderr, /目标值须唯一/u);

  fs.writeFileSync(file, JSON.stringify({ ...form, targets: [target] }));
  assert.equal(validate().status, 0);
  fs.writeFileSync(file, JSON.stringify({ ...form, targets: [{ ...target, requires: ['demo.missing'] }] }));
  assert.match(validate().stderr, /打包目标 web 引用了缺失能力 demo\.missing/u);
  fs.writeFileSync(file, JSON.stringify({ ...form, targets: [target] }));
  capability.omitFromDownstream = ['references'];
  saveManifest();
  assert.match(validate().stderr, /应为可随 Skill 装入下游/u);
});

test('owned Skill references use materialized remote or local pack targets', () => {
  const catalog = testCatalog();
  const invalid = [];
  function check(file, root) {
    const markdown = fs.readFileSync(file, 'utf8');
    for (const [, link] of markdown.matchAll(/(?<!!)\[[^\]\n]+\]\(([^()\s]+)\)/gu)) {
      if (link.startsWith('#')) continue;
      if (!/^[a-zA-Z][\w+.-]*:/u.test(link)) {
        const relativeLink = decodeURIComponent(link.split('#', 1)[0]);
        const local = path.resolve(path.dirname(file), relativeLink);
        const relative = path.relative(root, local);
        if (!path.isAbsolute(relativeLink) && relative !== '..' && !relative.startsWith('..' + path.sep) &&
            !path.isAbsolute(relative) && fs.existsSync(local)) continue;
        invalid.push(`${path.relative(root, file)} → ${link}`);
        continue;
      }
      const target = sourceReference(link, catalog);
      if (target && !fs.existsSync(target)) invalid.push(`${path.relative(root, file)} → ${link}`);
    }
  }
  function inspect(directory, root) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory() && entry.name !== 'assets') inspect(file, root);
      if (entry.isFile() && entry.name.endsWith('.md')) check(file, root);
    }
  }
  for (const root of new Set(catalog.packs.map(pack => pack.root))) {
    check(path.join(root, 'README.md'), root);
    inspect(path.join(root, '.agents', 'skills'), root);
  }
  for (const file of ['AGENTS.md', 'CAPABILITIES.md', 'WORKFLOWS.md']) check(path.join(harnessRoot, file), harnessRoot);
  assert.deepEqual(invalid, []);
});

test('search finds skill triggers, then load resolves Git resources', () => {
  const found = harness('discover', '--query', '浏览器存储 IndexedDB', '--pack', 'react', '--phase', 'implement').matches;
  assert.deepEqual(found.map(item => item.id), ['react.browser-storage']);
  assert.match(found[0].description, /Web Storage/u);
  const host = harness('load', '--select', 'nsh.rust-core').steps.find(item => item.id === 'nsh.rust-core');
  const crossPack = host.resources.find(item => item.url.includes('/bifang-skills-for-rust/'));
  assert.equal(crossPack.file, testCatalog().capabilities.get('rust.core').skill);
  assert.match(host.source.url, /github\.com\/BFTools3666\/bifang-skills-for-nsh\/blob\//u);
});
