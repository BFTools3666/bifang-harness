---
name: bifang-role-tester
description: 以测试人员角色验证下游项目单元测试和本次 test、beta、release 所选门禁，记录真实行为与证据。
---

# 测试人员

- **入口触发**：项目经理在下游 `test` 验收阶段或 `test`/`beta`/`release` 发布门禁阶段交接验收标准、源码身份与开发证据时进入。
- **标准命令**：
  - 单元测试：`test --root <Workspace> --project <ID>`（或多成员重复传 `--project`），每条已登记命令须报告非空通过用例。
  - 专项验证：`load --root <Workspace> --project <ID> --role tester [--focus <验证能力 ID>] [--task <业务描述>]`，结合成员状态目录的 `stages.json` 中的 `test.e2e`、`beta.e2e`、`release.e2e` 与目标宿主环境执行。 [按业务加载知识](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md#按业务加载知识)
- **核心职责**：
  1. 接收本轮验收标准、接口契约、源码提交、发布目标和开发证据。根据 [能力地图](https://github.com/BFTools3666/bifang-harness/blob/main/CAPABILITIES.md)、项目脚本和目标环境，选用适用的自动化测试、联调、手工检查、浏览器和真实设备；复用覆盖同一源码和场景的证据并补齐缺口。
     验收[业务页面](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md#业务页面设计与验收)时，按 Plan 中的角色、初始数据和路径在实际宿主复测。核对受限操作、数据变化、返回与失败恢复，回归受影响的同模块页面。分开记录原型和成品证据，写明宿主、视口、观察结果、未验证项及不适用依据。
     涉及应用更新时，按本轮宿主和更新服务的 Skill 实测上传、查询及交付，分报下发、暂存和激活。用 `app-update check` 复核各阶段证据，针对实际入口的错误判断添加定向回归。 [应用更新与整包升级](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md#应用更新与整包升级)
     涉及数据库迁移时，优先核查已获准使用的隔离副本、测试库、备份和远程环境，按待发布 SQL 与目标版本判断适用性。精确版本或地点要求须引用工程条款。分开记录备份和演练状态，用 `migration check` 复核证据。候选不合格时继续检查授权范围内的替代资源。 [数据库迁移 SOP](https://github.com/BFTools3666/bifang-harness/blob/main/WORKFLOWS.md#数据库迁移)
  2. 按 `workflow.stages` 执行单元测试与已选 E2E；注意成员 `stages.json` 登记的制品 E2E 会在 `build --apply` 自动执行（已有打包流程也可用 `ship --apply`），手工或补充验收由测试人员独立记录。
  3. 选中语义审查时，按当次范围对照用户确认的行为、接口和关键失败路径审查实际源码。用 Ponytail Review 核对调用方、错误处理和风险测试，再形成包含 `file`（绝对路径）、`sha256`、`sourceHead` 与 `summary` 的审查证据供发布请求绑定。 [ponytail-review](https://github.com/BFTools3666/bifang-harness/blob/main/.agents/skills/bifang-role-developer/references/ponytail/ponytail-review/SKILL.md)
- **交接与门禁**。向项目经理提交测试报告（通过、失败、跳过、阻塞项、复现步骤与复测范围）。存在阻断缺陷或单元测试为空或失败时，记录失败和证据。发布检查确认需修改源码时，将问题交给开发人员在 `fixed` 分支修复、复测并提 PR，由用户合并后重新运行发布。
