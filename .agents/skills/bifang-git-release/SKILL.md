---
name: bifang-git-release
description: 在单元测试通过后推送下游项目工作分支，或按 beta、release 门禁发布源码、打标签并验证远端引用。
---

# Git 源码发布

工作分支可在 `dev` 本地提交。通过 Harness 的 `push --root <项目根> --remote <远端名>` 预览后，应用时执行单元测试并复核当前源码提交和远端引用。

正式发布从 `workflow.forms` 读取请求，用 `workflow.version` 核对实际产品版本和镜像。按 `workflow.stages` 复核当次 E2E 与语义审查选择。Harness 先提交发布元数据，再给同一提交打标签。构建入口由所选端提供，位于源码发布后的交付步骤。

已选推送动作通过 `ship` 执行。门禁通过后，向选定远端推送源码分支、`beta` 或 `release` 渠道分支和对应标签，复读每项远端引用。部分失败可沿原提交重试。
