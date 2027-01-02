import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { discoverSkills, missingOfflineKeywords, prepareDiscovery, readCatalog } from '../scripts/catalog.mjs';
import { writeTree } from '../scripts/lifecycle-io.mjs';
import { buildLayer, layerPath, layerSourceCache } from '../scripts/managed-layer.mjs';
import { planSelection } from '../scripts/selection.mjs';
import { loadTaskGuides, prepareTaskGuides } from '../scripts/task-guides.mjs';
import { engineFile, harnessJson, temporaryDirectory, testCatalog } from './workspace.mjs';

const catalog = testCatalog();
const byName = guides => guides.map(g => path.basename(g.file, '.md'));
const gui = ['color-and-contrast', 'typography', 'icons-and-imagery', 'responsive-layout',
  'visual-composition', 'interaction-and-motion'];
const topics = 'D01 D02 D03 D04 D05 D06 T01 T02 T03 T04 T05 T06';
const guideNames = (plan, task) => byName(loadTaskGuides(catalog, plan, task)).sort();
const ui = (plan, task) => byName(loadTaskGuides(catalog, plan, task).filter(g => g.capability === 'ui.foundation'));

test('design symptoms select the relevant guides without business page or GUI assumptions', () => {
  const web = planSelection(catalog, ['react-web.adapter']);
  for (const [symptom, expected] of [
    ['小字看不清、悬停后文字变淡', [0]], ['数字跳动、单位没对齐', [1]],
    ['图标在暗色背景看不见', [0, 2]], ['窗口缩小后按钮被挤掉', [3]],
    ['首屏太空、背景图抢内容', [4]], ['弹框关闭后焦点丢失', [5]],
    ['构图', [4]], ['调整页面构图', [4]],
    ['切换页面后旧数据又回来了', [5]], ['D010 T011', []],
  ]) assert.deepEqual(ui(web, symptom), expected.map(i => gui[i]), symptom);
  for (const id of ['nsh.desktop', 'nsh.mobile', 'nsh.web', 'react-web.adapter', 'plasmo-extension.adapter']) {
    assert.deepEqual(ui(planSelection(catalog, [id]), topics), gui, id);
  }
  for (const id of ['ui.identity', 'nsh.tui', 'rust-server.adapter',
    'cli.adapter', 'mcp.adapter', 'web-portal.adapter']) {
    assert.deepEqual(ui(planSelection(catalog, [id]), topics + ' 首屏 窄屏 弹框关闭后焦点丢失'), [], id);
  }
  const portal = planSelection(catalog, ['web-portal.adapter']);
  assert.ok(byName(loadTaskGuides(catalog, portal, '首屏太空、背景图抢内容')).includes('visual-checks'));
});

