import fs from 'node:fs';
import path from 'node:path';
import { jsonBytes, ordinaryPath, sha256 } from './lifecycle-io.mjs';
import { readWorkspace, validateWorkspace, workspaceManifest } from './workspace-runner.mjs';
import { stageRunnerName } from './stage-runner.mjs';
import { workspaceCargoIgnore } from './workspace-cargo.mjs';
import { frameworkDirectory, inspectFramework, requireFrameworkPaths } from './workspace-framework.mjs';
import { appendRustAgentInstructions } from './rust-project-agents.mjs';

export const workspaceRunner = '.harness/run-workspace.mjs';
export const workspaceLock = '.harness/workspace-add.lock';
const runtimeSources = new Map([
  [workspaceRunner, 'workspace-runner.mjs'],
  ['.harness/' + stageRunnerName, stageRunnerName],
  ['.harness/workspace-framework.mjs', 'workspace-framework.mjs'],
  ['.harness/workspace-cargo.mjs', 'workspace-cargo.mjs'],
  ['.harness/lifecycle-io.mjs', 'lifecycle-io.mjs'],
]);
export const workspaceRuntimeFiles = [...runtimeSources.keys()];
const releaseAttributes = [
  '/*/.harness/bifang/** -text',
  '/.harness/projects/*/bifang/** -text',
  '/*/.harness/release-context.json -text',
  '/.harness/projects/*/release-context.json -text',
  '/*/release-notes.json -text',
  '/*/docs/releases/*.md -text',
  '/framework/** -text',
].join('\n') + '\n';

export function workspaceAt(root) {
  if (!fs.lstatSync(path.join(root, workspaceManifest), { throwIfNoEntry: false })?.isFile() ||
      !fs.lstatSync(ordinaryPath(root, workspaceRunner), { throwIfNoEntry: false })?.isFile()) return null;
  return { root, ...readWorkspace(root) };
}

export function parentWorkspace(project) {
  const workspace = workspaceAt(path.dirname(project));
  if (!workspace) return null;
  return { ...workspace, member: workspace.manifest.projects.find(item => item.directory === path.basename(project)) };
}

export function monorepoMember(project) {
  const workspace = parentWorkspace(project);
  if (workspace?.manifest.repository !== 'monorepo') return null;
  if (!workspace.member) throw new Error('请先在 Workspace 登记子项目：' + project);
  if (fs.lstatSync(path.join(project, '.git'), { throwIfNoEntry: false })) {
    throw new Error('Monorepo 成员中存在单独的 Git 仓库：' + project);
  }
  return workspace;
}

export function checkProjectFramework(project, versionEdits) {
  const workspace = parentWorkspace(project);
  const workspaceRoot = workspace?.member ? workspace.root : undefined;
  if (workspaceRoot && fs.lstatSync(ordinaryPath(workspaceRoot, workspaceLock), { throwIfNoEntry: false })) {
    throw new Error('Workspace 正在变更或保留恢复现场：' + path.join(workspaceRoot, workspaceLock));
  }
  const report = requireFrameworkPaths(inspectFramework(project, workspaceRoot, { snapshot: true, versionEdits }));
  return { workspaceRoot, report };
}

export function workspaceMemberId(directory, projects) {
  const slug = directory.toLowerCase().replace(/[^a-z0-9]+/gu, '_').replace(/^_+|_+$/gu, '');
  const base = (/^[a-z]/u.test(slug) ? slug : 'project_' + slug).slice(0, 39).replace(/_+$/gu, '');
  if (base !== frameworkDirectory && !projects.some(item => item.id === base)) return base;
  return base + '_' + sha256(directory).slice(0, 8);
}

export function withFramework(manifest) {
  return validateWorkspace({ ...manifest, framework: frameworkDirectory });
}

export function ensureFramework(root) {
  const directory = ordinaryPath(root, frameworkDirectory);
  const current = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (current && !current.isDirectory()) throw new Error('framework 必须为普通目录');
  if (!current) fs.mkdirSync(directory);
  return !current;
}

