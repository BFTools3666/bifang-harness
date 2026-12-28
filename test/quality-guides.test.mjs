import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { discoverSkills } from '../scripts/catalog.mjs';
import { buildLayer, layerSourceCache } from '../scripts/managed-layer.mjs';
import { planSelection } from '../scripts/selection.mjs';
import { loadTaskGuides } from '../scripts/task-guides.mjs';
import { engineFile, harnessJson, temporaryDirectory, testCatalog } from './workspace.mjs';

const catalog = testCatalog();
const byName = guides => guides.map(g => path.basename(g.file, '.md'));
const gui = ['color-and-contrast', 'typography', 'icons-and-imagery', 'responsive-layout',
  'visual-composition', 'interaction-and-motion'];
const topics = 'D01 D02 D03 D04 D05 D06 T01 T02 T03 T04 T05 T06';
const ui = (plan, task) => byName(loadTaskGuides(catalog, plan, task).filter(g => g.capability === 'ui.foundation'));

test('design symptoms select the relevant guides without business page or GUI assumptions', () => {
  const web = planSelection(catalog, ['react-web.adapter']);
  for (const [symptom, expected] of [
    ['小字看不清、悬停后文字变淡', [0]], ['数字跳动、单位没对齐', [1]],
    ['图标在暗色背景看不见', [0, 2]], ['窗口缩小后按钮被挤掉', [3]],
    ['首屏太空、背景图抢内容', [4]], ['弹框关闭后焦点丢失', [5]],
    ['切换页面后旧数据又回来了', [5]], ['D010 T011', []],
  ]) assert.deepEqual(ui(web, symptom), expected.map(i => gui[i]), symptom);
  for (const id of ['nsh.desktop', 'nsh.mobile', 'nsh.web', 'react-web.adapter', 'tauri.adapter', 'plasmo-extension.adapter']) {
    assert.deepEqual(ui(planSelection(catalog, [id]), topics), gui, id);
  }
  for (const id of ['ui.identity', 'nsh.tui', 'go-server.adapter', 'rust-server.adapter',
    'cli.adapter', 'mcp.adapter', 'web-portal.adapter']) {
    assert.deepEqual(ui(planSelection(catalog, [id]), topics + ' 首屏 窄屏 弹框关闭后焦点丢失'), [], id);
  }
  const portal = planSelection(catalog, ['web-portal.adapter']);
  assert.ok(byName(loadTaskGuides(catalog, portal, '首屏太空、背景图抢内容')).includes('visual-checks'));
});

test('implementation knowledge follows the selected stack and leaves the selection unchanged', () => {
  for (const [id, task, expected] of [
    ['react-web.adapter', '切换页面后旧数据又回来了', ['async-consistency', 'interaction-and-motion']],
    ['nsh.desktop', '切换页面后旧数据又回来了', ['async-consistency', 'interaction-and-motion']],
    ['react-web.adapter', '大量数据导致内存上涨', ['render-efficiency']],
    ['nsh.mobile', '大量数据导致内存上涨', ['host-performance', 'bounded-processing']],
    ['nsh.mobile', '原生模块事件订阅', ['tsx-and-nshm']],
    ['nsh.desktop', 'TSX 请求编排', ['tsx-and-nshm']],
    ['tauri.adapter', 'T01', ['window-tasks', 'async-consistency', 'async-cancellation']],
    ['plasmo-extension.adapter', 'T01', ['popup-lifecycle', 'async-consistency']],
    ['cli.adapter', '写入文件时程序退出', ['file-recovery']],
    ['mcp.adapter', 'Emoji 被截断、图片文字缺字', ['text-rendering']],
    ['nsh.desktop', '升级框架后补丁失败', ['framework-patches']],
    ...['rust-server.adapter', 'go-server.adapter'].map(id =>
      [id, '数据库偶发参数类型错误，写入文件时程序退出，大量数据', ['bind-types', 'query-efficiency', 'file-recovery']]),
  ]) {
    const plan = planSelection(catalog, [id]);
    const found = loadTaskGuides(catalog, plan, task);
    for (const file of expected) assert.ok(byName(found).includes(file), id + ' ' + file);
    assert.deepEqual(plan, planSelection(catalog, [id]));
    if (task.includes('补丁')) assert.deepEqual(new Set(found.map(g => g.capability)), new Set(['workflow.stages', 'nsh.package']));
  }
});

test('focused tasks exclude sibling skills in the very same pack but retain tester guidance', () => {
  const plan = planSelection(catalog, ['rust-server.adapter', 'react-web.adapter'], ['rust-server.persistence'], ['qa.verify']);
  const guides = loadTaskGuides(catalog, plan, 'T04 T03 T01 D01 邮箱验证码 数据库类型验收');
  assert.ok(guides.some(g => g.capability === 'rust-server.persistence'));
  assert.ok(guides.some(g => g.capability === 'qa.verify' && g.file.endsWith('database-type-consistency.md')));
  for (const g of guides) assert.ok(plan.steps.some(x => x.id === g.capability), g.capability);
  assert.ok(!byName(guides).includes('file-recovery'));
  const qa = planSelection(catalog, ['qa.verify']);
  const checks = topics.split(' ').map(id => id + ' 验收').join(' ');
  assert.equal(loadTaskGuides(catalog, qa, checks).length, 8);
  assert.deepEqual(loadTaskGuides(catalog, qa, topics), []);
});

