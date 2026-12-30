import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { writeTree } from '../scripts/lifecycle-io.mjs';
import { buildLayer } from '../scripts/managed-layer.mjs';
import { planSelection } from '../scripts/selection.mjs';
import { engineArgs, engineFile, resource, testCatalog } from './workspace.mjs';

const harnessRoot = path.dirname(path.dirname(engineFile));
const target = {
  project: 'fixture', environment: 'isolated', channel: 'preview', release: 'fixture-build',
  distribution: 'test users', artifactSha256: 'b9'.repeat(32),
};
const authorization = { ...target, reference: 'publication-approval' };
const checked = { id: 'admin-upload', phase: 'verification', kind: 'isolated-rehearsal',
  status: 'passed', summary: 'Unsigned installer without a build receipt accepted and recorded', reference: 'upload-request' };
const clause = 'Published clients must verify the actual artifact digest.';
const requirement = { file: 'policy.md', line: 2, text: clause };

function run(...args) {
  return spawnSync(process.execPath, [engineFile, ...engineArgs(args)], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
}

function output(...args) {
  const result = run(...args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-update-check-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'policy.md'), '# Policy\n' + clause + '\n');
  const request = path.join(root, 'request.json');
  const args = ['app-update', 'check', '--root', root, '--request', request];
  function model(input) {
    fs.writeFileSync(request, JSON.stringify(input));
    return args;
  }
  return { root, model, check: input => output(...model(input)) };
}

test('unsigned installer upload can pass while report, delivery and device activation have separate outcomes', t => {
  const { check } = fixture(t);
  const result = check({ target, operation: 'rehearsal', checks: [
    checked,
    { ...checked, id: 'report', kind: 'report', summary: 'Generated test report' },
    { ...checked, id: 'health', kind: 'health', summary: 'Update service healthy' },
    { ...checked, id: 'target-response', kind: 'service-delivery', summary: 'The update matched the requested channel and host capabilities' },
    { ...checked, id: 'staging', kind: 'client-staging', summary: 'Client staged installer and verified its digest',
      requirement, reference: 'client-download-log' },
    { id: 'activation', phase: 'verification', kind: 'device-activation', status: 'pending',
      summary: 'Installation pending', minimum: 'Run the staged installer on a representative device' },
  ] });
  assert.deepEqual(result.gate, { scope: 'submitted-checks', status: 'clear', blocking: [] });
  assert.equal(result.authorization.status, 'not-applicable');
  assert.equal(result.checks.find(item => item.id === checked.id).status, 'passed');
  assert.equal(result.checks.find(item => item.kind === 'device-activation').status, 'pending');
  assert.equal(result.checks.find(item => item.kind === 'client-staging').reference, 'client-download-log');
});

test('formal distribution checks bind the artifact and enforce only sourced conditions', t => {
  const { check, model } = fixture(t);
  const digest = { id: 'digest', phase: 'verification', kind: 'automated-test', status: 'pending',
    summary: 'Artifact digest unchecked', requirement, minimum: 'Compare the download with the published SHA-256' };
  const input = { target, operation: 'publish', checks: [checked, digest],
    publicationAuthorization: { ...authorization, artifactSha256: '00'.repeat(32) } };
  const report = check(input);
  assert.equal(report.gate.status, 'hold');
  assert.deepEqual(report.gate.blocking.map(item => item.condition), ['digest', 'publication-authorization']);
  assert.deepEqual(report.gate.blocking[0].source, requirement);
  const updated = { ...input, checks: [checked, { ...digest, status: 'passed', reference: 'download-digest' }],
    publicationAuthorization: authorization };
  assert.equal(check(updated).gate.status, 'clear');
  assert.equal(check({ ...updated, publicationAuthorization: { ...authorization, distribution: 'public' } }).gate.status, 'hold');
  const forged = run(...model({ ...input, checks: [{ ...digest, requirement: { ...requirement, line: 1 } }] }));
  assert.equal(forged.status, 1);
  assert.match(forged.stderr, /规则出处无法核对/u);
});