export function workspaceFiles(manifest, rustInstructions) {
  const packageJson = {
    name: 'bifang-workspace',
    private: true,
    engines: { node: '^24.22.3 || >=26.0.0' },
    scripts: {
      projects: 'node ' + workspaceRunner + ' list',
      dev: 'node ' + workspaceRunner + ' dev',
      debug: 'node ' + workspaceRunner + ' debug',
      test: 'node ' + workspaceRunner + ' test',
    },
  };
  const monorepo = manifest.repository === 'monorepo';
  const agents = '# Workspace\n\n从 [项目目录清单](workspace.json) 找到子项目、用途和技术栈。' +
    '各成员共用本文件的通用规则，并按路径读取适用于当前任务的项目专属规则。进入成员后按需查阅其受管 Skill 和项目策略。\n\n' +
    '编码和复查使用开发人员角色随受管层分发的 Ponytail 指引，按当前任务范围完成改动并记录项目要求的验证。\n\n' +
    '用 Harness 的 `scope --root <Workspace> --project <ID>` 确认本轮成员，可重复 `--project`。' +
    '用 `load --role <角色> --root <Workspace> --project <ID> --task <业务描述>` 加载成员能力和任务指南。' +
    '业务页面由 `designer` 按任务设计原型，`tester` 复用同一组用例，通过 `qa.verify` 交回实测证据和缺口。' +
    '集中存放成员状态时，从 `.harness/projects/<ID>/bifang/SKILLS.md` 读取能力，阶段配置在同一成员状态目录。\n\n' +
    '从此目录运行 `pnpm run projects` 列出项目，运行 `pnpm run dev <项目 ID> [开发入口]` 启动，' +
    '运行 `pnpm run debug <项目 ID> [开发入口]` 启用调试输出。运行 `pnpm run test <项目 ID>` 执行单元测试。\n\n' +
    '业务库及其测试放在 [framework/](framework/)。应用从各自的依赖清单用相对路径引用同一 Workspace 的库。\n\n' +
    '接口数据（请求与响应体、查询参数、事件与消息载荷等跨端或对外数据）中的键名（对象字段名与查询参数名）统一使用 camelCase，禁止使用下划线（snake_case）形式，值保持原样不做转换；错误码统一用 `.` 分隔层级（如 `auth.token.expired`），不使用下划线；数据库列名等内部命名不同时在序列化层映射。\n\n' +
    'Workspace 根有 [Cargo.toml](Cargo.toml) 时，Rust crate 统一在根登记：成员 crate 列入 `members`，第三方与 framework 库在 `[workspace.dependencies]` 各登记一次，' +
    '成员清单只写 `<crate>.workspace = true`，不在成员内声明版本、路径或 Git 来源。接入的既有 Rust 项目尚无根 Cargo.toml 时，沿用成员自身的 Cargo 工作区。' +
    'Rust 构建严格读取宿主全局 Cargo、Rustup 与 `sccache` 配置并按脚本指定目录执行，严禁任何辅助脚本或项目 `.cargo/config(.toml)` 私自修改构建输出目录。\n\n' +
    '多个子项目共用的资源放在 Workspace 根 `assets/`。允许提交到 Git 的 key 文件可放在根 `keys/`，' +
    '例如公开的验签公钥。服务端打包时要随二进制交付的公钥，另放在该服务成员的 `update-verification/` 并用 `update-verification.json` 声明。私钥和访问令牌等敏感凭据保存在仓库之外。两个目录按需创建。\n\n' +
    (monorepo ? 'Git 从 Workspace 根操作，版本、打包和发布选择对应子项目。' : '版本、Git 和发布入口归属对应子项目。') + '\n\n' +
    '收到新需求、修复或重构任务时，用 Harness `branch start` 从远端主分支创建对应分支，同时将本地主分支与远端对齐。' +
    '每轮改动源码前，用 `branch sync --root <Workspace>` 获取远端最新 `main` 或 `master` 并合入当前分支，接续已有分支时也须执行。' +
    (monorepo ? '多个成员共用一次同步。' : '每次加一个 `--project <ID>` 指定成员。') +
    '用户说「提交」时，提交本轮变更或沿用已有提交，再直接用 `push` 同步主分支、执行检查、推送工作分支、创建或更新 PR 并尝试自动合并。' +
    '提交仅通过 Harness `push` 创建或更新可供评审的 PR。禁止用 Agent 工具或包装器绕过门禁创建草稿。遇到已有草稿 PR 或无法确认状态时，停止推送，保留原 PR 和工作分支。创建或更新后复核状态，通过后才继续合并与清理。' +
    '`push` 无需 `--apply`，发现远端主分支前进时自动重新同步并运行门禁。' +
    '遇到文件合并冲突时，通过 `git status --short` 和 `git diff --cc` 定位，核对共同版本和双方改动。按明确的业务意图解决后，用 `git add -- <已解决路径>` 和 `git merge --continue` 完成合并，再直接重跑同一个 `push`，沿用原分支和已有 PR。只有无法确定业务取舍时才保留现场并请求确认。' +
    '`refs-verified` 仅确认推送的引用，交付时核对 `pullRequest`、`merge` 和 `cleanup`。只有 `merge.status` 为 `merged` 才能报告已合并。非空远端跳过创建 PR 时保留本地和远端工作分支。PR 已建且等待合并或受仓库规则限制时保留远端工作分支。' +
    '有 Rust 成员时，提交前按下文的 Rust 代码结构检查运行 deslop-please，`push` 会在推送前再次检查并阻断新增问题。' +
    '明确要求「仅本地提交」时，完成本地提交后结束。用户要求清理时用 `branch clean`。\n\n' +
    '源码发布以最新远端 `main` 或 `master` 为准，检查通过后将其提交同步到用户指定的 `test`、`beta` 或 `release` 分支及标签，复核本地、远端引用。' +
    '发布时一次确认 E2E 和语义审查，本次所选成员共用启用设置。检查发现需改动源码时，从最新远端主分支建 `fixed` 分支（同时对齐本地主分支），并在改动前同步发布所用主线。' +
    '修复、验证并提交后直接用 `push` 推送、创建 PR 并尝试自动合并，随后切回主分支并清理业务分支。' +
    'PR 已自动合并时可直接重新运行发布；未自动合并时交付 PR 后结束本次发布，用户合并后重新运行发布。\n\n' +
    'Workspace 构建先用 `form package --root <Workspace>` 确定成员，已指定本地提交时带上 `--commit <SHA> --stage release`。' +
    '沿用用户点名的成员或明确选择的「全部」。范围未定时只展示无默认项的成员多选题，收到答复后按选定顺序逐成员读取表单。' +
    '仅复用已明确关联到当前成员的目标。适用目标有多个时只展示该成员的 `targets` 多选题，收到答复再处理下一成员。唯一适用目标直接采用，缺少适用目标时报告受阻成员。\n\n' +
    '仅在用户明确要求打包时，从已发布标签按每个选定目标分别预览 `build --root <Workspace> --project <ID> --tag <标签> --stage <阶段> --capability <能力 ID> --target <目标 ID>`，凭摘要执行 `--apply`。' +
    '用户指定本地提交时，用 `build --root <Workspace> --project <ID> --commit <SHA> --stage release --local <打包能力 ID> --target <目标 ID>` 预览单次单目标。批量用 `--request <批量 JSON>`，每个成员、能力与目标的组合单独填写一项，共用同一提交和阶段。' +
    '使用已启用的本机开发构建能力时，加 `--local go-server.local-build` 或 `--local rust-server.local-build` 从当前工作树构建。Harness 将制品收集至根目录 `release/artifacts/`，路径和清单见返回的 `artifacts` 与 `manifest`。\n\n' +
    'Plan、ADR 和 ChangeLog 用 Harness `record` 按事项和项目范围新增。单成员记录按成员 ID 归档，跨成员记录位于同类型的 `_shared/`。' +
    '发布标签保留此前随源码合入的记录。' +
    '并行补充或修订时，在各自分支创建记录，用 `refs` 引用已有记录，可用 `author` 署名。PR 描述可链接本次记录与验证。\n\n' +
    '同 Workspace 共用服务端地址（`dev`/`test`/`beta`/`release`）记录在 `workspace.json` 的 `backend.baseUrls`，只需配置一次，新增端默认直接沿用；更新或同步阶段地址用 Harness `backend --root <Workspace> --stage <阶段> --url <地址> --apply`。\n\n' +
    '用户指定在此 Workspace 创建项目时，读取 Harness 的 `form add --workspace-members --root <Workspace>`，' +
    '复用已确认的名称和保存位置，继续询问负责人。基础信息收齐后用 `--phase capabilities` 展示开发能力。QA 随成员默认加载，无需询问。' +
    '收齐所选端的详细表单和 Logo 后，以「创建项目」展示确认信息及实际目录。' +
    '用户确认后，沿用 `add --workspace-members` 校验返回的 `workspace` 绝对路径及其余参数，再加 `--apply`，将各端直接登记为 Workspace 根下的成员。' +
    '在外部创建项目用 `form create --workspace-members`。' +
    '步骤见 [Workspace 创建与追加](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#workspace-创建与追加)。\n';
  return new Map([
    ['package.json', { bytes: jsonBytes(packageJson) }],
    [workspaceManifest, { bytes: jsonBytes(manifest) }],
    ...(monorepo ? [['.gitignore', { bytes: Buffer.from(['/.harness/workspace-add.lock/', '/.harness/.bifang-project-*/', '/release/', ...workspaceCargoIgnore].join('\n') + '\n') }],
      ['.gitattributes', { bytes: Buffer.from(releaseAttributes) }],
      ['framework/.gitkeep', { bytes: Buffer.alloc(0) }]] : []),
    ...[...runtimeSources].map(([target, source]) => [target, { bytes: fs.readFileSync(new URL('./' + source, import.meta.url)) }]),
    ['AGENTS.md', { bytes: Buffer.from(appendRustAgentInstructions(agents, rustInstructions)) }],
  ]);
}
