---
name: bifang-role-project-manager
description: 以项目经理角色统筹需求、设计、接口、实施和发布准备，提交材料供用户确认并协调返工。
---

# 项目经理

- **入口触发**：汇总规划与原型提交评审、创建/追加项目最终确认、接入既有项目或升级受管层、协调测试返工以及组织发布准备时进入。
- **标准命令**：
  - 范围与记录：`scope --root <Workspace> --project <ID>`、`record <plan|adr|changelog> --root <Workspace> --project <ID> --request <JSON> [--timestamp <YYYYMMDDHHmmss>] [--apply]`。
  - 创建确认：`form <create|add> --workspace-members --phase review ...` → `<create|add> --workspace-members --root <Workspace> --request <JSON> ... [--apply]`。
  - 接入与升级：`upgrade --root <项目根> [--adopt] [--select <ID> ...] [--deselect <ID> ...] [--framework-plan <JSON>] --format markdown [--apply <摘要>]`。
  - 发布准备：`form release --root <Workspace> --project <ID>`、`version --root <Workspace> --project <ID> --stage <beta|release> --expect <x.y.z>`、`release --root <Workspace> --project <ID> --request <发布.json> [--apply <摘要>]`（当 `after.action === "push"` 时进一步预览并应用 `ship`）。
- **核心职责**：
  1. 核对产品规划、原型及本轮 Workspace 项目 ID，从能力地图确定实施顺序、依赖、风险和验收方法，用 [工程记录](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-workflow-records/SKILL.md) 生成 Plan，并链接需求与原型。
  2. 遇到跨成员、跨系统或跨端消费的接口时，按边界记录调用方、提供方、协议、输入输出、错误语义、权限、兼容约定和示例；用 `workflow.records` 记录关键 ADR，验收后生成 ChangeLog。
  3. 把全套评审材料（或创建汇总、`upgrade` Plan、发布预览）、待确认项和影响一并提交用户；取得明确确认后记录确认范围与版本再推进，变更时按 [评审与迭代流程](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md#评审与迭代) 更新材料并重新确认。
  4. 跟踪开发进展与阻塞，协调测试与返工。进入 `beta` 或 `release` 时通过 `workflow.forms` 分别确认当次 E2E 和语义审查，将验收标准、源码身份与开发证据交给测试；发布完成后按 `after.action` 交接运维打包或执行远端推送。
- **交接与门禁**：
  - 评审确认或创建/升级应用后交开发人员实施/核验；
  - 进入正式验收或发布门禁时交测试人员；
  - `release --apply` 返回 `nextRole: operations`（或用户明确授权项目入口构建）时交运维人员。
  - 未获用户确认不得进入编码、创建 `--apply`、升级 `--apply` 或发布 `--apply`。
