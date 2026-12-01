import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { writeWorkspaceRecord } from '../scripts/workspace-records.mjs';

const engine = fileURLToPath(new URL('../scripts/harness.mjs', import.meta.url));

function expectedPath(record, directory, scope) {
  const hash = createHash('sha256').update(record.markdown).digest('hex').slice(0, 16);
  return `docs/${directory}/${scope}/invoice-download-${hash}-${record.timestamp}.md`;
}

function fixture(t) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-record-test-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'Workspace');
  fs.mkdirSync(root);
  const projects = [
    { id: 'web_client', directory: 'Web Client (legacy)', name: 'Web 客户端' },
    { id: 'go_api', directory: 'go_api', name: 'API' },
  ].map(project => ({ ...project, purpose: '管理账单', technologies: [], development: [] }));
  for (const { directory } of projects) fs.mkdirSync(path.join(root, directory));
  fs.writeFileSync(path.join(root, 'workspace.json'), JSON.stringify({ schemaVersion: 1, name: '账单', projects }));
  const request = path.join(scratch, 'request.json');
  const setRequest = (model, extra) => fs.writeFileSync(request, JSON.stringify({ schemaVersion: 1,
    id: 'invoice-download', title: '下载账单', date: '2026-11-30', ...model, ...extra }));
  return { request, scratch, root, setRequest };
}

test('the Harness records one reviewed Plan with a YYYYMMDDHHmmss suffix for all explicitly selected Workspace members', t => {
  const { root, request, setRequest } = fixture(t);
  setRequest({ goal: '从账单列表下载文件', steps: ['实现账单下载接口', '接通浏览器入口'],
    verification: ['分别测试两个项目'], review: '负责人确认版本 2' });
  const args = [engine, 'record', 'plan', '--root', root, '--project', 'go_api',
    '--project', 'web_client', '--request', request];
  const run = (...options) => JSON.parse(execFileSync(process.execPath, [...args, ...options], { encoding: 'utf8' }));
  const preview = run();
  assert.equal(preview.status, 'preview');
  assert.deepEqual(preview.projects, ['go_api', 'web_client']);
  assert.match(preview.timestamp, /^\d{14}$/u);
  assert.equal(preview.path, expectedPath(preview, 'work_plan', '_shared'));
  const file = path.join(root, preview.path);
  assert.ok(!fs.existsSync(file));
  const applied = run('--timestamp', preview.timestamp, '--apply');
  assert.equal(applied.status, 'written');
  assert.equal(applied.path, preview.path);
  const content = fs.readFileSync(file, 'utf8');
  assert.equal(content, preview.markdown);
  assert.match(content, /负责人确认版本 2/u);
  assert.match(content, /\[web_client\]\(\.\.\/\.\.\/\.\.\/Web%20Client%20%28legacy%29\/\)/u);
  assert.equal(run('--apply').status, 'unchanged');
  const reordered = writeWorkspaceRecord({ root, kind: 'plan', projects: ['web_client', 'go_api'], request, apply: true });
  assert.equal(reordered.status, 'unchanged');
  assert.equal(reordered.path, preview.path);
  assert.equal(run('--timestamp', preview.timestamp, '--apply').status, 'unchanged');
  fs.appendFileSync(file, '评审修订\n');
  assert.throws(() => writeWorkspaceRecord({ root, kind: 'plan', projects: ['go_api', 'web_client'],
    request, timestamp: preview.timestamp, apply: true }), /记录已存在/u);
  assert.match(fs.readFileSync(file, 'utf8'), /评审修订/u);
});

