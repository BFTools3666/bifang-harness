import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { projectStatePath } from '../scripts/lifecycle-io.mjs';
import { stageEnvironment } from '../scripts/stage-runner.mjs';
import { createLogoFixture } from './logo-fixture.mjs';
import { harnessJson as harness, runHarness, temporaryDirectory } from './workspace.mjs';

const adapter = 'web-portal.adapter';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

test('门户网站可在空缓存中发现，详情提供五类站点和两种建站方式', t => {
  const cache = path.join(temporaryDirectory(t), 'empty');
  const [match] = harness('discover', '--cache-dir', cache, '--query', '门户网站').matches;
  assert.equal(match.id, adapter);
  assert.equal(match.syncCommand, 'node scripts/harness.mjs packs sync --pack web-portal');
  for (const action of ['create', 'add']) {
    const { forms: [form] } = harness('form', action, '--workspace-members', '--phase', 'details', '--select', adapter);
    assert.deepEqual(form.targetPlatforms.options.map(item => item.value), ['web']);
    assert.deepEqual(form.fields.map(field => field.options.map(option => option.value)), [
      ['marketing', 'corporate', 'product', 'blog', 'landing'], ['hugo', 'plain-static'],
    ]);
  }
});

test('门户与 React Web 并存，追加成员复用站点工具，损坏的草稿不能通过核验', t => {
  const scratch = temporaryDirectory(t, 'bifang-portal-');
  const root = path.join(scratch, 'portal-example');
  const file = path.join(scratch, 'request.json');
  const identity = { nameZh: '门户示例', nameEn: 'Portal Example', owner: 'QA', ...createLogoFixture(scratch) };
  const writeRequest = (projectId, options, platforms = {}) => fs.writeFileSync(file, JSON.stringify({
    ...identity, projectId, adapterPlatforms: { 'web-portal': ['web'], ...platforms }, adapterOptions: { 'web-portal': options },
  }));
  const args = ['--workspace-members', '--root', root, '--request', file, '--select', adapter];
  writeRequest('company', { method: 'react' });
  assert.match(runHarness(['create', ...args]).stderr, /web-portal\.method/u);
  writeRequest('company', { siteType: 'corporate', method: 'plain-static' }, { 'react-web': ['web'] });
  const create = ['create', ...args, '--select', 'react-web.adapter'];
  assert.equal(harness(...create).status, 'preview');
  assert.equal(fs.existsSync(root), false);
  const { projects } = harness(...create, '--apply');
  assert.deepEqual(projects.map(project => project.id).sort(), ['company_portal', 'company_web']);
  const member = path.join(root, 'company_portal');
  const site = path.join(member, 'site');
  const scope = ['--root', root, '--project', 'company_portal'];
  const profile = path.join(site, '.harness/site-profile.json');
  assert.equal(read(profile).status, 'draft');
  assert.equal(read(profile).defaultLanguage, null);
  assert.equal(read(path.join(site, '.harness/analytics.json')).enabled, false);
  assert.equal(fs.existsSync(path.join(site, 'AGENTS.md')), false);
  assert.equal(fs.existsSync(path.join(site, 'scripts/initialize_site.mjs')), false);
  assert.ok(fs.existsSync(path.join(site, 'scripts/validate_harness.mjs')));
  assert.match(fs.readFileSync(path.join(site, 'WEBSITE.md'), 'utf8'), /website-verify/u);
  assert.match(fs.readFileSync(projectStatePath(member, 'bifang/skills/website-initialize/SKILL.md'), 'utf8'), /site\/WEBSITE.md/u);
  assert.deepEqual(harness('load', ...scope, '--focus', 'web-portal.verify').steps.map(step => step.name), ['website-verify']);
  for (const [id, file, task] of [['design', 'visual-checks.md', '首屏太空'], ['verify', 'visual-evidence.md', '视觉验收']]) {
    const relative = 'website-' + id + '/references/' + file;
    const guide = harness('load', ...scope, '--focus', 'web-portal.' + id, '--task', task).taskGuides;
    assert.deepEqual(guide.map(g => g.file), [projectStatePath(member, 'bifang/skills/' + relative)]);
    assert.ok(fs.existsSync(path.join(site, '.agents/skills', relative)));
  }
  assert.equal(harness('verify', ...scope).evidence[0].siteType, 'corporate');
  assert.equal(harness('version', ...scope).version, '0.1.0');
  assert.ok(harness('test', ...scope).results[0].passed > 0);
  // 从 Workspace 根直接运行生成的测试，也应定位到所属站点。
  const direct = execFileSync(process.execPath, ['--test', '--test-reporter=tap', path.join(site, 'scripts/portal.test.mjs')],
    { cwd: root, env: { ...stageEnvironment('test'), PATH: '' }, encoding: 'utf8' });
  assert.match(direct, /^# pass [1-9]\d*$/mu);
  const upgrade = harness('upgrade', ...scope);
  assert.equal(upgrade.scan.projects[0].candidates[0].id, adapter);
  assert.equal(upgrade.after, upgrade.before);

  writeRequest('news', { method: 'hugo' });
  const added = harness('add', ...args, '--apply');
  assert.equal(added.projects[0].id, 'news_portal');
  const news = read(path.join(root, 'news_portal/site/.harness/site-profile.json'));
  assert.equal(news.siteType, 'marketing');
  assert.equal(news.method, 'hugo');
  assert.equal(read(profile).method, 'plain-static');
  fs.writeFileSync(profile, '{}');
  assert.match(runHarness(['verify', ...scope]).stderr, /site-profile\.json/u);
});
