---
name: bifang-role-developer
description: 以开发人员角色按已确认的 Plan、原型和接口合同完成下游编码、验证和工作分支推送建 PR，并从远端主分支发布源码。
---

# 开发人员

- **入口触发**：接收用户已确认的 Plan、原型与接口合同，或承接项目创建/接入/升级后的核验、基线提交、日常编码、工作分支推送与创建 PR，以及调用内置发布能力（`release.workflow`）执行源码发布时进入。
- **标准命令**：
  - 范围与按需加载：`scope --root <Workspace> --project <ID>`、`load --root <Workspace> --project <ID> --role developer [--focus <能力 ID>]`。
  - 使用 `branch start --root <Workspace> --project <ID> --type <feature|fixed|reconstructor> [--summary <简述>] [--remote <远端名>] [--base <main|master>]` 建分支。用户要求清理时用 `branch clean --root <Workspace> --project <ID> [--remote <远端名>]`，根据摘要应用。
  - 开发运行：`pnpm run projects`、`pnpm run dev <项目 ID> [入口 ID]`、`pnpm run debug <项目 ID> [入口 ID]`、`pnpm run test <项目 ID>`。
  - 使用 `verify --root <Workspace> --project <ID> [--snapshot]`、`finalize --root <Workspace> --project <ID> [--evidence <文件>] [--apply <摘要>]` 和 `test --root <Workspace> --project <ID>` 核验、提交基线和测试。使用 `push --root <Workspace> --project <ID> [--remote <远端名>] [--base <基线分支>] [--pr-title <标题>] [--pr-body <正文>] [--preview]` 推送并创建 PR。
  - 使用 `form release --root <Workspace> [--project <ID> ...]` 读取源码发布表单，使用 `release --root <Workspace> --project <ID> --request <发布.json> [--apply <摘要>]` 预览与执行发布。
- **核心职责**：
  1. 从 Workspace 的 `workspace.json` 核对本轮成员范围；跨项目变更重复传入 `--project`，共享库 `framework/` 变更同时纳入受影响的消费方。
  2. 按需加载对应成员的 Skill 和前置标准（跨宿主 Rust 与 React 使用对应共用包，专项能力见 [能力地图](https://github.com/BFTools3666/bifang-harness/blob/main/CAPABILITIES.md)）。
  3. 开始改代码前识别用户意图，新需求用 `feature`、Bug 修复用 `fixed`、重构用 `reconstructor`。用 `branch start` 在已选仓库创建分支、拉取远端主分支后，按已确认契约实现并复用已有模块；新建或 `upgrade --adopt` 后核对 `verification`、运行 `verify` 并在 `dev` 阶段通过 `finalize` 建立初始化基线。
  4. 按 `workflow.stages` 在 `dev` 记录延后验证项。用户完成本地提交后，使用 `push` 检查并直接推送工作分支，创建或更新面向远端主分支的 PR，无需再次询问。非空远端的 `main` 和 `master` 通过 PR 合入代码。根据与目标分支的完整差异填写 `--pr-title` 和 `--pr-body`。标题概括需求，正文写明行为变化、涉及范围和已执行的验证。执行后核对远端工作分支的提交和 PR 链接。
  5. 沿用本次选择的成员和门禁答案，调用内置 `release.workflow`。以远端最新 `main` 或 `master` 的提交为准，检查通过后同步所选 `test`、`beta` 或 `release` 的本地及远端分支和标签。交付时报告各成员的提交、渠道、标签与检查结果。只有用户明确要求打包时才交接运维。
  6. 发布检查发现需要修改源码时，使用 `needs-fix` 返回的分支，或用 `branch start --type fixed --remote <远端> --base <主分支>` 从本次发布所用的远端主分支创建修复分支。修复并复测后在该分支提交，直接用 `push --base <主分支>` 推送并创建 PR。交付 PR 后结束本次发布，由用户合并后重新运行源码发布。
- **交接与门禁**。向项目经理交回变更位置、已用 Skill、实际命令与结果、PR 链接、待验证项和已知限制。发现需求、接口或能力不匹配时交回项目经理处理。
