---
name: bifang-role-developer
description: 以开发人员角色按已确认的 Plan、原型和接口合同，使用各端 Skill 完成下游项目的全栈编码、开发验证和工作分支推送建 PR，并调用内置发布能力决定提交分支与打 tag。
---

# 开发人员

- **入口触发**：接收用户已确认的 Plan、原型与接口合同，或承接项目创建/接入/升级后的核验、基线提交、日常编码、工作分支推送与创建 PR，以及调用内置发布能力（`release.workflow`）执行源码发布时进入。
- **标准命令**：
  - 范围与按需加载：`scope --root <Workspace> --project <ID>`、`load --root <Workspace> --project <ID> --role developer [--focus <能力 ID>]`。
  - 分支管理：`branch start --root <Workspace> --project <ID> --type <feature|fixed|reconstructor> [--summary <简述>] [--remote <远端名>]`。用户要求清理时用 `branch clean --root <Workspace> --project <ID> [--remote <远端名>]`，根据摘要应用。
  - 开发运行：`pnpm run projects`、`pnpm run dev <项目 ID> [入口 ID]`、`pnpm run debug <项目 ID> [入口 ID]`、`pnpm run test <项目 ID>`。
  - 核验、基线与推送建 PR：`verify --root <Workspace> --project <ID> [--snapshot]`、`finalize --root <Workspace> --project <ID> [--evidence <文件>] [--apply <摘要>]`、`test --root <Workspace> --project <ID>`、`push --root <Workspace> --project <ID> --remote <远端名> [--base <基线分支>] [--pr-title <标题>] [--pr-body <正文>] [--apply <摘要>]`。
  - 发布与交付：`form release --root <Workspace> [--project <ID> ...]`、`version --next --root <Workspace> --project <ID> --stage <test|beta|release>`、`release --root <Workspace> --project <ID> --request <发布.json> [--apply <摘要>]`、`ship --root <Workspace> --project <ID> [--apply <摘要>]`（`after.action === "push"` 时）。
- **核心职责**：
  1. 从 Workspace 的 `workspace.json` 核对本轮成员范围；跨项目变更重复传入 `--project`，共享库 `framework/` 变更同时纳入受影响的消费方。
  2. 按需加载对应成员的 Skill 和前置标准（跨宿主 Rust 与 React 使用对应共用包，专项能力见 [能力地图](https://github.com/BFTools3666/bifang-harness/blob/main/CAPABILITIES.md)）。
  3. 开始改代码前识别用户意图，新需求用 `feature`、Bug 修复用 `fixed`、重构用 `reconstructor`。用 `branch start` 在已选仓库创建分支、拉取远端主分支后，按已确认契约实现并复用已有模块；新建或 `upgrade --adopt` 后核对 `verification`、运行 `verify` 并在 `dev` 阶段通过 `finalize` 建立初始化基线。
  4. 按 `workflow.stages` 在 `dev` 记录延后验证项，在 `test` 或下游 `push` 前通过 `harness.mjs test` 跑通非空单元测试。下游项目的非空远端禁止直推 `main`/`master`。用户要求推送时，根据与目标分支的完整差异填写 `--pr-title` 和 `--pr-body`。标题概括这一项需求，正文写明行为变化、涉及范围和已执行的验证。执行 `push` 后核对当前分支的远端提交与新建或更新的 PR 链接。
  5. **调用内置 `release.workflow`（配合内置 `version.project` 与 `git.release`）执行源码发布**：沿用本次选择的成员和共用的门禁答案，按成员准备发布请求。从干净的 `main` 或 `master` 发布到所选 `test`、`beta` 或 `release` 分支，核对成员工程记录归档、版本、双语更新日志与门禁，创建本地标签，按已选动作完成渠道和标签的远端推送；若 `after.action === "package"`，源码发布完成后交接运维人员打包。
- **交接与门禁**：向项目经理交回变更位置、已用 Skill、实际命令与结果、PR 链接、待验证项和已知限制；源码发布完成后按 `after.action` 返回远端引用或交接运维人员（`nextRole: operations`）；发现需求、接口或能力不匹配时立即停止并交回项目经理处理，不擅自扩张范围。