test('topic search covers the local catalog and the offline registry', t => {
  const cache = temporaryDirectory(t);
  for (const [query, id] of [['T01', 'react.foundation'], ['T02', 'rust.best-practices'],
    ['T03', 'rust.file-operations'], ['T04', 'go-server.persistence'], ['T05', 'rust.best-practices'],
    ['T06', 'nsh.package'], ['NSHM TSX 开发', 'nsh.adapter'], ['交互验收', 'qa.verify'], ...gui.map((_, i) => ['D0' + (i + 1), 'ui.foundation'])]) {
    const pack = catalog.capabilities.get(id).pack;
    assert.ok(discoverSkills(catalog, { query }).some(item => item.id === id), id);
    const cold = harnessJson('discover', '--query', query, '--cache-dir', cache);
    assert.ok(cold.matches.some(item => item.pack === pack), query);
  }
});

test('generated skill entries resolve indexed references locally across adapters', () => {
  const entries = ['nsh.desktop', 'nsh.mobile', 'nsh.web', 'react-web.adapter', 'tauri.adapter',
    'plasmo-extension.adapter', 'go-server.adapter', 'rust-server.adapter', 'web-portal.adapter',
    'rust.file-operations', 'go-server.file-operations', 'cli.adapter', 'mcp.adapter'];
  for (const id of entries) {
    const plan = planSelection(catalog, [id]);
    const { files } = buildLayer(plan, catalog, path.dirname(path.dirname(engineFile)));
    const guides = loadTaskGuides(catalog, plan, topics + ' 异步验收 性能验收 文件恢复验收 数据库类型验收 字形验收 补丁验收 视觉验收 交互验收');
    for (const guide of guides) {
      const step = plan.steps.find(item => item.id === guide.capability);
      if (!step) continue; // Optional references remain in the pinned source.
      const root = 'skills/' + path.basename(path.dirname(step.skill));
      const relative = 'references/' + path.basename(guide.file);
      assert.ok(files.has(root + '/' + relative), id + ' ' + relative);
      const entry = files.get(root + '/SKILL.md').bytes.toString();
      assert.ok(entry.includes('](./' + relative + ')'), id + ' ' + root + ' ' + relative);
    }
  }
});

test('each capability is discoverable, focusable and includes its indexed knowledge at install time', () => {
  const cache = layerSourceCache();
  const discovered = new Set(discoverSkills(catalog, {}).map(item => item.id));
  for (const [id, capability] of catalog.capabilities) {
    assert.ok(discovered.has(id), id);
    const selected = new Set([id]);
    for (const current of selected) {
      for (const peer of catalog.capabilities.get(current).requiresSelection) selected.add(peer);
    }
    const plan = planSelection(catalog, [...selected], [id]);
    assert.ok(plan.steps.some(step => step.id === id), id);
    const { files } = buildLayer(plan, catalog, path.dirname(path.dirname(engineFile)), cache);
    const dir = 'skills/' + path.basename(path.dirname(capability.skill)) + '/';
    assert.ok(files.get(dir + 'SKILL.md')?.bytes.length, id);
    const index = files.get(dir + 'references/task-guides.json');
    if (!index) continue;
    const entries = JSON.parse(index.bytes.toString());
    const task = entries.map(entry => entry.triggers[0]).join(' ');
    const guides = loadTaskGuides(catalog, plan, task).filter(g => g.capability === id);
    for (const { file } of entries) {
      assert.ok(files.get(dir + file)?.bytes.length, id + ' ' + file);
      assert.ok(guides.some(g => g.file === path.join(path.dirname(capability.skill), file)), id + ' ' + file);
    }
    // 安装时会把未收录的链接降为纯文本，因此从源文链接核对随 Skill 安装的脚本与资源。
    for (const { file, content } of guides) {
      for (const [, target] of content.matchAll(/(?<!!)\[[^\]\n]+\]\((?!\/|[a-z][a-z0-9+.-]*:)([^()\s#]+)/giu)) {
        const linked = path.relative(path.dirname(capability.skill), path.resolve(path.dirname(file), target)).split(path.sep).join('/');
        if (!linked || linked.startsWith('../') || capability.omitFromDownstream.some(name => linked === name || linked.startsWith(name + '/'))) continue;
        assert.ok(files.has(dir + linked) || [...files.keys()].some(name => name.startsWith(dir + linked + '/')), id + ' ' + linked);
      }
    }
  }
});
