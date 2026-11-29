---
name: bifang-workflow-forms
description: 读取毕方 Harness 的创建、发布或打包表单，复用已确认值，按固定字段顺序收集适用输入并用对应预览复核。
---

# Harness 表单

- 新建 Workspace 用 `form workspace` 取得外层名称字段。追加子项目时先确认用途、应用形态和所选适配器，用 `form add --select <能力 ID>` 读取子项目字段。沿用已确认的身份、目标和适配参数。可用 `select` 保存能力选择。
- 已有项目用 `form release --root <项目根>` 读取发布字段与适用的后续动作。分别记录当次 E2E 与语义审查选择，复用本次已确认的答案。选择语义审查时按 `workflow.stages` 绑定证据。用 `version --root <项目根> --stage <阶段>` 核对版本，并按所选动作收集对应字段。
- 用 `form package --root <项目根>` 读取所选端提供的目标及核对项。`ship` 目标可用于发布请求，`project` 目标按包内项目入口交付。适配器结合项目已启用目标和实际宿主验证适用性。

提交给用户核对当前请求和本次预览，沿用相应生命周期的应用方式。表单展示和请求校验由 Harness 维护。调用方可用 CLI 或聊天呈现同一份字段和选项。命令与格式见 [生命周期入口](https://github.com/BFTools3666/bifang-harness/blob/main/README.md#下游生命周期)。
