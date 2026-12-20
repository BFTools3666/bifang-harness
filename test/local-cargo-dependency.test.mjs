import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { editLocalCargoPackage, planLocalCargoDependency, withoutWorkspaceMembers, workspaceCargoMembers, workspaceRegistry } from '../scripts/workspace-cargo.mjs';

const root = path.resolve('workspace');
const member = path.join(root, 'desktop', 'app');
const crate = path.join(member, 'ext', 'bridge');
const rootText = '# [workspace.dependencies]\n[workspace]\nmembers = [\n  "desktop/app",\n]\n\n' +
  '[workspace.package]\nedition = "2024"\n\n[workspace.dependencies]\ncommon = "1"\n\n[profile.dev]\ndebug = 1\n';
const memberText = '[package]\nname = "app"\n[dependencies]\nbridge-lib = { path = "ext/bridge" } # local\n' +
  'common.workspace = true\n[dev-dependencies]\ncommon.workspace = true\n';
const crateText = '[package]\nname = "bridge-lib"\nversion = "0.1.0"\n[dependencies]\ncommon.workspace = true\n';
const plan = options => planLocalCargoDependency({ root, member, crate, rootText, memberText, crateText, ...options });

test('register an application-local Rust library without rewriting unrelated Cargo input', () => {
  const result = plan();
  assert.equal(result.name, 'bridge-lib');
  assert.deepEqual(workspaceCargoMembers(result.rootText), ['desktop/app', 'desktop/app/ext/bridge']);
  assert.deepEqual(workspaceRegistry(result.rootText).get(result.name), { path: 'desktop/app/ext/bridge' });
  assert.equal(result.memberText, memberText.replace(' = { path = "ext/bridge" }', '.workspace = true'));
  assert.ok(result.rootText.startsWith('# [workspace.dependencies]\n'));
  assert.ok(result.rootText.endsWith('[profile.dev]\ndebug = 1\n'));
  assert.deepEqual(plan(result), result);
  const crlf = text => text.replaceAll('\n', '\r\n');
  assert.equal(plan({ rootText: crlf(rootText), memberText: crlf(memberText) }).rootText, crlf(result.rootText));
  const custom = rootText.replace('members = [\n  "desktop/app",\n]', 'members = ["desktop/app"] # keep\nexclude = [\n  "scratch",\n]');
  const added = plan({ rootText: custom });
  assert.ok(added.rootText.includes('] # keep\nexclude = [\n  "scratch",\n]'));
  assert.deepEqual(plan(added), added);
});

test('features stay with the consumer and package conflicts never replace another source', () => {
  const change = extra => memberText.replace('path = "ext/bridge"', extra);
  const additional = 'features = ["trace"], optional = true, default-features = false';
  const result = plan({ memberText: change('path = "./ext/bridge", ' + additional) });
  assert.equal(result.memberText, change('workspace = true, features = ["trace"], optional = true'));
  assert.deepEqual(workspaceRegistry(result.rootText).get(result.name), { path: 'desktop/app/ext/bridge', 'default-features': false });
  assert.deepEqual(plan(result), result);
  for (const value of ['path = "ext/other"', 'git = "wrong"', 'path = "ext/bridge", package = "other"']) {
    assert.throws(() => plan({ memberText: change(value) }), /bridge-lib/);
  }
  assert.throws(() => plan({ rootText: rootText.replace('common = "1"', 'bridge-lib = "2"') }), /bridge-lib/);
  assert.throws(() => plan({ crate: path.join(root,'another') }), /目录/);
  assert.throws(() => plan({ crateText: crateText + '[workspace]\n' }), /workspace/);
  assert.throws(() => plan({ memberText: memberText + '[dependencies.bridge-lib]\npath = "a"\n' }), /bridge-lib/);
  assert.throws(() => plan({ crateText: crateText.replace('bridge-lib','../bad') }), /package.name/);
});

test('explicit member removal preserves comments, line endings and unrelated sections', () => {
  for (const members of ['[\n  "desktop/app",\n]', '[\n  "desktop/app"\n]', '["desktop/app"] # note']) {
    const input = rootText.replace('[\n  "desktop/app",\n]', members).replaceAll('\n', '\r\n');
    const added = plan({ rootText: input }).rootText;
    const removed = withoutWorkspaceMembers(added, new Set(['desktop/app/ext/bridge']));
    assert.equal(removed.split('[workspace.package]')[0], input.split('[workspace.package]')[0]);
  }
});

test('targeted module updates do not remove custom dependency options', () => {
  const edited = editLocalCargoPackage(crateText, { version: '1.0.0', add: ['helper', 'helper'] });
  assert.equal(editLocalCargoPackage(edited, { version: '0.1.0', remove: ['helper'] }), crateText);
  const dev = editLocalCargoPackage(crateText, { addDev: ['tool'] });
  assert.match(dev, /\[dev-dependencies\]\ntool\.workspace/u);
  assert.equal(editLocalCargoPackage(dev, { removeDev: ['tool'] }), crateText);
  const custom = edited.replace('helper.workspace = true', 'helper = { workspace = true, features = ["extra"] }');
  assert.throws(() => editLocalCargoPackage(custom, { remove: ['helper'] }), /自定义/u);
  assert.throws(() => editLocalCargoPackage(edited, { add: ['helper'], remove: ['helper'] }), /无效/u);
  assert.throws(() => editLocalCargoPackage(edited, { version: '1.2' }), /x.y.z/u);
});

test('workspace-only members drop plain CLI paths but preserve genuine consumer settings', () => {
  const input = memberText.replace(' # local', '');
  const result = plan({ memberText: input, direct: false });
  assert.equal(result.memberText, input.replace(/^bridge-lib = .*\n/mu, ''));
  assert.deepEqual(plan({ ...result, direct: false }), result);
  assert.equal(workspaceRegistry(result.rootText).has('bridge-lib'), false);
  const consumed = plan({ ...result, direct: false, referenced: true });
  assert.equal(workspaceRegistry(consumed.rootText).get('bridge-lib').path, 'desktop/app/ext/bridge');
  const direct = plan({ ...result, direct: true });
  assert.match(direct.memberText, /^bridge-lib\.workspace = true$/mu);
  assert.deepEqual(plan({ ...direct, direct: false }), direct);
  assert.equal(plan({ direct: false }).memberText, plan().memberText);
  const features = input.replace('path = "ext/bridge"', 'path = "ext/bridge", features = ["extra"]');
  assert.match(plan({ memberText: features, direct: false }).memberText, /workspace = true, features = \["extra"\]/u);
});
