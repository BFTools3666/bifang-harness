import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { liftProjectWorkspace, validateWorkspaceCargo, workspaceCargoTemplate, workspaceRegistry } from '../scripts/workspace-cargo.mjs';
import { inspectFramework } from '../scripts/workspace-framework.mjs';

function write(root, relative, content) {
  fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
  fs.writeFileSync(path.join(root, relative), content);
}

/** 模拟适配器在成员内生成的独立工作区，以及迁入 framework 的共享库。 */
function memberWorkspace(root, id, { tokio = '{ version = "1.54.1", features = ["rt"] }', extra = '' } = {}) {
  write(root, id + '/Cargo.toml', [
    '[workspace]', 'members = ["' + id + '_core", "' + id + '_app"]', 'resolver = "3"', '',
    '[workspace.metadata.bifang-harness]', 'project-id = "' + id + '"', 'target-platforms = ["macos"]', 'interfaces = ["gui"]', '',
    '[workspace.package]', 'version = "0.3.0"', 'edition = "2024"', 'rust-version = "1.100.0"', '',
    '[workspace.dependencies]', id + '_domain = { path = "../framework/' + id + '_domain" }',
    id + '_core = { path = "' + id + '_core" }', 'tokio = ' + tokio, extra, '',
  ].join('\n'));
  write(root, id + '/' + id + '_core/Cargo.toml', [
    '[package]', 'name = "' + id + '_core"', 'version.workspace = true', 'edition.workspace = true', '',
    '[dependencies]', id + '_domain.workspace = true', 'serde = { version = "1.0.229", features = ["derive"], optional = true }', '',
  ].join('\n'));
  write(root, id + '/' + id + '_core/src/lib.rs', '');
  write(root, id + '/' + id + '_app/Cargo.toml', [
    '[package]', 'name = "' + id + '_app"', 'version.workspace = true', 'edition.workspace = true', '',
    '[dependencies]', id + '_core.workspace = true', '', '[dev-dependencies]', 'tokio = { workspace = true, features = ["macros"] }', '',
  ].join('\n'));
  write(root, id + '/' + id + '_app/src/lib.rs', '');
  write(root, 'framework/' + id + '_domain/Cargo.toml', [
    '[package]', 'name = "' + id + '_domain"', 'version = "0.1.0"', 'edition = "2024"', '',
    '[dev-dependencies]', 'tokio = ' + tokio, '',
  ].join('\n'));
  write(root, 'framework/' + id + '_domain/src/lib.rs', '');
}