test('ADR and ChangeLog append YYYYMMDDHHmmss suffixes, support multiple revisions and preserve packaged release notes', t => {
  const { root, request, setRequest } = fixture(t);
  const notes = path.join(root, 'go_api/release-notes.json');
  fs.writeFileSync(notes, 'existing packaged notes');
  const input = { root, projects: ['go_api'], request, apply: true };
  setRequest({ context: '账单按下载请求生成', decision: '服务端流式返回', consequences: '浏览器可显示进度' });
  const adrV1 = writeWorkspaceRecord({ ...input, kind: 'adr', now: new Date(2026, 10, 30, 17, 29, 34) });
  assert.equal(adrV1.timestamp, '20261130172934');
  assert.equal(adrV1.path, expectedPath(adrV1, 'adr', 'go_api'));
  assert.match(fs.readFileSync(path.join(root, adrV1.path), 'utf8'), /服务端流式返回/u);

  const adrRetry = writeWorkspaceRecord({ ...input, kind: 'adr', now: new Date(2026, 10, 30, 17, 29, 59) });
  assert.equal(adrRetry.status, 'unchanged');
  assert.equal(adrRetry.path, adrV1.path);

  setRequest({ context: '账单按下载请求生成', decision: '服务端分片流式返回并支持断点续传', consequences: '大账单更稳定' });
  const adrV2 = writeWorkspaceRecord({ ...input, kind: 'adr', now: new Date(2026, 10, 30, 17, 35, 10) });
  assert.equal(adrV2.status, 'written');
  assert.equal(adrV2.path, expectedPath(adrV2, 'adr', 'go_api'));
  assert.deepEqual(fs.readdirSync(path.join(root, 'docs/adr/go_api')).sort(),
    [path.basename(adrV1.path), path.basename(adrV2.path)].sort());

  setRequest({ timestamp: '20261130180000', changes: ['账单列表支持下载 CSV'], verification: ['在浏览器成功下载'] });
  const changelog = writeWorkspaceRecord({ ...input, kind: 'changelog' });
  assert.equal(changelog.timestamp, '20261130180000');
  assert.equal(changelog.path, expectedPath(changelog, 'changelog', 'go_api'));
  assert.match(fs.readFileSync(path.join(root, changelog.path), 'utf8'), /账单列表支持下载 CSV/u);

  setRequest({ id: 'invoice-download-20261130180500', changes: ['支持导出压缩包'] });
  const embedded = writeWorkspaceRecord({ ...input, kind: 'changelog' });
  assert.equal(embedded.timestamp, '20261130180500');
  assert.equal(embedded.path, expectedPath(embedded, 'changelog', 'go_api'));
  assert.equal(fs.readFileSync(notes, 'utf8'), 'existing packaged notes');
});

test('a CRLF checkout and reordered member selection reuse the same scoped record', t => {
  const { root, request, setRequest } = fixture(t);
  setRequest({ changes: ['支持下载'], author: '张三' });
  const input = { root, request, kind: 'changelog', projects: ['web_client', 'go_api'], apply: true };
  const record = writeWorkspaceRecord({ ...input, timestamp: '20261130170000' });
  const file = path.join(root, record.path);
  fs.writeFileSync(file, record.markdown.replaceAll('\n', '\r\n'));
  const retry = writeWorkspaceRecord({ ...input, projects: ['go_api', 'web_client'] });
  assert.equal(retry.status, 'unchanged');
  assert.equal(retry.path, record.path);
  assert.ok(fs.readFileSync(file, 'utf8').includes('\r\n'));
});

