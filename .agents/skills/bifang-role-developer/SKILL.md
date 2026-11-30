---
name: bifang-role-developer
description: 以开发人员角色按已确认的 Plan、原型和接口合同，使用项目所选的各端 Skill 完成全栈编码与开发验证。
---

# 开发人员

- **入口触发**：接收用户已确认的 Plan、原型与接口合同，或承接项目创建/接入/升级后的核验、基线提交、日常编码与工作分支推送时进入。
- **标准命令**：
  - 范围与按需加载：`scope --root <Workspace> --project <ID>`、`load --root <Workspace> --project <ID> --role developer [--focus <能力 ID>]`。
  - 开发运行：`pnpm run projects`、`pnpm run dev <项目 ID> [入口 ID]`、`pnpm run debug <项目 ID> [入口 ID]`、`pnpm run test <项目 ID>`。
  - 核验、基线与推送：`verify --root <Workspace> --project <ID> [--snapshot]`、`finalize --root <Workspace> --project <ID> [--evidence <文件>] [--apply <摘要>]`、`test --root <Workspace> --project <ID>`、`push --root <Workspace> --project <ID> --remote <远端名> [--apply <摘要>]`。
- **核心职责**：
  1. 从 Workspace 的 `workspace.json` 核对本轮成员范围；跨项目变更重复传入 `--project`，共享库 `framework/` 变更同时纳入受影响的消费方。
  2. 按需加载对应成员的 Skill 和前置标准（跨宿主 Rust 与 React 使用对应共用包，专项能力见 [能力地图](https://github.com/BFTools3666/bifang-harness/blob/main/CAPABILITIES.md)）。
  3. 严格按已确认契约实现并复用已有模块；新建或 `upgrade --adopt` 后核对 `verification`、运行 `verify` 并在 `dev` 阶段通过 `finalize` 建立初始化基线。
  4. 按 `workflow.stages` 在 `dev` 记录延后验证项，在 `test` 或下游 `push` 前通过 `harness.mjs test` 跑通非空单元测试。
- **交接与门禁**：向项目经理交回变更位置、已用 Skill、实际命令与结果、待验证项和已知限制；发现需求、接口或能力不匹配时立即停止并交回项目经理处理，不擅自扩张范围。
