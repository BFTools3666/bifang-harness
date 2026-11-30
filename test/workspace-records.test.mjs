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

test('the Harness records one reviewed Plan for all explicitly selected Workspace members', t => {
  const { root, request, setRequest } = fixture(t);
  setRequest({ goal: '从账单列表下载文件', steps: ['实现账单下载接口', '接通浏览器入口'],
    verification: ['分别测试两个项目'], review: '负责人确认版本 2' });
  const args = [engine, 'record', 'plan', '--root', root, '--project', 'go_api',
    '--project', 'web_client', '--request', request];
  const run = (...options) => JSON.parse(execFileSync(process.execPath, [...args, ...options], { encoding: 'utf8' }));
  const preview = run();
  assert.equal(preview.status, 'preview');
  assert.deepEqual(preview.projects, ['go_api', 'web_client']);
  assert.equal(preview.path, 'docs/work_plan/invoice-download.md');
  const file = path.join(root, preview.path);
  assert.ok(!fs.existsSync(file));
  const applied = run('--apply');
  assert.equal(applied.status, 'written');
  const content = fs.readFileSync(file, 'utf8');
  assert.equal(content, preview.markdown);
  assert.match(content, /负责人确认版本 2/u);
  assert.match(content, /\[web_client\]\(\.\.\/\.\.\/Web%20Client%20%28legacy%29\/\)/u);
  assert.equal(run('--apply').status, 'unchanged');
  fs.appendFileSync(file, '评审修订\n');
  assert.throws(() => writeWorkspaceRecord({ root, kind: 'plan', projects: ['go_api', 'web_client'],
    request, apply: true }), /记录已存在/u);
  assert.match(fs.readFileSync(file, 'utf8'), /评审修订/u);
});

test('ADR and ChangeLog share member resolution and preserve packaged release notes', t => {
  const { root, request, setRequest } = fixture(t);
  const notes = path.join(root, 'go_api/release-notes.json');
  fs.writeFileSync(notes, 'existing packaged notes');
  const input = { root, projects: ['go_api'], request, apply: true };
  setRequest({ context: '账单按下载请求生成', decision: '服务端流式返回', consequences: '浏览器可显示进度' });
  const adr = writeWorkspaceRecord({ ...input, kind: 'adr' });
  assert.equal(adr.path, 'docs/adr/invoice-download.md');
  assert.match(fs.readFileSync(path.join(root, adr.path), 'utf8'), /服务端流式返回/u);
  setRequest({ changes: ['账单列表支持下载 CSV'], verification: ['在浏览器成功下载'] });
  const changelog = writeWorkspaceRecord({ ...input, kind: 'changelog' });
  assert.equal(changelog.path, 'docs/changelog/invoice-download.md');
  assert.match(fs.readFileSync(path.join(root, changelog.path), 'utf8'), /账单列表支持下载 CSV/u);
  assert.equal(fs.readFileSync(notes, 'utf8'), 'existing packaged notes');
});

test('record validation refuses unknown scopes, invalid input and redirected output', t => {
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
  assert.ok(!fs.existsSync(path.join(root, 'docs')));
  setRequest({ changes: ['下载账单'] });
  const outside = path.join(scratch, 'outside');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(root, 'docs'), 'junction');
  assert.throws(() => writeWorkspaceRecord(input), /符号链接/u);
  assert.deepEqual(fs.readdirSync(outside), []);
});