test('record validation refuses unknown scopes, invalid input, bad timestamps and redirected output', t => {
  const { root, request, scratch, setRequest } = fixture(t);
  const input = { root, projects: ['go_api'], kind: 'changelog', request, apply: true };
  setRequest({ changes: ['下载账单'] });
  assert.throws(() => writeWorkspaceRecord({ ...input, projects: ['missing'] }), /missing/u);
  assert.throws(() => writeWorkspaceRecord({ ...input, projects: ['go_api', 'go_api'] }), /--project/u);
  assert.throws(() => writeWorkspaceRecord({ ...input, projects: [] }), /项目/u);
  setRequest({ changes: ['下载账单'] }, { id: '../other' });
  assert.throws(() => writeWorkspaceRecord(input), /ID/u);
  setRequest({ changes: ['下载账单'] }, { date: '2026-02-30' });
  assert.throws(() => writeWorkspaceRecord(input), /date/u);
  setRequest({ changes: ['下载账单'] }, { timestamp: '20260230120000' });
  assert.throws(() => writeWorkspaceRecord(input), /timestamp/u);
  setRequest({ changes: ['下载账单'] }, { timestamp: '20261130240000' });
  assert.throws(() => writeWorkspaceRecord(input), /timestamp/u);
  setRequest({ changes: ['下载账单'] }, { timestamp: '20261130173000' });
  assert.throws(() => writeWorkspaceRecord({ ...input, timestamp: '20261130173001' }), /不一致/u);
  setRequest({ changes: ['下载账单'] }, { id: 'invoice-download-20261130173000', timestamp: '20261130173001' });
  assert.throws(() => writeWorkspaceRecord(input), /不一致/u);
  for (const invalid of [
    { author: '张三\n李四' },
    { refs: ['../outside.md'] },
    { refs: ['workspace.json'] },
  ]) {
    setRequest({ changes: ['下载账单'], ...invalid });
    assert.throws(() => writeWorkspaceRecord(input));
  }
  assert.ok(!fs.existsSync(path.join(root, 'docs')));
  setRequest({ changes: ['下载账单'] });
  const outside = path.join(scratch, 'outside');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(root, 'docs'), 'junction');
  assert.throws(() => writeWorkspaceRecord(input), /符号链接/u);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('old flat records can be retried and referenced without rewriting their links or location', t => {
  const { root, request, setRequest } = fixture(t);
  const input = { root, kind: 'changelog', projects: ['go_api'], request, apply: true };
  const original = '# 下载账单\n\n日期 2026-11-30\n\n## 项目范围\n\n- [go_api](../../go_api/)\n\n## 变更\n\n- 支持下载\n';
  const legacy = 'docs/changelog/invoice-download-20261130180000.md';
  fs.mkdirSync(path.join(root, 'docs/changelog'), { recursive: true });
  fs.writeFileSync(path.join(root, legacy), original);
  setRequest({ changes: ['支持下载'] });
  for (const timestamp of [undefined, '20261130180000']) {
    const retry = writeWorkspaceRecord({ ...input, timestamp });
    assert.equal(retry.status, 'unchanged');
    assert.equal(retry.path, legacy);
    assert.equal(retry.markdown, original);
  }
  setRequest({ changes: ['支持批量下载'], refs: [legacy] });
  const followup = writeWorkspaceRecord({ ...input, timestamp: '20261130180000' });
  assert.equal(followup.path, expectedPath(followup, 'changelog', 'go_api'));
  assert.ok(followup.markdown.includes('](../' + path.basename(legacy) + ')'));
  assert.equal(fs.readFileSync(path.join(root, legacy), 'utf8'), original);
});

test('Git merges independent contributions to the same ADR from the same second without editing the original', t => {
  const { root, request, setRequest, scratch } = fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q', '--initial-branch=main', '--template=');
  git('config', 'user.name', 'Record Fixture');
  git('config', 'user.email', 'record@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.autocrlf', 'false');
  git('config', 'core.hooksPath', path.join(scratch, 'no-hooks'));
  const input = { root, kind: 'adr', projects: ['go_api'], request, timestamp: '20261130180000', apply: true };
  const base = { context: '账单按下载请求生成', decision: '服务端流式返回', consequences: '浏览器可显示进度' };
  setRequest(base);
  const original = writeWorkspaceRecord(input);
  git('add', 'workspace.json', original.path);
  git('commit', '-qm', 'Record the agreed API decision');

  function contribute(branch, author, decision) {
    git('switch', '-qc', branch, 'main');
    setRequest({ ...base, author, decision, refs: [original.path] });
    const contribution = writeWorkspaceRecord(input);
    assert.equal(contribution.status, 'written');
    assert.equal(contribution.path, expectedPath(contribution, 'adr', 'go_api'));
    assert.ok(contribution.markdown.includes(author));
    assert.ok(contribution.markdown.includes('](' + path.basename(original.path) + ')'));
    git('add', contribution.path);
    git('commit', '-qm', decision);
    return contribution;
  }
  const feature = contribute('feature/export', '张三', '批量下载共用流式传输');
  const fix = contribute('fix/resume', '李四', '修复重试导致的重复分片');
  assert.equal(new Set([original.path, feature.path, fix.path]).size, 3);
  git('merge', '-q', '--no-ff', '--no-edit', 'feature/export');
  assert.equal(git('ls-files', '--unmerged'), '');
  assert.deepEqual(git('diff', '--name-status', 'main', 'HEAD').split('\n').sort(),
    [feature.path, fix.path].map(file => 'A\t' + file).sort());
  for (const record of [original, feature, fix]) {
    assert.equal(fs.readFileSync(path.join(root, record.path), 'utf8'), record.markdown);
  }
});