test('implementation knowledge follows the selected stack and leaves the selection unchanged', () => {
  for (const [id, task, expected] of [
    ['rust-server.adapter', 'OSS模式、缓存设计、数据库设计', ['private-objects', 'signed-downloads', 'cache-design', 'schema-parity']],
    ['react-web.adapter', '切换页面后旧数据又回来了', ['async-consistency', 'interaction-and-motion']],
    ['nsh.desktop', '切换页面后旧数据又回来了', ['async-consistency', 'interaction-and-motion']],
    ['react-web.adapter', '大量数据导致内存上涨', ['render-efficiency']],
    ['nsh.mobile', '大量数据导致内存上涨', ['host-performance', 'bounded-processing']],
    ['nsh.mobile', '原生模块事件订阅', ['tsx-and-nshm']],
    ['nsh.desktop', 'TSX 请求编排', ['tsx-and-nshm']],
    ['nsh.desktop', 'T01', ['async-consistency', 'async-cancellation']],
    ['plasmo-extension.adapter', 'T01', ['popup-lifecycle', 'async-consistency']],
    ['cli.adapter', '写入文件时程序退出', ['file-recovery']],
    ['mcp.adapter', 'Emoji 被截断、图片文字缺字', ['text-rendering']],
    ['nsh.desktop', '升级框架后补丁失败', ['framework-patches']],
    ['rust-server.adapter', '数据库偶发参数类型错误，写入文件时程序退出，大量数据', ['bind-types', 'query-efficiency', 'file-recovery']],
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

test('offline search finds core phrases inside longer Chinese questions', () => {
  const offline = prepareDiscovery(readCatalog(), { includeUnsynced: true });
  for (const [query, pack] of [['实现请求体流式暂存', 'rust-server'], ['修复任务关闭竞态', 'rust'],
    ['如何处理写许可排队', 'rust'], ['Cargo 工作区暂存范围与同步升版范围', 'rust'], ['跨语言规则表生成与差分验证', 'nsh']]) {
    assert.ok(offline(query).some(item => item.pack === pack), query);
  }
  // 短词不能从更长的词里截取出来。
  assert.ok(!offline('数据库存').length);
  assert.ok(!offline('登录页配色').some(item => item.pack === 'react'));
  assert.equal(missingOfflineKeywords(catalog).size, 0);
});

test('topic search covers the local catalog and the offline registry', t => {
  const cache = temporaryDirectory(t);
  for (const [query, id] of [['T01', 'react.foundation'], ['T02', 'rust.best-practices'],
    ['T03', 'rust.file-operations'], ['T04', 'rust-server.persistence'], ['T05', 'rust.best-practices'],
    ['T06', 'nsh.package'], ['NSHM TSX 开发', 'nsh.adapter'], ['交互验收', 'qa.verify'], ...gui.map((_, i) => ['D0' + (i + 1), 'ui.foundation'])]) {
    const pack = catalog.capabilities.get(id).pack;
    assert.ok(discoverSkills(catalog, { query }).some(item => item.id === id), id);
    const cold = harnessJson('discover', '--query', query, '--cache-dir', cache);
    assert.ok(cold.matches.some(item => item.pack === pack), query);
  }
});

test('technical questions resolve from the offline registry to the installed guide in both languages', t => {
  const local = prepareDiscovery(catalog, {});
  const offline = prepareDiscovery(readCatalog(), { includeUnsynced: true });
  for (const query of ['OSS模式、缓存设计、数据库设计', 'presigned download、cache design、schema parity']) {
    assert.ok(offline(query).some(item => item.pack === 'rust-server'), 'offline ' + query);
    const ids = local(query).map(item => item.id);
    for (const part of ['object-storage', 'cache', 'persistence']) {
      assert.ok(ids.includes('rust-server.' + part), query + ' ' + part);
    }
  }
  const cache = layerSourceCache();
  function check(selection, cases) {
    const project = temporaryDirectory(t);
    const plan = planSelection(catalog, [selection]);
    const { files, lock } = buildLayer(plan, catalog, path.dirname(path.dirname(engineFile)), cache);
    const directory = path.join(project, layerPath);
    writeTree(directory, files);
    const load = prepareTaskGuides(catalog, plan, project, lock);
    for (const [id, name, unrelated, ...queries] of cases) {
      const { pack, skill } = catalog.capabilities.get(id);
      const entry = path.join(directory, 'skills', path.basename(path.dirname(skill)));
      const guide = name === 'SKILL.md' ? path.join(entry, name) : path.join(entry, 'references', name);
      const matches = task => load(task).some(g => g.capability === id && g.file === guide);
      for (const query of queries) {
        assert.ok(offline(query).some(item => item.pack === pack), 'offline ' + query);
        assert.ok(local(query).some(item => item.id === id), 'local ' + query);
        assert.ok(matches(query), 'installed ' + query);
      }
      assert.ok(!local(unrelated).some(item => item.id === id), 'local ' + unrelated);
      assert.ok(!matches(unrelated), 'installed ' + unrelated);
    }
  }
  check('rust-server.adapter', [
    ['rust-server.app-update', 'ota-distribution.md', '下载服务负载均衡', 'OTA 分发策略', 'OTA 宿主筛选',
      '强更候选优先级', '增量签发前回放', 'OTA host filtering', 'mandatory installer precedence', 'OTA delta replay'],
    ['rust-server.object-storage', 'private-objects.md', 'OSSification', 'OSS模式', '私有对象存储', 'private object storage'],
    ['rust-server.object-storage', 'attachment-migration.md', '数据库迁移', '附件迁移', 'attachment migration', '版本化资源部署'],
    ['rust-server.object-storage', 'signed-downloads.md', '表单签名', 'OSS 直连', '预签名下载', 'presigned download'],
    ['rust-server.cache', 'cache-design.md', '浏览器缓存清理', '缓存设计', '分页缓存', 'cache invalidation scope'],
    ['rust-server.persistence', 'schema-parity.md', '界面设计', '数据库设计', '种子数据', 'schema parity'],
  ]);
  check('rust-server.cache', [
    ['rust-server.cache', 'SKILL.md', '浏览器缓存清理', '服务端缓存', 'server-side cache'],
    ['rust-server.cache', 'cache-freshness.md', '慢查询执行计划', '慢查询晚回填覆盖新版本', 'stale cache fill'],
    ['rust-server.cache', 'cache-freshness.md', 'DNS 剩余 TTL', '缓存回填时怎样计算剩余 TTL', 'remaining cache TTL', '缓存 TTL 续期'],
    ['rust-server.cache', 'cache-batch-reads.md', 'HTTP 请求超时', 'Redis 请求内共享超时预算', 'per-request cache budget'],
    ['rust-server.cache', 'cache-batch-reads.md', '合并重复列表项', 'MGET 部分命中怎么批量回填', 'partial cache hits'],
    ['rust-server.cache', 'cache-chunks.md', '上传分片清单', '大值缓存分片清单缺片', 'cache chunk manifest'],
    ['rust-server.cache', 'cache-batch-reads.md', '测试覆盖率分母', '缓存命中率分母怎么算', 'cache hit ratio denominator'],
  ]);
  check('rust-server.file-operations', [
    ['rust-server.adapter', 'head-content-length.md', 'git HEAD 指向新分支', 'HEAD 无响应体如何读取 Content-Length', 'HEAD response length', 'HEAD 表示长度', 'reqwest HEAD'],
    ['rust-server.file-operations', 'response-integrity.md', '分块读取文本', '定长响应最后一块与流式校验', 'truncated HTTP response', '响应体截断'],
    ['rust.best-practices', 'singleflight-cancellation.md', 'Git 合并请求取消', '同键并发合并时发起任务被取消', 'singleflight cancellation', '请求合并后卡住'],
    ['rust-server.package', 'linux-elf.md', 'strip whitespace', 'Linux ELF 去符号后检查动态链接', 'strip ELF symbols', 'ELF 符号剥离'],
  ]);
  check('react-web.adapter', [
    ['react.foundation', 'react-library-reuse.md', '配置 npm 镜像', '利用NPM现有库', '防抖 Hook 替换', 'npm library reuse'],
    ['react-web.adapter', 'browser-library-loading.md', '按需加载分页数据', '复用 npm 库', '首屏依赖体积', 'npm 库按需加载'],
    ['qa.verify', 'npm-regression.md', 'npm run build', 'npm 库替换验收', 'npm 依赖回归'],
    ['react.foundation', 'dom-lifecycle.md', 'React 组件加载中', 'React 容器延迟挂载导致初始化丢失', 'React callback ref', 'Portal 挂载'],
    ['react-web.adapter', 'browser-lifecycle.md', '页面 ready 状态', '自定义元素 connectedCallback 同步触发 ready', 'connectedCallback', 'customElements.whenDefined'],
  ]);
  const server = planSelection(catalog, ['rust-server.adapter']);
  for (const [task, unwanted] of [
    ['本地 OSS 模拟器', 'private-objects'], ['大文件直传', 'signed-downloads'],
    ['浏览器缓存设计', 'cache-design'], ['数据库备份', 'schema-parity'],
  ]) assert.ok(!byName(loadTaskGuides(catalog, server, task)).includes(unwanted), task);
  check('workflow.stages', [
    ['workflow.stages', 'npm-library-reuse.md', 'npm 镜像切换', '复用已有 npm 库', 'npm 库选型', 'npm dependency selection', 'es-toolkit', 'Valibot'],
    ['workflow.stages', 'workspace-scopes.md', 'Git 暂存清单', '工作区暂存范围', '同步升版范围', 'workspace staging scope'],
    ['workflow.stages', 'archify.md', 'ArchifyExtra', 'Archify', 'Archify 3.5.0', '升级Archify版本和使用知识库',
      '架构图', '时序图', '数据流图', '流程图', 'architecture diagram', 'sequence diagram', 'data flow diagram', 'workflow diagram'],
    ['workflow.stages', 'application-boundaries.md', '数据库架构设计', '架构设计', '应用分层', '共享库边界', 'application architecture'],
  ]);
  check('rust.core', [
    ['rust.core', 'client-protocol.md', '传输协议版本', '单宿主', '按需拆包', '共享客户端协议', '运行时依赖隔离', 'shared client protocol', 'pass-through crate'],
  ]);
  const mixed = [
    ['nsh.adapter', 'nsh-npm-dependencies.md', 'pnpm 库复用', '利用NPM现有库', 'NSH npm 兼容性', 'NSH 独立安装', 'NSH npm dependencies'],
    ['nsh.adapter', 'headless-services.md', 'TS Service Worker', '无界面TS服务', 'TS服务', 'TS Service', 'TypeScript service',
      '跨页面编排', 'Service 与 Store', '订阅与首读', '会话代次隔离', 'headless TypeScript service'],
    ['nsh.adapter', 'write-receipts.md', '邮件已读回执', '写入回执', '写后回读', '本地投影', 'write receipt', 'authoritative snapshot'],
    ['nsh.adapter', 'mixed-tsx-first.md', 'mixed content', 'Mixed 项目', 'NSH Mixed', 'TSX 业务逻辑', 'TSX优先开发',
      'Rust 逻辑迁到 TSX', 'TSX-first development', 'TSX business logic', 'TSX 快照截断', 'TSX 匿名直连'],
  ];
  check('nsh.web', mixed);
  const updates = [
    ...mixed,
    ['nsh.app-update', 'ota-packaging-and-keys.md', '同步项目资源', 'OTA 构建号占用', 'OTA 共享资源', 'OTA shared assets'],
    ['nsh.app-update', 'ota-scheduling.md', '缓存文件过期', 'OTA 暂存后检查整包', '强更缓存到期', 'mandatory update expiry'],
    ['nsh.app-update', 'ota-scheduling.md', '下载普通文件', 'NSH OTA 按需下载', 'on-demand OTA download', '客户端 NSH OTA 按需更新'],
    ['nsh.app-update', 'ota-scheduling.md', '升级 NSH 框架', 'OTA 宿主版本门槛', 'minimum shell version'],
    ['nsh.app-update', 'ota-delta.md', 'Git 补丁基线', '暂存包能否作为增量基线', 'staged patch base'],
    ['nsh.app-update', 'ota-delta.md', '下载文件摘要', '补丁还原后摘要不同', 'delta result verification'],
    ['nsh.app-update', 'ota-scheduling.md', '更新窗口标题', '待重启更新撤回与替换', 'staged update withdrawal'],
    ['nsh.app-update', 'extension-activation.md', '浏览器扩展快捷键', '按需安装签名扩展', 'extension activation failure'],
  ];
  check('nsh.mobile', updates);
  check('nsh.desktop', [
    ...updates,
    ['nsh.desktop', 'SKILL.md', 'windowDraggable', '自定义标题栏避让原生窗控并保留拖动区域', 'NSH custom title bar', '标题栏避让系统按钮'],
  ]);
  check('rust.file-operations', [
    ['rust.file-operations', 'windows-paths.md', 'Windows 文件排序', 'Windows 规范路径和普通盘符路径重复识别', 'Windows path deduplication', '同一目录重复识别'],
  ]);
});

test('architecture questions load only the layers in the selected stack and focus', () => {
  const web = planSelection(catalog, ['react-web.adapter']);
  assert.deepEqual(byName(loadTaskGuides(catalog, web, '画一张架构图')), ['archify']);
  const task = '应用分层、无界面 TS 服务、写入回执、共享客户端协议';
  for (const [id, focus, expected] of [
    ['nsh.desktop', [], ['application-boundaries', 'headless-services', 'write-receipts', 'client-protocol']],
    ['nsh.mobile', ['rust.core'], ['client-protocol']],
    ['react-web.adapter', [], ['application-boundaries']],
    ['cli.adapter', [], ['application-boundaries', 'client-protocol']],
  ]) {
    const plan = planSelection(catalog, [id], focus);
    assert.deepEqual(guideNames(plan, task), expected.sort(), id);
  }
  const entry = planSelection(catalog, ['nsh.desktop']);
  for (const task of ['TypeScript 服务端错误', '无界面服务端'])
    assert.ok(!byName(loadTaskGuides(catalog, entry, task)).includes('headless-services'), task);
});

test('npm reuse selects the common guide, scoped runtime details and explicit acceptance checks', () => {
  const common = 'npm-library-reuse';
  const react = 'react-library-reuse';
  const web = 'browser-library-loading';
  const native = 'nsh-npm-dependencies';
  const qa = 'npm-regression';
  for (const [id, focus, expected] of [
    ['nsh.desktop', [], [common, native]],
    ['nsh.mobile', ['rust.core'], []],
    ['react-web.adapter', [], [common, react, web]],
    ['react-web.adapter', ['react.foundation'], [react]],
    ['plasmo-extension.adapter', [], [common, react]],
    ['cli.adapter', [], [common]],
  ]) {
    const plan = planSelection(catalog, [id], focus);
    const load = prepareTaskGuides(catalog, plan);
    for (const query of ['复用 npm 库', '利用ＮＰＭ现有库', '哪些可以使用NPM库而非自己实现', 'npm库', 'npm library reuse']) {
      assert.deepEqual(byName(load(query)).sort(), expected.toSorted(), id + ' / ' + query);
    }
    for (const query of ['配置 npm 镜像', 'npm run test', 'pnpm 库复用', 'npm library reused', '升级 npm 依赖']) {
      assert.deepEqual(byName(load(query)), [], id + ' / ' + query);
    }
  }
  const check = planSelection(catalog, ['react-web.adapter']);
  assert.deepEqual(guideNames(check, '复用 npm 库、npm 库替换验收'), [common, react, web, qa].sort());
});

test('shared engineering questions load only applicable stack details', () => {
  const matches = (id, task) => guideNames(planSelection(catalog, [id]), task);
  const input = '复用已验证的解码缓冲区、请求体分块限流与同句柄回卷';
  assert.deepEqual(matches('rust-server.adapter', input), ['bounded-processing', 'request-resilience']);
  assert.deepEqual(matches('cli.adapter', input), ['bounded-processing']);
  assert.deepEqual(matches('react-web.adapter', input), []);
  assert.deepEqual(matches('nsh.desktop', 'Cargo 工作区暂存范围与同步升版范围'), ['client-protocol', 'workspace-scopes']);
  assert.deepEqual(matches('react-web.adapter', '跨语言规则表生成与差分验证、无宿主导入验证、编码前降采样'), []);
  assert.deepEqual(matches('nsh.mobile', '定时器按绝对期限分段唤醒'), []);
});

test('generated skill entries resolve indexed references locally across adapters', () => {
  const entries = ['nsh.desktop', 'nsh.mobile', 'nsh.web', 'react-web.adapter',
    'plasmo-extension.adapter', 'rust-server.adapter', 'web-portal.adapter',
    'rust.file-operations', 'cli.adapter', 'mcp.adapter'];
  for (const id of entries) {
    const plan = planSelection(catalog, [id]);
    const { files } = buildLayer(plan, catalog, path.dirname(path.dirname(engineFile)));
    const guides = loadTaskGuides(catalog, plan, topics + ' 复用 npm 库 npm 库替换验收 工作区暂存范围 跨语言规则表 Archify 应用分层 无界面 TS 服务 写入回执 共享客户端协议 异步验收 性能验收 文件恢复验收 数据库类型验收 字形验收 补丁验收 视觉验收 交互验收');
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
    // 各包的检索词由包内索引登记，这里逐词核对能否加载，无需在 Harness 重复列出。
    const load = prepareTaskGuides(catalog, plan);
    for (const { file, triggers } of entries) {
      for (const trigger of triggers) {
        assert.ok(load(trigger).some(g => g.capability === id && g.file === path.join(path.dirname(capability.skill), file)), id + ' ' + trigger);
      }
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
