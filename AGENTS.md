# bifang-harness

从这里进入项目创建、变更、验证、交付或交接。先确定目标项目和已确认的结果，再按 [角色与工作流程](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md) 进入当前阶段。

## 源码仓库的 Git 工作方式

本 Harness 源码仓库及 [登记的十个 BFTools3666 Skill 源码仓库](https://github.com/BFTools3666/bifang-harness/blob/main/scripts/catalog.json) 均直接在各自的 `main` 开发和提交。推送获授权时，在 `main` 完成与变更直接相关的检查，使用常规快进推送并复核远端 `main` 的提交。日常维护无需创建工作分支或 PR。

Harness 和能力包的辅助脚本（含生成模板与文档示例）优先使用 Node.js 标准库。发现 Python 脚本、依赖或调用时，`validate` 会给出非阻断警告和清理建议。维护源码时运行 `node scripts/harness.mjs validate --packs-dir .. --check-map`，并执行直接受影响的测试。

## 下游项目

1. **定位范围**：处理下游 Monorepo 的已有成员时，从 `workspace.json` 找成员，用 `scope --root <Workspace> --project <ID>` 确认本轮一个或多个目标，再读取各成员入口、状态与权威配置；已有明确选择时直接复用。Workspace 构建直接采用用户指定的成员或「全部」。范围未指定时，从构建表单列出已有成员，让用户一次多选。发布所需的 E2E 和语义审查在同一问中确认，本次所选成员共用答案，再逐成员发布和构建。
2. **按需发现与同步**：用 [能力地图](https://github.com/BFTools3666/bifang-harness/blob/main/CAPABILITIES.md) 或 `discover --query <检索词>` 查找适用能力（未同步全量缓存前也可检索内置能力与外部包摘要）。选定框架后按需运行 `node scripts/harness.mjs packs sync --pack <包 ID>`（多个包重复传 `--pack`，已有项目可用 `packs sync --root <Workspace> --project <ID>`，查看完整能力地图时用 `packs sync`）。用 `plan` 核对前置与互斥，用 `load --role <ID>` 读取角色与能力 Skill；已有受管项目通过 `--root <Workspace> --project <ID>` 加载锁定版本。
3. **项目创建与追加**：用户说「创建项目」时从 `form create --workspace-members` 开始，向已有下游 Workspace 追加时用 `form add --workspace-members` 并复用已确认信息，仅在明确要求空 Workspace 时用 `form workspace`（跳过 Logo）。硬性约束：路径各级目录均不得含中文且新建须位于现有项目外；每轮只问一个尚未确认的适用字段；收齐基础信息后用 `--phase capabilities` 一次多选开发能力，同步并加载各端详情后经 `--phase logo`（`ui.identity`）同轮展示三张候选供选定，再经 `--phase review` 以「创建项目」汇总并等待用户确认后加 `--apply`。各端按声明的后缀作为平级成员登记，共享业务库放在根 `framework/`。详见 [表单 Skill](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-forms/SKILL.md) 与 [Workspace 创建与追加](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#workspace-创建与追加)。

   多个子项目共用的资源放在 Workspace 根 `assets/`。允许提交到 Git 的 key 文件可放在根 `keys/`，私钥和访问令牌等敏感凭据保存在仓库之外。两个目录按需创建。
4. **既有项目接入与动态调整**：为既有项目接入（`upgrade --adopt`）或下游增删能力（`upgrade --select` / `upgrade --deselect`）时，先提交 Markdown/JSON Plan 供用户确认，再凭摘要应用，由 Harness 写入所选成员状态目录中的 `bifang/` 受管文件。详见 [按需安装与升级](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#按需安装与升级) 与 [生命周期入口](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#下游生命周期)。
5. **治理与验证**：Harness 维护角色协作、Logo、表单与工程记录（`record plan|adr|changelog`），通过已登记远端 Git 地址引用共用 Git（`bifang-skills-for-git`）、版本（`bifang-skills-for-version`）和发布（`bifang-skills-for-release`）能力包；三者均为强制内置项，初始化表单不再询问。收到下游变更请求先归类，在编码前用 `branch start` 建立需求（feature）、修复（fixed）或重构（reconstructor）分支，建好后在新分支拉取远端主分支。用户提出「清理分支」时加载 `git.cleanup`，用 `branch clean` 核对并清理已合入且无后续变更的分支。发布前用 `version --next` 按上个版本以来合入的分类计算版本。下游项目的非空远端禁止直推 `main`/`master`，开发人员推送当前工作分支并自动创建描述本次改动内容的 PR。开发人员仅从干净且已检出的 `main` 或 `master` 发布到 `test`、`beta` 或 `release`。发布提交在成员 `docs/releases/` 保存一份 Work Plan、ADR 和 ChangeLog 归档，渠道与标签指向该提交。下游项目按 [阶段与门禁](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#阶段与门禁) 执行 `dev`、`test`、`beta`、`release`。交付时报告结果、实际证据与未验证范围。
6. **自检与检查更新**：当用户说「检查更新」时，按 [自检更新 Skill](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-self-update/SKILL.md) 运行 `node scripts/harness.mjs self-update [--packs-dir ..] [--root <Workspace或项目根> ...] [--project <ID> ...]` 检查上游 Harness 工程与各 Skills 能力包是否有更新；若存在安全可更新项，凭预览摘要执行 `--apply <sha256>` 完成安全快进替换（切换新进程加载更新后的 Harness）与现有项目受管层、Workspace 运行脚本检查及更新，并输出前后提交与 `verify` 校验结果；遇到脏工作区、分叉分支或本地改动的受管层时停止并如实报告。

辅助脚本使用 Node.js 标准库并调用下游声明的构建、测试与运行工具。默认由当前 Agent 按角色分工切换与交接：项目经理取得用户确认后进入编码；开发人员调用内置发布能力完成分支提交与打 tag；源码发布和构建均获用户明确授权时，运维在源码发布后用 Harness `build --root <Workspace> --project <ID>` 预览已登记的打包目标，再凭摘要执行 `--apply`。`ship` 对同一打包动作使用相同的摘要与执行流程。Harness 将制品收集到 Workspace 或独立项目根的 `release/artifacts/`，对副本执行已选制品 E2E。运维按返回的 `artifacts` 和 `manifest` 交付。仅构建已启用的 Go 本机开发制品时，用 `build --local go-server.local-build --root <Workspace> --project <ID>` 预览并按摘要应用，直接从当前工作树构建。完整命令与能力包登记格式见 [README](https://github.com/BFTools3666/bifang-harness/blob/main/README.md)。
