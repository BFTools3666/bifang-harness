import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { writeWorkspaceRecord } from '../scripts/workspace-records.mjs';

const engine = fileURLToPath(new URL('../scripts/harness.mjs', import.meta.url));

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
  assert.equal(preview.path, `docs/work_plan/invoice-download-${preview.timestamp}.md`);
  const file = path.join(root, preview.path);
  assert.ok(!fs.existsSync(file));
  const applied = run('--timestamp', preview.timestamp, '--apply');
  assert.equal(applied.status, 'written');
  assert.equal(applied.path, preview.path);
  const content = fs.readFileSync(file, 'utf8');
  assert.equal(content, preview.markdown);
  assert.match(content, /负责人确认版本 2/u);
  assert.match(content, /\[web_client\]\(\.\.\/\.\.\/Web%20Client%20%28legacy%29\/\)/u);
  assert.equal(run('--apply').status, 'unchanged');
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
  assert.equal(adrV1.path, 'docs/adr/invoice-download-20261130172934.md');
  assert.match(fs.readFileSync(path.join(root, adrV1.path), 'utf8'), /服务端流式返回/u);

  const adrRetry = writeWorkspaceRecord({ ...input, kind: 'adr', now: new Date(2026, 10, 30, 17, 29, 59) });
  assert.equal(adrRetry.status, 'unchanged');
  assert.equal(adrRetry.path, adrV1.path);

  setRequest({ context: '账单按下载请求生成', decision: '服务端分片流式返回并支持断点续传', consequences: '大账单更稳定' });
  const adrV2 = writeWorkspaceRecord({ ...input, kind: 'adr', now: new Date(2026, 10, 30, 17, 35, 10) });
  assert.equal(adrV2.status, 'written');
  assert.equal(adrV2.path, 'docs/adr/invoice-download-20261130173510.md');
  assert.deepEqual(fs.readdirSync(path.join(root, 'docs/adr')).sort(), [
    'invoice-download-20261130172934.md',
    'invoice-download-20261130173510.md',
  ]);

  setRequest({ timestamp: '20261130180000', changes: ['账单列表支持下载 CSV'], verification: ['在浏览器成功下载'] });
  const changelog = writeWorkspaceRecord({ ...input, kind: 'changelog' });
  assert.equal(changelog.timestamp, '20261130180000');
  assert.equal(changelog.path, 'docs/changelog/invoice-download-20261130180000.md');
  assert.match(fs.readFileSync(path.join(root, changelog.path), 'utf8'), /账单列表支持下载 CSV/u);

  setRequest({ id: 'invoice-download-20261130180500', changes: ['支持导出压缩包'] });
  const embedded = writeWorkspaceRecord({ ...input, kind: 'changelog' });
  assert.equal(embedded.timestamp, '20261130180500');
  assert.equal(embedded.path, 'docs/changelog/invoice-download-20261130180500.md');
  assert.equal(fs.readFileSync(notes, 'utf8'), 'existing packaged notes');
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
  assert.ok(!fs.existsSync(path.join(root, 'docs')));
  setRequest({ changes: ['下载账单'] });
  const outside = path.join(scratch, 'outside');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(root, 'docs'), 'junction');
  assert.throws(() => writeWorkspaceRecord(input), /符号链接/u);
  assert.deepEqual(fs.readdirSync(outside), []);
});