function scratch(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bifang-workspace-cargo-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('member workspaces merge into one root registry and members only inherit from it', t => {
  const root = scratch(t);
  write(root, 'workspace.json', '{}');
  memberWorkspace(root, 'alpha');
  memberWorkspace(root, 'beta');
  let text = workspaceCargoTemplate();
  for (const id of ['alpha', 'beta']) {
    text = liftProjectWorkspace({ root, directory: id, rootText: text, frameworkCrates: ['framework/' + id + '_domain'] });
  }
  fs.writeFileSync(path.join(root, 'Cargo.toml'), text);

  const registry = workspaceRegistry(text);
  assert.deepEqual(registry.get('tokio'), { version: '1.54.1', features: ['rt'] });
  assert.deepEqual(registry.get('serde'), { version: '1.0.229', features: ['derive'] });
  assert.deepEqual(registry.get('alpha_domain'), { path: 'framework/alpha_domain' });
  assert.deepEqual(registry.get('beta_core'), { path: 'beta/beta_core' });
  assert.equal(text.match(/^tokio = /gmu).length, 1);
  assert.match(text, /^\[workspace\.metadata\.bifang-harness\.projects\.alpha\]\nproject-id = "alpha"$/mu);
  assert.match(text, /^edition = "2024"\nrust-version = "1\.100\.0"$/mu);
  for (const id of ['alpha', 'beta']) assert.ok(!fs.existsSync(path.join(root, id, 'Cargo.toml')));

  const core = fs.readFileSync(path.join(root, 'alpha/alpha_core/Cargo.toml'), 'utf8');
  assert.match(core, /^version = "0\.3\.0"$/mu);
  assert.match(core, /^serde = \{ workspace = true, optional = true \}$/mu);
  const domain = fs.readFileSync(path.join(root, 'framework/alpha_domain/Cargo.toml'), 'utf8');
  assert.match(domain, /^version = "0\.1\.0"\nedition\.workspace = true$/mu);
  assert.match(domain, /^tokio\.workspace = true$/mu);
  assert.match(fs.readFileSync(path.join(root, 'alpha/alpha_app/Cargo.toml'), 'utf8'),
    /^tokio = \{ workspace = true, features = \["macros"\] \}$/mu);

  if (validateWorkspaceCargo(root)) {
    const usage = inspectFramework(path.join(root, 'alpha'), root);
    assert.deepEqual(usage.usages, [{ file: 'alpha_core/Cargo.toml', reference: '../../framework/alpha_domain',
      library: 'framework/alpha_domain' }]);
  }
});

test('appending a Rust Server reuses the existing SQLite workspace feature set', t => {
  const root = scratch(t);
  const seaOrm = 'sea-orm = { version = "=2.0.4", default-features = false, features = ["macros", "runtime-tokio", "sqlx-sqlite"] }';
  const migration = 'sea-orm-migration = { version = "=2.0.4", default-features = false, features = ["runtime-tokio", "sqlx-sqlite"] }';
  memberWorkspace(root, 'sqlite', { extra: [seaOrm, migration].join('\n') });
  const existing = liftProjectWorkspace({
    root, directory: 'sqlite', rootText: workspaceCargoTemplate(), frameworkCrates: ['framework/sqlite_domain'],
  });
  const requested = 'sea-orm = { version = "=2.0.4", default-features = false, features = ["macros"] }';
  memberWorkspace(root, 'api', {
    extra: requested + '\nsea-orm-migration = { version = "=2.0.4", default-features = false }',
  });
  const memberManifest = path.join(root, 'api/api_app/Cargo.toml');
  const inherited = 'sea-orm = { workspace = true, optional = true }';
  fs.writeFileSync(memberManifest, fs.readFileSync(memberManifest, 'utf8').replace('[dependencies]\n',
    '[dependencies]\n' + inherited + '\nsea-orm-migration.workspace = true\n'));

  const merged = liftProjectWorkspace({ root, directory: 'api', rootText: existing, frameworkCrates: ['framework/api_domain'] });
  assert.deepEqual(merged.split('\n').filter(line => /^sea-orm(?:-migration)? = /u.test(line)), [seaOrm, migration]);
  assert.ok(fs.readFileSync(memberManifest, 'utf8').split('\n').includes(inherited));

  for (const [id, incompatible] of [
    ['version', requested.replace('=2.0.4', '=2.0.3')],
    ['source', requested.replace('version = "=2.0.4",', 'version = "=2.0.4", registry = "private",')],
    ['defaults', requested.replace('default-features = false', 'default-features = true')],
    ['driver', requested.replace('["macros"]', '["macros", "sqlx-postgres"]')],
  ]) {
    memberWorkspace(root, id, { extra: incompatible });
    assert.throws(() => liftProjectWorkspace({ root, directory: id, rootText: merged }), /Workspace 已登记 sea-orm /u);
  }

  memberWorkspace(root, 'direct');
  fs.appendFileSync(path.join(root, 'direct/direct_app/Cargo.toml'), requested + '\n');
  assert.throws(() => liftProjectWorkspace({ root, directory: 'direct', rootText: merged }),
    /Workspace 已登记 sea-orm /u);
});

test('a crate registered with another spec, an unknown section or a lock policy stops the merge', t => {
  const root = scratch(t);
  memberWorkspace(root, 'alpha');
  const text = liftProjectWorkspace({ root, directory: 'alpha', rootText: workspaceCargoTemplate(),
    frameworkCrates: ['framework/alpha_domain'] });
  memberWorkspace(root, 'beta', { tokio: '"1.55.0"' });
  assert.throws(() => liftProjectWorkspace({ root, directory: 'beta', rootText: text, frameworkCrates: ['framework/beta_domain'] }),
    /Workspace 已登记 tokio .*请先统一根 Cargo\.toml 的登记/u);
  memberWorkspace(root, 'gamma', { extra: '\n[profile.release]\nlto = true' });
  assert.throws(() => liftProjectWorkspace({ root, directory: 'gamma', rootText: text }), /\[profile\.release\]，请手动迁移/u);
  memberWorkspace(root, 'delta');
  fs.appendFileSync(path.join(root, 'delta/Cargo.toml'), '');
  const manifest = path.join(root, 'delta/Cargo.toml');
  fs.writeFileSync(manifest, fs.readFileSync(manifest, 'utf8').replace('interfaces = ["gui"]',
    'interfaces = ["gui"]\ndependency-lock-policy = "tracked"'));
  assert.throws(() => liftProjectWorkspace({ root, directory: 'delta', rootText: text }), /dependency-lock-policy/u);
});

test('lifting preserves package target arrays and still rejects other array tables', t => {
  const root = scratch(t);
  memberWorkspace(root, 'tools');
  const crate = 'tools/tools_app';
  const manifest = path.join(root, crate, 'Cargo.toml');
  const targets = [
    '[[bin]] # public name differs from package', 'name = "public-tool"', 'path = "src/entry.rs"', '',
    '[[bin]]', 'name = "extra-tool"', 'path = "src/extra.rs"', '',
    '[[example]]', 'name = "tool-example"', 'path = "examples/demo.rs"', '',
    '[[test]]', 'name = "tool-contract"', 'path = "tests/contract.rs"', '',
    '[[bench]]', 'name = "tool-bench"', 'path = "benches/bench.rs"', '',
  ].join('\n');
  const original = fs.readFileSync(manifest, 'utf8');
  fs.writeFileSync(manifest, original + '\n' + targets);
  for (const source of ['src/entry.rs', 'src/extra.rs', 'examples/demo.rs', 'tests/contract.rs', 'benches/bench.rs']) {
    write(root, crate + '/' + source, 'fn main() {}\n');
  }
  const lifted = liftProjectWorkspace({ root, directory: 'tools', rootText: workspaceCargoTemplate(),
    frameworkCrates: ['framework/tools_domain'] });
  write(root, 'Cargo.toml', lifted);
  assert.ok(fs.readFileSync(manifest, 'utf8').endsWith(targets));
  validateWorkspaceCargo(root);

  memberWorkspace(root, 'unknown');
  const unknown = path.join(root, 'unknown/unknown_app/Cargo.toml');
  fs.appendFileSync(unknown, '\n[[package.metadata.unknown]]\nvalue = true\n');
  assert.throws(() => liftProjectWorkspace({ root, directory: 'unknown', rootText: lifted }), /不支持数组表/u);
});

test('a project without its own Cargo workspace is left as it is', t => {
  const root = scratch(t);
  write(root, 'web/package.json', '{}');
  assert.equal(liftProjectWorkspace({ root, directory: 'web', rootText: workspaceCargoTemplate() }), null);
});

test('framework usage follows workspace registry sub-tables and inherited dependency sub-tables', t => {
  const root = scratch(t);
  write(root, 'Cargo.toml', '[workspace]\nmembers = ["portal"]\nresolver = "3"\n\n[workspace.dependencies.domain]\npath = "framework/domain"\n');
  write(root, 'framework/domain/Cargo.toml', '[package]\nname = "domain"\nversion = "0.1.0"\nedition = "2024"\n');
  write(root, 'framework/domain/src/lib.rs', '');
  write(root, 'portal/Cargo.toml', '[package]\nname = "portal"\nversion = "0.1.0"\nedition = "2024"\n\n[dependencies.domain]\nworkspace = true\n');
  write(root, 'portal/src/lib.rs', '');
  const { usages, issues } = inspectFramework(path.join(root, 'portal'), root);
  assert.deepEqual(issues, []);
  assert.deepEqual(usages.map(usage => usage.library), ['framework/domain']);
});
