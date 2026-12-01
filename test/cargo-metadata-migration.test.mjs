import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { applyCargoMetadataMigration, planCargoMetadataMigration } from '../scripts/cargo-metadata-migration.mjs';

const harnessRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const legacy = '[workspace]\nmembers = ["demo_core"]\n\n[workspace.metadata.agent-first-harness]\nproject-id = "demo"\n' +
  'interfaces = ["gui"]\n\n[ workspace.metadata."agent-first-harness".gui ]\nroot = "demo_gui"\n\n[workspace.package]\nversion = "0.1.0"\n';

function project(t, content = legacy) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bifang-cargo-metadata-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'Cargo.toml'), content);
  return root;
}
const packsDir = process.env.BIFANG_TEST_PACKS_DIR ?? path.join(harnessRoot, '..');
const harness = (...args) => execFileSync(process.execPath, [path.join(harnessRoot, 'scripts/harness.mjs'), ...args, '--packs-dir', packsDir],
  { cwd: harnessRoot, encoding: 'utf8' });

test('the legacy Cargo table and its subtables are renamed only after the previewed digest is applied', t => {
  const root = project(t);
  const plan = planCargoMetadataMigration(root);
  assert.equal(plan.preview.action, 'migrate-cargo-metadata');
  assert.deepEqual(plan.preview.edits.map(edit => edit.path), ['Cargo.toml']);
  assert.equal(fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8'), legacy);
  assert.throws(() => applyCargoMetadataMigration(root, plan, '0'.repeat(64)), /摘要不匹配/u);
  applyCargoMetadataMigration(root, plan, plan.preview.sha256);
  const migrated = fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8');
  assert.match(migrated, /^\[workspace\.metadata\.bifang-harness\]$/mu);
  assert.match(migrated, /^\[ workspace\.metadata\.bifang-harness\.gui \]$/mu);
  assert.doesNotMatch(migrated, /agent-first-harness/u);
  assert.equal(migrated.replaceAll('bifang-harness', 'agent-first-harness').replace('."agent-first-harness".', '.agent-first-harness.'),
    legacy.replace('."agent-first-harness".', '.agent-first-harness.'));
  assert.equal(planCargoMetadataMigration(root), null);
});

test('a Cargo manifest edited after preview is refused and a current table needs no migration', t => {
  const root = project(t);
  const plan = planCargoMetadataMigration(root);
  fs.appendFileSync(path.join(root, 'Cargo.toml'), '# 本地修改\n');
  assert.throws(() => applyCargoMetadataMigration(root, plan, plan.preview.sha256), /预览后发生变化/u);
  assert.equal(planCargoMetadataMigration(project(t, '[workspace.metadata.bifang-harness]\nproject-id = "demo"\n')), null);
});

test('upgrade previews the rename before reading the managed layer and applies it by digest', t => {
  const root = project(t);
  const preview = JSON.parse(harness('upgrade', '--root', root));
  assert.equal(preview.status, 'preview');
  assert.equal(preview.action, 'migrate-cargo-metadata');
  assert.match(harness('upgrade', '--root', root, '--format', 'markdown'), /Cargo 元数据表改名 Plan[\s\S]+--apply [a-f0-9]{64}/u);
  const applied = JSON.parse(harness('upgrade', '--root', root, '--apply', preview.sha256));
  assert.equal(applied.status, 'applied');
  assert.match(fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8'), /^\[workspace\.metadata\.bifang-harness\]$/mu);
});
