# bifang-harness

从这里进入项目创建、变更、验证、交付或交接。先确定目标项目和已确认的结果，再按 [角色与工作流程](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md) 进入当前阶段。

## 源码仓库的 Git 工作方式

本 Harness 源码仓库及 [登记的 BFTools3666 Skill 源码仓库](https://github.com/BFTools3666/bifang-harness/blob/main/scripts/catalog.json) 日常在各自的 `main` 开发。获准直接推送主分支的维护任务，在通过相关检查后快进推送并复核远端提交。

用户说「提交」时，本次请求即授权本地提交、拉取主分支最新代码、推送工作分支、创建或更新面向远端主分支的 PR 并尝试自动合并（不具备相应权限时略过合并），完成后切回本地主分支并与远端对齐、清理业务分支（PR 已合并时同时清理远端业务分支，未合并时仅清理本地业务分支、保留远端业务分支）。源码仓从最新远端主线建立或复用工作分支（新建分支时先将本地主分支与远端对齐），只纳入本轮变更，通过源码门禁后直接执行上述推送与收尾流程并核对 PR 链接和合并状态。已有本轮提交时沿用，用户指定「仅本地提交」时在本地提交完成后结束。

提交仅创建或更新可供评审的 PR。GitHub 源码仓新建 PR 时使用 `gh pr create --draft=false`，通过 GitHub 连接器创建时显式传入 `draft: false`。推送前用 `gh pr view <编号或链接> --json isDraft` 核对已有 PR。创建或更新后、尝试自动合并前再次确认 `isDraft` 为 `false`。其他托管平台同样核对服务端状态。发现草稿或状态无法确认时停止交付，保留原 PR 和工作分支。

PR 的创建与合并不经过 GitHub Actions 或其他 CI/CD。源码门禁全部在本机执行，通过并确认 PR 可评审后，立即用 `gh pr merge <编号或链接> --merge --match-head-commit <已验证的提交 SHA>` 直接合并，再用 `gh pr view <编号或链接> --json state,mergeCommit` 确认 `state` 为 `MERGED`。不新增工作流，不触发或等待远端检查，禁止使用 `gh pr merge --auto`。仓库规则强制要求远端检查时，禁止用 `--admin` 绕过，保留 PR 并报告实际状态，由仓库管理员调整规则后再重跑合并。

工作分支遇到文件合并冲突时，核对共同版本和双方改动，按明确的业务意图解决冲突。用 `git add -- <已解决路径>` 和 `git merge --continue` 完成合并，再沿用原流程和已有 PR 继续本次交付。只有无法确定业务取舍时才保留现场并请求确认。交付时核对实际 PR 和合并状态。

每轮改动源码前，先对本轮涉及的每个仓库运行 `node scripts/harness.mjs branch sync --root <仓库根>`。源码仓也可在当前主分支按实际配置选定远端和 `main` 或 `master`，用 Git 获取主线并在成功后快进合并，例如 `git fetch --no-tags origin refs/heads/main && git merge --ff-only --no-autostash --no-squash --no-overwrite-ignore FETCH_HEAD`。包含远端主线最新提交后才开始改代码。遇到需要人工处理的同步失败时，保留本地改动，处理后重跑门禁。无远端或经远端确认空仓库的情况只用于首次初始化。

Harness 和能力包的辅助脚本（含生成模板与文档示例）优先使用 Node.js 标准库，严禁任何辅助脚本私自修改 Rust 构建目录（`CARGO_TARGET_DIR`、`CARGO_BUILD_TARGET_DIR`、`CARGO_BUILD_BUILD_DIR`、`--target-dir` 或项目 `.cargo/config(.toml)` 中的 `target-dir`/`build-dir`）。发现 Python 脚本、依赖或调用时，`validate` 会给出非阻断警告和清理建议；发现私自修改 Rust 构建目录时，`validate` 直接阻断。维护源码时运行 `node scripts/harness.mjs validate --packs-dir .. --check-map`，并执行直接受影响的测试。

新增或修改能力前，按[能力归属与跨仓协作](GUIDE.md#能力归属与跨仓协作)确定所属仓库。技术栈专属的规则、脚本和用例放在对应能力包，跨仓交付时先合并能力包，再合并 Harness。

编码和复查按 Ponytail 指引执行能完整满足当前需求的最小改动，核对实际调用路径及其验证证据。 [ponytail](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-developer/references/ponytail/ponytail/SKILL.md) · [ponytail-review](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-developer/references/ponytail/ponytail-review/SKILL.md)

## NSH 源码回归

涉及 NSH 的源码改动由 Agent 通过 `branch sync` 同步，本地能力包校验也会补装 `pre-commit`。首次提交前，在 Harness、NSH 和 Rust 源码仓分别暂存本次相关改动。按[NSH 提交前检查](GUIDE.md#nsh-从零验证)自动选择范围。纯文档、知识索引和 Skill 说明只验证受影响的检索词、角色和关联 Skill，无法确定范围时执行完整检索与加载。文档检查在同一 Node 进程内批量执行，复用已核对的源码、能力包清单和受管层，检查前后并行核验版本、内容和执行权限。模板、脚本、依赖和其他执行变更保留全量回归。让检查失败的改动须修复后重新提交，无需用户另行运行回归。

## 下游项目

1. **定位范围**：处理下游 Monorepo 的已有成员时，从 `workspace.json` 找成员，用 `scope --root <Workspace> --project <ID>` 确认本轮一个或多个目标，再读取各成员入口、状态与权威配置；已有明确选择时直接复用。Workspace 构建从 `form package --root <Workspace>` 确认成员范围，沿用用户点名的成员或明确选择的「全部」。范围未定时，先无默认项地列出登记成员供一次多选，收到答复后才逐成员确认构建目标。发布所需的 E2E 和语义审查在同一问中确认，本次所选成员共用答案。
2. **按需发现与同步**：用 [能力地图](https://github.com/BFTools3666/bifang-harness/blob/main/CAPABILITIES.md) 或 `discover --query <检索词>` 查找适用能力（未同步全量缓存前也可检索内置能力与外部包摘要）。选定框架后按需运行 `node scripts/harness.mjs packs sync --pack <包 ID>`（多个包重复传 `--pack`，已有项目可用 `packs sync --root <Workspace> --project <ID>`，查看完整能力地图时用 `packs sync`）。用 `plan` 核对前置与互斥，用 `load --role <ID>` 读取角色与能力 Skill；已有受管项目通过 `--root <Workspace> --project <ID>` 加载锁定版本。
3. **项目创建与追加**：用户说「创建项目」时从 `form create --workspace-members` 开始，向已有下游 Workspace 追加时用 `form add --workspace-members` 并复用已确认信息，仅在明确要求空 Workspace 时用 `form workspace`（跳过 Logo）。硬性约束：路径各级目录均不得含中文且新建须位于现有项目外；每轮只问一个尚未确认的适用字段；收齐基础信息后用 `--phase capabilities` 一次多选开发能力，同步并加载各端详情后经 `--phase logo`（`ui.identity`）同轮展示三张候选供选定，再经 `--phase review` 以「创建项目」汇总并等待用户确认后加 `--apply`。各端按声明的后缀作为平级成员登记，共享业务库放在根 `framework/`。详见 [表单 Skill](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-forms/SKILL.md) 与 [Workspace 创建与追加](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#workspace-创建与追加)。

   多个子项目共用的资源放在 Workspace 根 `assets/`。允许提交到 Git 的 key 文件可放在根 `keys/`，私钥和访问令牌等敏感凭据保存在仓库之外。两个目录按需创建。
   下游 `AGENTS.md` 统一放在 Workspace 根。所有成员遵循根文件的共用规则，成员或子目录的差异也在根文件中按适用路径维护。
4. **既有项目接入与动态调整**：为既有项目接入（`upgrade --adopt`）或下游增删能力（`upgrade --select` / `upgrade --deselect`）时，先提交 Markdown/JSON Plan 供用户确认，再凭摘要应用，由 Harness 写入所选成员状态目录中的 `bifang/` 受管文件。详见 [按需安装与升级](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#按需安装与升级) 与 [生命周期入口](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#下游生命周期)。

   接入、升级和自更新时，把所选成员源码内的原有 `AGENTS.md`（含大小写变体）纳入预览。保存并核对根文件中的规则及适用范围后，清理已迁移的原文件。应用失败时随升级回退。
5. **治理与验证**。Harness 维护角色协作、Logo、表单与工程记录（`record plan|adr|changelog`）。共用 Git（`bifang-skills-for-git`）、版本（`bifang-skills-for-version`）、测试验收（`bifang-skills-for-qa`）和发布（`bifang-skills-for-release`）随项目适配器自动纳入。测试人员用 `load --role tester --root <Workspace> --project <ID>` 加载 [QA 工作能力](https://github.com/BFTools3666/bifang-skills-for-qa/blob/main/.agents/skills/bifang-qa/SKILL.md)（`qa.verify`），按成员执行验收并将证据与缺口交回项目经理。新任务用 `branch start` 从远端主分支创建需求（`feature`）、修复（`fixed`）或重构（`reconstructor`）分支，同时将本地主分支与远端对齐。每轮改动源码前，在当前工作分支执行 `branch sync --root <Workspace 或项目根>` 同步最新远端主线，继续已有工作和发布修复也须执行。用户说「提交」时，先提交本轮变更，再直接用 `push` 同步并检查，推送工作分支、创建或更新 PR 并尝试自动合并。发现远端主分支前进时重新同步并运行门禁。文件合并冲突按上文处理，再重跑同一个 `push`。下游 PR 的创建与合并同样不经过 Actions 或 CI/CD，由 `push` 在本机检查后直接合并。用 `pullRequest`、`merge` 和 `cleanup` 核对实际结果，只有 `merge.status` 为 `merged` 才能报告已合并。有 Rust 成员时，`branch sync` 会为下游仓库补装本地 `pre-commit`。暂存了 `.rs` 或 `Cargo.toml` 的提交自动用 `deslop-please` 检查暂存快照，按下游 AGENTS.md（独立项目为 `docs/AGENT_POLICY.md`）修复新增问题。`push` 在推送前复查。下游非空远端的 `main` 和 `master` 通过 PR 合入变更。用户提出「清理分支」时用 `branch clean` 核对并清理已合入且无后续变更的分支。

   **源码发布**。从所选远端最新的 `main` 或 `master` 拉取源码，检查通过后将同一提交打标签，发布到用户指定的 `test`、`beta` 或 `release`，复核本地与远端渠道分支和标签的提交一致。检查发现需改源码时，从最新远端主分支创建 `fixed` 分支（同时对齐本地主分支），修复、验证并提交，直接用 `push` 拉取主分支最新代码、推送并向该主分支创建 PR 及尝试自动合并，完成后切回主分支并清理业务分支。PR 已自动合并时可直接从最新远端主分支继续发布；未自动合并时提供 PR 链接结束本次发布，用户合并后重新运行发布流程。源码发布完成后直接交付结果，仅在用户明确要求打包时进入打包流程。各阶段的检查及证据要求见 [阶段与门禁](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#阶段与门禁)。
6. **更新 Harness 与全量合规复检**。当用户说「更新Harness」（兼容「更新 Harness」「检查更新」）时，按 [更新 Harness Skill](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-self-update/SKILL.md) 运行 `node scripts/harness.mjs self-update [--packs-dir ..] [--root <Workspace或项目根> ...] [--project <ID> ...]` 检查上游 Harness 与 Skills 能力包。凭预览摘要执行 `--apply <sha256>`，安全快进后由新版进程同步能力包、项目受管层与 Workspace 运行脚本。结构问题、Rust 构建目录覆盖和失效引用须处理，Python 用法只告警并给出清理建议。处理阻断项后运行 `self-update --recheck` 确认升级结果。遇到阻碍安全更新的 Git 状态或本地改动的受管层时保留现场并报告。

接口数据（请求与响应体、查询参数、事件与消息载荷等跨端或对外数据）中的键名（对象字段名与查询参数名）统一使用 camelCase，禁止使用下划线（snake_case）形式，值保持原样不做转换；错误码统一用 `.` 分隔层级（如 `auth.token.expired`），不使用下划线；数据库列名等内部命名不同时在序列化层映射。

涉及下游应用更新、整包升级或数据库迁移时，按成员用 `load --task` 加载适用 Skill，按工作流程核对门禁、证据和本次授权，使用项目实际入口执行。 [应用更新与整包升级](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md#应用更新与整包升级) · [数据库迁移 SOP](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md#数据库迁移)

辅助脚本使用 Node.js 标准库并调用下游声明的构建、测试与运行工具。默认由当前 Agent 按角色分工切换与交接。项目经理取得用户确认后进入编码，开发人员执行源码发布。用户明确要求打包时，运维按确认的成员顺序读取各自的打包表单。多个适用目标时，每轮只用当前成员的 `targets` 多选题，收到答复再进入下一成员。唯一适用目标直接采用，缺少目标时报告受阻成员。标签打包按每个所选目标单独用 `build` 预览并凭摘要执行。用户指定本地提交时，表单和构建都用 `--commit <SHA> --stage release`，批量请求为每个成员、打包能力与目标的组合填写一项。Harness 将制品收集到 Workspace 或独立项目根的 `release/artifacts/`，对副本执行能力验收和已选制品 E2E。运维按返回的 `artifacts` 和 `manifest` 交付。仅构建本机开发制品时，从该成员的 `localBuilds` 读取已启用的能力，用 `build --local <能力 ID> --root <Workspace> --project <ID>` 预览并按摘要应用，直接从当前工作树构建。完整命令与能力包登记格式见 [README](https://github.com/BFTools3666/bifang-harness/blob/main/README.md)。
