import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const engine = fileURLToPath(new URL('../scripts/harness.mjs', import.meta.url));
const harnessRoot = path.dirname(path.dirname(engine));
const workspace = fileURLToPath(new URL('../../', import.meta.url));
const tauriProfile = fileURLToPath(new URL('../../bifang-skills-for-tauri/.agents/skills/desktop-add-gui-adapter/scripts/tauri_profile_from_plan.mjs', import.meta.url));
const roleIds = ['product-manager', 'designer', 'project-manager', 'developer', 'tester', 'operations'];

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bifang-harness-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function invoke(file, args, cwd) {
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

test('published map matches all discoverable capability entries', () => {
  const result = harness('validate', '--check-map');
  assert.ok(result.valid && result.packs > 0 && result.capabilities > 0);
  const map = harness('map', '--format', 'json');
  assert.equal(map.capabilities.length, result.capabilities);
  assert.equal(map.packs.length, result.packs);
  assert.equal(map.roles.length, result.roles);
  assert.deepEqual(map.roles.map(role => role.id), roleIds);
  assert.ok(map.capabilities.some(item => item.id === 'nsh.develop'));
  assert.ok(map.capabilities.some(item => item.id === 'nsh.design'));
  assert.deepEqual(map.packs.filter(pack => pack.root === harnessRoot).map(pack => pack.id), ['git', 'ui']);
  assert.ok(!map.capabilities.some(item => /^(cli|mantine|mcp)\./u.test(item.id)));
  assert.ok(!map.packs.some(pack => pack.id === 'mantine'));
  const markdown = output(engine, ['map', '--format', 'markdown']);
  for (const id of ['go-server', 'nsh', 'plasmo-extension', 'react', 'react-web', 'rust', 'tauri']) {
    const pack = map.packs.find(pack => pack.id === id);
    const repository = 'https://github.com/BFTools3666/bifang-skills-for-' + id;
    assert.deepEqual(pack.repository, { url: repository, branch: 'main' });
    assert.ok(markdown.includes('](' + repository + ')'));
    for (const step of map.capabilities.filter(item => item.pack === id)) {
      assert.ok(markdown.includes(repository + '/blob/main/' + path.relative(pack.root, step.skill).split(path.sep).join('/')));
      if (step.packageForm) {
        assert.ok(markdown.includes(repository + '/blob/main/' +
          path.relative(pack.root, step.packageForm.file).split(path.sep).join('/')));
      }
    }
  }
});

test('host adapters expand the applicable shared language standards', () => {
  const cases = [
    ['tauri.adapter', ['react.foundation', 'rust.core', 'rust.dependency-review']],
    ['nsh.web', ['rust.core', 'rust.dependency-review']],
    ['react-web.adapter', ['react.foundation']],
    ['plasmo-extension.adapter', ['react.foundation']],
    ['go-server.adapter', []],
  ];
  for (const [adapter, expected] of cases) {
    const { steps } = harness('load', '--select', adapter);
    const shared = steps.filter(step => ['react', 'rust'].includes(step.pack));
    assert.deepEqual(shared.map(step => step.id).sort(), expected);
    for (const step of shared) {
      assert.equal(step.content, fs.readFileSync(step.skill, 'utf8'));
      assert.ok(steps.indexOf(step) < steps.findIndex(item => item.id === adapter));
    }
  }
  const strings = ids(harness('load', '--select', 'tauri.i18n'));
  assert.ok(strings.indexOf('react.i18n') < strings.indexOf('tauri.i18n'));
});

test('existing React Web selections and focus resolve to shared React capabilities', t => {
  const file = path.join(temporary(t), 'capabilities.json');
  const selected = ['plasmo-extension.adapter', 'react-web.auth-session', 'react-web.i18n'];
  const original = JSON.stringify({ schemaVersion: 1, selected });
  fs.writeFileSync(file, original);
  const args = ['load', '--selection', file, '--focus'];
  const plan = harness(...args, 'react-web.auth-session');
  assert.deepEqual(plan, harness(...args, 'react.auth-session'));
  assert.deepEqual(plan.selected, ['plasmo-extension.adapter', 'react.auth-session', 'react.i18n']);
  assert.deepEqual(ids(plan), ['ui.foundation', 'react.foundation', 'react.api-contract',
    'react.browser-storage', 'react.auth-session']);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('roles load independently and can share the current capability plan', t => {
  const root = temporary(t);
  const selection = path.join(root, 'capabilities.json');
  const roles = harness('map', '--format', 'json', '--packs-dir', root).roles;
  for (const entry of roles) {
    const loaded = harness('load', '--packs-dir', root, '--role', entry.id);
    assert.equal(loaded.role.content, fs.readFileSync(entry.skill, 'utf8'));
    assert.deepEqual(loaded.selected, []);
    assert.deepEqual(loaded.steps, []);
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
    ['react-web.adapter', 'react-web.build', 'web'],
    ['plasmo-extension.adapter', 'plasmo-extension.package', 'firefox-mv2'],
    ['go-server.adapter', 'go-server.package', 'linux/arm64'],
    ['tauri.adapter', 'tauri.package', 'windows', 'linux'],
    ['nsh.web', 'nsh.package', 'macos', 'web'],
  ];
  for (const [adapter, packaging, target, projectTarget] of cases) {
    const { role, steps } = harness('load', '--role', 'operations', '--select', adapter);
    assert.equal(role.id, 'operations');
    const delivery = steps.filter(step => step.packageForm);
    assert.deepEqual(delivery.map(step => step.id), [packaging]);
    const [{ skill, content, packageForm: { file, ...form } }] = delivery;
    assert.ok(content.includes('references/package-form.json'));
    assert.equal(path.dirname(skill), path.dirname(path.dirname(file)));
    assert.deepEqual(form, JSON.parse(fs.readFileSync(file, 'utf8')));
    assert.ok(form.targets.some(({ value, workflow }) => value === target && workflow === 'ship'));
    if (projectTarget) assert.ok(form.targets.some(({ value, workflow }) => value === projectTarget && workflow === 'project'));
  }
});

test('Git and the shared UI load from the Harness without external packs', t => {
  const root = temporary(t);
  for (const id of ['cli', 'mantine', 'mcp', 'git', 'ui']) fs.mkdirSync(path.join(root, 'bifang-skills-for-' + id));
  const args = ['--packs-dir', root, '--select', 'git.release', '--select', 'ui.foundation'];
  const plan = harness('plan', ...args);
  assert.deepEqual(ids(plan), ['git.commits', 'ui.foundation', 'git.release']);
  const loaded = harness('load', ...args);
  assert.deepEqual(ids(loaded), ids(plan));
  for (const step of loaded.steps) {
    assert.equal(step.content, fs.readFileSync(step.skill, 'utf8'));
    assert.equal(step.name, path.basename(path.dirname(step.skill)));
  }
  for (const id of ['cli.adapter', 'cli.package', 'mcp.adapter']) {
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
    assert.ok(list.skill.startsWith(path.join(workspace, 'bifang-skills-for-' + host, '.agents', 'skills') + path.sep));
    assert.ok(steps.some(step => step.id === 'ui.foundation'));
    assert.ok(!steps.some(step => step.pack === other || step.pack === 'mantine'));
  }
  const retired = invoke(engine, ['plan', '--select', 'mantine.list-view']);
  assert.notEqual(retired.status, 0);
  assert.match(retired.stderr, /未知能力 mantine\.list-view/u);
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
  assert.ok(ids(web).includes('nsh.design') && ids(web).includes('nsh.web'));
  assert.ok(!ids(web).includes('nsh.desktop') && !ids(web).includes('nsh.deep-link') && !ids(web).includes('git.release'));
  assert.deepEqual(ids(harness('load', '--selection', file, '--focus', 'git.release')), ['git.commits', 'git.release']);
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
  assert.ok(!terminal.includes('ui.foundation') && !terminal.includes('nsh.design'));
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
  capability.omitFromDownstream = ['references'];
  saveManifest();
  assert.match(validate().stderr, /应为可随 Skill 装入下游/u);
});

test('pack references and templates remain locally reachable', () => {
  const map = harness('map', '--format', 'json');
  const missing = [];
  function inspect(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      // 官方原文内的部分相对路径按其官网根解析，保留逐字节原文。
      if (entry.isDirectory() && entry.name !== 'vendor') inspect(file);
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const markdown = fs.readFileSync(file, 'utf8');
      for (const [, link] of markdown.matchAll(/\]\(([^()\s]+)\)/gu)) {
        if (/^(?:#|[a-zA-Z][\w+.-]*:)/u.test(link)) continue;
        const target = path.resolve(path.dirname(file), decodeURIComponent(link.split('#')[0]));
        if (!fs.existsSync(target)) missing.push(`${path.relative(workspace, file)} → ${link}`);
      }
    }
  }
  for (const root of new Set(map.packs.map(pack => pack.root))) inspect(path.join(root, '.agents', 'skills'));
  assert.deepEqual(missing, []);
});