test('installed update guides route to the selected members and linked workflow', async t => {
  const { root } = fixture(t);
  const catalog = testCatalog();
  const layers = [
    ['nsh', 'nsh.app-update'], ['tauri', 'tauri.app-update'], ['go-server', 'go-server.app-update'],
    ['rust-server', 'rust-server.app-update'], ['react-web', 'react-web.adapter'],
  ];
  const fresh = output('discover', '--query', '首发整包', '--cache-dir', path.join(root, 'empty-cache'));
  const local = output('discover', '--query', '首发整包');
  for (const [pack, capability] of [...layers, ['qa', 'qa.verify']]) {
    assert.ok(fresh.matches.some(item => item.pack === pack && item.synced === false), pack);
    assert.ok(local.matches.some(item => item.id === capability), capability);
  }
  for (const [pack, capability] of layers) {
    const { matches } = output('discover', '--pack', pack, '--query', '应用更新');
    assert.ok(matches.some(item => item.id === capability), capability);
    const project = path.join(root, pack);
    const directory = path.join(project, '.harness/bifang');
    fs.mkdirSync(directory, { recursive: true });
    const plan = planSelection(catalog, [pack + '.adapter']);
    const { files } = buildLayer(plan, catalog, harnessRoot);
    writeTree(directory, files);
    const report = output('load', '--root', project, '--role', 'tester', '--task', '应用更新和整包升级');
    assert.deepEqual(report.selected, [pack + '.adapter']);
    assert.deepEqual(new Set(report.taskGuides.map(item => item.capability)), new Set([capability, 'qa.verify']));
    for (const guide of report.taskGuides) {
      assert.ok(guide.file.startsWith(directory + path.sep), guide.file);
      assert.match(guide.content, /WORKFLOWS\.md#应用更新与整包升级/u);
    }
    const launch = output('load', '--root', project, '--role', 'tester', '--task', '首发整包');
    assert.deepEqual(new Set(launch.taskGuides.map(item => item.capability)), new Set([capability, 'qa.verify']));
    const workflow = fs.readFileSync(path.join(directory, 'WORKFLOWS.md'), 'utf8');
    const updates = workflow.split('## 应用更新与整包升级')[1]?.split('\n## ')[0];
    assert.match(updates, /首发整包/u);
    for (const text of [updates, ...report.taskGuides.map(guide => guide.content)]) {
      assert.doesNotMatch(text, /旧宿主|低版本宿主|早期宿主|既有宿主|旧客户端|旧端所用|较早宿主/u);
    }
    if (pack === 'nsh') {
      const config = launch.taskGuides.find(item => item.capability === capability);
      for (const term of ['shellInfo()', 'runningPackage()', 'HostProfile', 'minRuntime', 'requires', 'parts']) {
        assert.ok(config.content.includes(term), term);
      }
      const development = output('load', '--root', project, '--role', 'developer', '--task', 'TSX 与 nshm 开发');
      const file = 'skills/desktop-add-nsh-adapter/references/tsx-and-nshm.md';
      const guide = development.taskGuides.find(item => item.capability === 'nsh.adapter');
      assert.equal(guide.file, path.join(directory, file));
      assert.deepEqual(new Set(guide.matched), new Set(['TSX', 'NSHM']));
      assert.ok(guide.content.includes('](../../bifang-nsh-app-update/SKILL.md)'));
      for (const term of ['nsh.lock', 'Cargo.lock', 'native_module', '.nsh/types/', 'cleanup']) {
        assert.ok(guide.content.includes(term), term);
      }
      assert.match(files.get('skills/desktop-add-nsh-adapter/SKILL.md').bytes.toString(), /\]\(\.\/references\/tsx-and-nshm\.md\)/u);
      const policy = resource('nsh.adapter', 'scripts/nsh_runtime_policy.mjs');
      const { NSH_STABLE_REVISION, NSH_STABLE_VERSION } = await import(pathToFileURL(policy));
      const developer = output('load', '--root', project, '--role', 'developer', '--task',
        `升级NSH到${NSH_STABLE_VERSION}，FileDialog、ShortcutInput、ComboboxRef 和 SliderRef，nsh/extensions`);
      for (const [owner, trigger, ...terms] of [
        ['nsh.adapter', '升级 NSH', `nsh ${NSH_STABLE_VERSION} (${NSH_STABLE_REVISION.slice(0, 7)})`],
        ['nsh.adapter', 'ComboboxRef', 'ref.node.measure()'],
        ['nsh.adapter', 'FileDialog', 'FileDialog.openFolder()', 'FileDialog.saveFile()', 'capabilities.fs.write'],
        ['nsh.adapter', 'ShortcutInput', 'nsh/base', 'app.keyboard.press', 'platform: "linux"'],
        [capability, 'nsh/extensions', 'extensions.roots', 'checkForExtension', 'HostProfile', 'Extensions.install', 'Extensions.uninstall'],
      ]) {
        const guide = developer.taskGuides.find(item => item.capability === owner && item.matched.includes(trigger));
        assert.ok(guide?.file.startsWith(directory + path.sep), trigger);
        for (const term of terms) assert.ok(guide.content.includes(term), term);
      }
      const { matches } = output('discover', '--pack', pack, '--query', 'OTA 打包 密钥管理');
      assert.ok(matches.some(item => item.id === capability));
      const { taskGuides } = output('load', '--root', project, '--role', 'operations', '--task', 'Key管理');
      const ota = taskGuides.find(item => item.capability === capability);
      assert.ok(ota.file.startsWith(directory + path.sep));
      assert.match(ota.file, /ota-packaging-and-keys\.md$/u);
      for (const term of ['nsh publish', 'nsh verify', 'nsh certify', 'nsh revoke', '--previous-package', 'package.deltas', '`base`', '`result`', '禁止指定任何本机文件']) {
        assert.ok(ota.content.includes(term), term);
      }
    }
    if (['go-server', 'rust-server'].includes(pack)) {
      const upload = output('load', '--root', project, '--role', 'tester', '--task', '首次上传时上传目录不存在');
      assert.deepEqual(new Set(upload.taskGuides.map(item => item.capability)), new Set([capability, 'qa.verify']));
      assert.ok(upload.taskGuides.every(guide => guide.content.includes('#上传文件的存储目录')));
    }
  }
});
