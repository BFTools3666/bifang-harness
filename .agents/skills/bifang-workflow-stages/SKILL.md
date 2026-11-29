---
name: bifang-workflow-stages
description: 为毕方 Harness 源码或下游项目选择 dev、test、beta、release 阶段，在测试、推送和交付前执行相应门禁并记录发布选择。
---

# 开发、测试与发布门禁

先确认目标是 Harness 源码还是 Workspace 中的实际子项目。修改 Harness 源码时运行能力地图校验和影响范围内的自动化测试。实际子项目使用自己的 `.harness/stages.json`。

1. 在 `dev` 阶段启动、调试、验证接线和建立本地 Git 基线。用户已提供的测试或运行证据可以附上。需要延后验证时记录待完成项。
2. 在 `test` 阶段通过项目单元测试。用 `harness.mjs test --root <项目根>` 或新 Workspace 的 `pnpm run test <项目 ID>` 运行。下游普通 Git 推送用 `harness.mjs push`，应用时复核分支和源码提交并运行单元测试。
3. 在 `beta` 或 `release` 阶段读取当次发布表单，分别取得 E2E 与语义审查选择。复用当次已明确确认的值。选中 E2E 时核对对应阶段的命令和本次目标，选中语义审查时核对证据摘要和源码提交。记录用户给出的跳过原因与风险。
4. 把单元测试结果和已选门禁结果交给发布或运维。推送前完成检查。选择本地打包时先完成发布再构建，E2E 核对构建结果后才能报告交付成功。

启动进程、测试命令、发布与打包共用 `BIFANG_STAGE`。普通工作分支可使用 `dev`、`test` 或已有分支名。发布准备采用当前源码分支，`beta` 和 `release` 作为发布渠道分支。

[阶段与门禁配置](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#阶段与门禁)
